import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { Docker, runCommand, type CommandRunner } from "../src/harnesses/pentest/docker";
import type { PentestSetup } from "../src/shared/pentest";
import { dockerStartLabel } from "../web/src/pages/pentests/docker-start";
import { PentestNotice } from "../web/src/pages/pentests/PentestSetup";

// Starting Docker Desktop on Windows: found in Program Files, started on its own (it is a window that stays open), and never
// installed. Nothing here starts a container engine: the runner is a fake that records what it is asked.

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const programFiles = "C:\\Program Files";
const desktop = win32.join(programFiles, "Docker", "Docker", "Docker Desktop.exe");
const desktopCli = win32.join(programFiles, "Docker", "Docker", "resources", "bin", "docker.exe");

interface Call { command: string; args: string[]; detached?: boolean }
/**
 * A machine and its Docker. `onPath` is whether a docker command is found by name; `running` is whether the engine already answers,
 * and otherwise it answers once whatever starts it has been run; `programs` are the files that exist.
 */
function machine(options: { platform?: NodeJS.Platform; programs?: string[]; onPath?: boolean; running?: boolean; startFails?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const { platform = "win32", programs = [desktop, desktopCli], onPath = true, running = false, startFails = false, env = { ProgramFiles: programFiles } } = options;
  const calls: Call[] = [];
  let answering = running;
  const run: CommandRunner = async (command, args, runOptions) => {
    calls.push({ command, args, ...(runOptions?.detached ? { detached: true } : {}) });
    const isDocker = command === "docker" || command.endsWith("docker.exe");
    // Anything that is not the docker command is what starts Docker.
    if (!isDocker) {
      if (startFails) return { code: -1, stdout: "", stderr: "spawn failed" };
      answering = true;
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command === "docker" && !onPath) return { code: -1, stdout: "", stderr: "not found" };
    if (args[0] === "version") return answering ? { code: 0, stdout: "27.0.1\n", stderr: "" } : { code: 1, stdout: "", stderr: "error during connect: the engine is not running" };
    return { code: 0, stdout: "Docker version 27.0.1\n", stderr: "" };
  };
  return { docker: new Docker(run, { platform, exists: path => programs.includes(path), env }), calls };
}

test("Docker Desktop that is installed but stopped can be started, and the button names it", async () => {
  const { docker } = machine();
  const status = await docker.status();
  expect(status).toEqual({ state: "stopped", canStart: true, starts: "Docker Desktop", detail: "Docker is not running. Start Docker Desktop to run pentests." });
  expect(dockerStartLabel(status, false)).toBe("Start Docker Desktop");
  expect(dockerStartLabel(status, true)).toBe("Starting Docker Desktop");
});

test("starting it runs Docker Desktop's own program, on its own and not waited for, and waits until Docker answers", async () => {
  const { docker, calls } = machine();
  const ready = await docker.start();
  expect(ready).toMatchObject({ state: "ready", canStart: false });
  const launches = calls.filter(call => call.command === desktop);
  // One launch, of that program and nothing else, with no arguments and detached.
  expect(launches).toEqual([{ command: desktop, args: [], detached: true }]);
  // Nothing else was run that is not a question to docker: no installer, no download.
  expect(calls.filter(call => call.command !== desktop).every(call => call.command === "docker")).toBe(true);
  expect(calls.flatMap(call => call.args).join(" ")).not.toMatch(/install|download|pull|winget|choco/i);
});

test("a Docker Desktop that cannot be started says so at once instead of waiting three minutes", async () => {
  const { docker, calls } = machine({ startFails: true });
  const before = Date.now();
  const status = await docker.start();
  expect(Date.now() - before).toBeLessThan(5000);
  expect(status).toMatchObject({ state: "stopped", canStart: true, starts: "Docker Desktop" });
  expect(status.detail).toContain("could not be started from here");
  // The program was asked for once, and Docker was not polled afterwards.
  expect(calls.filter(call => call.command === desktop)).toHaveLength(1);
  expect(calls.filter(call => call.args[0] === "version")).toHaveLength(0);
});

test("without Docker Desktop's program there is nothing to start, and nothing is ever installed", async () => {
  const { docker, calls } = machine({ programs: [] });
  expect(await docker.status()).toEqual({ state: "stopped", canStart: false, detail: "Docker is not running. Start it to run pentests." });
  const status = await docker.start();
  expect(status.state).toBe("stopped");
  expect(calls.some(call => call.detached)).toBe(false);
});

test("Docker is found in Program Files when it is not on the PATH, and Program Files is read from either variable", async () => {
  const lost = machine({ onPath: false, running: true });
  expect(await lost.docker.command()).toBe(desktopCli);
  expect(await lost.docker.status()).toMatchObject({ state: "ready" });
  // The question went to the program found there, not to a name that would not be found.
  expect(lost.calls.filter(call => call.args[0] === "version").every(call => call.command === desktopCli)).toBe(true);
  const other = "D:\\Programs";
  const moved = machine({ onPath: false, running: true, programs: [win32.join(other, "Docker", "Docker", "Docker Desktop.exe"), win32.join(other, "Docker", "Docker", "resources", "bin", "docker.exe")], env: { ProgramW6432: other } });
  expect(await moved.docker.command()).toBe(win32.join(other, "Docker", "Docker", "resources", "bin", "docker.exe"));
  // Neither variable set, nothing found: it is not installed.
  const none = machine({ onPath: false, programs: [], env: {} });
  expect(await none.docker.command()).toBeUndefined();
});

test("when Docker is not installed on Windows the page says to install Docker Desktop, and offers nothing to start", async () => {
  const { docker, calls } = machine({ onPath: false, programs: [] });
  const status = await docker.status();
  expect(status).toEqual({ state: "missing", canStart: false, detail: "Pentests run in a Docker sandbox, and Docker isn't installed. Install Docker Desktop, then come back." });
  expect(status.detail).not.toMatch(/OrbStack|Colima/);
  expect((await docker.start()).state).toBe("missing");
  expect(calls.some(call => call.detached)).toBe(false);
});

test("macOS keeps starting OrbStack or Docker with open, which ends by itself, and Linux has nothing to start", async () => {
  const mac = machine({ platform: "darwin", programs: ["/Applications/OrbStack.app"] });
  expect(await mac.docker.status()).toMatchObject({ state: "stopped", canStart: true, starts: "OrbStack", detail: "Docker is not running. Start OrbStack to run pentests." });
  const started = machine({ platform: "darwin", programs: ["/Applications/Docker.app"] });
  await started.docker.start();
  expect(started.calls).toContainEqual({ command: "open", args: ["-a", "Docker"] });
  expect(started.calls.some(call => call.detached)).toBe(false);
  const linux = machine({ platform: "linux", programs: [] });
  const status = await linux.docker.status();
  expect(status).toEqual({ state: "stopped", canStart: false, detail: "Docker is not running. Start it to run pentests." });
  expect(dockerStartLabel(status, false)).toBe("Start Docker");
});

test("the Pentests page shows a button that names what it starts", () => {
  const notice = (docker: PentestSetup["docker"]) => renderToStaticMarkup(createElement(PentestNotice, {
    setup: { ready: false, docker, sandbox: { state: "unknown", detail: "" }, model: { ok: true, detail: "", priced: true } }, onChange: () => {},
  }));
  const stopped = notice({ state: "stopped", canStart: true, starts: "Docker Desktop", detail: "Docker is not running. Start Docker Desktop to run pentests." });
  expect(stopped).toContain("Start Docker Desktop</button>");
  expect(notice({ state: "stopped", canStart: true, detail: "Docker is not running." })).toContain("Start Docker</button>");
  // Nothing to start: no button that starts anything, and for a missing Docker only the link to get it.
  const cannot = notice({ state: "stopped", canStart: false, detail: "Docker is not running. Start it to run pentests." });
  expect(cannot).not.toMatch(/Start Docker/);
  expect(cannot).toContain("Check again");
  expect(notice({ state: "missing", canStart: false, detail: "Docker isn't installed." })).toContain("Get Docker");
});

test("a program started on its own is not waited for, keeps running, and a program that cannot start is reported", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-detached-"));
  roots.push(root);
  const marker = join(root, "ran.txt");
  const before = Date.now();
  // The program writes its file after a pause: if it were waited for, this would take that long.
  const result = await runCommand(process.execPath, ["-e", `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"), 1500)`], { detached: true });
  expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
  expect(Date.now() - before).toBeLessThan(1400);
  for (let wait = 0; wait < 100 && !(await Bun.file(marker).exists()); wait++) await Bun.sleep(100);
  expect(await readFile(marker, "utf8")).toBe("ran");
  const missing = await runCommand(join(root, "no-such-program"), [], { detached: true });
  expect(missing.code).not.toBe(0);
  expect(missing.stderr).not.toBe("");
});
