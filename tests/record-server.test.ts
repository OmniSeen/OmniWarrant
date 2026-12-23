import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyBundleFile } from "../src/core/record-bundle";
import { readZip } from "../src/core/record-zip";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import type { RunRecordResponse } from "../src/shared/authorization-record";
import { PASSWORD } from "./secrets-fixture";

/**
 * The two reads the run's card makes of the dashboard: the authorization record, checked now, and the report bundle. Both are
 * read only: no request can change a record, a consent or a scope. A real server on loopback and a fake engine.
 */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

async function fixture(options: { holdTheRun?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-record-server-"));
  directories.push(home);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const launcher: HarnessLauncher = launch => ({
    done: (async () => {
      await mkdir(launch.output, { recursive: true });
      await writeFile(join(launch.output, "report.md"), `# Report\n\nSigned in with ${PASSWORD}.\n`);
      await writeFile(join(launch.output, "report.json"), JSON.stringify({ state: "complete", findings: [], unproven: [], rejected: [], stop_reason: "all intents done" }));
      await writeFile(join(launch.output, "events.jsonl"), `${JSON.stringify({ event: "phase", text: "testing" })}\n`);
      launch.onEvent({ at: "2026-12-23T10:01:00.000Z", event: "done", state: "complete", findings: 0 });
      if (options.holdTheRun) await held;
      return options.holdTheRun ? 130 : 0;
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
  const created = await send("/api/pentests", "POST", { name: "Shop", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true }, credentials: [{ username: "a@example.com", password: PASSWORD }] });
  const { id } = ((await created.json()) as { pentest: { id: string } }).pentest;
  const consent = { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] };
  const started = await send(`/api/pentests/${id}/runs`, "POST", { consent });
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
  return { home, send, url, id, runId: run.id, settled, release: () => release() };
}

test("the record of a finished run reads Verified, with who authorized it, and nothing in it can be written through the API", async () => {
  const app = await fixture();
  await app.settled();
  const response = await app.send(`/api/pentests/${app.id}/runs/${app.runId}/record`);
  expect(response.status).toBe(200);
  const { record } = (await response.json()) as RunRecordResponse;
  expect(record.status).toBe("verified");
  expect(record.summary).toMatchObject({ authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["staging.example.com"], open: false, files: 3 });
  expect(record.summary?.consents).toHaveLength(1);
  expect(record.note).toContain("detectable");
  expect(record.command).toContain("omniwarrant verify ");
  expect(JSON.stringify(record)).not.toContain(PASSWORD);
  // Nothing but a read: no verb changes the record, and a body is not looked at.
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const refused = await app.send(`/api/pentests/${app.id}/runs/${app.runId}/record`, method, {});
    expect(refused.status).toBe(405);
  }
});

test("a file changed after the run turns the record to Altered and names it, and putting it back turns it to Verified", async () => {
  const app = await fixture();
  await app.settled();
  const report = join(app.home, "pentests", app.id, "runs", app.runId, "report.md");
  const original = await readFile(report, "utf8");
  await writeFile(report, `${original}\nNo critical findings.\n`);
  const altered = ((await (await app.send(`/api/pentests/${app.id}/runs/${app.runId}/record`)).json()) as RunRecordResponse).record;
  expect(altered.status).toBe("altered");
  expect(altered.checks.filter(check => check.result === "fail").map(check => check.detail).join(" ")).toContain("report.md is not what was recorded");
  await writeFile(report, original);
  expect(((await (await app.send(`/api/pentests/${app.id}/runs/${app.runId}/record`)).json()) as RunRecordResponse).record.status).toBe("verified");
});

test("the bundle downloads as a zip with a name that says what it is, and what is downloaded checks out offline, masked", async () => {
  const app = await fixture();
  await app.settled();
  const response = await app.send(`/api/pentests/${app.id}/runs/${app.runId}/bundle`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(response.headers.get("content-disposition")).toBe(`attachment; filename="pentest-${app.runId.slice(0, 8)}-report-bundle.zip"`);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const bytes = Buffer.from(await response.arrayBuffer());
  const members = readZip(bytes);
  expect([...members.keys()].sort()).toEqual(["journal.jsonl", "manifest.json", "report.json", "report.md"]);
  expect(members.get("report.md")!.toString("utf8")).not.toContain(PASSWORD);
  const copy = join(app.home, "downloaded.zip");
  await writeFile(copy, bytes);
  const report = await verifyBundleFile(copy);
  expect(report.outcome).toBe("verified");
  expect(report.verification?.summary).toMatchObject({ authorizedBy: "Ana Martin", reference: "SOW-12" });
  expect((await app.send(`/api/pentests/${app.id}/runs/${app.runId}/bundle`, "POST", {})).status).toBe(405);
});

test("a run that is still working has a record to read, and no bundle yet", async () => {
  const app = await fixture({ holdTheRun: true });
  const during = ((await (await app.send(`/api/pentests/${app.id}/runs/${app.runId}/record`)).json()) as RunRecordResponse).record;
  expect(during.status).toBe("verified");
  expect(during.summary).toMatchObject({ open: true, files: 0 });
  expect(during.bundle).toBeUndefined();
  const refused = await app.send(`/api/pentests/${app.id}/runs/${app.runId}/bundle`);
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(((await refused.json()) as { error: string }).error).toContain("made when it ends");
  app.release();
  await app.settled();
});

test("a run that does not exist is not found, whatever the route", async () => {
  const app = await fixture();
  await app.settled();
  const stranger = "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b";
  for (const what of ["record", "bundle"]) {
    const response = await app.send(`/api/pentests/${app.id}/runs/${stranger}/${what}`);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(((await response.json()) as { error: string }).error).toContain("not found");
  }
});
