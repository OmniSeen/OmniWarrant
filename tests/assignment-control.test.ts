import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import { ENGINE_MEMORY_BYTES, ENGINE_PIDS_LIMIT } from "../src/harnesses/pentest/hardening";
import { CONTROL_FOLDER, dockerLauncher, type HarnessEngagement, type HarnessLauncher, type LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import {
  INTENT_ID, MAX_NOTE_CHARS, MAX_REASON_CHARS, NOTE_GUIDANCE, assignmentState, assignmentViews, cancelRequestSchema, cancelledSentence, controlOffer, controlRefusal,
  noteRequestSchema, pauseRequestSchema, readIntents, type ControlMessage,
} from "../src/shared/assignment-control";
import type { PentestEvent } from "../src/shared/pentest";
import { CONSENT_STALE } from "../src/core/run-consent";

/**
 * The owner's hand on one assignment of a run that is working (src/shared/assignment-control.ts, engine/src/ph4/control.py): pause it, let it go
 * on, cancel it with a reason, or give its tester a note. The first part is the contract without a server; the second is the API with a fake
 * engine that starts no container and calls no model; the third is the Docker launcher handing a message over, against a recorder.
 *
 * What must hold throughout: a message holds a reason, a note or the owner's confirmation and nothing else, so no request can name a target or
 * touch a rule; and letting a paused assignment go on is a way of resuming, so it needs the consent dialog's answer like every other.
 */

let tick = 0;
const at = () => new Date(Date.UTC(2026, 11, 22, 9, 0, tick++)).toISOString();
const node = (key: string, label: string, data: Record<string, unknown> = {}): PentestEvent => ({ at: at(), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label, data: { status: "open", priority: 5, ...data } });
const update = (key: string, data: Record<string, unknown>): PentestEvent => ({ at: at(), event: "graph", op: "update", id: `intent:${key}`, data });

describe("the contract", () => {
  test("a request holds a reason, a note or nothing, and any other field is refused", () => {
    expect(pauseRequestSchema.safeParse({}).success).toBe(true);
    expect(cancelRequestSchema.parse({ reason: "  it drifted  " })).toEqual({ reason: "it drifted" });
    expect(noteRequestSchema.parse({ text: "  look at /admin  " })).toEqual({ text: "look at /admin" });
    // Nothing that could name a target, a scope or a rule has a place in any of them.
    const foreign = { scope: ["other.example.com"], targets: ["other.example.com"], target: "other.example.com", url: "https://other.example.com", allow: true, rules: { destructive: true }, destructive: true, authorization: { confirmed: true }, authorizedBy: "Ana", deny: [] };
    for (const [key, value] of Object.entries(foreign)) {
      expect({ key, pause: pauseRequestSchema.safeParse({ [key]: value }).success }).toEqual({ key, pause: false });
      expect({ key, cancel: cancelRequestSchema.safeParse({ reason: "x", [key]: value }).success }).toEqual({ key, cancel: false });
      expect({ key, note: noteRequestSchema.safeParse({ text: "x", [key]: value }).success }).toEqual({ key, note: false });
    }
  });

  test("a reason and a note are required, and cut at the lengths the engine reads", () => {
    for (const blank of ["", "   ", "\n\t"]) {
      expect(cancelRequestSchema.safeParse({ reason: blank }).success).toBe(false);
      expect(noteRequestSchema.safeParse({ text: blank }).success).toBe(false);
    }
    expect(cancelRequestSchema.safeParse({}).success).toBe(false);
    expect(noteRequestSchema.safeParse({}).success).toBe(false);
    expect(cancelRequestSchema.safeParse({ reason: "x".repeat(MAX_REASON_CHARS) }).success).toBe(true);
    expect(cancelRequestSchema.safeParse({ reason: "x".repeat(MAX_REASON_CHARS + 1) }).success).toBe(false);
    expect(noteRequestSchema.safeParse({ text: "x".repeat(MAX_NOTE_CHARS) }).success).toBe(true);
    expect(noteRequestSchema.safeParse({ text: "x".repeat(MAX_NOTE_CHARS + 1) }).success).toBe(false);
    expect(cancelRequestSchema.safeParse({ reason: 7 }).success).toBe(false);
    expect(noteRequestSchema.safeParse({ text: ["a"] }).success).toBe(false);
  });

  test("an assignment's id is the engine's: `intent:` and a short name, nothing that could leave the path", () => {
    for (const good of ["intent:access-control", "intent:coverage-3", "intent:a.b_c-1"]) expect(INTENT_ID.test(good)).toBe(true);
    for (const bad of ["access-control", "intent:", "intent:a/b", "intent:a b", "intent:../x", "intent:a\nb", `intent:${"x".repeat(151)}`, "run:intent:x"]) expect(INTENT_ID.test(bad)).toBe(false);
  });

  test("the run's assignments are read from its graph, taken first in the order taken, with an ended one's end", () => {
    const events: PentestEvent[] = [
      node("b", "second", { priority: 3 }), node("a", "first", { priority: 9 }), node("c", "waiting", { priority: 7 }),
      update("a", { status: "claimed", worker: "w1" }), update("b", { status: "claimed", worker: "w2" }),
      update("a", { status: "cancelled", reason: "wrong app", findings: 1 }),
      { at: at(), event: "graph", op: "node", id: "finding:x", kind: "finding", label: "not an assignment", data: {} },
      { at: at(), event: "progress", text: "not a graph event", id: "intent:zzz" },
    ];
    const items = readIntents(events);
    expect(items.map(item => item.id)).toEqual(["intent:a", "intent:b", "intent:c"]);
    expect(items[0]!.closedAt).toBeDefined();
    expect(items[1]!.closedAt).toBeUndefined();
    expect(items[2]!.claimedAt).toBeUndefined();
  });

  test("where an assignment stands, which buttons it offers and why a button is refused", () => {
    const states: [Record<string, unknown>, ReturnType<typeof assignmentState>][] = [
      [{}, "waiting"], [{ status: "open" }, "waiting"], [{ status: "claimed" }, "running"], [{ status: "claimed", hold: "pausing" }, "pausing"],
      [{ status: "claimed", hold: "paused" }, "paused"], [{ status: "claimed", hold: "cancelling" }, "cancelling"], [{ status: "claimed", hold: "nonsense" }, "running"],
      [{ status: "cancelled" }, "cancelled"], [{ status: "clean" }, "ended"], [{ status: "found" }, "ended"], [{ status: "blocked" }, "ended"],
    ];
    for (const [data, state] of states) expect({ data, state: assignmentState(data) }).toEqual({ data, state });
    expect(controlOffer({ status: "claimed" }, true)).toEqual({ pause: true, resume: false, cancel: true, note: true });
    expect(controlOffer({ status: "claimed", hold: "paused" }, true)).toEqual({ pause: false, resume: true, cancel: true, note: true });
    expect(controlOffer({ status: "open" }, true)).toEqual({ pause: false, resume: false, cancel: true, note: true });
    expect(controlOffer({ status: "claimed", hold: "cancelling" }, true)).toEqual({ pause: false, resume: false, cancel: false, note: false });
    for (const status of ["clean", "found", "blocked", "cancelled"]) expect(controlOffer({ status }, true)).toEqual({ pause: false, resume: false, cancel: false, note: false });
    // Once the run has ended there is nobody to steer.
    expect(controlOffer({ status: "claimed" }, false)).toEqual({ pause: false, resume: false, cancel: false, note: false });
    expect(controlRefusal("pause", { status: "open" })).toContain("running");
    expect(controlRefusal("pause", { status: "claimed", hold: "paused" })).toContain("already paused");
    expect(controlRefusal("resume", { status: "claimed" })).toContain("not paused");
    expect(controlRefusal("cancel", { status: "clean" })).toContain("already ended");
    expect(controlRefusal("note", { status: "cancelled" })).toContain("already ended");
    expect(controlRefusal("note", { status: "claimed", hold: "cancelling" })).toContain("being cancelled");
    for (const action of ["pause", "cancel", "note"] as const) expect(controlRefusal(action, { status: "claimed" })).toBeUndefined();
    expect(controlRefusal("resume", { status: "claimed", hold: "paused" })).toBeUndefined();
  });

  test("a cancelled assignment says who cancelled it and why, in the owner's words", () => {
    expect(cancelledSentence({ reason: "  wrong application " })).toBe("Cancelled by you: wrong application");
    expect(cancelledSentence({})).toBe("Cancelled by you");
    expect(cancelledSentence({ reason: 7 })).toBe("Cancelled by you");
    expect(NOTE_GUIDANCE).toContain("cannot add a target");
    expect(NOTE_GUIDANCE).toContain("not an authorization");
  });

  test("the Assistant is told each assignment by its id, where it stands and how many notes it was given", () => {
    const views = assignmentViews([
      node("a", "access control"), update("a", { status: "claimed", worker: "w1", hold: "paused", owner_notes: 2 }),
      node("b", "injection"), update("b", { status: "claimed", worker: "w2" }), update("b", { status: "cancelled", reason: "wrong app", worker: null }),
      node("c", "waiting one"), node("d", "done"), update("d", { status: "claimed", worker: "w3" }), update("d", { status: "clean", reason: "not shown for an ended one" }),
    ]);
    expect(views).toEqual([
      { id: "intent:a", label: "access control", state: "paused", worker: "w1", notes: 2 },
      { id: "intent:b", label: "injection", state: "cancelled", reason: "wrong app" },
      { id: "intent:d", label: "done", state: "ended", worker: "w3" },
      { id: "intent:c", label: "waiting one", state: "waiting" },
    ]);
  });
});

/* The API: a real server on loopback with a fake engine ------------------------------------------------------- */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

async function until(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error("Timed out waiting.");
}

interface Options { control?: boolean }

async function fixture({ control = true }: Options = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-assignment-control-"));
  directories.push(home);
  const launched: LaunchOptions[] = [];
  const messages: ControlMessage[] = [];
  const state = { failure: undefined as string | undefined };
  // A fake engine that works until it is stopped, takes the owner's messages and says nothing back: no model and no container.
  const launcher: HarnessLauncher = options => {
    launched.push(options);
    let release = () => {};
    const done = new Promise<number>(resolve => { release = () => resolve(130); });
    return {
      done, stop: () => release(),
      ...(control ? { async control(message: ControlMessage) { if (state.failure) throw new Error(state.failure); messages.push(message); } } : {}),
    };
  };
  const workspace = new LocalWorkspace({
    home,
    pentests: {
      root: home, skipChecks: true, launcher, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })),
      model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    },
  });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
  const send = (path: string, method: string, value?: unknown) => fetch(`${url}${path}`, { method, headers, body: value === undefined ? undefined : JSON.stringify(value) });
  const consent = (over: Record<string, unknown> = {}) => ({ agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"], ...over });

  /** A pentest and a run of it that is working, with the assignments the engine has put on its graph. */
  async function running() {
    const created = await send("/api/pentests", "POST", { name: "Shop", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true } });
    const { pentest } = (await created.json()) as { pentest: { id: string } };
    const started = await send(`/api/pentests/${pentest.id}/runs`, "POST", { consent: consent() });
    expect(started.status).toBe(202);
    const { run } = (await started.json()) as { run: { id: string } };
    await until(() => launched.length === 1);
    const emit = (...events: PentestEvent[]) => { for (const event of events) launched[0]!.onEvent(event); };
    emit(
      node("access-control", "access control"), update("access-control", { status: "claimed", worker: "w1" }),
      node("injection", "injection"), update("injection", { status: "claimed", worker: "w2", hold: "paused" }),
      node("client-side", "client-side"),
      node("auth", "authentication"), update("auth", { status: "claimed", worker: "w3" }), update("auth", { status: "clean", findings: 0 }),
    );
    const path = (key: string, action: string) => `/api/pentests/${pentest.id}/runs/${run.id}/intents/${encodeURIComponent(`intent:${key}`)}/${action}`;
    const approvals = async () => (await workspace.pentests.runs(pentest.id))[0]!.approvals ?? [];
    return { id: pentest.id, runId: run.id, emit, path, approvals };
  }
  return { home, url, launched, messages, state, workspace, send, consent, running };
}
type App = Awaited<ReturnType<typeof fixture>>;
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
const KEYS = (message: ControlMessage) => Object.keys(message).sort();

describe("pausing, cancelling and giving a note", () => {
  test("each reaches the engine as a message with exactly the fields it needs, in the order sent, and the answer says it was handed over", async () => {
    const app = await fixture();
    const run = await app.running();

    const paused = await app.send(run.path("access-control", "pause"), "POST", {});
    expect(paused.status).toBe(202);
    expect(await paused.json()).toEqual({ assignment: { id: "intent:access-control", action: "pause", delivered: true } });
    expect((await app.send(run.path("access-control", "note"), "POST", { text: "  look at /admin first  " })).status).toBe(202);
    expect((await app.send(run.path("client-side", "cancel"), "POST", { reason: "  the app was replaced  " })).status).toBe(202);

    expect(app.messages.map(message => message.action)).toEqual(["pause", "note", "cancel"]);
    const [pause, note, cancel] = app.messages as [ControlMessage, ControlMessage, ControlMessage];
    expect(KEYS(pause)).toEqual(["action", "id", "intent", "v"]);
    expect(KEYS(note)).toEqual(["action", "id", "intent", "text", "v"]);
    expect(KEYS(cancel)).toEqual(["action", "id", "intent", "reason", "v"]);
    expect(pause).toMatchObject({ v: 1, intent: "intent:access-control" });
    expect(note).toMatchObject({ v: 1, intent: "intent:access-control", text: "look at /admin first" });
    expect(cancel).toMatchObject({ v: 1, intent: "intent:client-side", reason: "the app was replaced" });
    // Each message has an id of its own, so that a message copied twice is applied once.
    expect(new Set(app.messages.map(message => message.id)).size).toBe(3);
    // Nothing about the targets or the rules is in any of them, and nothing was recorded as a consent: none was needed.
    for (const message of app.messages) expect(JSON.stringify(message)).not.toMatch(/scope|target|destructive|authoriz|confirmed/i);
    expect(await run.approvals()).toHaveLength(1);
    expect((await run.approvals())[0]).toMatchObject({ action: "start" });
  });

  test("a body with a field for a target, a scope or a rule is refused, and nothing reaches the engine", async () => {
    const app = await fixture();
    const run = await app.running();
    const extras: Record<string, unknown>[] = [
      { scope: ["other.example.com"] }, { targets: ["other.example.com"] }, { url: "https://other.example.com" }, { allow: ["other.example.com"] },
      { rules: { destructive: true } }, { destructive: true }, { authorization: { confirmed: true } }, { confirmed: true }, { authorizedBy: "Ana" },
    ];
    for (const extra of extras) {
      for (const [action, base] of [["pause", {}], ["cancel", { reason: "x" }], ["note", { text: "x" }]] as const) {
        const response = await app.send(run.path("access-control", action), "POST", { ...base, ...extra });
        expect({ action, extra, status: response.status }).toEqual({ action, extra, status: 400 });
      }
    }
    expect(app.messages).toEqual([]);
  });

  test("a cancel needs a reason, a note needs its text, and both are cut at the engine's lengths", async () => {
    const app = await fixture();
    const run = await app.running();
    for (const body of [{}, { reason: "" }, { reason: "   " }, { reason: "x".repeat(MAX_REASON_CHARS + 1) }, { reason: 4 }]) {
      expect({ body, status: (await app.send(run.path("access-control", "cancel"), "POST", body)).status }).toEqual({ body, status: 400 });
    }
    for (const body of [{}, { text: "" }, { text: "\n  " }, { text: "x".repeat(MAX_NOTE_CHARS + 1) }, { text: null }]) {
      expect({ body, status: (await app.send(run.path("access-control", "note"), "POST", body)).status }).toEqual({ body, status: 400 });
    }
    expect(await errorOf(await app.send(run.path("access-control", "cancel"), "POST", { reason: " " }))).toContain("reason");
    expect(app.messages).toEqual([]);
  });

  test("a message is not sent to an assignment that cannot take it: not started, ended, being cancelled or already paused", async () => {
    const app = await fixture();
    const run = await app.running();
    // "client-side" waits for a worker, "auth" ended clean, "injection" is paused.
    const refusals: [string, string, unknown, string][] = [
      ["client-side", "pause", {}, "running"], ["auth", "pause", {}, "ended"], ["injection", "pause", {}, "already paused"],
      ["auth", "cancel", { reason: "x" }, "already ended"], ["auth", "note", { text: "x" }, "already ended"],
    ];
    for (const [key, action, body, words] of refusals) {
      const response = await app.send(run.path(key, action), "POST", body);
      expect({ key, action, status: response.status }).toEqual({ key, action, status: 409 });
      expect(await errorOf(response)).toContain(words);
    }
    run.emit(update("access-control", { hold: "cancelling" }));
    const late = await app.send(run.path("access-control", "note"), "POST", { text: "too late" });
    expect(late.status).toBe(409);
    expect(await errorOf(late)).toContain("being cancelled");
    // A cancel or a note for an assignment that waits for a worker is allowed: it never starts, or reads the note as it starts.
    expect((await app.send(run.path("client-side", "note"), "POST", { text: "start with the cart" })).status).toBe(202);
    expect((await app.send(run.path("client-side", "cancel"), "POST", { reason: "not needed" })).status).toBe(202);
    expect(app.messages.map(message => `${message.action}:${message.intent}`)).toEqual(["note:intent:client-side", "cancel:intent:client-side"]);
  });

  test("a run that is not working, a run that does not exist and an assignment the run never had are told so", async () => {
    const app = await fixture();
    const run = await app.running();
    const unknown = await app.send(run.path("nobody", "pause"), "POST", {});
    expect(unknown.status).toBe(404);
    expect(await errorOf(unknown)).toContain("not found");
    const missingRun = "00000000-0000-4000-8000-000000000000";
    expect((await app.send(`/api/pentests/${run.id}/runs/${missingRun}/intents/intent%3Aaccess-control/pause`, "POST", {})).status).toBe(404);
    expect((await app.send(`/api/pentests/${missingRun}/runs/${run.runId}/intents/intent%3Aaccess-control/pause`, "POST", {})).status).toBe(404);
    // An id that is not an assignment's, and a method that is not a message, are refused before the run is looked at.
    expect((await app.send(`/api/pentests/${run.id}/runs/${run.runId}/intents/not-an-intent/pause`, "POST", {})).status).toBe(400);
    expect((await app.send(`/api/pentests/${run.id}/runs/${run.runId}/intents/intent%3Aa%2Fb/pause`, "POST", {})).status).toBe(400);
    expect((await app.send(`/api/pentests/${run.id}/runs/${run.runId}/intents/%E0%A4%A/pause`, "POST", {})).status).toBe(400);
    expect((await app.send(run.path("access-control", "pause"), "GET")).status).toBe(405);
    expect((await app.send(run.path("access-control", "stop"), "POST", {})).status).toBe(404);

    // The run ends: there is no tester left to steer, and the message is not handed to anything.
    expect((await app.send(`/api/pentests/${run.id}/runs/${run.runId}/cancel`, "POST", {})).status).toBeLessThan(300);
    await until(async () => (await app.workspace.pentests.getRun(run.id, run.runId)).state === "cancelled");
    const after = await app.send(run.path("access-control", "note"), "POST", { text: "anyone there?" });
    expect(after.status).toBe(409);
    expect(await errorOf(after)).toContain("not running");
    expect(app.messages).toEqual([]);
  });

  test("an engine that takes no message says so, and a delivery that fails is told as a refusal", async () => {
    const without = await fixture({ control: false });
    const bare = await without.running();
    const refused = await without.send(bare.path("access-control", "pause"), "POST", {});
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toContain("does not take messages");

    const app = await fixture();
    const run = await app.running();
    app.state.failure = "The message could not be handed to the engine. The run goes on as it was.";
    const failed = await app.send(run.path("access-control", "note"), "POST", { text: "hello" });
    expect(failed.status).toBe(409);
    expect(await errorOf(failed)).toContain("run goes on as it was");
    expect(app.messages).toEqual([]);
  });
});

describe("letting a paused assignment go on", () => {
  test("is refused without the consent dialog's answer, whatever else the request holds", async () => {
    const app = await fixture();
    const run = await app.running();
    const bad: unknown[] = [
      {}, { consent: {} }, { consent: app.consent({ agreed: false }) }, { consent: app.consent({ agreed: "yes" }) }, { consent: app.consent({ authorizedBy: "" }) },
      { consent: app.consent({ authorizedBy: "   " }) }, { consent: app.consent({ targets: [] }) }, { consent: { agreed: true, targets: ["staging.example.com"] } },
      { confirmed: true, authorized_by: "Ana" }, { reason: "go on" }, { consent: app.consent(), extra: true },
    ];
    for (const body of bad) expect({ body, status: (await app.send(run.path("injection", "resume"), "POST", body)).status }).toEqual({ body, status: 400 });
    expect(await errorOf(await app.send(run.path("injection", "resume"), "POST", {}))).toContain("consent dialog");
    expect(await errorOf(await app.send(run.path("injection", "resume"), "POST", { consent: app.consent({ authorizedBy: " " }) }))).toContain("Name who authorized");
    // The dialog listed other hosts than the pentest reaches now: it was edited after the dialog opened.
    for (const targets of [["other.example.com"], ["staging.example.com", "other.example.com"], ["STAGING.example.com"]]) {
      const response = await app.send(run.path("injection", "resume"), "POST", { consent: app.consent({ targets }) });
      expect(response.status).toBe(409);
      expect(await errorOf(response)).toBe(CONSENT_STALE);
    }
    expect(app.messages).toEqual([]);
    expect(await run.approvals()).toHaveLength(1);
  });

  test("with the answer, the engine is told the owner's name and the run's record keeps who confirmed and for which assignment", async () => {
    const app = await fixture();
    const run = await app.running();
    const before = Date.now();
    const response = await app.send(run.path("injection", "resume"), "POST", { consent: app.consent({ authorizedBy: "  Sam Rivera " }) });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ assignment: { id: "intent:injection", action: "resume", delivered: true } });

    expect(app.messages).toHaveLength(1);
    expect(app.messages[0]).toMatchObject({ v: 1, action: "resume", intent: "intent:injection", confirmed: true, authorized_by: "Sam Rivera" });
    expect(KEYS(app.messages[0]!)).toEqual(["action", "authorized_by", "confirmed", "id", "intent", "v"]);

    const approvals = await run.approvals();
    expect(approvals).toHaveLength(2);
    expect(approvals[1]).toMatchObject({ via: "dashboard", action: "resume-assignment", assignment: "intent:injection", authorizedBy: "Sam Rivera", reference: "SOW-12", targets: ["staging.example.com"] });
    expect(Date.parse(approvals[1]!.at)).toBeGreaterThanOrEqual(before - 1000);
    // It is on the run's file as well, not only in the process.
    const saved = JSON.parse(await readFile(join(app.home, "pentests", run.id, "runs", `${run.runId}.json`), "utf8")) as { approvals: { action: string }[] };
    expect(saved.approvals.map(item => item.action)).toEqual(["start", "resume-assignment"]);
  });

  test("goes on only for an assignment that is paused, and then leaves nothing on the record", async () => {
    const app = await fixture();
    const run = await app.running();
    // Running, not started and ended: none of them is paused.
    for (const key of ["access-control", "client-side", "auth"]) {
      const response = await app.send(run.path(key, "resume"), "POST", { consent: app.consent() });
      expect({ key, status: response.status }).toEqual({ key, status: 409 });
      expect(await errorOf(response)).toContain("not paused");
    }
    expect(app.messages).toEqual([]);
    expect(await run.approvals()).toHaveLength(1);
  });

  test("a message the engine could not be handed takes its consent off the record again", async () => {
    const app = await fixture();
    const run = await app.running();
    app.state.failure = "The message could not be handed to the engine. The run goes on as it was.";
    const failed = await app.send(run.path("injection", "resume"), "POST", { consent: app.consent() });
    expect(failed.status).toBe(409);
    expect(app.messages).toEqual([]);
    expect(await run.approvals()).toHaveLength(1);
    const saved = JSON.parse(await readFile(join(app.home, "pentests", run.id, "runs", `${run.runId}.json`), "utf8")) as { approvals: { action: string }[] };
    expect(saved.approvals.map(item => item.action)).toEqual(["start"]);
  });

  test("the run page's setup lists the resume of an assignment beside the start", async () => {
    const app = await fixture();
    const run = await app.running();
    expect((await app.send(run.path("injection", "resume"), "POST", { consent: app.consent() })).status).toBe(202);
    const served = (await (await fetch(`${app.url}/api/pentests/${run.id}/runs/${run.runId}`)).json()) as { run: { approvals: { action: string; assignment?: string }[] } };
    expect(served.run.approvals.map(item => [item.action, item.assignment])).toEqual([["start", undefined], ["resume-assignment", "intent:injection"]]);
  });
});

/* The Docker launcher ------------------------------------------------------------------------------------------ */

describe("the Docker launcher hands a message to the engine's container", () => {
  const folders: string[] = [];
  afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }); });

  const engagement: HarnessEngagement = {
    engagement_id: "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b", target_url: "https://staging.example.com", scope: ["staging.example.com"],
    authorization: { authorized_by: "Ana Martin", reference: "", confirmed: true },
    rules: { destructive: false, scanners: true, accept_invalid_tls: false, max_requests_per_second: 20, notes: "" },
    credentials: [], budget: { minutes: 10, usd: 1 }, poc: "required", model: { name: "test-model", api: "responses" },
  };
  const HARDENED = JSON.stringify({
    CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Memory: ENGINE_MEMORY_BYTES, MemorySwap: ENGINE_MEMORY_BYTES, PidsLimit: ENGINE_PIDS_LIMIT, Privileged: false, Binds: ["/var/run/docker.sock:/var/run/docker.sock"],
  });
  const images = { runner: "omniwarrant-pentest-runner:test", agent: "omniwarrant-pentest-agent:test", proxy: "omniwarrant-pentest-proxy:test" };

  async function launcher(fail = false, slowFirst = false) {
    const scratch = await mkdtemp(join(tmpdir(), "omniwarrant-control-launch-"));
    folders.push(scratch);
    const handed: { to: string; file: string; text: string }[] = [];
    const inputs: string[][] = [];
    const docker = new Docker(async (_command, args) => {
      if (args[0] === "--version") return { code: 0, stdout: "Docker version 29.0.1", stderr: "" };
      if (args[0] === "inspect" && args[2] === "{{json .HostConfig}}") return { code: 0, stdout: HARDENED, stderr: "" };
      if (args[0] === "cp" && args[1]?.endsWith("/.") && args[2]?.endsWith(":/in")) inputs.push(await readdir(args[1].slice(0, -2)));
      // A message is copied into the engine's control folder as one file, read here while it still exists.
      if (args[0] === "cp" && args[2]?.includes(`:/in/${CONTROL_FOLDER}/`)) {
        // The first copy is the slow one, so that an engine that took messages as they finish would read them out of order.
        if (slowFirst && handed.length === 0) await Bun.sleep(60);
        handed.push({ to: args[2], file: args[1]!, text: await readFile(args[1]!, "utf8") });
        return fail ? { code: 1, stdout: "", stderr: "no such container: secret-detail" } : { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    }, { exists: () => true });
    const options: LaunchOptions = { engagement, key: "not-a-real-key", jobId: "job-control", output: join(scratch, "out"), scratch, owner: "abc123", onEvent: () => {}, onLog: () => {} };
    const harness = dockerLauncher(docker, images, {})(options);
    harness.stop(); // before the container would be started: nothing is spawned
    await harness.done;
    return { harness, handed, inputs, scratch };
  }

  test("the engine's inputs hold an empty control folder from the start, so that a copy into it never fails", async () => {
    const { inputs } = await launcher();
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toContain(CONTROL_FOLDER);
    expect(inputs[0]).toContain("engagement.json");
  });

  test("each message is one small file in the control folder, named so that the engine reads them in the order sent, and it is gone from the host after", async () => {
    const { harness, handed, scratch } = await launcher();
    const messages: ControlMessage[] = [
      { v: 1, id: "11111111-1111-4111-8111-111111111111", action: "pause", intent: "intent:access-control" },
      { v: 1, id: "22222222-2222-4222-8222-222222222222", action: "note", intent: "intent:access-control", text: "look at /admin" },
      { v: 1, id: "33333333-3333-4333-8333-333333333333", action: "cancel", intent: "intent:injection", reason: "wrong app" },
    ];
    for (const message of messages) await harness.control!(message);
    expect(handed).toHaveLength(3);
    for (const item of handed) expect(item.to.endsWith(`:/in/${CONTROL_FOLDER}/`)).toBe(true);
    const names = handed.map(item => item.file.split(/[\\/]/).at(-1)!);
    expect(names).toEqual(["00000001-11111111-1111-4111-8111-111111111111.json", "00000002-22222222-2222-4222-8222-222222222222.json", "00000003-33333333-3333-4333-8333-333333333333.json"]);
    expect([...names].sort()).toEqual(names);
    expect(handed.map(item => JSON.parse(item.text))).toEqual(messages);
    // Nothing of the message stays on the host: the folder it was written in is removed.
    expect((await readdir(scratch)).filter(name => name.startsWith("control-"))).toEqual([]);
  });

  test("messages asked for together are handed over one at a time, in the order they were asked for", async () => {
    const { harness, handed } = await launcher(false, true);
    const messages: ControlMessage[] = [
      { v: 1, id: "aaaaaaaa-1111-4111-8111-111111111111", action: "note", intent: "intent:access-control", text: "first" },
      { v: 1, id: "bbbbbbbb-2222-4222-8222-222222222222", action: "pause", intent: "intent:access-control" },
      { v: 1, id: "cccccccc-3333-4333-8333-333333333333", action: "cancel", intent: "intent:access-control", reason: "last" },
    ];
    await Promise.all(messages.map(message => harness.control!(message)));
    expect(handed.map(item => (JSON.parse(item.text) as ControlMessage).id)).toEqual(messages.map(message => message.id));
    expect(handed.map(item => item.file.split(/[\\/]/).at(-1)!.slice(0, 8))).toEqual(["00000001", "00000002", "00000003"]);
  });

  test("a copy that fails is an error that says the run goes on, without what Docker said", async () => {
    const { harness, scratch } = await launcher(true);
    const failure = await harness.control!({ v: 1, id: "44444444-4444-4444-8444-444444444444", action: "pause", intent: "intent:access-control" }).then(() => undefined, error => error as Error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure!.message).toContain("run goes on as it was");
    expect(failure!.message).not.toContain("secret-detail");
    expect((await readdir(scratch)).filter(name => name.startsWith("control-"))).toEqual([]);
  });
});
