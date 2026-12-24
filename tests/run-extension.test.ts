import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { resumeRequestSchema, type PentestRunApproval } from "../src/shared/pentest-consent";
import { ExtensionRefused, latestMeter } from "../src/shared/run-budget";

/**
 * Raising the limit that paused a run (src/shared/run-budget.ts, LocalPentests.resumeRun): it is a resume, so it needs the consent dialog's
 * answer; it raises that one limit for the continuation and no other; the engine is handed the raised budget, which is where it reads its
 * limits; the pentest's own budget is not changed; and what was raised stays on the run's record with the consent that allowed it. A stand-in
 * engine writes the report: no model, no container, no Python.
 */

type Report = Record<string, unknown>;

const record = (tokens: object, turns: object) => ({
  tokens: { cap: null, used: 0, default: false, ...tokens }, turns: { cap: null, used: 0, default: false, ...turns },
});

/** A finding the run reported but could not finish checking before its time ran out: what makes a run paused at its time limit. */
const unfinished = () => ({
  id: "F001", title: "Order ids are guessable", vulnerability_class: "idor", endpoint: "GET /api/orders/1", steps: ["Request it"], request_evidence: "GET", response_evidence: "200",
  impact: "Reads data", confidence: "high", validation: "pending", validation_reason: "not independently validated", severity: "high", cwe: "CWE-639",
  validator_evidence: "", remediation: "Check ownership",
});

/** A report of a part the engine ended at a limit, with what a test changes. */
const paused = (reason: string, patch: Report = {}): Report => ({
  state: "complete", findings: [], unproven: [], rejected: [], stop_reason: reason, estimated_cost_usd: 1, testing: { passes: 1, commands: 4, model_turns: 9 }, ...patch,
});

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

/** The model a run uses: with prices, or without any (so its spend cannot be measured and the engine holds it to default caps). */
const model = (priced: boolean) => async () => ({
  ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key",
  ...(priced ? { prices: { input: 1, cachedInput: 0.1, output: 4 } } : {}),
});

async function world(reports: Report[], options: { priced?: boolean; hold?: (options: LaunchOptions) => void } = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-run-extension-"));
  directories.push(home);
  const root = join(home, "engine");
  await mkdir(root, { recursive: true });
  const launches: LaunchOptions[] = [];
  // Each part ends at once with the next report in the list, or (with `hold`) works until it is stopped.
  const launcher: HarnessLauncher = launch => {
    launches.push(launch);
    const report = reports[Math.min(launches.length - 1, reports.length - 1)]!;
    if (options.hold) {
      options.hold(launch);
      let release = () => {};
      const done = new Promise<number>(resolve => { release = () => resolve(130); });
      return { done, stop: () => release() };
    }
    const done = (async () => {
      await mkdir(launch.output, { recursive: true });
      await writeFile(join(launch.output, "report.json"), JSON.stringify(report));
      launch.onEvent({ at: "2026-12-20T00:00:00Z", event: "done", state: "complete" });
      return 0;
    })();
    return { done, stop() {} };
  };
  const workspace = new LocalWorkspace({
    home,
    pentests: { root, skipChecks: true, launcher, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })), model: model(options.priced ?? true) },
  });
  workspaces.push(workspace);
  const pentests = workspace.pentests;
  const created = await pentests.create({
    name: "Staging app", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true as const },
    budget: { minutes: 60, usd: 5 },
  });
  const settle = async (runId: string) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const run = await pentests.getRun(created.id, runId);
      if (run.state !== "running") return run;
      await Bun.sleep(25);
    }
    throw new Error("The stand-in engine did not finish.");
  };
  const consent = (action: "start" | "resume" = "resume"): PentestRunApproval => ({
    via: "dashboard", action, at: "2026-12-20T12:30:00.000Z", authorizedBy: "Jordan Lee", reference: "SOW-12", targets: ["staging.example.com"],
  });
  return { home, pentests, id: created.id, launches, settle, consent, workspace, first: async () => settle((await pentests.startRun(created.id, consent("start"))).id) };
}

describe("a continuation can be given more of the limit that paused it", () => {
  test("the engine gets the raised limit and the others as they were, and the pentest keeps its own budget", async () => {
    const w = await world([paused("spend cap reached")]);
    const run = await w.first();
    expect(run.paused).toBe("spend");
    expect(w.launches[0]!.engagement.budget).toEqual({ minutes: 60, usd: 5 });

    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 8 });
    const again = await w.settle(run.id);
    expect(w.launches[1]!.engagement.budget).toEqual({ minutes: 60, usd: 8 });
    // Only the budget differs: the scope, the authorization and the rules the engine is given are the same as before.
    expect({ ...w.launches[1]!.engagement, budget: undefined, continuation: undefined }).toEqual({ ...w.launches[0]!.engagement, budget: undefined, continuation: undefined });
    expect(again.resumes).toBe(1);
    expect((await w.pentests.get(w.id)).pentest.budget).toEqual({ minutes: 60, usd: 5 });
  });

  test("the run records what its latest part works under and what was raised, on its page and on its file", async () => {
    const w = await world([paused("spend cap reached")]);
    const run = await w.first();
    // A part that started without raising anything works under the pentest's budget, from its own clock.
    expect(run.allowance).toMatchObject({ minutes: 60, usd: 5 });
    expect(run.allowance?.extended).toBeUndefined();
    expect(Number.isFinite(Date.parse(run.allowance?.partStartedAt ?? ""))).toBe(true);

    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 8 });
    const again = await w.settle(run.id);
    expect(again.allowance).toMatchObject({ minutes: 60, usd: 8, extended: { limit: "spend", from: 5, to: 8 } });
    expect(Date.parse(again.allowance!.partStartedAt!)).toBeGreaterThanOrEqual(Date.parse(run.allowance!.partStartedAt!));
    // The consent that allowed it carries it, beside who confirmed and when; the first consent has none.
    expect(again.approvals).toEqual([
      { ...w.consent("start") }, { ...w.consent(), extended: { limit: "spend", from: 5, to: 8 } },
    ]);
    const file = JSON.parse(await readFile(join(w.home, "pentests", w.id, "runs", `${run.id}.json`), "utf8")) as { allowance: unknown; approvals: unknown[] };
    expect(file.allowance).toEqual(again.allowance as object);
    expect(file.approvals[1]).toEqual({ ...w.consent(), extended: { limit: "spend", from: 5, to: 8 } });
  });

  test("it is the continuation's alone: the next resume is back to the pentest's own limits", async () => {
    const w = await world([paused("spend cap reached")]);
    const run = await w.first();
    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 8 });
    await w.settle(run.id);
    await w.pentests.resumeRun(w.id, run.id, w.consent());
    const third = await w.settle(run.id);
    expect(w.launches[2]!.engagement.budget).toEqual({ minutes: 60, usd: 5 });
    expect(third.allowance?.usd).toBe(5);
    expect(third.allowance?.extended).toBeUndefined();
    expect(third.resumes).toBe(2);
    // And a plain resume with no consent at all, from inside the process, behaves as it always did.
    await w.pentests.resumeRun(w.id, run.id);
    await w.settle(run.id);
    expect(w.launches[3]!.engagement.budget).toEqual({ minutes: 60, usd: 5 });
  });

  test("a part that was raised is raised again from where it stood, while the other limits stay the pentest's own", async () => {
    const w = await world([paused("spend cap reached")]);
    const run = await w.first();
    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 8 });
    expect((await w.settle(run.id)).paused).toBe("spend");
    // The part stopped at $8, so $8 and $5 are not raises; $12 is, and the other limits are the pentest's.
    for (const to of [5, 8]) await expect(w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to })).rejects.toThrow(/not above the current 8/);
    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 12 });
    const third = await w.settle(run.id);
    expect(w.launches[2]!.engagement.budget).toEqual({ minutes: 60, usd: 12 });
    expect(third.allowance?.extended).toEqual({ limit: "spend", from: 8, to: 12 });
    expect(third.approvals!.map(entry => entry.extended)).toEqual([undefined, { limit: "spend", from: 5, to: 8 }, { limit: "spend", from: 8, to: 12 }]);
    expect((await w.pentests.get(w.id)).pentest.budget).toEqual({ minutes: 60, usd: 5 });
  });

  // One test for each, so that a slow machine does not hold the three runs of one test to a single time limit.
  const cases: [string, Report, Record<string, number>, { limit: "time" | "spend" | "token" | "turn"; to: number }, Record<string, number>][] = [
    ["time budget reached", { unproven: [unfinished()] }, { minutes: 60, usd: 5 }, { limit: "time", to: 90 }, { minutes: 90, usd: 5 }],
    ["token cap reached", {}, { minutes: 60, usd: 5, tokens: 50_000_000 }, { limit: "token", to: 75_000_000 }, { minutes: 60, usd: 5, tokens: 75_000_000 }],
    ["turn cap reached", {}, { minutes: 60, usd: 5, turns: 400 }, { limit: "turn", to: 600 }, { minutes: 60, usd: 5, turns: 600 }],
  ];
  for (const [reason, patch, budget, request, expected] of cases) {
    test(`the ${request.limit} limit can be raised, from what the pentest or the run itself says it is`, async () => {
      const w = await world([paused(reason, patch)]);
      await w.pentests.update(w.id, { budget: budget as { minutes: number; usd: number } });
      const run = await w.first();
      expect(run.paused).toBe(request.limit);
      await w.pentests.resumeRun(w.id, run.id, w.consent(), request);
      await w.settle(run.id);
      expect(w.launches[1]!.engagement.budget).toEqual(expected as { minutes: number; usd: number });
    });
  }

  test("a cap the engine chose for a model with no price is raised from where the run's report says it stood", async () => {
    const limits = record({ cap: 2_000_000_000, used: 2_000_000_000, default: true }, { cap: 20_000, used: 10, default: true });
    const w = await world([paused("token cap reached", { limits })], { priced: false });
    const run = await w.first();
    expect(run.paused).toBe("token");
    // Nothing above the default is a raise, and the default itself is not.
    for (const to of [1_000_000_000, 2_000_000_000]) {
      await expect(w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "token", to })).rejects.toThrow(ExtensionRefused);
    }
    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "token", to: 3_000_000_000 });
    await w.settle(run.id);
    expect(w.launches[1]!.engagement.budget).toEqual({ minutes: 60, usd: 5, tokens: 3_000_000_000 });
    expect((await w.settle(run.id)).allowance?.extended).toEqual({ limit: "token", from: 2_000_000_000, to: 3_000_000_000 });
  });
});

describe("what a raise cannot do", () => {
  test("without the dialog's answer there is nothing to raise it on, and nothing starts", async () => {
    const w = await world([paused("spend cap reached")]);
    const run = await w.first();
    const error = await w.pentests.resumeRun(w.id, run.id, undefined, { limit: "spend", to: 8 }).catch(failure => failure);
    expect(error).toBeInstanceOf(ExtensionRefused);
    expect((error as Error).message).toContain("consent dialog");
    expect(w.launches).toHaveLength(1);
    // The run is as it was: still paused, still resumable.
    expect((await w.pentests.getRun(w.id, run.id)).paused).toBe("spend");
  });

  test("it is refused for any limit but the one that paused the run, below or at the current one, and above the ceiling", async () => {
    const w = await world([paused("spend cap reached")]);
    const run = await w.first();
    const refusals: { limit: "time" | "spend" | "token" | "turn"; to: number }[] = [
      { limit: "time", to: 90 }, { limit: "token", to: 100_000_000 }, { limit: "turn", to: 600 },
      { limit: "spend", to: 5 }, { limit: "spend", to: 3 }, { limit: "spend", to: 0 }, { limit: "spend", to: -8 },
      { limit: "spend", to: 1000.01 }, { limit: "spend", to: 5000 }, { limit: "spend", to: 8.123 }, { limit: "spend", to: Number.NaN },
    ];
    for (const request of refusals) {
      await expect(w.pentests.resumeRun(w.id, run.id, w.consent(), request)).rejects.toThrow(ExtensionRefused);
    }
    expect(w.launches).toHaveLength(1);
    expect((await w.pentests.getRun(w.id, run.id)).approvals).toEqual([w.consent("start")]);
    // The largest the form allows is allowed.
    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 1000 });
    await w.settle(run.id);
    expect(w.launches[1]!.engagement.budget.usd).toBe(1000);
  });

  test("a run that was stopped by hand, or never paused, cannot be extended and can still be resumed as it is", async () => {
    const w = await world([paused("all intents done", { stop_cause: "completed" })]);
    // Finished with nothing left: not paused, so not resumable at all.
    const done = await w.first();
    expect(done.paused).toBeUndefined();
    await expect(w.pentests.resumeRun(w.id, done.id, w.consent(), { limit: "spend", to: 8 })).rejects.toThrow();
    expect(w.launches).toHaveLength(1);
  });

  test("a refused raise leaves the run resumable, so the person can resume it as it is", async () => {
    const w = await world([paused("time budget reached", { unproven: [unfinished()] })]);
    const run = await w.first();
    expect(run.paused).toBe("time");
    await expect(w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 8 })).rejects.toThrow(/paused at its time limit/);
    await w.pentests.resumeRun(w.id, run.id, w.consent());
    await w.settle(run.id);
    expect(w.launches).toHaveLength(2);
    expect(w.launches[1]!.engagement.budget).toEqual({ minutes: 60, usd: 5 });
  });

  test("a raise does not reach the safeguards: the scope, the authorization and the rules the engine is given are the pentest's", async () => {
    const w = await world([paused("spend cap reached")]);
    const run = await w.first();
    await w.pentests.resumeRun(w.id, run.id, w.consent(), { limit: "spend", to: 8 });
    await w.settle(run.id);
    const given = w.launches[1]!.engagement;
    expect(given.authorization).toEqual({ authorized_by: "Jordan Lee", reference: "SOW-12", confirmed: true });
    expect(given.scope).toEqual(["staging.example.com"]);
    expect(given.engagement_id).toBe(w.id);
    expect(given.rules.destructive).toBe(false);
    expect(given.whole_run).toBe(true);
  });
});

describe("the page's numbers while a run works", () => {
  test("the cost so far follows the engine's meter, and the meter is in the events the page reads", async () => {
    let emit: LaunchOptions["onEvent"] = () => {};
    const w = await world([paused("spend cap reached")], { hold: launch => { emit = launch.onEvent; } });
    const started = await w.pentests.startRun(w.id, w.consent("start"));
    for (let attempt = 0; attempt < 200 && w.launches.length === 0; attempt++) await Bun.sleep(10);
    const meter = (used: unknown) => ({
      at: "2026-12-20T10:05:00Z", event: "meter", stage: "testing", elapsed_seconds: 30, minutes: 60, spend: { used, cap: 5, cut: 3.5 },
      tokens: { used: 100, input: 80, cached: 10, output: 20, cap: null, cut: null, default: false }, turns: { used: 2, cap: null, cut: null, default: false },
      requests: 2, unreported: 0,
    });
    emit(meter(1.25));
    let run = await w.pentests.getRun(w.id, started.id);
    expect(run.estimatedCostUsd).toBe(1.25);
    expect(latestMeter(run.events)?.spend.used).toBe(1.25);
    emit(meter(2.5));
    expect((await w.pentests.getRun(w.id, started.id)).estimatedCostUsd).toBe(2.5);
    // A number that is not one, an unknown spend or a negative one never replaces what the run knows.
    for (const used of [null, "3", -1, Number.NaN]) emit(meter(used));
    run = await w.pentests.getRun(w.id, started.id);
    expect(run.estimatedCostUsd).toBe(2.5);
    // The part's own clock started with its engine.
    expect(Date.now() - Date.parse(run.allowance!.partStartedAt!)).toBeLessThan(30_000);
    await w.pentests.cancelRun(w.id, started.id);
  });

  test("a resumed part shows its own numbers: the part before it is not read as this one", async () => {
    let emit: LaunchOptions["onEvent"] = () => {};
    const w = await world([paused("spend cap reached")], { hold: launch => { emit = launch.onEvent; } });
    const meter = (requests: number) => ({
      at: "2026-12-20T10:05:00Z", event: "meter", stage: "testing", elapsed_seconds: 30, minutes: 60, spend: { used: requests / 10, cap: 5, cut: 3.5 },
      tokens: { used: 100, input: 80, cached: 10, output: 20, cap: null, cut: null, default: false }, turns: { used: requests, cap: null, cut: null, default: false },
      requests, unreported: 0,
    });
    const started = await w.pentests.startRun(w.id, w.consent("start"));
    for (let attempt = 0; attempt < 200 && w.launches.length < 1; attempt++) await Bun.sleep(10);
    emit(meter(40));
    expect(latestMeter((await w.pentests.getRun(w.id, started.id)).events)?.requests).toBe(40);
    await w.pentests.cancelRun(w.id, started.id);
    // What the real engine leaves in the run's folder when its part ends: its events, meter included (the stand-in writes nothing).
    const folder = join(w.home, "pentests", w.id, "runs", started.id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "events.jsonl"), `${JSON.stringify(meter(40))}\n`);

    // The run is resumed: the new part's engine has not reported yet, and the page must not show the old part's last numbers as its own.
    await w.pentests.resumeRun(w.id, started.id, w.consent());
    for (let attempt = 0; attempt < 200 && w.launches.length < 2; attempt++) await Bun.sleep(10);
    const waiting = await w.pentests.getRun(w.id, started.id);
    expect(waiting.events.some(event => event.event === "meter")).toBe(true);
    expect(latestMeter(waiting.events)).toBeUndefined();
    emit(meter(3));
    expect(latestMeter((await w.pentests.getRun(w.id, started.id)).events)?.requests).toBe(3);
    await w.pentests.cancelRun(w.id, started.id);
  });

  test("a model with no price keeps its cost unknown whatever the meter says", async () => {
    let emit: LaunchOptions["onEvent"] = () => {};
    const w = await world([paused("spend cap reached")], { priced: false, hold: launch => { emit = launch.onEvent; } });
    const started = await w.pentests.startRun(w.id, w.consent("start"));
    for (let attempt = 0; attempt < 200 && w.launches.length === 0; attempt++) await Bun.sleep(10);
    emit({ at: "2026-12-20T10:05:00Z", event: "meter", stage: "testing", elapsed_seconds: 30, minutes: 60, spend: { used: null, cap: 5, cut: 3.5 } });
    emit({ at: "2026-12-20T10:05:01Z", event: "meter", spend: { used: 4 } });
    const run = await w.pentests.getRun(w.id, started.id);
    expect(run.costUnknown).toBe(true);
    expect(run.estimatedCostUsd).toBeUndefined();
    await w.pentests.cancelRun(w.id, started.id);
  });
});

describe("the dashboard's API", () => {
  async function api(reports: Report[]) {
    const w = await world(reports);
    const server = startDashboard({ workspace: w.workspace, port: 0 });
    servers.push(server);
    const url = `http://127.0.0.1:${server.port}`;
    const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
    const send = (path: string, value?: unknown) => fetch(`${url}${path}`, { method: "POST", headers, body: value === undefined ? undefined : JSON.stringify(value) });
    const dialog = { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] };
    const run = await w.first();
    return { ...w, send, dialog, run, resume: `/api/pentests/${w.id}/runs/${run.id}/resume` };
  }
  const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

  test("the dialog's answer with a raise resumes the run with the raised limit, and keeps both on the record", async () => {
    const a = await api([paused("spend cap reached")]);
    const answer = await a.send(a.resume, { consent: a.dialog, extend: { limit: "spend", to: 8 } });
    expect(answer.status).toBe(202);
    await a.settle(a.run.id);
    expect(a.launches[1]!.engagement.budget).toEqual({ minutes: 60, usd: 8 });
    expect(a.launches[1]!.engagement.authorization.authorized_by).toBe("Ana Martin");
    const [, second] = (await a.pentests.getRun(a.id, a.run.id)).approvals!;
    expect(second).toMatchObject({ via: "dashboard", action: "resume", authorizedBy: "Ana Martin", extended: { limit: "spend", from: 5, to: 8 } });
    const served = await (await fetch(`${a.workspace.pentests && `http://127.0.0.1:${servers[0]!.port}`}/api/pentests/${a.id}/runs/${a.run.id}`)).json() as { run: { allowance: { usd: number } } };
    expect(served.run.allowance.usd).toBe(8);
  });

  test("a raise without the dialog's answer, or with a dialog that was not ticked, starts nothing", async () => {
    const a = await api([paused("spend cap reached")]);
    const bare = await a.send(a.resume, { extend: { limit: "spend", to: 8 } });
    expect(bare.status).toBe(400);
    expect(await errorOf(bare)).toContain("consent dialog");
    expect((await a.send(a.resume, { consent: { ...a.dialog, agreed: false }, extend: { limit: "spend", to: 8 } })).status).toBe(400);
    expect((await a.send(a.resume, { consent: { ...a.dialog, authorizedBy: " " }, extend: { limit: "spend", to: 8 } })).status).toBe(400);
    expect(a.launches).toHaveLength(1);
    expect((await a.pentests.getRun(a.id, a.run.id)).paused).toBe("spend");
  });

  test("a dialog that listed other hosts than the pentest reaches now is refused with its raise, as without one", async () => {
    const a = await api([paused("spend cap reached")]);
    const stale = await a.send(a.resume, { consent: { ...a.dialog, targets: ["other.example.com"] }, extend: { limit: "spend", to: 8 } });
    expect(stale.status).toBe(409);
    expect(a.launches).toHaveLength(1);
  });

  test("a raise that cannot be granted is a bad request that says why, and the run stays as it was", async () => {
    const a = await api([paused("spend cap reached")]);
    const refused: [unknown, string][] = [
      [{ limit: "time", to: 90 }, "paused at its spend limit"],
      [{ limit: "spend", to: 5 }, "not above the current 5"],
      [{ limit: "spend", to: 2000 }, "The most this pentest's limits and Settings allow is 1,000 dollars."],
      [{ limit: "spend", to: 7.777 }, "dollars and cents"],
    ];
    for (const [extend, words] of refused) {
      const response = await a.send(a.resume, { consent: a.dialog, extend });
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toContain(words);
    }
    // Shapes the dialog never sends: an unknown limit, a number in words, a field of its own.
    for (const extend of [{ limit: "money", to: 8 }, { limit: "spend", to: "8" }, { limit: "spend" }, { limit: "spend", to: 8, authorizedBy: "x" }, {}, null]) {
      expect((await a.send(a.resume, { consent: a.dialog, extend })).status).toBe(400);
    }
    expect(await a.send(a.resume, { consent: a.dialog, extend: { limit: "spend", to: 8 }, other: 1 }).then(response => response.status)).toBe(400);
    expect(a.launches).toHaveLength(1);
    expect((await a.pentests.getRun(a.id, a.run.id)).approvals).toEqual([a.consent("start")]);
  });

  test("a plain resume with the dialog's answer works as it did, with the pentest's own limits", async () => {
    const a = await api([paused("spend cap reached")]);
    expect((await a.send(a.resume, { consent: a.dialog })).status).toBe(202);
    await a.settle(a.run.id);
    expect(a.launches[1]!.engagement.budget).toEqual({ minutes: 60, usd: 5 });
    const [, second] = (await a.pentests.getRun(a.id, a.run.id)).approvals!;
    expect("extended" in second!).toBe(false);
  });

  test("the request's schema takes the dialog's answer and at most one raise", () => {
    const consent = { agreed: true, authorizedBy: "Ana", targets: ["a.example.com"] };
    expect(resumeRequestSchema.safeParse({ consent }).success).toBe(true);
    expect(resumeRequestSchema.safeParse({ consent, extend: { limit: "token", to: 75_000_000 } }).success).toBe(true);
    expect(resumeRequestSchema.safeParse({ extend: { limit: "token", to: 75_000_000 } }).success).toBe(false);
    expect(resumeRequestSchema.safeParse({ consent, extend: [{ limit: "token", to: 1 }] }).success).toBe(false);
  });
});
