import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitRunner } from "../src/core/github";
import { LabService, LabUnavailable, labCompose } from "../src/core/labs";
import { Outbound } from "../src/core/outbound";
import { Docker, type CommandResult } from "../src/harnesses/pentest/docker";
import { labRoute, type DashboardLabs } from "../src/server/labs";
import { LAB_NO_GIT, LAB_RECIPES } from "../src/shared/labs";
import { providerHosts } from "../src/shared/outbound";
import { LOCAL_PRACTICE_LABS } from "../src/shared/practice-targets";

/** The practice labs started from the dashboard. Docker and git are fakes: no container runs and nothing is fetched. */

const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true, maxRetries: 3 }))); });

const ok = (stdout = ""): CommandResult => ({ code: 0, stdout, stderr: "" });

interface Fake { strict?: boolean; compose?: unknown; fail?: string; git?: GitRunner }

async function setup(fake: Fake = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-labs-"));
  homes.push(home);
  const calls: string[][] = [];
  const running = new Set<string>();
  const docker = new Docker(async (_command, args) => {
    calls.push(args);
    if (args[0] === "version") return ok("29.0.0");
    if (args[0] === "context") return ok("npipe:////./pipe/docker_engine");
    if (args[0] === "ps") return ok([...running].join("\n"));
    if (args.includes("config")) return ok(JSON.stringify(fake.compose ?? { services: { web: { ports: [{ target: 80, published: "4280" }] } } }));
    if (fake.fail && args.includes(fake.fail)) return { code: 1, stdout: "", stderr: "line one\nport is already allocated" };
    if (args[0] === "run") running.add(args[args.indexOf("--label") + 1]!.split("=")[1]!);
    if (args[0] === "rm") running.delete(args.at(-1)!.replace("omnilab-", ""));
    return ok();
  });
  const outbound = new Outbound({ home, policy: async () => ({ strict: fake.strict ?? false, provider: providerHosts("openai") }) });
  const git: GitRunner = fake.git ?? (async request => {
    if (request.args[0] !== "--version") {
      await mkdir(request.args.at(-1)!, { recursive: true });
      await writeFile(join(request.args.at(-1)!, "docker-compose.yml"), "services: {}\n");
    }
    return { exitCode: 0, stderr: "" };
  });
  const labs = new LabService({ home, docker, outbound, git, env: {} });
  const view = async (id: string) => (await labs.list()).find(item => item.id === id)!;
  return { home, labs, calls, view, outbound };
}

test("every lab of the list has a recipe, and every recipe a lab", () => {
  expect(Object.keys(LAB_RECIPES).sort()).toEqual(LOCAL_PRACTICE_LABS.map(lab => lab.id).sort());
  for (const [id, recipe] of Object.entries(LAB_RECIPES)) {
    if (recipe.kind === "compose" || recipe.kind === "dockerfile") expect(recipe.repository, id).toMatch(/^[\w.-]+\/[\w.-]+$/);
  }
  expect(LAB_RECIPES["security-shepherd"]!.kind).toBe("unavailable");
});

test("an image lab starts on 127.0.0.1 only, is labelled, and Stop removes it", async () => {
  const { labs, calls, view } = await setup();
  await labs.start("juice-shop");
  await labs.settled();
  expect(calls.find(args => args[0] === "run")).toEqual(["run", "--detach", "--name", "omnilab-juice-shop", "--label", "omniwarrant.lab=juice-shop", "--publish", "127.0.0.1:3000:3000", "bkimminich/juice-shop"]);
  expect((await view("juice-shop")).status).toBe("running");
  await labs.stop("juice-shop");
  expect(calls).toContainEqual(["rm", "--force", "omnilab-juice-shop"]);
  expect((await view("juice-shop")).status).toBe("stopped");
});

test("a compose lab has its ports forced on 127.0.0.1", () => {
  const resolved = labCompose({ services: { web: { ports: [{ target: 80, published: "80", host_ip: "0.0.0.0" }] } } }, "/lab", "dvwa");
  expect(resolved.services.web!.ports).toEqual([{ mode: "ingress", target: 80, protocol: "tcp", host_ip: "127.0.0.1", published: "80" }]);
  expect(resolved.services.web!.labels).toEqual({ "omniwarrant.lab": "dvwa" });
});

test("a compose file that reaches this computer is refused", () => {
  const service = (web: Record<string, unknown>, more: Record<string, unknown> = {}) => () => labCompose({ services: { web }, ...more }, "/lab", "dvwa");
  for (const web of [
    { privileged: true }, { network_mode: "host" }, { pid: "host" }, { use_api_socket: true }, { provider: { type: "x" } },
    { volumes: [{ type: "bind", source: "/var/run/docker.sock", target: "/var/run/docker.sock" }] },
    { volumes: [{ type: "bind", source: "/home", target: "/h" }] },
    { build: { context: "/etc" } }, { build: { context: "https://example.test/x.git" } }, { build: { context: "/lab", network: "host" } },
  ]) expect(service(web), JSON.stringify(web)).toThrow(LabUnavailable);
  expect(service({}, { volumes: { all: { driver_opts: { o: "bind", device: "/" } } } })).toThrow(LabUnavailable);
  expect(service({}, { networks: { out: { external: true } } })).toThrow(LabUnavailable);
});

test("a lab that asks for this computer is shown unavailable and nothing is started", async () => {
  const { labs, calls, view } = await setup({ compose: { services: { web: { privileged: true } } } });
  await labs.start("dvwa");
  await labs.settled();
  expect(await view("dvwa")).toMatchObject({ status: "unavailable", error: "Needs full access to your computer." });
  expect(calls.some(args => args.includes("up"))).toBe(false);
});

test("a compose lab starts from the resolved file, and a failed start says the last lines and cleans up", async () => {
  const good = await setup();
  await good.labs.start("dvwa");
  await good.labs.settled();
  const up = good.calls.find(args => args.includes("up"))!;
  expect(up).toContain(join(good.home, "labs", ".run", "dvwa.json"));

  const bad = await setup({ fail: "up" });
  await bad.labs.start("dvwa");
  await bad.labs.settled();
  expect(await bad.view("dvwa")).toMatchObject({ status: "error", log: "line one\nport is already allocated" });
  expect(bad.calls.some(args => args.includes("down"))).toBe(true);
});

test("strict offline mode and a computer without git start nothing", async () => {
  const offline = await setup({ strict: true });
  await expect(offline.labs.start("juice-shop")).rejects.toThrow("Strict offline mode is on");
  await expect(offline.labs.start("dvwa")).rejects.toThrow("Strict offline mode is on");
  expect(offline.calls.some(args => args[0] === "run" || args[0] === "compose" && args.includes("up"))).toBe(false);

  const none = await setup({ git: async () => { throw new Error("spawn git ENOENT"); } });
  await expect(none.labs.start("dvwa")).rejects.toThrow(LAB_NO_GIT);
  await expect(none.labs.start("security-shepherd")).rejects.toThrow("Maven");
});

test("the page names a lab and nothing else", async () => {
  const asked: string[] = [];
  const labs = { list: async () => [], start: async (id: string) => { asked.push(id); }, stop: async () => {} } as DashboardLabs;
  const post = async (body: unknown) => (await labRoute({
    path: "/api/labs/start", method: "POST", request: new Request("http://127.0.0.1/"), labs, body: async () => body,
    json: (value, status = 200) => Response.json(value, { status }),
  }))!.status;
  expect(await post({ id: "dvwa" })).toBe(202);
  expect(await post({ id: "dvwa", image: "x" })).toBe(400);
  expect(await post({ id: "toString" })).toBe(400);
  expect(asked).toEqual(["dvwa"]);
});
