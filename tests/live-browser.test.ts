import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import { BROWSER_USER, PRIVATE_FILE, askBrowser } from "../src/harnesses/pentest/live-browser";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { liveBrowserRequestSchema, type LiveBrowserRequest } from "../src/shared/live-browser";

/** Watching and taking over the tester's browser (src/shared/live-browser.ts), against a fake Docker and a fake engine. */

const SECRET = "one-time-424242";
const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: ReturnType<typeof startDashboard>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

function fakeDocker(reply: { held: boolean }, marked = 0) {
  const calls: { args: string[]; input?: string }[] = [];
  const docker = new Docker(async (_command, args, options) => {
    calls.push({ args, input: options?.input });
    if (args[0] === "ps") return { code: 0, stdout: args.includes("name=-proxy$") ? "proxy1\n" : "agent1\n", stderr: "" };
    if (args.includes("touch")) return { code: marked, stdout: "", stderr: "" };
    if (args.includes("person")) options?.onLine?.(JSON.stringify({ code: 0, seconds_left: 300, ...reply }));
    return { code: 0, stdout: "Docker version 1", stderr: "" };
  });
  const commands = () => calls.filter(call => call.args[0] === "exec").map(call => call.args);
  return { docker, calls, commands };
}

test("what is typed goes on stdin as the daemon's own user, after the proxy stopped recording content", async () => {
  const fake = fakeDocker({ held: true });
  await askBrowser(fake.docker, "job-1", { do: "type", text: SECRET });
  expect(fake.commands()).toEqual([
    ["exec", "proxy1", "touch", PRIVATE_FILE],
    ["exec", "-i", "-u", BROWSER_USER, "agent1", "python3", "/opt/browser/daemon.py", "person"],
  ]);
  expect(JSON.stringify(fake.calls.map(call => call.args))).not.toContain(SECRET);
  expect(fake.calls.at(-1)!.input).toContain(SECRET);
});

test("nothing is typed when the proxy cannot be told, looking tells it nothing, and handing back lets it record again", async () => {
  const deaf = fakeDocker({ held: true }, 1);
  await expect(askBrowser(deaf.docker, "job-1", { do: "type", text: SECRET })).rejects.toThrow();
  expect(deaf.calls.some(call => call.input)).toBe(false);
  const looking = fakeDocker({ held: false });
  await askBrowser(looking.docker, "job-1", { do: "view" });
  expect(looking.commands()).toHaveLength(1);
  const back = fakeDocker({ held: false });
  await askBrowser(back.docker, "job-1", { do: "release" });
  expect(back.commands().at(-1)).toEqual(["exec", "proxy1", "rm", "-f", PRIVATE_FILE]);
});

test("a request holds only what its kind needs", () => {
  for (const bad of [{ do: "open", url: "file:///etc/passwd" }, { do: "key", key: "F12" }, { do: "evaluate", script: "1" }, { do: "view", destructive: true }, {}]) {
    expect(liveBrowserRequestSchema.safeParse(bad).success).toBe(false);
  }
});

test("the take-over is written in the run's record, what is typed nowhere, and the route has the dashboard's protections", async () => {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-live-browser-"));
  directories.push(home);
  const asked: LiveBrowserRequest[] = [];
  const launched: LaunchOptions[] = [];
  let held = false;
  const launcher: HarnessLauncher = options => {
    launched.push(options);
    let release = () => {};
    const done = new Promise<number>(resolve => { release = () => resolve(130); });
    return {
      done, stop: () => release(),
      async browser(request) {
        asked.push(request);
        if (request.do === "take") held = true;
        if (request.do === "release") held = false;
        return { code: 0, held, seconds_left: held ? 300 : 0 };
      },
    };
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
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
  const send = (path: string, value: unknown, sent = headers) => fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", headers: sent, body: JSON.stringify(value) });
  const { pentest } = (await (await send("/api/pentests", { name: "Shop", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true } })).json()) as { pentest: { id: string } };
  const { run } = (await (await send(`/api/pentests/${pentest.id}/runs`, { consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] } })).json()) as { run: { id: string } };
  for (let attempt = 0; attempt < 500 && !launched.length; attempt++) await Bun.sleep(10);
  const path = `/api/pentests/${pentest.id}/runs/${run.id}/browser`;

  expect((await send(path, { do: "take" }, { "Content-Type": "application/json" })).status).toBe(403);
  const refused = await send(path, { do: "type", text: SECRET, extra: SECRET });
  expect(refused.status).toBe(400);
  expect(await refused.text()).not.toContain(SECRET);
  expect(asked).toHaveLength(0);

  for (const request of [{ do: "take" }, { do: "type", text: SECRET }, { do: "release" }]) expect((await send(path, request)).status).toBe(200);
  const stored = (await workspace.pentests.runs(pentest.id))[0]!;
  expect(stored.takeovers).toHaveLength(1);
  expect(stored.takeovers![0]).toMatchObject({ ended: "released" });
  for (const file of await readdir(home, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) expect(await readFile(join(file.parentPath, file.name), "utf8")).not.toContain(SECRET);
  }
});
