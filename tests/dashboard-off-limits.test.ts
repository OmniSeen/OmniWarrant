import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_CONTROL_PORTS, MAX_SERVING_PORTS, controlPorts, noteServingPort, runtimePorts, servingPorts } from "../src/core/dashboard-ports";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import { buildSafeguards } from "../src/harnesses/pentest/safeguards";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { ENGAGEMENT_MARKER, localRequestError } from "../src/server/security";

/**
 * The dashboard is the test's own control plane, and a target on this machine (http://localhost/) gives the sandbox the whole loopback when
 * its scope names no port. The dashboard's API asks for the owner's token (tests/dashboard-session.test.ts), but not a dashboard that asks
 * for nothing, and the sandbox should not be able to knock on its door at all. So the egress proxy keeps the dashboard's own port off limits (the
 * engine's CONTROL_PORTS, tested beside the proxy), the run names the ports to the engine, and the dashboard itself refuses any request that
 * carries the marker the proxy puts on a pentest's traffic.
 */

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
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-off-limits-"));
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
  const send = (path: string, method: string, value?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${url}${path}`, { method, headers: { ...headers, ...extra }, body: value === undefined ? undefined : JSON.stringify(value) });
  const input = (over: Record<string, unknown> = {}) => ({
    name: "Local app", targetUrl: "http://localhost/", authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true }, ...over,
  });
  return { home, url, port: server.port!, launched, workspace, send, input };
}

describe("the dashboard does not answer a request that carries the pentest's marker", () => {
  const request = (headers: Record<string, string> = {}, port = 6969) => new Request(`http://127.0.0.1:${port}/api/pentests`, { method: "POST", headers: { Host: `127.0.0.1:${port}`, ...headers } });

  test("the check refuses the marker whatever its value or its case, and nothing else is changed", () => {
    expect(localRequestError(request(), 6969)).toBeUndefined();
    for (const value of ["11111111-2222-4333-8444-555555555555", "", "forged", " "]) {
      expect(localRequestError(request({ "X-OmniWarrant-Engagement": value }), 6969)).toBe("This dashboard does not answer requests made by a pentest.");
    }
    expect(localRequestError(request({ "x-omniwarrant-engagement": "x" }), 6969)).toContain("pentest");
    expect(ENGAGEMENT_MARKER).toBe("x-omniwarrant-engagement");
    // The rules it had are still there: the host, the origin and cross-site requests.
    expect(localRequestError(new Request("http://evil.test/api/pentests", { headers: { Host: "evil.test" } }), 6969)).toContain("localhost");
    expect(localRequestError(request({ Origin: "http://evil.test" }), 6969)).toContain("another website");
  });

  test("a request made as the proxy forwards the sandbox's, with the right host and the dashboard's own header, is refused and creates nothing", async () => {
    const app = await fixture();
    const forged = {
      name: "Forged", targetUrl: "https://victim.example.org", authorization: { authorizedBy: "The Model", reference: "", confirmed: true },
    };
    const marked = { "X-OmniWarrant-Engagement": "11111111-2222-4333-8444-555555555555" };
    const refused = await app.send("/api/pentests", "POST", forged, marked);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe("This dashboard does not answer requests made by a pentest.");
    for (const path of ["/api/health", "/api/pentests", "/api/settings", "/api/scans"]) {
      expect((await fetch(`${app.url}${path}`, { headers: marked })).status).toBe(403);
    }
    // The same request without the marker is the person's own, and is answered: the lock is the marker and nothing else.
    expect((await fetch(`${app.url}/api/health`)).status).toBe(200);
    expect(((await (await fetch(`${app.url}/api/pentests`)).json()) as { pentests: unknown[] }).pentests).toEqual([]);
  });
});

describe("a run names the dashboard's ports to the engine", () => {
  const consent = { agreed: true, authorizedBy: "Ana Martin", targets: ["localhost"] };

  test("the port this dashboard really listens on and the saved one are in the engagement the engine reads", async () => {
    const app = await fixture();
    const created = await app.send("/api/pentests", "POST", app.input());
    expect(created.status).toBe(201);
    const { id } = ((await created.json()) as { pentest: { id: string } }).pentest;
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent })).status).toBe(202);
    await until(() => app.launched.length === 1);
    const ports = (app.launched[0]!.engagement as { control_ports?: number[] }).control_ports;
    expect(ports).toContain(app.port);
    expect(ports).toContain(6969); // Settings' own port, when the dashboard listens on another
    expect([...ports!].sort((a, b) => a - b)).toEqual(ports!);
  });

  test("a dashboard of this data folder that keeps a state file on another port is named too", async () => {
    const app = await fixture();
    await writeFile(join(app.home, "dashboard-7001.json"), "{}");
    const created = await app.send("/api/pentests", "POST", app.input());
    const { id } = ((await created.json()) as { pentest: { id: string } }).pentest;
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent })).status).toBe(202);
    await until(() => app.launched.length === 1);
    expect((app.launched[0]!.engagement as { control_ports?: number[] }).control_ports).toEqual(expect.arrayContaining([7001, app.port, 6969]));
  });

  test("the dashboard says the port it listens on, a port picked by the system included, and asks nothing of its workspace to do it", async () => {
    const app = await fixture();
    expect(app.port).toBeGreaterThan(0);
    expect(servingPorts()).toContain(app.port);
    // Nothing of the workspace is called: a workspace that answers to every call and throws still starts a dashboard.
    const asked: string[] = [];
    const workspace = new Proxy({}, { get: (_target, name) => () => { asked.push(String(name)); throw new Error("no answer"); } }) as unknown as LocalWorkspace;
    const second = startDashboard({ workspace, port: 0 });
    servers.push(second);
    expect(asked).toEqual([]);
    expect(servingPorts()).toContain(second.port!);
  });

  test("the newest dashboard's port is the one that stays when many were started and the list is cut", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-ports-"));
    directories.push(home);
    for (let port = 20_000; port < 20_100; port++) noteServingPort(port);
    noteServingPort(21_000);
    expect(servingPorts()[0]).toBe(21_000);
    expect(servingPorts()).toHaveLength(MAX_SERVING_PORTS);
    for (let port = 7000; port < 7100; port++) await writeFile(join(home, `dashboard-${port}.json`), "{}");
    const ports = await controlPorts({ home, saved: 6969, running: servingPorts() });
    expect(ports).toHaveLength(MAX_CONTROL_PORTS);
    // The one this process serves and the saved one stay, however many were started before and however many old state files there are.
    expect(ports).toContain(21_000);
    expect(ports).toContain(6969);
  });

  test("a port that is not one is not noted", () => {
    const before = servingPorts();
    for (const port of [undefined, 0, -1, 1.5, 65536, Number.NaN]) noteServingPort(port as number);
    expect(servingPorts()).toEqual(before);
  });
});

describe("which ports are named", () => {
  test("the running port, the saved one and the state files' ports, once each, lowest first", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-ports-"));
    directories.push(home);
    for (const name of ["dashboard-7001.json", "dashboard-6969.json", "dashboard-7001.log", "dashboard-0.json", "dashboard-65536.json", "dashboard-70000.json", "other.json"]) await writeFile(join(home, name), "{}");
    expect(await runtimePorts(home)).toEqual([6969, 7001]);
    expect(await controlPorts({ home, saved: 6969, running: [8080, 7001] })).toEqual([6969, 7001, 8080]);
    expect(await controlPorts({ home, running: new Set([8080]) })).toEqual([6969, 7001, 8080]);
    // Anything that is not a port is left out.
    expect(await controlPorts({ home, saved: 0, running: [-1, 1.5, 70000, Number.NaN, 9000] })).toEqual([6969, 7001, 9000]);
  });

  test("the state file of a dashboard that was killed does not keep its port off limits, and one that cannot be read does", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-ports-"));
    directories.push(home);
    const gone = Bun.spawn([process.execPath, "--version"], { stdout: "ignore", stderr: "ignore" });
    await gone.exited;
    await writeFile(join(home, "dashboard-7001.json"), JSON.stringify({ port: 7001, pid: gone.pid, token: "a".repeat(64) }));
    await writeFile(join(home, "dashboard-7002.json"), JSON.stringify({ port: 7002, pid: process.pid, token: "b".repeat(64) }));
    await writeFile(join(home, "dashboard-7003.json"), "this is not json");
    await writeFile(join(home, "dashboard-7004.json"), JSON.stringify({ port: 7004 }));
    expect(await runtimePorts(home)).toEqual([7001, 7002, 7003, 7004]);
    expect(await controlPorts({ home })).toEqual([7002, 7003, 7004]);
    // The port this process serves is named whatever its file says.
    expect(await controlPorts({ home, running: [7001] })).toEqual([7001, 7002, 7003, 7004]);
  });

  test("a data folder with many old state files cannot push the running dashboard's port out", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-ports-"));
    directories.push(home);
    for (let port = 7000; port < 7100; port++) await writeFile(join(home, `dashboard-${port}.json`), "{}");
    const ports = await controlPorts({ home, saved: 6969, running: [9999] });
    expect(ports).toHaveLength(MAX_CONTROL_PORTS);
    expect(ports).toContain(9999);
    expect(ports).toContain(6969);
  });

  test("a folder that is not there has no state files", async () => {
    expect(await runtimePorts(join(tmpdir(), "omniwarrant-there-is-no-such-folder"))).toEqual([]);
  });
});

describe("what the run's page says of a request to the dashboard's port", () => {
  test("it is listed as a refusal of the scope, under the exclusions, with the reason in words", () => {
    const started = "2026-12-13T10:00:00.000Z";
    const line = {
      at: Date.parse(started) / 1000 + 2, decision: "blocked", method: "POST", host: "localhost", port: 6969, path: "/api/pentests", protocol: "http",
      reason_code: "denied", status: 403, reason: "this port is OmniWarrant's own dashboard, which a test never reaches", rule: "localhost:6969",
    };
    const safeguards = buildSafeguards({ startedAt: started, trace: [], transcript: false, proxyLog: [line, line], redact: text => text });
    expect(safeguards.counts.scope).toBe(2);
    expect(safeguards.refusals).toHaveLength(1);
    expect(safeguards.refusals[0]).toMatchObject({
      kind: "scope", rule: "scope.excluded", count: 2, subject: "POST localhost:6969/api/pentests",
      reason: "this port is OmniWarrant's own dashboard, which a test never reaches. Matched the excluded entry localhost:6969",
    });
  });
});
