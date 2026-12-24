import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SarifLog } from "../src/core/sarif";
import { LocalWorkspace } from "../src/core/workspace";
import type { AgentClient } from "../src/harnesses/code-scanning/openai";
import { Docker } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { withReviews } from "./harnesses/code-scanning/review-fixture";

/**
 * The two downloads of a SARIF file (src/core/sarif.ts): GET /api/scans/<id>/sarif and GET /api/pentests/<id>/runs/<runId>/sarif. They
 * are reads: nothing in them changes a scan, a run, a record or a consent. A real server on loopback, a fake model and a fake engine.
 */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const KEY = "sk-live-NEVER-IN-THE-FILE-0123456789";
const SCRIPT = "POC-SCRIPT-THAT-MUST-STAY-OUT";
const sarif = async (response: Response) => JSON.parse(await response.text()) as SarifLog;

/* ── A code scan ────────────────────────────────────────────────────────── */

const candidate = {
  title: "Unscoped lookup", severity: "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, evidence: `return db.find(id); // ${KEY}`,
  summary: "Missing ownership scope", dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant",
};

async function scanApp(hold?: Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-export-server-")));
  directories.push(root);
  const project = join(root, "project");
  await mkdir(project);
  await writeFile(join(project, "app.ts"), `export function query(id) {\n  return db.find(id); // ${KEY}\n}\n`);
  const client: AgentClient = {
    async run(options) {
      await options.beforeRequest?.();
      options.signal.throwIfAborted();
      if (hold && options.name === "Recon") await Promise.race([hold, new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }))]);
      options.onTool("read_file", { path: "app.ts", start: 1 }); options.onUsage(10, 5); options.onFinish?.("completed");
      const value = options.name === "Recon" ? { overview: "Fixture", stack: ["TypeScript"], entryPoints: ["app.ts"], trustBoundaries: ["Tenant"], risks: [] }
        : ["Validation", "Advocacy", "Judgment"].includes(options.name) ? { verdict: "validated", severity: "high", reason: "Read fixture source" }
        : options.name === "Sweep search" ? { pattern: "Fixture", queries: ["no other place has this text"] }
        : options.name === "Proof of concept" ? { possible: true, reason: "", language: "bash", prerequisites: "A user", script: `curl -s "$TARGET/x" # ${SCRIPT}`, expected: "200" }
        : { findings: [candidate] };
      return options.schema.parse(withReviews(value, options.prompt));
    },
  };
  const workspace = new LocalWorkspace({ home: join(root, "home"), clientFactory: () => client });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  return { workspace, project, url: `http://127.0.0.1:${server.port}` };
}

test("a finished scan downloads as a SARIF file of its confirmed findings, with a name that says what it is, and no source or proof of concept in it", async () => {
  const app = await scanApp();
  const started = await app.workspace.startScan({ path: app.project });
  expect((await app.workspace.waitForScan(started.id)).state).toBe("complete");
  const response = await fetch(`${app.url}/api/scans/${started.id}/sarif`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/sarif+json; charset=utf-8");
  expect(response.headers.get("content-disposition")).toBe(`attachment; filename="omniwarrant-scan-${started.id}.sarif"`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const body = await response.text();
  const log = JSON.parse(body) as SarifLog;
  expect(log.version).toBe("2.1.0");
  expect(log.runs).toHaveLength(1);
  expect(log.runs[0]!.results).toHaveLength(1);
  expect(log.runs[0]!.results[0]).toMatchObject({ ruleId: "CWE-862", locations: [{ physicalLocation: { artifactLocation: { uri: "app.ts" } } }], properties: { validation: "validated", proofBasis: "static" } });
  // The scan wrote a proof of concept: the file says so, as a status, and holds none of it.
  expect(log.runs[0]!.results[0]!.properties.proofOfConcept).toMatchObject({ status: "written", executed: false });
  for (const forbidden of [KEY, SCRIPT, "return db.find", app.project]) expect(body.includes(forbidden), forbidden).toBe(false);
  // The same file the command line writes: one converter.
  const { codeFindingsSarif, sarifText } = await import("../src/core/sarif");
  expect(body).toBe(sarifText(codeFindingsSarif(await app.workspace.listScanFindings(started.id))));
});

test("the download is a read: it takes no other method, no scan that is not there, and no scan still working", async () => {
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  const app = await scanApp(hold);
  const started = await app.workspace.startScan({ path: app.project });
  const working = await fetch(`${app.url}/api/scans/${started.id}/sarif`);
  expect(working.status).toBe(409);
  expect(((await working.json()) as { error: string }).error).toContain("still running");
  release();
  expect((await app.workspace.waitForScan(started.id)).state).toBe("complete");
  expect((await fetch(`${app.url}/api/scans/${started.id}/sarif`)).status).toBe(200);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const refused = await fetch(`${app.url}/api/scans/${started.id}/sarif`, { method, headers: { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" }, body: "{}" });
    expect(refused.status, method).toBe(405);
  }
  expect((await fetch(`${app.url}/api/scans/no-such-scan/sarif`)).status).toBe(404);
  expect((await fetch(`${app.url}/api/scans/a%20b/sarif`)).status).toBe(400);
  expect((await fetch(`${app.url}/api/scans/${started.id}/sarif/extra`)).status).toBe(404);
});

/* ── A pentest run ──────────────────────────────────────────────────────── */

const PASSWORD = "hunter2-secret";
const HEADER_VALUE = "tenant-key-12345";
const BEARER = "abcdefghijklmnopqrstuvwxyz012345";
const SESSION = "deadbeefdeadbeef";
const LINK_PASSWORD = "pw-in-the-link";
const QUERY_TOKEN = "tok-in-the-query";
const PATH_SESSION = "SESSION-IN-THE-PATH-123";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWJ5dGVzLWhlcmU";
const SECRETS = [PASSWORD, HEADER_VALUE, BEARER, SESSION, LINK_PASSWORD, QUERY_TOKEN, PATH_SESSION, "eyJzdWIi", "c2lnbmF0dXJl"];
const POC_SCRIPT = `#!/bin/sh\ncurl -s -b 'session=${SESSION}' -H "X-Tenant: ${HEADER_VALUE}" "$T/api/invoices/2" # PENTEST-POC-SCRIPT`;

const finding = {
  id: "F001", title: "Any user can read another user's invoices", vulnerability_class: "idor",
  endpoint: `GET https://tester:${LINK_PASSWORD}@staging.example.com/api/invoices/2;jsessionid=${PATH_SESSION}?access_token=${QUERY_TOKEN}`,
  steps: [`Sign in as user A with ${PASSWORD}`], request_evidence: `GET /api/invoices/2 HTTP/1.1\nAuthorization: Bearer ${BEARER}\nCookie: session=${SESSION}`,
  response_evidence: `HTTP/1.1 200 OK\n\n{"token": "${JWT}"}`, impact: "Reads another customer's invoice", confidence: "high", validation: "validated",
  validation_reason: `Replayed with Cookie: session=${SESSION}`, severity: "high", cwe: "CWE-639", validator_evidence: `curl -H 'Authorization: Bearer ${BEARER}'`,
  remediation: "Check ownership", poc: { status: "proven", seconds: 1.5, script: POC_SCRIPT, output: `user b ${JWT}`, control_output: "403", attack_result: "effect", control_result: "no-effect" },
};
const report = {
  state: "complete", stop_reason: "all intents done", findings: [finding],
  unproven: [{ ...finding, id: "F002", title: "Unproven one", validation: "pending", poc: { status: "unproven", reason: "no effect" } }],
  rejected: [{ ...finding, id: "F003", title: "Rejected one", validation: "rejected" }],
};

async function pentestApp(options: { hold?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-export-pentest-"));
  directories.push(home);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const launcher: HarnessLauncher = launch => ({
    done: (async () => {
      await mkdir(launch.output, { recursive: true });
      await writeFile(join(launch.output, "report.md"), `# Report\n\nSigned in with ${PASSWORD}.\n`);
      await writeFile(join(launch.output, "report.json"), JSON.stringify(report));
      await writeFile(join(launch.output, "events.jsonl"), `${JSON.stringify({ event: "phase", text: "testing" })}\n`);
      launch.onEvent({ at: "2026-12-23T10:01:00.000Z", event: "done", state: "complete", findings: 1 });
      if (options.hold) await held;
      return options.hold ? 130 : 0;
    })(),
    stop: () => release(),
  });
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
  const send = (path: string, method = "GET", value?: unknown) => fetch(`${url}${path}`, { method, headers, body: value === undefined ? undefined : JSON.stringify(value) });
  const created = await send("/api/pentests", "POST", {
    name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true },
    credentials: [{ username: "a@example.com", password: PASSWORD }], headers: [{ name: "X-Tenant", value: HEADER_VALUE }],
  });
  const { id } = ((await created.json()) as { pentest: { id: string } }).pentest;
  const started = await send(`/api/pentests/${id}/runs`, "POST", { consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] } });
  expect(started.status).toBe(202);
  const { run } = (await started.json()) as { run: { id: string } };
  const settled = async () => {
    for (let attempt = 0; attempt < 600; attempt++) {
      const state = ((await (await send(`/api/pentests/${id}/runs/${run.id}`)).json()) as { run: { state: string } }).run.state;
      if (state !== "running" && workspace.pentests.activeCount === 0) return;
      await Bun.sleep(10);
    }
    throw new Error("The run did not finish.");
  };
  return { send, id, runId: run.id, settled, release: () => release() };
}

test("a finished run downloads as a SARIF file of its confirmed findings, read through the masking of its credentials, with no script and no evidence", async () => {
  const app = await pentestApp();
  await app.settled();
  const response = await app.send(`/api/pentests/${app.id}/runs/${app.runId}/sarif`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/sarif+json; charset=utf-8");
  expect(response.headers.get("content-disposition")).toBe(`attachment; filename="pentest-${app.runId.slice(0, 8)}.sarif"`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.text();
  const log = JSON.parse(body) as SarifLog;
  expect(log.runs).toHaveLength(1);
  expect(log.runs[0]!.properties).toMatchObject({ kind: "pentest", engagement: "Staging", runId: app.runId, results: 1 });
  // The unproven finding and the rejected one are not results.
  expect(log.runs[0]!.results).toHaveLength(1);
  expect(log.runs[0]!.results[0]).toMatchObject({
    ruleId: "CWE-639", level: "error",
    locations: [{
      physicalLocation: { artifactLocation: { uri: "https://staging.example.com/api/invoices/2" } },
      logicalLocations: [{ name: "GET /api/invoices/2", fullyQualifiedName: "GET https://staging.example.com/api/invoices/2", kind: "resource" }],
    }],
    properties: { validation: "validated", proofOfConcept: { status: "proven", attackResult: "effect", controlResult: "no-effect" }, proofLevel: "poc-with-control" },
  });
  for (const secret of SECRETS) expect(body.includes(secret), secret).toBe(false);
  // The session id that travels in the path is in no place the request is written to, not even the endpoint property.
  expect(log.runs[0]!.results[0]!.properties.endpoint).toBe("GET https://staging.example.com/api/invoices/2");
  for (const forbidden of ["PENTEST-POC-SCRIPT", "curl -s", "HTTP/1.1 200 OK", "Sign in as user A", "Unproven one", "Rejected one"]) expect(body.includes(forbidden), forbidden).toBe(false);
  // The proof of concept was run by the harness, against the target it was authorized for: the file does not call it unrun.
  expect(body).not.toContain('"executed"');
});

test("the run's download is a read: it takes no other method, no run that is not there, and no run still working", async () => {
  const app = await pentestApp({ hold: true });
  // The fake engine has written its files and waits: the run is still working.
  for (let attempt = 0; attempt < 200; attempt++) {
    const state = ((await (await app.send(`/api/pentests/${app.id}/runs/${app.runId}`)).json()) as { run: { state: string } }).run.state;
    if (state === "running") break;
    await Bun.sleep(10);
  }
  const working = await app.send(`/api/pentests/${app.id}/runs/${app.runId}/sarif`);
  expect(working.status).toBe(409);
  expect(((await working.json()) as { error: string }).error).toContain("still working");
  app.release();
  await app.settled();
  expect((await app.send(`/api/pentests/${app.id}/runs/${app.runId}/sarif`)).status).toBe(200);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect((await app.send(`/api/pentests/${app.id}/runs/${app.runId}/sarif`, method, {})).status, method).toBe(405);
  expect((await app.send(`/api/pentests/${app.id}/runs/00000000-0000-4000-8000-000000000000/sarif`)).status).toBe(404);
  // The report's own download is as it was.
  const markdown = await app.send(`/api/pentests/${app.id}/runs/${app.runId}/report`);
  expect(markdown.status).toBe(200);
  expect(markdown.headers.get("content-type")).toContain("text/markdown");
});
