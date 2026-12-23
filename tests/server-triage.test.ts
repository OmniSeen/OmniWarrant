import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store } from "../src/harnesses/code-scanning/store";
import type { Finding } from "../src/harnesses/code-scanning/types";
import { Docker, type CommandRunner } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import type { FindingRecord } from "../src/shared/contracts";
import type { PentestFindingRecord } from "../src/shared/pentest";

/**
 * The triage routes of the dashboard on a real data folder: one finding at a time (PATCH /api/findings/<key> and
 * /api/pentests/findings/<key>) and many at once (PATCH /api/findings), for code scans and pentests alike.
 */

const servers: Bun.Server<void>[] = [];
const dirs: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});
const mutationHeaders = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };

const codeFinding = (id: string): Finding => ({
  id, title: `Code finding ${id}`, severity: "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, summary: "Missing ownership scope", evidence: "return db.find(id);",
  dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant", validation: "validated", validationReason: "Read the source",
});
const pentestFinding = (id: string) => ({
  id, title: `Pentest finding ${id}`, vulnerability_class: "idor", endpoint: `GET /api/invoices/${id}`, steps: ["Request"], request_evidence: "", response_evidence: "",
  impact: "", confidence: "high", validation: "validated", validation_reason: "", severity: "medium", cwe: "CWE-639", validator_evidence: "", remediation: "",
});
const noDocker: CommandRunner = async () => ({ code: 0, stdout: "", stderr: "" });
const finishing: HarnessLauncher = options => ({
  stop() {},
  done: (async () => {
    await mkdir(options.output, { recursive: true });
    await writeFile(join(options.output, "report.json"), JSON.stringify({ state: "complete", findings: [pentestFinding("P001"), pentestFinding("P002")], unproven: [], rejected: [], stop_reason: "done", estimated_cost_usd: 0.1 }));
    options.onEvent({ at: new Date().toISOString(), event: "done", state: "complete" });
    return 0;
  })(),
});

/** A data folder with a project of three code findings and a pentest with a finished run of two findings, behind a running dashboard. */
async function dashboard() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-server-triage-"))); dirs.push(dir);
  const home = join(dir, "home"), project = join(dir, "project"), engine = join(dir, "engine");
  await mkdir(project); await mkdir(engine);
  const report = newReport(project, "test-model");
  Object.assign(report, { id: "scan-1", state: "complete", phase: "Source assignments complete", findings: [codeFinding("f1"), codeFinding("f2"), codeFinding("f3")] });
  const store = new Store(project, home);
  await store.save(report);
  const workspace = new LocalWorkspace({
    home,
    pentests: {
      root: engine, skipChecks: true, launcher: finishing, docker: new Docker(noDocker),
      model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "fixture-key-1", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    },
  });
  workspaces.push(workspace);
  const created = await workspace.pentests.create({ name: "Staging app", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true } });
  const started = await workspace.pentests.startRun(created.id);
  let run = await workspace.pentests.getRun(created.id, started.id);
  for (let attempt = 0; attempt < 400 && run.state === "running"; attempt++) { await Bun.sleep(10); run = await workspace.pentests.getRun(created.id, started.id); }
  expect(run.state).toBe("complete");
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const send = (path: string, body: unknown, init: RequestInit = {}) => fetch(`${url}${path}`, { method: "PATCH", headers: mutationHeaders, body: JSON.stringify(body), ...init });
  return { url, send, store, workspace, code: (id: string) => `scan-1:${id}`, pentest: (id: string) => `${created.id}:${started.id}:${id}` };
}
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

describe("one finding", () => {
  test("a code finding takes a new status, a reason and a disclosure state through the dashboard's route", async () => {
    const { send, code } = await dashboard();
    const response = await send(`/api/findings/${encodeURIComponent(code("f1"))}`, { status: "risk_accepted", reason: "Internal tool", disclosure: "submitted", note: "Ticket 12" });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { finding: FindingRecord }).finding).toMatchObject({ status: "risk_accepted", reason: "Internal tool", disclosure: "submitted", note: "Ticket 12" });
  });

  test("a risk accepted without a reason is refused with a 400 and says why, for a code finding and a pentest finding alike", async () => {
    const { send, code, pentest } = await dashboard();
    const forCode = await send(`/api/findings/${encodeURIComponent(code("f1"))}`, { status: "risk_accepted" });
    expect(forCode.status).toBe(400);
    expect(await errorOf(forCode)).toContain("Accepting a risk requires a reason");
    const forPentest = await send(`/api/pentests/findings/${encodeURIComponent(pentest("P001"))}`, { status: "risk_accepted", reason: "" });
    expect(forPentest.status).toBe(400);
    expect(await errorOf(forPentest)).toContain("Accepting a risk requires a reason");
  });

  test("a pentest finding takes the same change, and a status that does not exist is refused", async () => {
    const { send, pentest } = await dashboard();
    const response = await send(`/api/pentests/findings/${encodeURIComponent(pentest("P001"))}`, { status: "false_positive", reason: "Seeded test data", disclosure: "rejected" });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { finding: PentestFindingRecord }).finding).toMatchObject({ status: "false_positive", reason: "Seeded test data", disclosure: "rejected" });
    expect((await send(`/api/pentests/findings/${encodeURIComponent(pentest("P001"))}`, { status: "ignored" })).status).toBe(400);
    expect((await send(`/api/findings/${encodeURIComponent("scan-1:f1")}`, { status: "closed" })).status).toBe(400);
  });

  test("a severity goes through for a code finding and a pentest finding, and the finding comes back with the model's rating beside it", async () => {
    const { send, code, pentest } = await dashboard();
    const forCode = await send(`/api/findings/${encodeURIComponent(code("f1"))}`, { severity: "low" });
    expect(forCode.status).toBe(200);
    expect(((await forCode.json()) as { finding: FindingRecord }).finding).toMatchObject({ severity: "low", originalSeverity: "high" });
    const forPentest = await send(`/api/pentests/findings/${encodeURIComponent(pentest("P001"))}`, { severity: "critical" });
    expect(forPentest.status).toBe(200);
    expect(((await forPentest.json()) as { finding: PentestFindingRecord }).finding).toMatchObject({ severity: "critical", originalSeverity: "medium" });
    expect((await send(`/api/findings/${encodeURIComponent(code("f1"))}`, { severity: "original" })).status).toBe(400);
  });

  test("the older statuses still go through", async () => {
    const { send, code, pentest } = await dashboard();
    expect((await send(`/api/findings/${encodeURIComponent(code("f2"))}`, { status: "resolved", note: "Reviewed" })).status).toBe(200);
    expect((await send(`/api/pentests/findings/${encodeURIComponent(pentest("P002"))}`, { status: "dismissed" })).status).toBe(200);
  });
});

describe("many findings at once", () => {
  test("one request changes code findings and pentest findings together and answers with all of them", async () => {
    const { send, code, pentest, url } = await dashboard();
    const keys = [code("f1"), pentest("P002"), code("f3")];
    const response = await send("/api/findings", { keys, status: "fixed", disclosure: "accepted" });
    expect(response.status).toBe(200);
    const { findings } = (await response.json()) as { findings: (FindingRecord | PentestFindingRecord)[] };
    expect(findings.map(item => item.key)).toEqual(keys);
    for (const item of findings) expect(item).toMatchObject({ status: "fixed", disclosure: "accepted" });
    const listed = await fetch(`${url}/api/findings`).then(result => result.json()) as { findings: FindingRecord[] };
    expect(listed.findings.filter(item => item.status === "fixed").map(item => item.id).sort()).toEqual(["f1", "f3"]);
    const pentests = await fetch(`${url}/api/pentests/findings`).then(result => result.json()) as { findings: PentestFindingRecord[] };
    expect(pentests.findings.find(item => item.id === "P002")).toMatchObject({ status: "fixed", disclosure: "accepted" });
    expect(pentests.findings.find(item => item.id === "P001")).toMatchObject({ status: "open" });
  });

  test("a risk accepted for many findings needs the reason in the request, and then every one of them has it", async () => {
    const { send, code, pentest, store } = await dashboard();
    const keys = [code("f1"), pentest("P001")];
    const refused = await send("/api/findings", { keys, status: "risk_accepted" });
    expect(refused.status).toBe(400);
    expect(await errorOf(refused)).toBe("reason: Accepting a risk requires a reason: say why it is accepted.");
    expect(await store.triage()).toEqual({});
    const accepted = await send("/api/findings", { keys, status: "risk_accepted", reason: "Accepted by the CTO until March" });
    expect(accepted.status).toBe(200);
    expect(((await accepted.json()) as { findings: { reason: string }[] }).findings.map(item => item.reason)).toEqual(["Accepted by the CTO until March", "Accepted by the CTO until March"]);
  });

  test("a finding that is not there stops the whole change: nothing is written, not even for the ones that are", async () => {
    const { send, code, pentest, store, workspace } = await dashboard();
    const response = await send("/api/findings", { keys: [code("f1"), code("nope"), pentest("P001")], status: "duplicate" });
    expect(response.status).toBe(404);
    expect(await store.triage()).toEqual({});
    expect((await workspace.pentests.findings()).every(item => item.status === "open")).toBe(true);
    const none = await send("/api/findings", { keys: [code("f1"), `${pentest("P001").split(":")[0]}:11111111-1111-4111-8111-111111111111:P001`], status: "duplicate" });
    expect(none.status).toBe(404);
    expect(await store.triage()).toEqual({});
  });

  test("refuses what is not a request for a change: no findings, no change, a note, another field, a key that is not one", async () => {
    const { send, code } = await dashboard();
    for (const body of [
      { keys: [], status: "fixed" }, { keys: [code("f1")] }, { keys: [code("f1")], status: "fixed", note: "same for all" },
      { keys: [code("f1")], status: "fixed", severity: "low" }, { keys: [code("f1")], status: "ignored" }, { status: "fixed" },
      { keys: ["scan-1"], status: "fixed" }, { keys: ["../etc:passwd"], status: "fixed" }, { keys: ["a:b:c"], status: "fixed" },
      { keys: Array.from({ length: 401 }, (_, index) => `scan-1:f${index}`), status: "fixed" },
    ]) expect((await send("/api/findings", body)).status).toBe(400);
  });

  test("is a local request like every other change: without the dashboard's header, and with another method, it is refused", async () => {
    const { url, code } = await dashboard();
    const body = JSON.stringify({ keys: [code("f1")], status: "fixed" });
    expect((await fetch(`${url}/api/findings`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body })).status).toBe(403);
    expect((await fetch(`${url}/api/findings`, { method: "DELETE", headers: mutationHeaders, body })).status).toBe(405);
    expect((await fetch(`${url}/api/findings`, { method: "POST", headers: mutationHeaders, body })).status).toBe(405);
  });

  test("the change is on disk for the next process that reads the folder", async () => {
    const { send, code, store } = await dashboard();
    await send("/api/findings", { keys: [code("f1"), code("f2")], status: "false_positive", reason: "Generated code" });
    const stored = JSON.parse(await readFile(join(store.dir, "triage.json"), "utf8")) as Record<string, { status: string; reason?: string }>;
    expect(stored.f1).toMatchObject({ status: "false_positive", reason: "Generated code" });
    expect(stored.f2).toMatchObject({ status: "false_positive", reason: "Generated code" });
  });
});
