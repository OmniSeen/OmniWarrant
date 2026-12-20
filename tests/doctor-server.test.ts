import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { Docker, type CommandRunner } from "../src/harnesses/pentest/docker";
import type { DoctorReport, DoctorResponse, ReadyResponse } from "../src/shared/doctor";
import { version } from "../package.json";

const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");
const MODEL_KEY = "sk-test-model-key-that-must-stay-private";
const roots: string[] = [], servers: Bun.Server<void>[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

/** Docker as a pentest would find it. `engine` is what the engine answers: a version, or a failure for a stopped one. */
function fakeDocker(engine: "running" | "stopped") {
  const asked: string[] = [];
  const run: CommandRunner = async (_command, args) => {
    const key = args.join(" ");
    asked.push(key);
    if (key === "--version") return { code: 0, stdout: "Docker version 27.5.1\n", stderr: "" };
    if (key.startsWith("version --format")) return engine === "running" ? { code: 0, stdout: "27.5.1\n", stderr: "" } : { code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon. Is the docker daemon running?" };
    if (key.startsWith("image inspect")) return { code: 0, stdout: "sha256:abc\n", stderr: "" };
    return { code: 1, stdout: "", stderr: "" };
  };
  return { docker: new Docker(run, { platform: "linux", exists: () => false }), asked, statusCalls: () => asked.filter(key => key.startsWith("version --format")).length };
}

async function dashboard(options: { engine?: "running" | "stopped"; diagnose?: (options: { refresh: boolean }) => Promise<DoctorReport> } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-ready-")));
  roots.push(home);
  const fake = fakeDocker(options.engine ?? "running");
  const workspace = new LocalWorkspace({
    home,
    pentests: { docker: fake.docker, root: ENGINE, skipChecks: true, model: async () => ({ ok: true, label: "the OpenAI API", ref: "openai", model: "gpt-test", api: "responses", key: MODEL_KEY }) },
  });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0, ...(options.diagnose ? { diagnose: options.diagnose } : {}) });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, fake, workspace };
}
const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };

describe("GET /api/ready", () => {
  test("it answers 200 with the pentest setup when a pentest can start, and never a key", async () => {
    const app = await dashboard();
    const response = await fetch(`${app.url}/api/ready`);
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as ReadyResponse;
    expect(body).toMatchObject({ ready: true, version, setup: { ready: true, docker: { state: "ready" }, sandbox: { state: "ready" }, model: { ok: true, name: "gpt-test" } } });
    expect(text).not.toContain(MODEL_KEY);
    // The same answer the Pentests pages read.
    const setup = await fetch(`${app.url}/api/pentests/setup`).then(result => result.json());
    expect(body.setup).toEqual(setup.setup);
  });

  test("it answers 503 with the same body when Docker is not running, so curl --fail can wait for it", async () => {
    const app = await dashboard({ engine: "stopped" });
    const response = await fetch(`${app.url}/api/ready`);
    expect(response.status).toBe(503);
    const body = await response.json() as ReadyResponse;
    expect(body.ready).toBe(false);
    expect(body.setup.docker).toMatchObject({ state: "stopped" });
    expect(body.setup.docker.detail).toContain("Docker is not running");
  });

  test("a second request while the first answer is fresh shares it, so a monitor does not start Docker commands over and over", async () => {
    const app = await dashboard();
    await Promise.all([fetch(`${app.url}/api/ready`), fetch(`${app.url}/api/ready`)]);
    await fetch(`${app.url}/api/ready`);
    expect(app.fake.statusCalls()).toBe(1);
  });

  test("it only reads: another method is refused and /api/health is unchanged", async () => {
    const app = await dashboard();
    expect((await fetch(`${app.url}/api/ready`, { method: "POST", headers, body: "{}" })).status).toBe(405);
    expect(await fetch(`${app.url}/api/health`).then(response => response.json())).toEqual({ app: "omniwarrant", version, home: app.workspace.home });
  });

  test("it is for this computer only, like every other route", async () => {
    const app = await dashboard();
    const other = await fetch(`${app.url}/api/ready`, { headers: { Host: "evil.example.test" } });
    expect(other.status).toBe(403);
  });
});

describe("the sandbox state the doctor shows", () => {
  test("it is read from memory: no Docker command runs, and changing what was read changes nothing", async () => {
    const app = await dashboard();
    const before = app.fake.asked.length;
    const state = app.workspace.pentests.sandboxState;
    expect(state).toEqual({ state: "unknown", detail: "" });
    expect(app.fake.asked.length).toBe(before);
    state.state = "failed";
    expect(app.workspace.pentests.sandboxState.state).toBe("unknown");
    await app.workspace.pentests.setup();
    expect(app.workspace.pentests.sandboxState).toEqual({ state: "ready", detail: "Ready" });
  });
});

describe("GET /api/doctor", () => {
  const report: DoctorReport = {
    version: "1.2.3", platform: "test", home: "/h", ok: true, scansReady: true, pentestsReady: true, summary: { ok: 1, info: 0, warn: 0, fail: 0 },
    checks: [{ id: "install.version", group: "omniwarrant", title: "OmniWarrant", status: "ok", detail: "Version 1.2.3." }], settings: [], providers: [],
  };

  test("it returns the report, and asks for a fresh login check only when told to", async () => {
    const seen: boolean[] = [];
    const app = await dashboard({ diagnose: async options => { seen.push(options.refresh); return report; } });
    expect((await fetch(`${app.url}/api/doctor`).then(response => response.json()) as DoctorResponse).report).toEqual(report);
    await fetch(`${app.url}/api/doctor?refresh=1`);
    await fetch(`${app.url}/api/doctor?refresh=yes`);
    expect(seen).toEqual([false, true, false]);
  });

  test("two requests that arrive together share one run, because each run starts several programs", async () => {
    let runs = 0, release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const app = await dashboard({ diagnose: async () => { runs++; await gate; return report; } });
    const first = fetch(`${app.url}/api/doctor`), second = fetch(`${app.url}/api/doctor`);
    await Bun.sleep(150);
    release();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(runs).toBe(1);
  });

  test("a failing check run is an error for this request only, with no detail leaked, and the next request works", async () => {
    let attempts = 0;
    const app = await dashboard({ diagnose: async () => { if (++attempts === 1) throw new Error(`broke at C:\\secret\\place with ${MODEL_KEY}`); return report; } });
    const failed = await fetch(`${app.url}/api/doctor`);
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain(MODEL_KEY);
    expect((await fetch(`${app.url}/api/doctor`)).status).toBe(200);
  });

  test("without a check behind it the route does not exist, and it only reads", async () => {
    const without = await dashboard();
    expect((await fetch(`${without.url}/api/doctor`)).status).toBe(404);
    const app = await dashboard({ diagnose: async () => report });
    expect((await fetch(`${app.url}/api/doctor`, { method: "POST", headers, body: "{}" })).status).toBe(405);
    expect((await fetch(`${app.url}/api/doctor`, { headers: { Host: "evil.example.test" } })).status).toBe(403);
  });
});
