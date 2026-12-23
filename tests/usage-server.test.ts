import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { Docker } from "../src/harnesses/pentest/docker";
import type { PentestRunUsageResponse, UsageOverviewResponse } from "../src/shared/usage";

/**
 * What the dashboard says about the pentests' model requests: GET /api/usage (every run, by day and model) and
 * GET /api/pentests/<id>/runs/<runId>/usage (one run's Cost tab). Both are reads of the runs' own files, on this machine.
 */

const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");
const roots: string[] = [], servers: Bun.Server<void>[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
const request = (extra: Record<string, unknown> = {}) => JSON.stringify({
  v: 1, at: new Date(Date.now() - 1000).toISOString(), lane: "tester", worker: "w1", assignment: "access control", model: "gpt-test", status: "ok",
  error_kind: null, latency_ms: 2000, input_tokens: 1000, cached_tokens: 600, output_tokens: 50, cost_usd: 0.01, ...extra,
});

async function dashboard() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-usage-server-")));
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
  const run = async (usage?: string) => {
    const runId = crypto.randomUUID();
    await mkdir(join(runs, runId), { recursive: true });
    await writeFile(join(runs, `${runId}.json`), JSON.stringify({ id: runId, engagementId: id, state: "complete", startedAt: new Date(Date.now() - 3600_000).toISOString(), finishedAt: new Date().toISOString(), model: "gpt-test", phase: "Done", findings: 0 }));
    if (usage !== undefined) await writeFile(join(runs, runId, "usage.jsonl"), usage);
    return runId;
  };
  return { url: `http://127.0.0.1:${server.port}`, id, run };
}

test("GET /api/usage adds up the runs of the last days", async () => {
  const app = await dashboard();
  await app.run([request(), request({ model: "gpt-other", cost_usd: null, input_tokens: 500, cached_tokens: 0 })].join("\n") + "\n");
  await app.run();
  const response = await fetch(`${app.url}/api/usage`);
  expect(response.status).toBe(200);
  const { usage } = await response.json() as UsageOverviewResponse;
  expect(usage.days).toBe(30);
  expect(usage.total).toMatchObject({ calls: 2, inputTokens: 1500, unpriced: 1 });
  expect(usage.today.calls).toBe(2);
  expect(usage.models.map(model => model.key)).toEqual(["gpt-test", "gpt-other"]);
  expect(usage.runs).toEqual({ withRecords: 1, withoutRecords: 1 });
});

test("the number of days is read from the query, and anything that is not a number of days is the default", async () => {
  const app = await dashboard();
  const days = async (query: string) => ((await (await fetch(`${app.url}/api/usage${query}`)).json()) as UsageOverviewResponse).usage.days;
  expect(await days("?days=7")).toBe(7);
  expect(await days("?days=365")).toBe(365);
  for (const bad of ["?days=0", "?days=9999", "?days=abc", "?days=-1", "?days=1.5", "?days=", "?other=7"]) {
    expect(await days(bad), bad).toBe(30);
  }
  // Asked twice, the first counts.
  expect(await days("?days=7&days=90")).toBe(7);
});

test("GET /api/usage changes nothing and refuses every other method", async () => {
  const app = await dashboard();
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
    const response = await fetch(`${app.url}/api/usage`, { method, headers, body: "{}" });
    expect(response.status, method).toBe(405);
  }
});

test("a run's usage route gives its Cost tab, and says plainly when there is none", async () => {
  const app = await dashboard();
  const runId = await app.run([request(), request({ lane: "review", worker: null, assignment: null, input_tokens: 4000, cached_tokens: 0 })].join("\n") + "\n");
  const response = await fetch(`${app.url}/api/pentests/${app.id}/runs/${runId}/usage`);
  expect(response.status).toBe(200);
  const { usage } = await response.json() as PentestRunUsageResponse;
  expect(usage).toMatchObject({ available: true, live: false, skipped: 0 });
  expect(usage.summary!.lanes.map(lane => lane.key)).toEqual(["tester", "review"]);
  const bare = await app.run();
  expect(((await (await fetch(`${app.url}/api/pentests/${app.id}/runs/${bare}/usage`)).json()) as PentestRunUsageResponse).usage).toEqual({ available: false, live: false, skipped: 0, truncated: false });
  expect((await fetch(`${app.url}/api/pentests/${app.id}/runs/${crypto.randomUUID()}/usage`)).status).toBe(404);
  expect((await fetch(`${app.url}/api/pentests/${app.id}/runs/${runId}/usage`, { method: "POST", headers, body: "{}" })).status).toBe(405);
});

test("what is in a record that is not a count never reaches the dashboard", async () => {
  const app = await dashboard();
  const secret = "sk-live-aaaabbbbccccdddd";
  const runId = await app.run([
    request({ prompt: `Authorization: Bearer ${secret}`, output: secret, error: secret, instructions: secret, url: `https://user:${secret}@internal.example/` }), secret,
  ].join("\n") + "\n");
  for (const path of [`/api/pentests/${app.id}/runs/${runId}/usage`, "/api/usage"]) {
    const body = await (await fetch(`${app.url}${path}`)).text();
    expect(body, path).not.toContain(secret);
    expect(body, path).not.toContain("internal.example");
  }
});
