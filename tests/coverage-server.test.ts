import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { Docker } from "../src/harnesses/pentest/docker";
import example from "../src/harnesses/pentest/engine/tests/coverage_example.json";
import type { PentestRunCoverage } from "../src/shared/coverage-matrix";

/**
 * GET /api/pentests/<id>/runs/<runId>/coverage: one run's coverage matrix for its Coverage tab, read from the run's own files on this
 * machine. It changes nothing and answers to GET only.
 */

const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");
const roots: string[] = [], servers: Bun.Server<void>[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };

async function dashboard() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-coverage-server-")));
  roots.push(home);
  const workspace = new LocalWorkspace({
    home,
    pentests: {
      docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" }), { platform: "linux", exists: () => false }), root: ENGINE, skipChecks: true,
      model: async () => ({ ok: true, label: "the OpenAI API", ref: "openai", model: "gpt-test", api: "responses", key: "sk-test-key" }),
    },
  });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const { id } = await workspace.pentests.create({ name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true } });
  const runs = join(home, "pentests", id, "runs");
  const run = async (coverage?: string) => {
    const runId = crypto.randomUUID();
    await mkdir(join(runs, runId), { recursive: true });
    await writeFile(join(runs, `${runId}.json`), JSON.stringify({ id: runId, engagementId: id, state: "complete", startedAt: new Date(Date.now() - 3600_000).toISOString(), finishedAt: new Date().toISOString(), model: "gpt-test", phase: "Done", findings: 0 }));
    if (coverage !== undefined) await writeFile(join(runs, runId, "coverage.json"), coverage);
    return runId;
  };
  return { url: `http://127.0.0.1:${server.port}`, id, run };
}

test("a run's coverage route gives the matrix its tab draws, and says plainly when there is none", async () => {
  const app = await dashboard();
  const runId = await app.run(JSON.stringify(example.record));
  const response = await fetch(`${app.url}/api/pentests/${app.id}/runs/${runId}/coverage`);
  expect(response.status).toBe(200);
  const { coverage } = await response.json() as { coverage: PentestRunCoverage };
  expect(coverage.state).toBe("ready");
  expect(coverage.matrix!.routes).toHaveLength(5);
  expect(coverage.matrix!.summary).toMatchObject({ percent: 13, routesNeverAsSecondUser: 4 });
  const bare = await app.run();
  expect(((await (await fetch(`${app.url}/api/pentests/${app.id}/runs/${bare}/coverage`)).json()) as { coverage: PentestRunCoverage }).coverage).toEqual({ state: "none" });
  const damaged = await app.run("{ this is not a record");
  expect(((await (await fetch(`${app.url}/api/pentests/${app.id}/runs/${damaged}/coverage`)).json()) as { coverage: PentestRunCoverage }).coverage).toEqual({ state: "unreadable" });
});

test("the coverage route changes nothing: it answers to GET only, and an unknown run is not found", async () => {
  const app = await dashboard();
  const runId = await app.run(JSON.stringify(example.record));
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
    const response = await fetch(`${app.url}/api/pentests/${app.id}/runs/${runId}/coverage`, { method, headers, body: "{}" });
    expect(response.status, method).toBe(405);
  }
  expect((await fetch(`${app.url}/api/pentests/${app.id}/runs/${crypto.randomUUID()}/coverage`)).status).toBe(404);
  expect((await fetch(`${app.url}/api/pentests/${crypto.randomUUID()}/runs/${runId}/coverage`)).status).toBe(404);
});
