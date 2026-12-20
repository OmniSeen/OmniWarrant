import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSENT_STALE, dashboardApproval } from "../src/core/run-consent";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { AUTHORIZER_REQUIRED, runConsentSchema, runRequestSchema, sameTargets } from "../src/shared/pentest-consent";
import { EMPTY_SETUP, engagementFrom, launchTargets } from "../web/src/pages/pentests/NewPentest";
import { authorizerProblem, consentAnswer, consentReady, openingState, runRequestBody } from "../web/src/pages/pentests/run-consent";
import { approvalLabel, approvalRow } from "../web/src/pages/pentests/run-approvals";
import { savedPentest } from "./pentest-fixture";

/**
 * The dashboard's consent dialog names who authorized the test, and every run keeps a dated record of each consent given
 * to start it and to resume it (S14). The first part is the dialog's rules without a screen (the pages are not rendered by
 * the suite); the second is the server's record; the third is the API a run is started and resumed through, with a fake
 * engine that starts no container and calls no model.
 */

const NOW = Date.parse("2026-12-20T12:00:00.000Z");

describe("what the consent dialog opens with and when it may go on", () => {
  test("it opens with the box unticked and the name the pentest's record holds, whatever happened before", () => {
    expect(openingState("Ana Martin")).toEqual({ agreed: false, authorizedBy: "Ana Martin" });
    // Nobody named on the record: the field is empty and required.
    expect(openingState()).toEqual({ agreed: false, authorizedBy: "" });
    expect(openingState(undefined)).toEqual({ agreed: false, authorizedBy: "" });
    // An earlier yes cannot reach it: the opening state is built from the record alone.
    for (const recorded of ["Ana Martin", "", "  ", "x".repeat(200), undefined]) expect(openingState(recorded).agreed).toBe(false);
  });

  test("a name is required, and a blank one is not a name", () => {
    for (const blank of ["", " ", "   ", "\t", "\n", " \t\n "]) expect(authorizerProblem(blank)).toBe(AUTHORIZER_REQUIRED);
    for (const named of ["Ana", " Ana ", "Ana Martin (CISO)", "名前"]) expect(authorizerProblem(named)).toBeNull();
  });

  test("the button works only with the hosts listed, a name and the box ticked, each on its own", () => {
    const hosts = ["staging.example.com"];
    const ready = { agreed: true, authorizedBy: "Ana Martin" };
    expect(consentReady(ready, hosts)).toBe(true);
    expect(consentReady({ ...ready, agreed: false }, hosts)).toBe(false);
    expect(consentReady({ ...ready, authorizedBy: "" }, hosts)).toBe(false);
    expect(consentReady({ ...ready, authorizedBy: "   " }, hosts)).toBe(false);
    expect(consentReady(ready, [])).toBe(false);
    // A name that is already there does not tick the box for the person.
    expect(consentReady(openingState("Ana Martin"), hosts)).toBe(false);
    expect(consentReady({ agreed: false, authorizedBy: "" }, [])).toBe(false);
  });

  test("the answer carries the name trimmed and a copy of the hosts the dialog listed", () => {
    const hosts = ["staging.example.com", "*.staging.example.com"];
    const answer = consentAnswer({ agreed: true, authorizedBy: "  Ana Martin " }, hosts);
    expect(answer).toEqual({ authorizedBy: "Ana Martin", targets: hosts });
    expect(answer.targets).not.toBe(hosts);
  });

  test("what the dialog sends is exactly what the server accepts, and the server refuses what the dialog never sends", () => {
    const hosts = ["staging.example.com"];
    const body = JSON.parse(runRequestBody({ authorizedBy: " Ana Martin ", targets: hosts })) as unknown;
    expect(body).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets: hosts } });
    expect(runRequestSchema.parse(body)).toEqual(body as never);
    // The server checks the name again: a request built by hand with a blank one is refused.
    for (const authorizedBy of ["", "   "]) expect(runRequestSchema.safeParse(JSON.parse(runRequestBody({ authorizedBy, targets: hosts }))).success).toBe(false);
    expect(runRequestSchema.safeParse(JSON.parse(runRequestBody({ authorizedBy: "Ana", targets: [] }))).success).toBe(false);
  });
});

describe("what the server accepts as the dialog's answer", () => {
  const ok = { consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] } };

  test("only the exact form of the answer: a ticked box, a name and at least one host", () => {
    expect(runRequestSchema.safeParse(ok).success).toBe(true);
    const bad: unknown[] = [
      {}, null, "consent", [], { consent: null }, { consent: {} }, { consent: true },
      { consent: { ...ok.consent, agreed: false } },
      { consent: { ...ok.consent, agreed: "yes" } },
      { consent: { authorizedBy: "Ana Martin", targets: ok.consent.targets } },
      { consent: { ...ok.consent, authorizedBy: "" } },
      { consent: { ...ok.consent, authorizedBy: "   " } },
      { consent: { ...ok.consent, authorizedBy: 7 } },
      { consent: { agreed: true, targets: ok.consent.targets } },
      { consent: { ...ok.consent, authorizedBy: "x".repeat(201) } },
      { consent: { ...ok.consent, targets: [] } },
      { consent: { ...ok.consent, targets: "staging.example.com" } },
      { consent: { ...ok.consent, targets: ["x".repeat(301)] } },
      { consent: { ...ok.consent, targets: Array.from({ length: 101 }, (_, index) => `h${index}.example.com`) } },
      // The time is the server's: a client cannot say when it consented, nor add anything else to the record.
      { consent: { ...ok.consent, at: "2020-01-01T00:00:00.000Z" } },
      { ...ok, at: "2020-01-01T00:00:00.000Z" },
      { ...ok, approvals: [] },
    ];
    for (const value of bad) expect({ value, accepted: runRequestSchema.safeParse(value).success }).toEqual({ value, accepted: false });
  });

  test("the name is kept trimmed and never empty", () => {
    expect(runConsentSchema.parse({ ...ok.consent, authorizedBy: "  Ana Martin  " }).authorizedBy).toBe("Ana Martin");
    const refused = runConsentSchema.safeParse({ ...ok.consent, authorizedBy: " " });
    expect(refused.success).toBe(false);
    expect(refused.success ? "" : refused.error.issues[0]!.message).toBe(AUTHORIZER_REQUIRED);
  });

  test("an answer that is missing altogether says what to do", () => {
    const refused = runRequestSchema.safeParse({});
    expect(refused.success ? "" : refused.error.issues[0]!.message).toContain("consent dialog");
  });

  test("two lists of hosts match only when they hold the same hosts, in any order", () => {
    expect(sameTargets(["a.example.com", "b.example.com"], ["b.example.com", "a.example.com"])).toBe(true);
    expect(sameTargets(["a.example.com"], ["a.example.com", "b.example.com"])).toBe(false);
    expect(sameTargets(["a.example.com", "a.example.com"], ["a.example.com", "b.example.com"])).toBe(false);
    expect(sameTargets(["A.example.com"], ["a.example.com"])).toBe(false);
    expect(sameTargets([], [])).toBe(true);
  });
});

describe("the dated record of one consent", () => {
  const consent = { agreed: true as const, authorizedBy: " Ana Martin ", targets: ["staging.example.com"] };
  const pentest = savedPentest({ authorization: { authorizedBy: "Ana Martin", reference: " SOW-12 ", confirmed: true } });

  test("it keeps when the server read the consent, who was named, the pentest's reference and the hosts listed", () => {
    const checked = dashboardApproval({ ...consent, authorizedBy: "Ana Martin" }, "start", pentest, NOW);
    expect(checked).toEqual({
      ok: true,
      approval: { via: "dashboard", action: "start", at: "2026-12-20T12:00:00.000Z", authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["staging.example.com"] },
    });
    const resumed = dashboardApproval({ ...consent, authorizedBy: "Ana Martin" }, "resume", pentest, NOW + 90_000);
    expect(resumed).toMatchObject({ ok: true, approval: { action: "resume", at: "2026-12-20T12:01:30.000Z" } });
  });

  test("the name is the one in the answer, not the one on the pentest, and it is trimmed", () => {
    const checked = dashboardApproval(consent, "start", savedPentest({ authorization: { authorizedBy: "Someone Else", reference: "", confirmed: true } }), NOW);
    expect(checked).toMatchObject({ ok: true, approval: { authorizedBy: "Ana Martin", reference: "" } });
  });

  test("it is a copy: changing the answer's hosts afterwards cannot change what was recorded", () => {
    const answer = { ...consent, targets: ["staging.example.com"] };
    const checked = dashboardApproval(answer, "start", pentest, NOW);
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.approval.targets).not.toBe(answer.targets);
  });

  test("a dialog that listed other hosts than the pentest has now is refused, and nothing is recorded", () => {
    const refused = { ok: false as const, message: CONSENT_STALE };
    for (const targets of [["other.example.com"], ["staging.example.com", "other.example.com"], ["STAGING.example.com"], ["staging.example.com", "staging.example.com"]]) {
      expect(dashboardApproval({ ...consent, targets }, "start", pentest, NOW)).toEqual(refused);
    }
    // The scope changed in another tab after the dialog opened.
    const widened = savedPentest({ scope: ["staging.example.com", "*.staging.example.com"] });
    expect(dashboardApproval(consent, "start", widened, NOW)).toEqual(refused);
    expect(dashboardApproval({ ...consent, targets: ["*.staging.example.com", "staging.example.com"] }, "start", widened, NOW)).toMatchObject({ ok: true });
  });

  test("a pentest with no scope of its own is reached at its target's host, and the dialog lists that", () => {
    const bare = savedPentest({ scope: [], targetUrl: "https://shop.example.com/app" });
    expect(dashboardApproval({ ...consent, targets: ["shop.example.com"] }, "start", bare, NOW)).toMatchObject({ ok: true });
    expect(dashboardApproval(consent, "start", bare, NOW)).toEqual({ ok: false, message: CONSENT_STALE });
  });

  test("a run's setup lists each consent with its date, who was named and where it was given", () => {
    const when = (iso: string) => `at ${iso}`;
    const dashboard = { via: "dashboard" as const, action: "start" as const, at: "2026-12-20T12:00:00.000Z", authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["a.example.com", "b.example.com"] };
    expect(approvalRow(dashboard, when)).toEqual(["Confirmed in the dashboard", "Start confirmed at 2026-12-20T12:00:00.000Z for a.example.com, b.example.com, authorized by Ana Martin, SOW-12."]);
    expect(approvalRow({ ...dashboard, action: "resume", reference: "" }, when)[1]).toBe("Resume confirmed at 2026-12-20T12:00:00.000Z for a.example.com, b.example.com, authorized by Ana Martin.");
    expect(approvalLabel({ via: "assistant" })).toBe("Approved from the Assistant");
    expect(approvalLabel({ via: "dashboard" })).toBe("Confirmed in the dashboard");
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

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-run-consent-"));
  directories.push(home);
  const launched: LaunchOptions[] = [];
  // A fake engine that works until it is stopped: no model and no container.
  const launcher: HarnessLauncher = options => {
    launched.push(options);
    let release = () => {};
    const done = new Promise<number>(resolve => { release = () => resolve(130); });
    return { done, stop: () => release() };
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
  const input = (over: Record<string, unknown> = {}) => ({
    name: "Shop", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true }, ...over,
  });
  /** A pentest the person created from the new pentest assistant. */
  async function pentest() {
    const created = await send("/api/pentests", "POST", input());
    expect(created.status).toBe(201);
    return ((await created.json()) as { pentest: { id: string } }).pentest;
  }
  return { home, url, launched, workspace, send, input, pentest };
}
type App = Awaited<ReturnType<typeof fixture>>;

const consentFor = (over: Record<string, unknown> = {}) => ({ agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"], ...over });
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
const runsOf = (app: App, id: string) => app.workspace.pentests.runs(id);

describe("a run starts only with the dialog's answer, and keeps it", () => {
  test("a request without the answer, or with a bad one, starts nothing and leaves no run behind", async () => {
    const app = await fixture();
    const { id } = await app.pentest();

    const bare = await app.send(`/api/pentests/${id}/runs`, "POST", {});
    expect(bare.status).toBe(400);
    expect(await errorOf(bare)).toContain("consent dialog");
    const refused: [unknown, number][] = [
      [{ consent: {} }, 400],
      [{ consent: consentFor({ agreed: false }) }, 400],
      [{ consent: consentFor({ authorizedBy: "" }) }, 400],
      [{ consent: consentFor({ authorizedBy: "   " }) }, 400],
      [{ consent: { agreed: true, targets: ["staging.example.com"] } }, 400],
      [{ consent: consentFor({ targets: [] }) }, 400],
      [{ consent: consentFor({ at: "2020-01-01T00:00:00.000Z" }) }, 400],
      [{ consent: consentFor(), extra: true }, 400],
      // Well formed, but the dialog listed other hosts than this pentest reaches now.
      [{ consent: consentFor({ targets: ["other.example.com"] }) }, 409],
      [{ consent: consentFor({ targets: ["staging.example.com", "other.example.com"] }) }, 409],
    ];
    for (const [value, status] of refused) expect({ value, status: (await app.send(`/api/pentests/${id}/runs`, "POST", value)).status }).toEqual({ value, status });
    expect(await errorOf(await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ targets: ["other.example.com"] }) }))).toBe(CONSENT_STALE);
    expect(await errorOf(await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ authorizedBy: " " }) }))).toContain(AUTHORIZER_REQUIRED);

    expect(app.launched).toHaveLength(0);
    expect(await runsOf(app, id)).toEqual([]);
  });

  test("with the answer the run starts and keeps a dated record of the consent, on disk and on the page", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    const before = Date.now();
    const started = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor() });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { id: string; approvals?: unknown[] } };
    await until(() => app.launched.length === 1);

    const expected = { via: "dashboard" as const, action: "start" as const, at: expect.any(String) as string, authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["staging.example.com"] };
    expect(run.approvals).toEqual([expected]);
    const [stored] = await runsOf(app, id);
    expect(stored!.approvals).toEqual([expected]);
    // The time is the server's own clock, in UTC, between the click and now.
    const at = stored!.approvals![0]!.at;
    expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(at)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(at)).toBeLessThanOrEqual(Date.now());
    // It is on the run's file as soon as the run exists, and the page that polls the run gets it.
    const file = JSON.parse(await readFile(join(app.home, "pentests", id, "runs", `${run.id}.json`), "utf8")) as { approvals: unknown[] };
    expect(file.approvals).toEqual([expected]);
    const served = await (await fetch(`${app.url}/api/pentests/${id}/runs/${run.id}`)).json() as { run: { approvals: unknown[] } };
    expect(served.run.approvals).toEqual([expected]);
  });

  test("the engine is told the name the person gave, and nothing of the record itself", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ authorizedBy: "  Sam Rivera " }) })).status).toBe(202);
    await until(() => app.launched.length === 1);
    expect(app.launched[0]!.engagement).toMatchObject({ engagement_id: id, scope: ["staging.example.com"], authorization: { authorized_by: "Sam Rivera", reference: "SOW-12", confirmed: true }, rules: { destructive: false } });
    expect(JSON.stringify(app.launched[0]!.engagement)).not.toContain("approvals");
    const [run] = await runsOf(app, id);
    expect(run!.approvals).toMatchObject([{ via: "dashboard", action: "start", authorizedBy: "Sam Rivera" }]);
    // The pentest keeps the name it was saved with: the dialog's name is the run's, until someone edits the pentest.
    expect((await app.workspace.pentests.get(id)).pentest.authorization.authorizedBy).toBe("Ana Martin");
  });

  test("a pentest saved with a wider scope is started with the dialog listing that scope", async () => {
    const app = await fixture();
    const created = await app.send("/api/pentests", "POST", app.input({ scope: ["Staging.Example.com", "*.staging.example.com"] }));
    const { id } = ((await created.json()) as { pentest: { id: string } }).pentest;
    // The scope is kept in lower case; the dialog lists it as saved.
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ targets: ["Staging.Example.com", "*.staging.example.com"] }) })).status).toBe(409);
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ targets: ["staging.example.com"] }) })).status).toBe(409);
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ targets: ["*.staging.example.com", "staging.example.com"] }) })).status).toBe(202);
    await until(() => app.launched.length === 1);
    expect((await runsOf(app, id))[0]!.approvals).toMatchObject([{ targets: ["*.staging.example.com", "staging.example.com"] }]);
  });

  test("a second start while a run is going is refused and adds nothing to the record", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor() })).status).toBe(202);
    await until(() => app.launched.length === 1);
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor() })).status).toBe(409);
    expect(app.launched).toHaveLength(1);
    const runs = await runsOf(app, id);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.approvals).toHaveLength(1);
  });

  test("a pentest that does not exist is not found, whatever the answer says", async () => {
    const app = await fixture();
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await app.send(`/api/pentests/${missing}/runs`, "POST", { consent: consentFor() })).status).toBe(404);
    expect(app.launched).toHaveLength(0);
  });
});

describe("a run resumes only with the dialog's answer, and keeps every consent in the order it was given", () => {
  async function stopped(app: App) {
    const { id } = await app.pentest();
    const started = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor() });
    const { run } = await started.json() as { run: { id: string } };
    await until(() => app.launched.length === 1);
    await app.workspace.pentests.cancelRun(id, run.id);
    return { id, runId: run.id };
  }

  test("a resume without the answer, or with a bad one, starts nothing and adds nothing", async () => {
    const app = await fixture();
    const { id, runId } = await stopped(app);
    const path = `/api/pentests/${id}/runs/${runId}/resume`;
    const refused: [unknown, number][] = [
      [{}, 400],
      [{ consent: {} }, 400],
      [{ consent: consentFor({ agreed: false }) }, 400],
      [{ consent: consentFor({ authorizedBy: "" }) }, 400],
      [{ consent: consentFor({ targets: ["other.example.com"] }) }, 409],
    ];
    for (const [value, status] of refused) expect({ value, status: (await app.send(path, "POST", value)).status }).toEqual({ value, status });
    expect(app.launched).toHaveLength(1);
    const run = await app.workspace.pentests.getRun(id, runId);
    expect(run.state).toBe("cancelled");
    expect(run.approvals).toHaveLength(1);
    expect(run.resumes ?? 0).toBe(0);
  });

  test("with the answer the run continues, and its record holds the start, then the resume, each dated", async () => {
    const app = await fixture();
    const { id, runId } = await stopped(app);
    const resumed = await app.send(`/api/pentests/${id}/runs/${runId}/resume`, "POST", { consent: consentFor({ authorizedBy: "Sam Rivera" }) });
    expect(resumed.status).toBe(202);
    await until(() => app.launched.length === 2);

    const run = await app.workspace.pentests.getRun(id, runId);
    expect(run.resumes).toBe(1);
    expect(run.approvals).toEqual([
      { via: "dashboard", action: "start", at: expect.any(String), authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["staging.example.com"] },
      { via: "dashboard", action: "resume", at: expect.any(String), authorizedBy: "Sam Rivera", reference: "SOW-12", targets: ["staging.example.com"] },
    ]);
    expect(Date.parse(run.approvals![1]!.at)).toBeGreaterThanOrEqual(Date.parse(run.approvals![0]!.at));
    // The part that continues is told who confirmed it, like the part that started.
    expect(app.launched[1]!.engagement).toMatchObject({ authorization: { authorized_by: "Sam Rivera", confirmed: true } });
    const file = JSON.parse(await readFile(join(app.home, "pentests", id, "runs", `${runId}.json`), "utf8")) as { approvals: { action: string }[] };
    expect(file.approvals.map(approval => approval.action)).toEqual(["start", "resume"]);

    // Stopped and resumed once more: the record only grows.
    await app.workspace.pentests.cancelRun(id, runId);
    expect((await app.send(`/api/pentests/${id}/runs/${runId}/resume`, "POST", { consent: consentFor() })).status).toBe(202);
    await until(() => app.launched.length === 3);
    expect((await app.workspace.pentests.getRun(id, runId)).approvals!.map(approval => approval.action)).toEqual(["start", "resume", "resume"]);
  });

  test("a pentest whose scope changed since the run cannot be resumed on the old list of hosts", async () => {
    const app = await fixture();
    const { id, runId } = await stopped(app);
    const widened = await app.send(`/api/pentests/${id}`, "PATCH", { scope: ["staging.example.com", "api.example.com"], authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true } });
    expect(widened.status).toBe(200);
    // The dialog listed the old scope: the record would name hosts the person did not see.
    expect((await app.send(`/api/pentests/${id}/runs/${runId}/resume`, "POST", { consent: consentFor() })).status).toBe(409);
    expect(app.launched).toHaveLength(1);
    expect((await app.workspace.pentests.getRun(id, runId)).approvals).toHaveLength(1);
  });
});

describe("a pentest saved from the dashboard names who authorized it", () => {
  test("a new pentest without a name is refused, whatever is in the rest of the request, and nothing is saved", async () => {
    const app = await fixture();
    const named = (authorization: unknown) => app.input({ authorization });
    const unnamed = [
      named({ confirmed: true }),
      named({ authorizedBy: "", reference: "", confirmed: true }),
      named({ authorizedBy: "   ", reference: "SOW-12", confirmed: true }),
    ];
    for (const value of unnamed) {
      const response = await app.send("/api/pentests", "POST", value);
      expect({ value, status: response.status }).toEqual({ value, status: 400 });
      expect(await errorOf(response)).toBe(`authorization.authorizedBy: ${AUTHORIZER_REQUIRED}`);
    }
    // A name that is not text is refused too, by the engagement's own schema.
    for (const value of [named({ authorizedBy: null, confirmed: true }), named({ authorizedBy: 7, confirmed: true })]) {
      expect({ value, status: (await app.send("/api/pentests", "POST", value)).status }).toEqual({ value, status: 400 });
    }
    expect(await app.workspace.pentests.list()).toEqual([]);
  });

  test("the confirmation is still asked for first, and a named, confirmed pentest is saved with the name trimmed", async () => {
    const app = await fixture();
    const unconfirmed = await app.send("/api/pentests", "POST", app.input({ authorization: { authorizedBy: "Ana Martin", reference: "", confirmed: false } }));
    expect(unconfirmed.status).toBe(400);
    expect(await errorOf(unconfirmed)).toContain("authorization.confirmed");
    const created = await app.send("/api/pentests", "POST", app.input({ authorization: { authorizedBy: "  Ana Martin ", reference: " SOW-12 ", confirmed: true } }));
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ pentest: { authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true } } });
  });

  test("an edit that names nobody is refused and leaves the pentest as it was, while an edit that leaves the authorization alone goes through", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    for (const authorization of [{ confirmed: true }, { authorizedBy: "", confirmed: true }, { authorizedBy: "  ", reference: "x", confirmed: true }]) {
      const response = await app.send(`/api/pentests/${id}`, "PATCH", { name: "Renamed", authorization });
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toContain(AUTHORIZER_REQUIRED);
    }
    expect((await app.workspace.pentests.get(id)).pentest).toMatchObject({ name: "Shop", authorization: { authorizedBy: "Ana Martin", reference: "SOW-12" } });
    expect((await app.send(`/api/pentests/${id}`, "PATCH", { name: "Renamed" })).status).toBe(200);
    const corrected = await app.send(`/api/pentests/${id}`, "PATCH", { authorization: { authorizedBy: " Sam Rivera ", reference: "SOW-12", confirmed: true } });
    expect(corrected.status).toBe(200);
    expect(await corrected.json()).toMatchObject({ pentest: { name: "Renamed", authorization: { authorizedBy: "Sam Rivera", reference: "SOW-12", confirmed: true } } });
  });

  test("moving the target or the scope still needs the authorization again, with a name", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    const moved = await app.send(`/api/pentests/${id}`, "PATCH", { targetUrl: "https://prod.example.com", scope: ["prod.example.com"] });
    expect(moved.status).toBe(400);
    expect(await errorOf(moved)).toContain("confirming authorization");
    const unnamed = await app.send(`/api/pentests/${id}`, "PATCH", { targetUrl: "https://prod.example.com", scope: ["prod.example.com"], authorization: { authorizedBy: "", confirmed: true } });
    expect(unnamed.status).toBe(400);
    expect((await app.workspace.pentests.get(id)).pentest.targetUrl).toBe("https://staging.example.com");
  });
});

describe("the new pentest assistant launches through the same answer", () => {
  test("what it saves and what its dialog lists are accepted together, and the first run keeps who the person named", async () => {
    const app = await fixture();
    const setup = {
      ...EMPTY_SETUP, name: "Staging shop",
      targets: [{ address: "https://Staging.Example.com", subdomains: true }, { address: "http://localhost:18766", subdomains: false }],
    };
    // The person names the authorizer in the review step, and corrects it in the dialog: the dialog's name is the one kept.
    const authorization = { authorizedBy: "Ana Martin", reference: " SOW-12 ", confirmed: true };
    const answer = { authorizedBy: "Sam Rivera", targets: launchTargets(setup) };
    const created = await app.send("/api/pentests", "POST", engagementFrom(setup, { ...authorization, authorizedBy: answer.authorizedBy }));
    expect(created.status).toBe(201);
    const { pentest } = await created.json() as { pentest: { id: string; scope: string[]; authorization: { authorizedBy: string } } };
    expect(pentest.authorization.authorizedBy).toBe("Sam Rivera");
    expect(pentest.scope).toEqual(answer.targets);

    const started = await app.send(`/api/pentests/${pentest.id}/runs`, "POST", JSON.parse(runRequestBody(answer)));
    expect(started.status).toBe(202);
    await until(() => app.launched.length === 1);
    const [run] = await runsOf(app, pentest.id);
    expect(run!.approvals).toEqual([{ via: "dashboard", action: "start", at: expect.any(String), authorizedBy: "Sam Rivera", reference: "SOW-12", targets: ["staging.example.com", "*.staging.example.com", "localhost:18766"] }]);
    expect(app.launched[0]!.engagement).toMatchObject({ authorization: { authorized_by: "Sam Rivera", reference: "SOW-12", confirmed: true } });
  });
});
