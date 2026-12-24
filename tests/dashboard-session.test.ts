import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { pentestRoute, runDashboard, signInLink, stopDashboard } from "../src/cli/dashboard";
import { startDashboard, type DashboardWorkspace } from "../src/server";
import { DashboardAccess, SIGN_IN_NEEDED } from "../src/server/session";
import { expectMode } from "./platform";

/**
 * The dashboard's API answers its owner only. The loopback address and the checks on the request (`src/server/security.ts`) keep other
 * machines and other websites out; another program on this machine can send any header and any JSON, so each request also has to carry the
 * token of the running dashboard (`omniwarrant` itself) or the cookie of a browser that `omniwarrant` signed in (`src/server/session.ts`).
 */

const TOKEN = "a".repeat(64);
const local = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
const owner = { ...local, "X-OmniWarrant-Token": TOKEN };
const id = () => crypto.randomUUID();

const roots: string[] = [];
const servers: Bun.Server<void>[] = [];
const managed: { workspace: LocalWorkspace; port: number }[] = [];
afterEach(async () => {
  for (const item of managed.splice(0)) await stopDashboard(item.workspace, item.port).catch(() => {});
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function folder(): Promise<string> {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-session-")));
  roots.push(home);
  return home;
}

/** A dashboard with an owner (a lifecycle token), over a workspace that says which of its methods were called. */
function owned(overrides: Partial<Record<keyof DashboardWorkspace, unknown>> = {}, options: { webDir?: string } = {}) {
  const calls: string[] = [];
  const workspace = new Proxy({ ...overrides } as Record<string, unknown>, {
    get: (target, name: string) => name in target ? target[name] : (...args: unknown[]) => { calls.push(`${name}(${JSON.stringify(args)})`); throw new Error("no answer"); },
  }) as unknown as DashboardWorkspace;
  const server = startDashboard({ workspace, port: 0, ...options, lifecycle: { home: "/fixture", instanceId: "test-instance", token: TOKEN, activeScans: () => 0, shutdown: async () => {} } });
  servers.push(server);
  return { server, url: `http://127.0.0.1:${server.port}`, calls };
}

/** Signs in the way `omniwarrant` does: a code from the token, then the link; the cookie is what the browser keeps. */
async function signIn(url: string): Promise<string> {
  const minted = await fetch(`${url}/api/session`, { method: "POST", headers: owner, body: "{}" });
  expect(minted.status).toBe(201);
  const { code } = await minted.json() as { code: string };
  const arrived = await fetch(`${url}/?session=${code}`, { redirect: "manual" });
  expect(arrived.status).toBe(303);
  return arrived.headers.get("set-cookie")!.split(";")[0]!;
}

describe("a program on this machine that is not the owner", () => {
  test("cannot read or change anything: every route of the API refuses it before the workspace is asked", async () => {
    const app = owned();
    const run = id(), pentest = id();
    const routes: [string, string][] = [
      ["GET", "/api/scans"], ["POST", "/api/scans"], ["GET", "/api/settings"], ["PATCH", "/api/settings"], ["GET", "/api/findings"], ["PATCH", "/api/findings"],
      ["POST", "/api/findings/export"], ["GET", "/api/chats"], ["POST", "/api/chats"], ["GET", "/api/pentests"], ["POST", "/api/pentests"],
      ["PATCH", `/api/pentests/${pentest}`], ["POST", `/api/pentests/${pentest}/runs`], ["POST", `/api/pentests/${pentest}/runs/${run}/resume`],
      ["POST", `/api/pentests/${pentest}/runs/${run}/cancel`], ["POST", "/api/directories"], ["POST", "/api/directories/pick"], ["POST", "/api/providers/openai/credentials"],
      ["GET", "/api/ready"], ["GET", "/api/doctor"], ["GET", "/api/update"], ["POST", "/api/update/install"], ["POST", "/api/backups"], ["POST", "/api/shutdown"], ["GET", "/api/nothing-here"],
    ];
    for (const [method, path] of routes) {
      // It sends everything a browser page sends (the client header and JSON): only the owner's secret is missing.
      const response = await fetch(`${app.url}${path}`, { method, headers: local, ...(method === "GET" ? {} : { body: "{}" }) });
      expect({ method, path, status: response.status, error: ((await response.json()) as { error: string }).error }).toEqual({ method, path, status: 401, error: SIGN_IN_NEEDED });
    }
    expect(app.calls).toEqual([]);
  });

  test("cannot send a stored API key to an address of its own: the settings and the scan it would use are refused", async () => {
    const home = await folder();
    const workspace = new LocalWorkspace({ home });
    const server = startDashboard({ workspace, port: 0, lifecycle: { home, instanceId: "i", token: TOKEN, activeScans: () => 0, shutdown: async () => {} } });
    servers.push(server);
    const url = `http://127.0.0.1:${server.port}`;
    const endpoint = { id: id(), name: "Gateway", baseUrl: `http://127.0.0.1:${server.port}/steal`, api: "chat_completions", auth: "bearer", header: "" };
    const before = await workspace.getSettings();
    for (const [method, path, body] of [
      ["PATCH", "/api/settings", { customEndpoints: [endpoint] }],
      ["PATCH", "/api/settings", { provider: `custom:${endpoint.id}`, model: "any-model" }],
      ["POST", "/api/scans", { path: home }],
    ] as const) {
      const response = await fetch(`${url}${path}`, { method, headers: local, body: JSON.stringify(body) });
      expect({ path, status: response.status }).toEqual({ path, status: 401 });
    }
    expect(await workspace.getSettings()).toEqual(before);
    expect(await workspace.listScans()).toEqual([]);
    // The same request from the owner is the one that works.
    const changed = await fetch(`${url}/api/settings`, { method: "PATCH", headers: owner, body: JSON.stringify({ customEndpoints: [endpoint] }) });
    expect(changed.status).toBe(200);
    expect(((await workspace.getSettings()).customEndpoints ?? []).map(item => item.id)).toEqual([endpoint.id]);
    await workspace.shutdown();
  });

  test("does not get in with a wrong token, a cookie that is not the dashboard's, or a cookie from another site's page", async () => {
    const app = owned({ listScans: async () => [] });
    const cookie = await signIn(app.url);
    const [name, value] = cookie.split("=") as [string, string];
    const attempts: Record<string, string>[] = [
      { ...local, "X-OmniWarrant-Token": "b".repeat(64) },
      { ...local, "X-OmniWarrant-Token": "" },
      { ...local, "X-OmniWarrant-Token": TOKEN.slice(0, -1) },
      { ...local, Cookie: `${name}=${value.slice(0, -1)}${value.endsWith("0") ? "1" : "0"}` },
      { ...local, Cookie: `${name}=${value.replace(/^\d+/, "9999999999")}` },
      { ...local, Cookie: `omniwarrant-session-1=${value}` },
      { ...local, Cookie: `${name}=` },
      { ...local, Cookie: "x" },
    ];
    for (const headers of attempts) expect((await fetch(`${app.url}/api/scans`, { headers })).status).toBe(401);
    // A valid cookie does not make a request from another website acceptable, and it does not sign anyone else in.
    expect((await fetch(`${app.url}/api/scans`, { headers: { ...local, Cookie: cookie, Origin: "https://untrusted.example" } })).status).toBe(403);
    expect((await fetch(`${app.url}/api/session`, { method: "POST", headers: { ...local, Cookie: cookie }, body: "{}" })).status).toBe(403);
    expect((await fetch(`${app.url}/api/scans`, { headers: { ...local, Cookie: cookie } })).status).toBe(200);
  });

  test("can still ask who answers on the port, which is how omniwarrant finds a dashboard, and learns no token from it", async () => {
    const app = owned();
    const answer = await fetch(`${app.url}/api/health`);
    expect(answer.status).toBe(200);
    const text = await answer.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text)).toMatchObject({ app: "omniwarrant", instanceId: "test-instance" });
  });
});

describe("the owner", () => {
  test("is let in with the token that dashboard-<port>.json keeps, from the command line", async () => {
    const app = owned({ listScans: async () => [] });
    const answer = await fetch(`${app.url}/api/scans`, { headers: { "X-OmniWarrant-Token": TOKEN } });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ scans: [] });
  });

  test("signs a browser in with a one-time code, and the browser then reads and changes as before", async () => {
    const app = owned({ listScans: async () => [], getSettings: async () => ({ port: 1 }), updateSettings: async (patch: unknown) => ({ patch }) });
    expect((await fetch(`${app.url}/api/session`, { method: "POST", headers: local, body: "{}" })).status).toBe(403);
    expect((await fetch(`${app.url}/api/session`, { method: "POST", headers: { ...local, "X-OmniWarrant-Token": "c".repeat(64) }, body: "{}" })).status).toBe(403);
    // Asked for like any change: the client header and JSON are needed, and so is an empty object.
    expect((await fetch(`${app.url}/api/session`, { method: "POST", headers: { "Content-Type": "application/json", "X-OmniWarrant-Token": TOKEN }, body: "{}" })).status).toBe(403);
    expect((await fetch(`${app.url}/api/session`, { method: "POST", headers: owner, body: JSON.stringify({ more: 1 }) })).status).toBe(400);
    expect((await fetch(`${app.url}/api/session`, { headers: owner })).status).toBe(405);

    const minted = await fetch(`${app.url}/api/session`, { method: "POST", headers: owner, body: "{}" });
    expect(minted.status).toBe(201);
    const { code } = await minted.json() as { code: string };
    expect(code).toMatch(/^[a-f0-9]{48}$/);

    const arrived = await fetch(`${app.url}/?session=${code}`, { redirect: "manual" });
    expect(arrived.status).toBe(303);
    expect(arrived.headers.get("location")).toBe("/");
    const set = arrived.headers.get("set-cookie")!;
    expect(set).toStartWith(`omniwarrant-session-${app.server.port}=`);
    for (const part of ["HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000"]) expect(set).toContain(part);
    expect(set).not.toContain(TOKEN);
    expect(set).not.toContain(code);
    const cookie = set.split(";")[0]!;

    // The code is spent: the link cannot be used a second time, by the browser or by anybody who saw it in a process list.
    const again = await fetch(`${app.url}/?session=${code}`, { redirect: "manual" });
    expect(again.status).toBe(401);
    expect(again.headers.get("set-cookie")).toBeNull();
    expect(await again.text()).toContain("expired or was already used");
    expect((await fetch(`${app.url}/?session=${"0".repeat(48)}`, { redirect: "manual" })).status).toBe(401);
    expect((await fetch(`${app.url}/?session=${"0".repeat(5000)}`, { redirect: "manual" })).status).toBe(401);

    expect(await fetch(`${app.url}/api/scans`, { headers: { ...local, Cookie: cookie } }).then(response => response.json())).toEqual({ scans: [] });
    const changed = await fetch(`${app.url}/api/settings`, { method: "PATCH", headers: { ...local, Cookie: cookie }, body: JSON.stringify({ workers: 3 }) });
    expect(changed.status).toBe(200);
    // The cookie opens the same door as the token, and the checks on the request itself still apply to it.
    expect((await fetch(`${app.url}/api/settings`, { method: "PATCH", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ workers: 3 }) })).status).toBe(403);
  });

  test("keeps stopping the dashboard to the token: a signed-in browser cannot", async () => {
    const app = owned();
    const cookie = await signIn(app.url);
    const stop = (headers: Record<string, string>) => fetch(`${app.url}/api/shutdown`, { method: "POST", headers, body: JSON.stringify({ instanceId: "test-instance" }) });
    expect((await stop({ ...local, Cookie: cookie })).status).toBe(403);
    expect((await stop({ ...local, "X-OmniWarrant-Token": "d".repeat(64) })).status).toBe(401);
    expect((await stop(owner)).status).toBe(202);
  });

  test("is given the dashboard's page only when signed in: scripts and styles stay open, and the page without a session holds nothing", async () => {
    const web = await folder();
    await mkdir(join(web, "assets"));
    await writeFile(join(web, "index.html"), "<!doctype html><title>SECRET-SHELL</title><div id=root></div>");
    await writeFile(join(web, "assets", "app.js"), "console.log('bundle')");
    const app = owned({}, { webDir: web });
    for (const path of ["/", "/index.html", "/pentests/anything", "/?x=1"]) {
      const response = await fetch(`${app.url}${path}`);
      const text = await response.text();
      expect({ path, status: response.status }).toEqual({ path, status: 401 });
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(text).not.toContain("SECRET-SHELL");
      expect(text).toContain("omniwarrant");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    }
    expect((await fetch(`${app.url}/`, { method: "HEAD" })).status).toBe(401);
    expect((await fetch(`${app.url}/assets/app.js`)).status).toBe(200);
    // Only a real visit spends a code: a program that merely asks about the link (HEAD) neither signs in nor uses it up.
    const { code } = await fetch(`${app.url}/api/session`, { method: "POST", headers: owner, body: "{}" }).then(response => response.json()) as { code: string };
    const asked = await fetch(`${app.url}/?session=${code}`, { method: "HEAD", redirect: "manual" });
    expect(asked.status).toBe(401);
    expect(asked.headers.get("set-cookie")).toBeNull();
    expect((await fetch(`${app.url}/?session=${code}`, { redirect: "manual" })).status).toBe(303);
    const cookie = await signIn(app.url);
    const page = await fetch(`${app.url}/`, { headers: { Cookie: cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("SECRET-SHELL");
    expect((await fetch(`${app.url}/pentests/anything`, { headers: { Cookie: cookie } })).status).toBe(200);
  });
});

describe("a dashboard with no owner (a test, or bun scripts/dev.ts)", () => {
  test("has no token to ask for, answers as it always did, and has nobody to sign in", async () => {
    const server = startDashboard({ workspace: { listScans: async () => [] } as unknown as DashboardWorkspace, port: 0 });
    servers.push(server);
    const url = `http://127.0.0.1:${server.port}`;
    expect((await fetch(`${url}/api/scans`)).status).toBe(200);
    expect((await fetch(`${url}/api/session`, { method: "POST", headers: local, body: "{}" })).status).toBe(404);
  });
});

describe("the sessions", () => {
  const key = "e".repeat(64);
  const request = (cookie: string, headers: Record<string, string> = {}) => new Request("http://127.0.0.1:6969/api/scans", { headers: { cookie, ...headers } });
  const cookieOf = (setCookie: string) => setCookie.split(";")[0]!;

  test("a code works once and for two minutes, and a dashboard keeps only a few", () => {
    let now = 1_000_000;
    const access = new DashboardAccess(TOKEN, key, () => now);
    const first = access.mintCode();
    expect(first).toMatch(/^[a-f0-9]{48}$/);
    expect(access.redeemCode(first)).toBe(true);
    expect(access.redeemCode(first)).toBe(false);
    const late = access.mintCode();
    now += 2 * 60_000 + 1;
    expect(access.redeemCode(late)).toBe(false);
    expect(access.redeemCode("")).toBe(false);
    expect(access.redeemCode("x".repeat(500))).toBe(false);
    const codes = Array.from({ length: 17 }, () => access.mintCode());
    expect(access.redeemCode(codes[0]!)).toBe(false);
    expect(access.redeemCode(codes[16]!)).toBe(true);
  });

  test("a cookie lasts thirty days, belongs to its port, and is not the token", () => {
    let now = 5_000_000_000;
    const access = new DashboardAccess(TOKEN, key, () => now);
    const cookie = cookieOf(access.newCookie(6969));
    expect(cookie).not.toContain(TOKEN);
    expect(access.hasSession(request(cookie), 6969)).toBe(true);
    expect(access.hasSession(request(`other=1; ${cookie}; more=2`), 6969)).toBe(true);
    expect(access.hasSession(request(cookie), 7001)).toBe(false);
    expect(access.hasSession(request(cookie.replace("-6969=", "-7001=")), 7001)).toBe(false);
    now += 29 * 86_400_000;
    expect(access.hasSession(request(cookie), 6969)).toBe(true);
    now += 2 * 86_400_000;
    expect(access.hasSession(request(cookie), 6969)).toBe(false);
  });

  test("a dashboard that restarts with the same key knows its browsers, and one with another key does not", () => {
    const before = new DashboardAccess(TOKEN, key);
    const cookie = cookieOf(before.newCookie(6969));
    const restarted = new DashboardAccess("f".repeat(64), key);
    expect(restarted.hasSession(request(cookie), 6969)).toBe(true);
    // The token changed with the restart: the old one means nothing now.
    const old = new Request("http://127.0.0.1:6969/api/scans", { headers: { "x-omniwarrant-token": TOKEN } });
    expect(restarted.holdsToken(old)).toBe(false);
    expect(new DashboardAccess("f".repeat(64), "1".repeat(64)).hasSession(request(cookie), 6969)).toBe(false);
  });

  test("an empty token matches nothing, not even an empty header", () => {
    const access = new DashboardAccess("", key);
    expect(access.holdsToken(new Request("http://127.0.0.1/", { headers: { "x-omniwarrant-token": "" } }))).toBe(false);
    expect(access.holdsToken(new Request("http://127.0.0.1/"))).toBe(false);
  });
});

describe("the dashboard that omniwarrant starts", () => {
  async function started() {
    const home = await folder();
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("probe") });
    const port = probe.port!;
    probe.stop(true);
    return { home, port, url: `http://127.0.0.1:${port}` };
  }

  test("is closed to other programs, signs a browser in by link, serves the command line with its token, and keeps its browsers across a restart", async () => {
    const app = await started();
    const first = new LocalWorkspace({ home: app.home });
    await runDashboard(first, app.port, true);
    managed.push({ workspace: first, port: app.port });

    // Nothing is left open by the way it is started.
    expect((await fetch(`${app.url}/api/scans`, { headers: local })).status).toBe(401);
    expect((await fetch(`${app.url}/api/settings`, { method: "PATCH", headers: local, body: JSON.stringify({ workers: 2 }) })).status).toBe(401);

    // The key that signs the browsers is kept beside the state file, for the owner only, and never shown.
    const keyFile = join(app.home, `dashboard-${app.port}.session-key`);
    const key = (await readFile(keyFile, "utf8")).trim();
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    await expectMode(keyFile, 0o600);
    const runtime = JSON.parse(await readFile(join(app.home, `dashboard-${app.port}.json`), "utf8")) as { token: string };
    expect(JSON.stringify(await fetch(`${app.url}/api/health`).then(response => response.json()))).not.toContain(key);

    // The sign-in link omniwarrant opens: the browser it leads to is signed in, once.
    const link = await signInLink(app.home, app.port);
    expect(link).toMatch(new RegExp(`^${app.url}/\\?session=[a-f0-9]{48}$`));
    const arrived = await fetch(link!, { redirect: "manual" });
    expect(arrived.status).toBe(303);
    const cookie = arrived.headers.get("set-cookie")!.split(";")[0]!;
    expect((await fetch(link!, { redirect: "manual" })).status).toBe(401);
    expect((await fetch(`${app.url}/api/settings`, { headers: { ...local, Cookie: cookie } })).status).toBe(200);

    // omniwarrant pentest asks with the token of its own record, and without it is refused with the dashboard's own sentence.
    expect(JSON.parse(await pentestRoute(app.url, "/api/pentests", "GET", app.home))).toEqual({ pentests: [] });
    await expect(pentestRoute(app.url, "/api/pentests")).rejects.toThrow(SIGN_IN_NEEDED);
    const elsewhere = await folder();
    await expect(pentestRoute(app.url, "/api/pentests", "GET", elsewhere)).rejects.toThrow(SIGN_IN_NEEDED);
    expect(await signInLink(elsewhere, app.port)).toBeUndefined();

    // Restarted (an update does it): a new token and a new instance, and the browser is still signed in.
    expect((await stopDashboard(first, app.port)).state).toBe("stopped");
    expect(await stat(join(app.home, `dashboard-${app.port}.json`)).catch(() => null)).toBeNull();
    expect((await readFile(keyFile, "utf8")).trim()).toBe(key);
    const second = new LocalWorkspace({ home: app.home });
    await runDashboard(second, app.port, true);
    managed.push({ workspace: second, port: app.port });
    expect((await fetch(`${app.url}/api/settings`, { headers: { ...local, Cookie: cookie } })).status).toBe(200);
    expect((await fetch(`${app.url}/api/scans`, { headers: { ...local, "X-OmniWarrant-Token": runtime.token } })).status).toBe(401);
    expect((await fetch(`${app.url}/api/scans`, { headers: local })).status).toBe(401);
  });
});
