import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { DEMO_ENGAGEMENT, DEMO_RUN } from "../src/demo/pentests";
import { DEMO_HOME, createDemoWorkspace } from "../src/demo/workspace";
import { startDashboard } from "../src/server";
import { DEMO_HEADER, DEMO_REFUSAL, DEMO_UNAVAILABLE } from "../src/shared/demo";
import type { BenchStateResponse } from "../src/shared/bench";
import type { ChatResponse, ChatsResponse } from "../src/shared/chat";
import type { FindingsResponse, ScansResponse, SettingsResponse } from "../src/shared/contracts";
import type { PentestFindingsResponse, PentestResponse, PentestRunResponse, PentestsResponse, PentestRunActivity } from "../src/shared/pentest";

/**
 * The demonstration served by the real dashboard server (`startDashboard({ demo: true })`, which only `bun scripts/dev.ts --demo` passes).
 * It answers plain reads from made-up data and refuses everything else before it reaches the data. The servers here listen on a loopback
 * port of this test and the workspace is in memory: nothing is read from or written to any data folder.
 */

const servers: Bun.Server<void>[] = [];
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

function demonstration(demo = true) {
  const workspace = createDemoWorkspace();
  const server = startDashboard({ workspace, port: 0, ...(demo ? { demo: true } : {}) });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
  const get = (path: string) => fetch(`${url}${path}`);
  const send = (method: string, path: string, body: unknown = {}) => fetch(`${url}${path}`, { method, headers, body: JSON.stringify(body) });
  return { url, get, send };
}
const read = async <T>(response: Response): Promise<T> => (await response.json()) as T;

describe("a demonstration marks every answer", () => {
  test("health says so, in its body and in the header, and the home is not a folder", async () => {
    const app = demonstration();
    const response = await app.get("/api/health");
    expect(response.headers.get(DEMO_HEADER)).toBe("1");
    expect(await read<{ demo: boolean; home: string }>(response)).toMatchObject({ app: "omniwarrant", demo: true, home: DEMO_HOME });
  });

  test("so does an answer that is a refusal, a missing route and a page that is not served", async () => {
    const app = demonstration();
    expect((await app.send("POST", "/api/scans", { path: "/x" })).headers.get(DEMO_HEADER)).toBe("1");
    expect((await app.get("/api/nothing-here")).headers.get(DEMO_HEADER)).toBe("1");
    expect((await app.get("/index.html")).headers.get(DEMO_HEADER)).toBe("1");
  });

  test("a dashboard that was not started as a demonstration never does, and has no demo field", async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-demo-off-")));
    roots.push(home);
    const workspace = new LocalWorkspace({ home });
    const server = startDashboard({ workspace, port: 0 });
    servers.push(server);
    const response = await fetch(`http://127.0.0.1:${server.port}/api/health`);
    expect(response.headers.get(DEMO_HEADER)).toBeNull();
    expect(await read<Record<string, unknown>>(response)).not.toHaveProperty("demo");
    await workspace.shutdown();
  });

  test("the same server given the demonstration's data but not the flag does not refuse reads and sends no marker: the flag is the only switch", async () => {
    const app = demonstration(false);
    const response = await app.get("/api/scans");
    expect(response.headers.get(DEMO_HEADER)).toBeNull();
    expect(response.status).toBe(200);
  });
});

describe("a demonstration answers the screens from made-up data", () => {
  test("scans, findings and settings: filled, with nothing saved on the machine", async () => {
    const app = demonstration();
    const { scans } = await read<ScansResponse>(await app.get("/api/scans"));
    expect(scans.map(scan => scan.state)).toContain("complete");
    const { findings } = await read<FindingsResponse>(await app.get("/api/findings"));
    expect(findings.length).toBeGreaterThanOrEqual(6);
    const one = findings[0]!;
    expect((await read<{ finding: { key: string } }>(await app.get(`/api/findings/${encodeURIComponent(one.key)}`))).finding.key).toBe(one.key);
    expect((await read<{ scan: { id: string } }>(await app.get(`/api/scans/${scans[0]!.id}`))).scan.id).toBe(scans[0]!.id);
    const { settings } = await read<SettingsResponse>(await app.get("/api/settings"));
    expect(settings.onboarding?.done).toBe(true);
    expect(settings.apiKeyConfigured).toBe(false);
  });

  test("pentests: the list, one pentest with its runs, one run with its report, its trace and its findings", async () => {
    const app = demonstration();
    const { pentests } = await read<PentestsResponse>(await app.get("/api/pentests"));
    expect(pentests).toHaveLength(2);
    const one = await read<PentestResponse>(await app.get(`/api/pentests/${DEMO_ENGAGEMENT}`));
    expect(one.runs.map(run => run.id)).toContain(DEMO_RUN);
    const { run } = await read<PentestRunResponse>(await app.get(`/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}`));
    expect(run.report?.findings.length).toBeGreaterThan(0);
    const { activity } = await read<{ activity: PentestRunActivity }>(await app.get(`/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/activity`));
    expect(activity.available).toBe(true);
    const { findings } = await read<PentestFindingsResponse>(await app.get("/api/pentests/findings"));
    expect(findings.length).toBe(run.report!.findings.length);
    const forRun = await read<PentestFindingsResponse>(await app.get(`/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/findings`));
    expect(forRun.findings.map(item => item.key)).toEqual(findings.map(item => item.key));
    const report = await app.get(`/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/report`);
    expect((await report.text()).startsWith("# DEMONSTRATION")).toBe(true);
  });

  test("benchmarks: a made-up pass in progress, followed step by step, and finished passes of several suites", async () => {
    const app = demonstration();
    const { bench } = await read<BenchStateResponse>(await app.get("/api/bench"));
    expect(bench.running).toMatchObject({ phase: "testing", index: 7, total: 12, challenge: "DEMO-07 (made up)" });
    expect(bench.history[0]!.current!.steps.find(step => step.state === "running")!.id).toBe("pentest");
    expect(bench.history.slice(1).every(report => report.state === "finished")).toBe(true);
    expect(new Set(bench.history.map(report => report.suite))).toEqual(new Set(["xbow", "tarantubench", "cve-bench", "pentestbench"]));
    for (const report of bench.history) for (const result of report.results) expect(result.challenge).toContain("made up");
  });

  test("the Assistant has one conversation, whose answer says in its first words that no model wrote it", async () => {
    const app = demonstration();
    const { chats } = await read<ChatsResponse>(await app.get("/api/chats"));
    expect(chats).toHaveLength(1);
    expect(chats[0]!.pending).toBe(false);
    const { chat } = await read<ChatResponse>(await app.get(`/api/chats/${chats[0]!.id}`));
    const answer = chat.messages.find(message => message.role === "assistant")!;
    expect(answer.content.startsWith("**Demonstration answer.** No model was asked")).toBe(true);
    expect(answer.actions).toBeUndefined();
    expect(chat.messages.every(message => message.state !== "pending")).toBe(true);
  });

  test("a part with no data is not found, in the demonstration's own words, and an unknown run is not found either", async () => {
    const app = demonstration();
    const exchange = await app.get(`/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/traffic/x-0123456789`);
    expect(exchange.status).toBe(404);
    expect((await read<{ error: string }>(exchange)).error).toBe(DEMO_UNAVAILABLE);
    expect((await app.get("/api/chats/some-chat")).status).toBe(404);
    expect((await app.get(`/api/pentests/${DEMO_ENGAGEMENT}/runs/d3ad0000-0000-4000-8000-0000000000ff`)).status).toBe(404);
    expect((await app.get("/api/pentests/d3ad0000-0000-4000-8000-0000000000ff")).status).toBe(404);
  });
});

describe("a demonstration refuses everything that is not a plain read", () => {
  // Each of these is a real route that would change, start, stop, send or save something in the product.
  // The answer of the consent dialog, as the dashboard sends it: ticked, with the authorizer named and the hosts listed.
  const consent = { consent: { agreed: true, authorizedBy: "Someone", targets: ["shop.demo.invalid", "api.shop.demo.invalid"] } };
  const attempts: [string, string, unknown][] = [
    ["POST", "/api/scans", { path: "/demonstration/shop-api" }],
    ["POST", "/api/scans/demo-scan-api/resume", {}],
    ["POST", "/api/scans/demo-scan-api/cancel", {}],
    ["PATCH", "/api/settings", { workers: 2 }],
    ["PATCH", "/api/settings", { updateCheck: true }],
    ["PATCH", "/api/findings/demo-scan-api:orders-search-sql", { status: "fixed" }],
    ["PATCH", "/api/findings", { keys: ["demo-scan-api:orders-search-sql"], status: "fixed" }],
    ["POST", "/api/findings/export", { format: "csv" }],
    ["POST", "/api/findings/demo-scan-api:orders-search-sql/open-source", {}],
    ["POST", "/api/pentests", { name: "x", targetUrl: "https://shop.demo.invalid", authorization: { authorizedBy: "x", confirmed: true } }],
    ["PATCH", `/api/pentests/${DEMO_ENGAGEMENT}`, { name: "Renamed" }],
    ["DELETE", `/api/pentests/${DEMO_ENGAGEMENT}`, {}],
    ["POST", `/api/pentests/${DEMO_ENGAGEMENT}/runs`, consent],
    ["POST", `/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/resume`, consent],
    ["POST", `/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/cancel`, {}],
    ["POST", `/api/pentests/${DEMO_ENGAGEMENT}/retests`, { issue: "x", ...consent }],
    ["POST", "/api/pentests/docker/start", {}],
    ["POST", "/api/pentests/sandbox/prepare", {}],
    ["POST", "/api/pentests/addresses", { targets: ["shop.demo.invalid"] }],
    ["POST", "/api/providers/openai/credentials", { key: "not-a-key" }],
    ["DELETE", "/api/providers/openai/credentials", {}],
    ["POST", "/api/providers/openai/test", {}],
    ["POST", "/api/providers/refresh", {}],
    ["POST", "/api/quota", {}],
    ["POST", "/api/chats", { message: "hello" }],
    ["POST", "/api/directories/pick", {}],
    ["POST", "/api/directories/list", { path: "/" }],
    ["POST", "/api/backups", {}],
    ["POST", "/api/secrets/enable", {}],
    ["POST", "/api/update/install", {}],
    ["POST", "/api/shutdown", { instanceId: "x" }],
    ["POST", "/api/scopes", { name: "x" }],
    ["POST", "/api/bench/check", { directory: "/x" }],
    ["POST", "/api/bench/start", { consent: consent.consent }],
    ["POST", "/api/bench/stop", {}],
  ];

  test("each of them is answered 403 with the demonstration's own sentence, even with the dashboard's header and a valid body", async () => {
    const app = demonstration();
    for (const [method, path, body] of attempts) {
      const response = await app.send(method, path, body);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect((await read<{ error: string }>(response)).error, `${method} ${path}`).toBe(DEMO_REFUSAL);
    }
  });

  test("and so is a request without the dashboard's header: nothing about the refusal depends on the caller", async () => {
    const app = demonstration();
    const response = await fetch(`${app.url}/api/pentests/${DEMO_ENGAGEMENT}/runs`, { method: "POST", body: "{}" });
    expect(response.status).toBe(403);
  });

  test("a refused attempt to start a run leaves the runs as they were: the consent dialog's answer starts nothing here", async () => {
    const app = demonstration();
    const before = await read<PentestResponse>(await app.get(`/api/pentests/${DEMO_ENGAGEMENT}`));
    await app.send("POST", `/api/pentests/${DEMO_ENGAGEMENT}/runs`, consent);
    await app.send("POST", `/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/resume`, consent);
    const after = await read<PentestResponse>(await app.get(`/api/pentests/${DEMO_ENGAGEMENT}`));
    expect(after.runs).toEqual(before.runs);
    expect(after.pentest).toEqual(before.pentest);
  });

  test("a file that could be taken for a real result is not handed out (SARIF, HAR, the report bundle), and nothing is looked up on the machine (the editors list)", async () => {
    const app = demonstration();
    for (const path of [
      "/api/scans/demo-scan-api/sarif",
      `/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/sarif`,
      `/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/har`,
      `/api/pentests/${DEMO_ENGAGEMENT}/runs/${DEMO_RUN}/bundle`,
      "/api/editors",
    ]) {
      const response = await app.get(path);
      expect(response.status, path).toBe(403);
      expect(response.headers.get("content-disposition"), path).toBeNull();
    }
  });

  test("the workspace itself refuses too, so a route added later cannot reach anything by mistake", async () => {
    const workspace = createDemoWorkspace();
    const pentests = workspace.pentests!;
    const calls: Promise<unknown>[] = [
      workspace.startScan({ path: "/x" }), workspace.updateSettings({ workers: 2 }), workspace.configureCredential("openai", "x"), workspace.createChat({ message: "x" } as never),
      pentests.create({} as never), pentests.update(DEMO_ENGAGEMENT, {}), pentests.remove(DEMO_ENGAGEMENT), pentests.startRun(DEMO_ENGAGEMENT), pentests.resumeRun(DEMO_ENGAGEMENT, DEMO_RUN),
      pentests.cancelRun(DEMO_ENGAGEMENT, DEMO_RUN), pentests.startDocker(), pentests.prepare(), pentests.lookupAddresses(["shop.demo.invalid"]),
    ];
    for (const call of calls) await expect(call).rejects.toMatchObject({ name: "DemoRefusal" });
  });

  test("the plain reads of every screen still work after the whole list of refused attempts: a refusal changes nothing", async () => {
    const app = demonstration();
    const tour = ["/api/scans", "/api/findings", "/api/settings", "/api/pentests", "/api/pentests/findings", "/api/privacy", "/api/scopes", "/api/clients"];
    const before = await Promise.all(tour.map(async path => await (await app.get(path)).text()));
    for (const [method, path, body] of attempts) await app.send(method, path, body);
    const after = await Promise.all(tour.map(async path => { const response = await app.get(path); expect(response.status, path).toBe(200); return response.text(); }));
    expect(after).toEqual(before);
  });
});
