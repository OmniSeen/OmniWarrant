import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSENT_STALE, CONSENT_STALE_EXCLUDED } from "../src/core/run-consent";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import { NO_PROOF, UNKNOWN_ISSUE } from "../src/harnesses/pentest/retests";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import type { PentestFindingRecord, PentestRun } from "../src/shared/pentest";
import { AUTHORIZER_REQUIRED, runConsentSchema } from "../src/shared/pentest-consent";
import { retestRequestSchema, type RetestHistoryResponse } from "../src/shared/retests";
import { retestRequestBody } from "../web/src/pages/pentests/run-consent";

/**
 * The Retest button's route (POST and GET /api/pentests/<id>/retests) on a real dashboard server with a stand-in engine: no container, no
 * model and no network. A retest sends real traffic to the targets, so the route takes the consent dialog's answer and nothing else, as
 * the routes that start and resume a run do (src/core/run-consent.ts): without it, or with a list of hosts the pentest no longer has,
 * nothing starts.
 */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const SCRIPT = "#!/bin/sh\ncurl -s https://staging.example.com/api/invoices/2\necho POC-CONFIRMED\n";
const reported = (id: string, changes: Record<string, unknown> = {}) => ({
  id, title: `Invoices are readable (${id})`, vulnerability_class: "idor", endpoint: "GET /api/invoices/2", steps: ["Request"], request_evidence: "", response_evidence: "",
  impact: "", confidence: "high", validation: "validated", validation_reason: "", severity: "high", cwe: "CWE-639", validator_evidence: "", remediation: "",
  host: "staging.example.com", fingerprint: `fp1-${"a".repeat(32)}`,
  poc: { status: "proven", reason: "the script showed the effect and its control run did not", script: SCRIPT, output: "POC-CONFIRMED", control_output: "403", seconds: 1 },
  ...changes,
});

async function until(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error("Timed out waiting.");
}

async function fixture(options: { findings?: unknown[] } = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-retest-server-"));
  directories.push(home);
  const launched: LaunchOptions[] = [];
  let held: (() => void) | undefined;
  let hold = false;
  /** A stand-in engine: a full run reports the findings the test chose, a retest the verdict the test chose, and neither sends anything. */
  const launcher: HarnessLauncher = launch => {
    launched.push(launch);
    let stopped = false;
    return {
      stop() { stopped = true; held?.(); },
      done: (async () => {
        await mkdir(launch.output, { recursive: true });
        if (launch.engagement.retest_only) {
          if (hold && !stopped) await new Promise<void>(resolve => { held = resolve; });
          if (stopped) return 130;
          await writeFile(join(launch.output, "report.json"), JSON.stringify({
            state: "complete", findings: [], rejected: [], unproven: [], retest_only: true, estimated_cost_usd: 0,
            retests: [{ issue_id: launch.engagement.known_issues![0]!.id, result: "not_reproduced", reason: "the script ran and the effect no longer occurs", output: "403 forbidden", control_output: "" }],
          }));
        } else {
          await writeFile(join(launch.output, "report.json"), JSON.stringify({
            state: "complete", rejected: [], unproven: [], stop_reason: "time budget reached", estimated_cost_usd: 0.1, findings: options.findings ?? [reported("F001")],
          }));
        }
        launch.onEvent({ at: new Date().toISOString(), event: "done", state: "complete" });
        return 0;
      })(),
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
  const created = await send("/api/pentests", "POST", {
    name: "Shop", targetUrl: "https://staging.example.com", deny: ["admin.staging.example.com"], scope: ["staging.example.com", "*.staging.example.com"],
    authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true },
  });
  expect(created.status).toBe(201);
  const { id } = ((await created.json()) as { pentest: { id: string } }).pentest;
  /** The pentest's first run, finished: its findings are filed under issues. */
  async function firstRun() {
    const started = await send(`/api/pentests/${id}/runs`, "POST", { consent: consent() });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: PentestRun };
    await until(async () => (await workspace.pentests.getRun(id, run.id)).state === "complete");
    const findings = ((await (await send(`/api/pentests/${id}/runs/${run.id}/findings`, "GET")).json()) as { findings: PentestFindingRecord[] }).findings;
    return { runId: run.id, findings };
  }
  const history = async (issue: string) => ((await (await send(`/api/pentests/${id}/retests?issue=${encodeURIComponent(issue)}`, "GET")).json()) as RetestHistoryResponse).history;
  return { home, id, url, launched, workspace, send, firstRun, history, hold: (on: boolean) => { hold = on; if (!on) held?.(); } };
}

/** What the dialog sends for this pentest: the scope's hosts as the dialog lists them, and the host the owner excluded. */
const consent = (over: Record<string, unknown> = {}) => ({
  agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com", "*.staging.example.com"], excluded: ["admin.staging.example.com"], ...over,
});
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

describe("a retest starts only with the dialog's answer", () => {
  test("a request without the answer, or with a bad one, starts nothing and leaves no run behind", async () => {
    const app = await fixture();
    const { findings } = await app.firstRun();
    const issue = findings[0]!.issueId!;
    const path = `/api/pentests/${app.id}/retests`;
    const bare = await app.send(path, "POST", { issue });
    expect(bare.status).toBe(400);
    expect(await errorOf(bare)).toContain("consent dialog");
    const refused: [unknown, number][] = [
      [{}, 400],
      [{ consent: consent() }, 400],
      [{ issue, consent: {} }, 400],
      [{ issue, consent: consent({ agreed: false }) }, 400],
      [{ issue, consent: consent({ authorizedBy: "" }) }, 400],
      [{ issue, consent: consent({ authorizedBy: "   " }) }, 400],
      [{ issue, consent: consent({ targets: [] }) }, 400],
      [{ issue: "", consent: consent() }, 400],
      [{ issue, consent: consent(), extra: true }, 400],
      // Well formed, but the dialog listed other hosts or other exclusions than this pentest has now.
      [{ issue, consent: consent({ targets: ["other.example.com"] }) }, 409],
      [{ issue, consent: consent({ targets: ["staging.example.com"] }) }, 409],
      [{ issue, consent: consent({ excluded: [] }) }, 409],
      [{ issue, consent: consent({ excluded: ["admin.staging.example.com", "api.staging.example.com"] }) }, 409],
    ];
    for (const [value, status] of refused) expect({ value, status: (await app.send(path, "POST", value)).status }).toEqual({ value, status });
    expect(await errorOf(await app.send(path, "POST", { issue, consent: consent({ targets: ["other.example.com"] }) }))).toBe(CONSENT_STALE);
    expect(await errorOf(await app.send(path, "POST", { issue, consent: consent({ excluded: [] }) }))).toBe(CONSENT_STALE_EXCLUDED);
    expect(await errorOf(await app.send(path, "POST", { issue, consent: consent({ authorizedBy: " " }) }))).toContain(AUTHORIZER_REQUIRED);
    // Only the first run was ever launched, and no retest run exists.
    expect(app.launched).toHaveLength(1);
    expect((await app.workspace.pentests.runs(app.id)).filter(run => run.retest)).toEqual([]);
    expect(await app.history(issue)).toEqual({ issue, attempts: [] });
  });

  test("what the dialog sends is exactly what the server accepts", () => {
    const answer = { authorizedBy: " Ana Martin ", targets: ["staging.example.com"], excluded: ["admin.staging.example.com"] };
    const body = JSON.parse(retestRequestBody("iss_1", answer)) as unknown;
    const parsed = retestRequestSchema.safeParse(body);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ issue: "iss_1", consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"], excluded: ["admin.staging.example.com"] } });
    // The consent inside it is the one a run is started with: the box is ticked in it, always.
    expect(runConsentSchema.safeParse((body as { consent: unknown }).consent).success).toBe(true);
    for (const authorizedBy of ["", "   "]) expect(retestRequestSchema.safeParse(JSON.parse(retestRequestBody("iss_1", { authorizedBy, targets: ["a.example.com"] }))).success).toBe(false);
    expect(retestRequestSchema.safeParse(JSON.parse(retestRequestBody("iss_1", { authorizedBy: "Ana", targets: [] }))).success).toBe(false);
  });

  test("with the answer the retest starts as a run of its own, keeps the consent on its record and is told that issue alone", async () => {
    const app = await fixture();
    const { findings } = await app.firstRun();
    const issue = findings[0]!.issueId!;
    expect(findings[0]!.retestable).toBe(true);
    const before = Date.now();
    const started = await app.send(`/api/pentests/${app.id}/retests`, "POST", { issue, consent: consent({ authorizedBy: "  Sam Rivera " }) });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: PentestRun };
    expect(run.retest).toEqual({ issue, title: findings[0]!.title });
    expect(run.approvals).toMatchObject([{ via: "dashboard", action: "start", authorizedBy: "Sam Rivera", reference: "SOW-12", targets: ["staging.example.com", "*.staging.example.com"], excluded: ["admin.staging.example.com"] }]);
    expect(Date.parse(run.approvals![0]!.at)).toBeGreaterThanOrEqual(before - 1000);
    await until(async () => (await app.workspace.pentests.getRun(app.id, run.id)).state === "complete");
    // The engine is told the retest, with the pentest's own scope, exclusions, authorization and rules: nothing of them is loosened.
    expect(app.launched).toHaveLength(2);
    const told = app.launched[1]!.engagement;
    expect(told).toMatchObject({
      retest_only: true, engagement_id: app.id, scope: ["staging.example.com", "*.staging.example.com"], deny: ["admin.staging.example.com"],
      authorization: { authorized_by: "Sam Rivera", reference: "SOW-12", confirmed: true }, rules: { destructive: false },
    });
    expect(told.known_issues).toMatchObject([{ id: issue, poc: SCRIPT }]);
    expect(told.model).toMatchObject({ name: "none", no_auth: true });
    // The verdict is kept under the issue, and the finding carries it.
    const { attempts } = await app.history(issue);
    expect(attempts).toMatchObject([{ run: run.id, verdict: "not_reproduced", output: "403 forbidden" }]);
    const listed = ((await (await app.send("/api/pentests/findings", "GET")).json()) as { findings: PentestFindingRecord[] }).findings;
    expect(listed.find(item => item.issueId === issue)).toMatchObject({ status: "open", retests: [{ verdict: "not_reproduced", run: run.id }] });
  });
});

describe("what a retest refuses", () => {
  test("an issue that is not on record, one with no script and a pentest that is not there, with the reason and nothing started", async () => {
    const app = await fixture({ findings: [reported("F001"), reported("F002", { title: "No script", endpoint: "GET /api/other", fingerprint: `fp1-${"b".repeat(32)}`, poc: { status: "unproven", reason: "none", script: "" } })] });
    const { findings } = await app.firstRun();
    const withScript = findings.find(item => item.id === "F001")!, without = findings.find(item => item.id === "F002")!;
    expect(withScript.retestable).toBe(true);
    expect(without.retestable).toBeUndefined();
    const path = `/api/pentests/${app.id}/retests`;
    const unknown = await app.send(path, "POST", { issue: "iss_nothing", consent: consent() });
    expect(unknown.status).toBe(409);
    expect(await errorOf(unknown)).toBe(UNKNOWN_ISSUE);
    const unscripted = await app.send(path, "POST", { issue: without.issueId, consent: consent() });
    expect(unscripted.status).toBe(409);
    expect(await errorOf(unscripted)).toBe(NO_PROOF);
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await app.send(`/api/pentests/${missing}/retests`, "POST", { issue: withScript.issueId, consent: consent() })).status).toBe(404);
    expect(app.launched).toHaveLength(1);
  });

  test("a second retest while one works is refused and adds nothing to the record; a retest is not resumed", async () => {
    const app = await fixture();
    const { findings } = await app.firstRun();
    const issue = findings[0]!.issueId!;
    const path = `/api/pentests/${app.id}/retests`;
    app.hold(true);
    const first = await app.send(path, "POST", { issue, consent: consent() });
    expect(first.status).toBe(202);
    const { run } = await first.json() as { run: PentestRun };
    expect((await app.send(path, "POST", { issue, consent: consent() })).status).toBe(409);
    // A full run is refused too while the retest works.
    expect((await app.send(`/api/pentests/${app.id}/runs`, "POST", { consent: consent() })).status).toBe(409);
    expect(app.launched).toHaveLength(2);
    expect((await app.workspace.pentests.getRun(app.id, run.id)).approvals).toHaveLength(1);
    // Stopped like any run, it leaves no attempt, and it cannot be resumed: a retest is started again, with its own consent.
    await app.workspace.pentests.cancelRun(app.id, run.id);
    expect((await app.workspace.pentests.getRun(app.id, run.id)).state).toBe("cancelled");
    expect((await app.history(issue)).attempts).toEqual([]);
    const resumed = await app.send(`/api/pentests/${app.id}/runs/${run.id}/resume`, "POST", { consent: consent() });
    expect(resumed.status).toBeGreaterThanOrEqual(400);
    expect(await errorOf(resumed)).toContain("cannot be resumed");
    expect(app.launched).toHaveLength(2);
  });

  test("a history needs the issue named, and the routes take only what they are for", async () => {
    const app = await fixture();
    const { findings } = await app.firstRun();
    const path = `/api/pentests/${app.id}/retests`;
    expect((await app.send(path, "GET")).status).toBe(400);
    expect((await app.send(`${path}?issue=${"x".repeat(101)}`, "GET")).status).toBe(400);
    expect((await app.send(`${path}?issue=${encodeURIComponent(findings[0]!.issueId!)}`, "GET")).status).toBe(200);
    for (const method of ["PUT", "PATCH", "DELETE"]) expect({ method, status: (await app.send(path, method)).status }).toEqual({ method, status: 405 });
    expect((await app.send("/api/pentests/00000000-0000-4000-8000-000000000000/retests?issue=iss_1", "GET")).status).toBe(404);
  });
});
