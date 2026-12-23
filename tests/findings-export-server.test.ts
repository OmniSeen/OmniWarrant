import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readZip } from "../src/core/record-zip";
import { LocalWorkspace } from "../src/core/workspace";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store } from "../src/harnesses/code-scanning/store";
import type { Finding } from "../src/harnesses/code-scanning/types";
import { Docker, type CommandRunner } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { NOT_RUN_NOTE } from "../src/core/findings-report";
import type { ExportManifest } from "../src/core/findings-export";
import { CSV_COLUMNS } from "../src/core/findings-export";
import { linkFor, writeExchange } from "./harnesses/pentest/exchange-fixture";
import { BEARER, JWT, LINK_PASSWORD, QUERY_TOKEN, parseCsv, writtenPoc } from "./export-fixture";

/**
 * The Export window's route and a code scan's report, on a real data folder behind a running dashboard: a project with a scan of three code
 * findings, and a pentest with a finished run of two, one of them linking requests the run kept. A fake engine writes the files the real one
 * writes, so nothing starts a container. What is pinned: what can be asked for, what comes back, and that nothing that is a credential does.
 */

/** What a test starts and must stop: a dashboard of its own after each test, and the shared one after the last. */
interface Running { servers: Bun.Server<void>[]; dirs: string[]; workspaces: LocalWorkspace[] }
const own: Running = { servers: [], dirs: [], workspaces: [] };
const shared: Running = { servers: [], dirs: [], workspaces: [] };
async function stop(running: Running) {
  for (const server of running.servers.splice(0)) server.stop(true);
  await Promise.all(running.workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(running.dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
}
afterEach(() => stop(own));
afterAll(() => stop(shared));
const mutationHeaders = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };

const PASSWORD = "hunter2-secret";
const SESSION = "deadbeefdeadbeef";
const A = "x-00000000a1", B = "x-00000000b2";
const SECRETS = [PASSWORD, LINK_PASSWORD, QUERY_TOKEN, BEARER, SESSION, "eyJzdWIi", "c2lnbmF0dXJl"];
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

const codeFinding = (id: string, over: Partial<Finding> = {}): Finding => ({
  id, title: `Code finding ${id}`, severity: "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, summary: "Missing ownership scope",
  evidence: `const url = "https://admin:${LINK_PASSWORD}@db.internal/x?access_token=${QUERY_TOKEN}";`, dataFlow: "id to database", impact: "Cross-tenant access",
  remediation: "Scope to tenant", validation: "validated", validationReason: "Read the source", poc: writtenPoc, ...over,
});
const pentestFinding = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: `Pentest finding ${id}`, vulnerability_class: "idor", endpoint: `GET http://shop.test/api/invoices/${id}`, steps: [`Sign in with ${PASSWORD}`, "Request the invoice"],
  request_evidence: `GET /api/invoices/1 HTTP/1.1\nCookie: session=${SESSION}\nAuthorization: Bearer ${BEARER}`, response_evidence: `{"token": "${JWT}"}`, impact: "Reads another user's invoice",
  confidence: "high", validation: "validated", validation_reason: "Replayed", severity: "critical", cwe: "CWE-639", validator_evidence: "", remediation: "Check ownership",
  poc: { status: "proven", script: `curl -b 'session=${SESSION}' "$T/api/invoices/1"`, output: "user b", control_output: "403", seconds: 1 }, ...over,
});

const noDocker: CommandRunner = async () => ({ code: 0, stdout: "", stderr: "" });
const engine: HarnessLauncher = options => ({
  stop() {},
  done: (async () => {
    await mkdir(options.output, { recursive: true });
    await writeExchange(options.output, { id: A });
    await writeExchange(options.output, { id: B, run: "control", status: 403, path: "/api/invoices/9", at: "2027-01-15T08:00:09+00:00" });
    const links = [linkFor(A, "proof"), linkFor(B, "control", { run: "control", status: 403 }), linkFor("x-ffffffffff", "baseline")];
    const report = { state: "complete", findings: [pentestFinding("P001", { linked_traffic: links }), pentestFinding("P002", { severity: "medium" })], unproven: [], rejected: [], stop_reason: "done", estimated_cost_usd: 0.1 };
    await writeFile(join(options.output, "report.json"), JSON.stringify(report));
    options.onEvent({ at: new Date().toISOString(), event: "done", state: "complete" });
    return 0;
  })(),
});

/** A data folder with a project of three code findings and a pentest with a finished run of two, behind a running dashboard. */
async function dashboard(running: Running = own) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-export-server-"))); running.dirs.push(dir);
  const home = join(dir, "home"), project = join(dir, "project"), engineRoot = join(dir, "engine");
  await mkdir(project); await mkdir(engineRoot);
  const report = newReport(project, "test-model");
  Object.assign(report, {
    id: "scan-1", state: "complete", phase: "Source assignments complete", provider: "openai",
    findings: [codeFinding("f1"), codeFinding("f2", { severity: "low" }), codeFinding("f3", { validation: "rejected" })],
  });
  const store = new Store(project, home);
  await store.save(report);
  const workspace = new LocalWorkspace({
    home,
    pentests: {
      root: engineRoot, skipChecks: true, launcher: engine, docker: new Docker(noDocker),
      model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "fixture-key-1", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    },
  });
  running.workspaces.push(workspace);
  const created = await workspace.pentests.create({
    name: "Staging app", targetUrl: "http://shop.test", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true },
    credentials: [{ label: "user A", role: "user", username: "a@example.com", password: PASSWORD }],
  });
  const started = await workspace.pentests.startRun(created.id);
  let current = await workspace.pentests.getRun(created.id, started.id);
  for (let attempt = 0; attempt < 400 && current.state === "running"; attempt++) { await Bun.sleep(10); current = await workspace.pentests.getRun(created.id, started.id); }
  expect(current.state).toBe("complete");
  const server = startDashboard({ workspace, port: 0 });
  running.servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const exportOf = (body: unknown, init: RequestInit = {}) => fetch(`${url}/api/findings/export`, { method: "POST", headers: mutationHeaders, body: JSON.stringify(body), ...init });
  const runFolder = join(home, "pentests", created.id, "runs", started.id);
  return { url, exportOf, workspace, home, project, runFolder, pentestId: created.id, runId: started.id, code: (id: string) => `scan-1:${id}`, pentest: (id: string) => `${created.id}:${started.id}:${id}` };
}
/** The read-only tests share one data folder: setting one up runs a whole pentest, and takes seconds. */
let app: Awaited<ReturnType<typeof dashboard>>;
beforeAll(async () => { app = await dashboard(shared); }, 120_000);

const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
const bytes = async (response: Response) => new Uint8Array(await response.arrayBuffer());
const expectNoSecrets = (value: string, where: string) => { for (const secret of SECRETS) expect({ where, leaked: value.includes(secret) ? secret : undefined }).toEqual({ where, leaked: undefined }); };

describe("who may ask, and for what", () => {
  test("only the dashboard's own page may ask, with a JSON body, by POST", async () => {
    const { url, exportOf } = app;
    const body = JSON.stringify({ format: "csv", scope: "all" });
    expect((await fetch(`${url}/api/findings/export`)).status).toBe(405);
    expect((await fetch(`${url}/api/findings/export`, { method: "PUT", headers: mutationHeaders, body })).status).toBe(405);
    expect((await fetch(`${url}/api/findings/export`, { method: "POST", headers: { "Content-Type": "application/json" }, body })).status).toBe(403);
    expect((await fetch(`${url}/api/findings/export`, { method: "POST", headers: { "X-OmniWarrant-Client": "dashboard" }, body })).status).toBe(403);
    expect((await fetch(`${url}/api/findings/export`, { method: "POST", headers: { ...mutationHeaders, Origin: "https://untrusted.example" }, body })).status).toBe(403);
    expect((await fetch(`${url}/api/findings/export`, { method: "POST", headers: { ...mutationHeaders, "Sec-Fetch-Site": "cross-site" }, body })).status).toBe(403);
    expect((await fetch(`${url}/api/findings/export`, { method: "POST", headers: mutationHeaders, body: "{nope" })).status).toBe(400);
    expect((await exportOf({ format: "csv", scope: "all" })).status).toBe(200);
  });

  test("a request that is not one says which field to fix", async () => {
    const { exportOf, code } = app;
    const refused = async (body: unknown) => { const response = await exportOf(body); expect(response.status).toBe(400); return errorOf(response); };
    expect(await refused({})).toContain("format");
    expect(await refused({ format: "pdf", scope: "all" })).toContain("format");
    expect(await refused({ format: "zip", scope: "selected" })).toBe("keys: Choose at least one finding to export.");
    expect(await refused({ format: "zip", scope: "selected", keys: ["../../etc/passwd"] })).toBe("keys: Invalid finding key.");
    expect(await refused({ format: "csv", scope: "all", evidenceFiles: true })).toBe("evidenceFiles: Evidence files can only go in a ZIP.");
    expect(await refused({ format: "zip", scope: "selected", keys: [code("f1")], filter: { severity: "high" } })).toContain("scope");
    expect(await refused({ format: "zip", scope: "all", path: "/tmp/x" })).toBeTruthy();
  });

  test("nothing it needs is a path of this machine: it takes keys, filters and ids, and nothing else", async () => {
    const { exportOf } = app;
    expect((await exportOf({ format: "csv", scope: "all", within: { scanId: "../../x" } })).status).toBe(400);
    expect((await exportOf({ format: "csv", scope: "filtered", filter: { project: "/etc" } })).status).toBe(200);
  });
});

describe("what comes back", () => {
  test("a ZIP of everything the Findings page lists, as a download with the name, the type and the count", async () => {
    const { exportOf } = app;
    const response = await exportOf({ format: "zip", scope: "all" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="omniwarrant-findings-\d{8}-\d{6}\.zip"$/);
    expect(response.headers.get("x-omniwarrant-findings")).toBe("4");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-expose-headers")).toContain("Content-Disposition");
    const members = readZip(await bytes(response));
    const names = [...members.keys()];
    const folder = names[0]!.split("/")[0]!;
    expect(names.filter(name => name.includes("/findings/"))).toHaveLength(4);
    expect(names).toContain(`${folder}/report.md`);
    expect(names).toContain(`${folder}/manifest.json`);
    const manifest = JSON.parse(members.get(`${folder}/manifest.json`)!.toString("utf8")) as ExportManifest;
    expect(manifest.counts).toMatchObject({ findings: 4, code: 2, pentest: 2 });
    expect(manifest.notes).toContain(NOT_RUN_NOTE);
    // The finding the review rejected is not a finding of the report.
    expect(manifest.findings.map(finding => finding.title)).not.toContain("Code finding f3");
  });

  test("the credentials the owner supplied, and the ones that have a shape, are not in any file of any format", async () => {
    const { exportOf } = app;
    for (const format of ["markdown", "zip", "csv", "json"] as const) {
      const response = await exportOf({ format, scope: "all", notes: true, evidenceFiles: format === "zip" });
      expect(response.status).toBe(200);
      const raw = Buffer.from(await bytes(response));
      if (format === "zip") for (const [name, data] of readZip(raw)) expectNoSecrets(data.toString("utf8"), `${format}: ${name}`);
      else expectNoSecrets(raw.toString("utf8"), format);
    }
    const markdown = await (await exportOf({ format: "markdown", scope: "all" })).text();
    expect(markdown).toContain("Sign in with [redacted]");
    expect(markdown).toContain("https://[redacted]@db.internal/x?access_token=[redacted]");
    expect(markdown).toContain("Authorization: Bearer [redacted]");
  });

  test("exporting does not change what the run and the scan saved: the originals keep their credentials", async () => {
    const { exportOf, runFolder, project, home } = app;
    const before = await readFile(join(runFolder, "report.json"), "utf8");
    await exportOf({ format: "zip", scope: "all", evidenceFiles: true });
    await exportOf({ format: "json", scope: "all" });
    expect(await readFile(join(runFolder, "report.json"), "utf8")).toBe(before);
    expect(before).toContain(SESSION);
    expect(await new Store(project, home).history().then(history => JSON.stringify(history))).toContain(LINK_PASSWORD);
  });

  test("a selection is the keys named, a filter is the list's, and a scan or a run is its own findings", async () => {
    const { exportOf, code, pentest, runId, pentestId } = app;
    const titles = async (body: unknown) => {
      const response = await exportOf({ format: "json", ...(body as object) });
      expect(response.status).toBe(200);
      return ((await response.json()) as { findings: { title: string }[] }).findings.map(finding => finding.title);
    };
    expect(await titles({ scope: "selected", keys: [code("f2"), pentest("P002")] })).toEqual(["Pentest finding P002", "Code finding f2"]);
    expect(await titles({ scope: "filtered", filter: { severity: "critical" } })).toEqual(["Pentest finding P001"]);
    expect(await titles({ scope: "filtered", filter: { project: "code" } })).toEqual(["Code finding f1", "Code finding f2"]);
    expect(await titles({ scope: "filtered", filter: { project: `pentest:${pentestId}`, search: "p002" } })).toEqual(["Pentest finding P002"]);
    expect(await titles({ scope: "all", within: { scanId: "scan-1" } })).toEqual(["Code finding f1", "Code finding f2"]);
    expect(await titles({ scope: "all", within: { pentestId, runId } })).toEqual(["Pentest finding P001", "Pentest finding P002"]);
    expect(await titles({ scope: "filtered", filter: { rejected: true, validated: false, status: "all" }, within: { scanId: "scan-1" } })).toEqual(["Code finding f1", "Code finding f3", "Code finding f2"]);
  });

  test("a key that names nothing, and a scan or a run that is not there, are answered as not found", async () => {
    const { exportOf, code, pentestId } = app;
    const missing = await exportOf({ format: "csv", scope: "selected", keys: [code("f1"), code("gone")] });
    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toContain("The list has changed");
    expect((await exportOf({ format: "csv", scope: "all", within: { scanId: "no-such-scan" } })).status).toBe(404);
    expect((await exportOf({ format: "csv", scope: "all", within: { pentestId, runId: "00000000-0000-4000-8000-000000000000" } })).status).toBe(404);
  });

  test("the SARIF file is the converter's, as a download, for the confirmed findings the page lists", async () => {
    const { exportOf } = app;
    const response = await exportOf({ format: "sarif", scope: "all" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/sarif+json; charset=utf-8");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="omniwarrant-findings-\d{8}-\d{6}\.sarif"$/);
    expect(response.headers.get("x-omniwarrant-findings")).toBe("4");
    const text = await response.text();
    const log = JSON.parse(text) as { version: string; runs: { results: unknown[] }[] };
    expect(log.version).toBe("2.1.0");
    expect(log.runs.reduce((total, run) => total + run.results.length, 0)).toBe(4);
    expectNoSecrets(text, "the SARIF file");
    expect(text).not.toContain("db.internal");
  });

  test("the CSV is a spreadsheet's file: the byte order mark, the columns, one row for each finding", async () => {
    const { exportOf } = app;
    const response = await exportOf({ format: "csv", scope: "all" });
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const raw = Buffer.from(await response.arrayBuffer());
    // The byte order mark, as bytes (a reader of text drops it).
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const rows = parseCsv(raw.toString("utf8"));
    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows).toHaveLength(5);
  });
});

describe("the evidence files", () => {
  test("a ZIP with them holds the requests the run kept, masked, each with the SHA-256 of the file as it is in the archive", async () => {
    const { exportOf } = app;
    const response = await exportOf({ format: "zip", scope: "filtered", filter: { severity: "critical" }, evidenceFiles: true });
    expect(response.status).toBe(200);
    // The finding links a third request that the run never wrote: the window is told.
    expect(decodeURIComponent(response.headers.get("x-omniwarrant-export-notes") ?? "")).toBe("1 linked request could not be read from the run, so it has no evidence file.");
    const members = readZip(await bytes(response));
    const folder = [...members.keys()][0]!.split("/")[0]!;
    const manifest = JSON.parse(members.get(`${folder}/manifest.json`)!.toString("utf8")) as ExportManifest;
    const evidence = manifest.files.filter(file => file.kind === "evidence");
    expect(evidence.map(file => file.path.split("/").slice(2).join("/")).sort()).toEqual([`${A}/request.http`, `${A}/response.http`, `${B}/request.http`, `${B}/response.http`]);
    for (const file of evidence) {
      expect(sha256(members.get(`${folder}/${file.path}`)!)).toBe(file.sha256);
      expect(file.verified).toBe(true);
      expect(file.recordedSha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const request = members.get(`${folder}/${evidence.find(file => file.path.endsWith(`${A}/request.http`))!.path}`)!.toString("utf8");
    expect(request).toContain("GET /api/orders/1 HTTP/1.1");
    expect(request).toContain("Authorization: Bearer [redacted]");
  });

  test("a stored request that was changed after the run wrote it is exported, and marked as not what was recorded", async () => {
    const { exportOf, runFolder } = await dashboard();
    await writeFile(join(runFolder, "evidence", A, "request.http"), "GET /changed HTTP/1.1\r\n\r\n");
    const members = readZip(await bytes(await exportOf({ format: "zip", scope: "filtered", filter: { severity: "critical" }, evidenceFiles: true })));
    const folder = [...members.keys()][0]!.split("/")[0]!;
    const manifest = JSON.parse(members.get(`${folder}/manifest.json`)!.toString("utf8")) as ExportManifest;
    expect(manifest.files.filter(file => file.kind === "evidence" && file.path.includes(A)).every(file => file.verified === false)).toBe(true);
    expect(manifest.files.filter(file => file.kind === "evidence" && file.path.includes(B)).every(file => file.verified === true)).toBe(true);
    expect(manifest.notes.join(" ")).toContain("marked unverified");
  });
});

describe("a code scan's report", () => {
  test("is Markdown that says the scan read code and ran nothing, lists the confirmed findings and leaves the rest as counts", async () => {
    const { url, project } = app;
    const response = await fetch(`${url}/api/scans/scan-1/report`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="omniwarrant-scan-[a-z0-9-]+-\d{8}\.md"$/);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const markdown = await response.text();
    expect(markdown).toContain(NOT_RUN_NOTE);
    expect(markdown).toContain("### Proof of Concept (not run)");
    expect(markdown).toContain("## 1. Code finding f1");
    expect(markdown).toContain("## 2. Code finding f2");
    expect(markdown).toContain("1 candidate the review rejected is not listed.");
    expect(markdown).not.toContain("Code finding f3");
    expect(markdown).not.toContain(project);
    expectNoSecrets(markdown, "the scan report");
    expect(markdown).toContain("https://[redacted]@db.internal/x?access_token=[redacted]");
  });

  test("is asked for by GET, for a scan that is there", async () => {
    const { url } = app;
    expect((await fetch(`${url}/api/scans/scan-1/report`, { method: "POST", headers: mutationHeaders, body: "{}" })).status).toBe(405);
    expect((await fetch(`${url}/api/scans/no-such-scan/report`)).status).toBe(404);
    expect((await fetch(`${url}/api/scans/scan-1/report/extra`)).status).toBe(404);
  });
});

describe("an install without pentesting", () => {
  test("exports code findings, and says that pentesting is not there when a run is asked for", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-export-nopentest-"))); own.dirs.push(dir);
    const finding = { ...codeFinding("f1"), key: "scan-1:f1", scanId: "scan-1", project: "p", root: "/p", status: "open" as const, note: "", updatedAt: "" };
    const workspace = {
      getSettings: async () => ({}), listFindings: async () => [finding], listScanFindings: async () => [finding],
      getScan: async () => { throw new Error("Scan not found."); },
    } as unknown as Parameters<typeof startDashboard>[0]["workspace"];
    const server = startDashboard({ workspace, port: 0 });
    own.servers.push(server);
    const url = `http://127.0.0.1:${server.port}`;
    const ask = (body: unknown) => fetch(`${url}/api/findings/export`, { method: "POST", headers: mutationHeaders, body: JSON.stringify(body) });
    const ok = await ask({ format: "json", scope: "all" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { findings: unknown[] }).findings).toHaveLength(1);
    const run = await ask({ format: "json", scope: "all", within: { pentestId: "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b", runId: "9a8b7c6d-1111-4222-8333-444455556666" } });
    expect(run.status).toBe(404);
    expect(await errorOf(run)).toBe("Pentesting is not available in this install.");
  });
});
