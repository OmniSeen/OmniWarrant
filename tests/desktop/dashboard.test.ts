/**
 * How the desktop app reaches the dashboard (desktop/src/dashboard.ts): the two lines it reads, and the real command behind them.
 * No window and no Electron.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findBun, parseDashboardOutput, relaunchArguments, startArguments, startDashboard, withoutSignIn } from "../../desktop/src/dashboard";
import { stopDashboard } from "../../src/cli/dashboard";
import { LocalWorkspace } from "../../src/core/workspace";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))); });

const code = "0123456789abcdef".repeat(3);

describe("what the command printed", () => {
  const url = "http://127.0.0.1:6969";
  const link = `${url}/?session=${code}`;
  const output = `OmniWarrant dashboard: ${url}\nSign in (this link works once, for two minutes): ${link}\n`;

  test("gives the address and the one-time link", () => {
    expect(parseDashboardOutput(output)).toEqual({ url, signIn: link });
    expect(parseDashboardOutput(output.replaceAll("\n", "\r\n"))).toEqual({ url, signIn: link });
  });

  test("has no link for a dashboard that cannot give one", () => {
    expect(parseDashboardOutput(`OmniWarrant dashboard: ${url}\n`)).toEqual({ url });
  });

  test("never takes a link to anywhere but that dashboard", () => {
    for (const other of [`http://127.0.0.1:7000/?session=${code}`, `http://example.com/?session=${code}`, `${url}/?session=short`, `${url}/elsewhere?session=${code}`]) {
      expect(parseDashboardOutput(`OmniWarrant dashboard: ${url}\nSign in (x): ${other}\n`), other).toEqual({ url });
    }
    expect(parseDashboardOutput("OmniWarrant dashboard: http://example.com:80\n")).toBeUndefined();
    expect(parseDashboardOutput("")).toBeUndefined();
  });

  test("a code never stays in a sentence that is shown", () => {
    expect(withoutSignIn(`Could not load ${link}.`)).toBe(`Could not load ${url}/?session=….`);
  });
});

describe("what the app runs", () => {
  test("starts the dashboard without a browser", () => {
    expect(startArguments("cli.ts", {})).toEqual(["cli.ts", "dashboard", "start", "--no-open"]);
    expect(startArguments("cli.ts", { port: "7001", home: "h" })).toEqual(["cli.ts", "dashboard", "start", "--no-open", "--port", "7001", "--home", "h"]);
  });

  test("takes the Bun it was told about, then PATH, then Bun's own folder, then the last that worked", () => {
    const name = process.platform === "win32" ? "bun.exe" : "bun";
    const onPath = join("tools", name), own = join("me", ".bun", "bin", name);
    const find = (present: string[], told: (string | undefined)[] = []) => findBun({
      told, path: "tools", home: "me", last: "old-bun", windows: process.platform === "win32", exists: file => present.includes(file),
    });
    expect(find(["told", onPath, own, "old-bun"], ["", undefined, "told"])).toBe("told");
    expect(find([onPath, own, "old-bun"], ["gone"])).toBe(onPath);
    expect(find([own, "old-bun"])).toBe(own);
    expect(find(["old-bun"])).toBe("old-bun");
    expect(find([])).toBeUndefined();
  });

  test("the shortcut starts the same app with the same Bun", () => {
    expect(relaunchArguments("C:\\a b\\desktop", "C:\\bun\\bun.exe")).toBe('"C:\\a b\\desktop" --ow-bun="C:\\bun\\bun.exe"');
  });
});

describe("with the real command", () => {
  const cli = resolve(import.meta.dir, "../../src/cli/index.ts");

  async function freePort(): Promise<number> {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = probe.port!;
    await probe.stop(true);
    return port;
  }

  test("starts or reuses the background dashboard and returns a link that signs in", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-desktop-"));
    roots.push(home);
    const port = String(await freePort());
    const options = { bun: process.execPath, cli, port, cwd: tmpdir(), env: { ...process.env, OMNIWARRANT_HOME: home, ELECTRON_RUN_AS_NODE: "1" } };
    try {
      const first = await startDashboard(options);
      expect(first.url).toBe(`http://127.0.0.1:${port}`);
      const signedIn = await fetch(first.signIn!, { redirect: "manual" });
      expect(signedIn.status).toBe(303);
      expect(signedIn.headers.get("set-cookie")).toContain(`omniwarrant-session-${port}=`);
      const health = await fetch(`${first.url}/api/health`).then(response => response.json() as Promise<{ instanceId: string }>);
      // A second start of the app finds the same dashboard and is given a link of its own.
      const second = await startDashboard(options);
      expect(second.signIn).toBeDefined();
      expect(second.signIn).not.toBe(first.signIn);
      expect(await fetch(`${first.url}/api/health`).then(response => response.json())).toMatchObject({ instanceId: health.instanceId });
    } finally { await stopDashboard(new LocalWorkspace({ home }), Number(port)); }
  }, 60_000);

  test("says why in the command's own words when the port is another program's", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-desktop-"));
    roots.push(home);
    const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("something else") });
    try {
      await expect(startDashboard({ bun: process.execPath, cli, port: String(other.port), cwd: tmpdir(), env: { ...process.env, OMNIWARRANT_HOME: home } }))
        .rejects.toThrow(/port/i);
    } finally { await other.stop(true); }
  }, 60_000);
});
