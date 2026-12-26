import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Docker, type CommandRunner, type DockerHost } from "../src/harnesses/pentest/docker";
import { IMAGE_SPECS, imageTag, localImage } from "../src/harnesses/pentest/images";
import { LocalWorkspace } from "../src/core/workspace";
import {
  classifyDockerFailure, decodeConsoleText, describeDockerHost, diagnose, formatBytes, inspectDocker, inspectWsl, parseWslStatus, systemHost, withoutCredentials, withoutSecrets,
  type DoctorHost, type DoctorInput, type RawResult,
} from "../src/core/doctor";
import { diagnoseInstall } from "../src/core/doctor-install";
import { DATA_VERSION } from "../src/core/migrations";
import { CHECK_GROUPS, blocks, checksOf, countsLine, headline, originLabel, renderReport, summarize, verdict, type DoctorCheck, type DoctorReport } from "../src/shared/doctor";
import { DOCKER_INSTALL_URL } from "../src/shared/pentest";
import { runCli } from "../src/cli/run";
import { parseCli, validateCli, commandName, helpFor, help } from "../src/cli/args";
import { renderDoctor } from "../src/cli/doctor";
import { makeLink, needsPosix, needsSymlink } from "./platform";

const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const temporary = async (name = "doctor") => { const root = await mkdtemp(join(tmpdir(), `omniwarrant-${name}-`)); roots.push(root); return root; };

/* ── Fakes: what Docker and the machine would answer ── */

type Answer = { code?: number; stdout?: string; stderr?: string };
const SERVER = (extra: Record<string, unknown> = {}, context = "desktop-linux") => JSON.stringify({
  Client: { Version: "27.5.1", Context: context },
  Server: { Platform: { Name: "Docker Desktop 4.37.1" }, Version: "27.5.1", Os: "linux", Arch: "amd64", ...extra },
});
/** Answers a docker command by the start of its arguments; an unknown command fails like a missing one. */
function fakeDocker(answers: Record<string, Answer>, host: Partial<DockerHost> = {}) {
  const calls: string[] = [];
  const run: CommandRunner = async (_command, args) => {
    const key = args.join(" ");
    calls.push(key);
    const found = Object.entries(answers).find(([prefix]) => key.startsWith(prefix))?.[1];
    return found ? { code: found.code ?? 0, stdout: found.stdout ?? "", stderr: found.stderr ?? "" } : { code: 1, stdout: "", stderr: "unexpected command" };
  };
  return { docker: new Docker(run, { platform: "linux", exists: () => false, ...host }), calls };
}
const RUNNING: Record<string, Answer> = {
  "--version": { stdout: "Docker version 27.5.1, build 9f9e405\n" },
  "version --format {{json .}}": { stdout: SERVER() },
  "buildx version": { stdout: "github.com/docker/buildx v0.19.3 1b2c3d\n" },
  "context inspect": { stdout: "unix:///var/run/docker.sock\n" },
};
const NOWHERE: RawResult = { started: false, code: -1, stdout: new Uint8Array(), stderr: new Uint8Array() };
function fakeHost(overrides: Partial<DoctorHost> = {}): DoctorHost {
  return {
    platform: "linux", arch: "x64", release: "6.8.0-generic", env: {},
    exists: path => path === "/var/run/docker.sock", entry: async () => "directory", freeBytes: async () => 50 * 2 ** 30, canWrite: async () => true,
    run: async () => NOWHERE, ...overrides,
  };
}
const bytes = (text: string, encoding: "utf16le" | "utf8" = "utf8") => new Uint8Array(Buffer.from(text, encoding));
const ok = (text: string, encoding: "utf16le" | "utf8" = "utf8", code = 0): RawResult => ({ started: true, code, stdout: bytes(text, encoding), stderr: new Uint8Array() });
const find = (checks: DoctorCheck[], id: string) => checks.find(item => item.id === id);

function baseInput(overrides: Partial<DoctorInput> = {}): DoctorInput {
  return {
    version: "9.9.9", runtime: "Bun test", packaged: false, home: "/data/.omniwarrant", homeOrigin: "default",
    settings: { provider: "openai", model: "gpt-test", workers: 32, maxScanUsd: 50, steps: 20, context: "", port: 6969 },
    saved: [], ignored: [], credentials: { count: 0 }, port: { value: 6969, origin: "default", occupant: "free" },
    providers: [{ id: "openai", ready: true, detail: "OPENAI_API_KEY is configured in the environment.", credentialSource: "environment" }],
    engine: { root: ENGINE, embedded: false }, ...overrides,
  };
}

/* ── Reading what other programs print ── */

describe("reading what other programs print", () => {
  test("wsl.exe's UTF-16 is decoded, with or without a byte-order mark, and UTF-8 is left alone", () => {
    const text = "Version par défaut : 2\r\nhttps://aka.ms/enablevirtualization";
    expect(decodeConsoleText(bytes(text, "utf16le"))).toBe(text);
    expect(decodeConsoleText(new Uint8Array([0xff, 0xfe, ...bytes(text, "utf16le")]))).toBe(text);
    expect(decodeConsoleText(bytes(text))).toBe(text);
    expect(decodeConsoleText(new Uint8Array())).toBe("");
  });

  test("an address never shows the user name and password in front of its host", () => {
    expect(describeDockerHost("tcp://admin:s3cret@docker.example.test:2376")).toBe("tcp://docker.example.test:2376");
    expect(describeDockerHost("ssh://deploy@build.example.test")).toBe("ssh://build.example.test");
    expect(describeDockerHost("unix:///var/run/docker.sock")).toBe("unix:///var/run/docker.sock");
    expect(withoutCredentials("failed to connect to tcp://u:p@h:1 and https://x:y@z/")).toBe("failed to connect to tcp://h:1 and https://z/");
    expect(describeDockerHost("unix:///var/run/docker.sock\u001b[31m\n\u0007")).not.toMatch(/[\u0000-\u001f]/);
  });

  test("a web address loses what follows its question mark, where an access token is sometimes put", () => {
    expect(withoutSecrets("Lab at https://u:p@llm.example.test/v1?token=abc#frag and http://127.0.0.1:9/x")).toBe("Lab at https://llm.example.test/v1 and http://127.0.0.1:9/x");
  });

  test("a stopped engine is told from a refused account and from a silence", () => {
    expect(classifyDockerFailure("permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock", 1)).toBe("permission");
    expect(classifyDockerFailure("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?", 1)).toBe("not-running");
    expect(classifyDockerFailure("", -1)).toBe("silent");
    expect(classifyDockerFailure("", 1)).toBe("not-running");
  });

  test("WSL's status is read without depending on the language it is printed in", () => {
    const english = "Default Distribution: Ubuntu\nDefault Version: 2\n";
    expect(parseWslStatus(english)).toEqual({ virtualization: false, defaultVersion: 2 });
    expect(parseWslStatus("Version par défaut : 1")).toEqual({ virtualization: false, defaultVersion: 1 });
    // The address Windows prints when WSL 2 cannot start, in French here as printed on a real machine.
    const french = "Version par défaut : 2\nWSL2 ne peut pas démarrer, car la virtualisation n’est pas activée sur cet ordinateur.\nPour plus d’informations, visitez https://aka.ms/enablevirtualization";
    expect(parseWslStatus(french)).toEqual({ virtualization: true, defaultVersion: 2 });
    expect(parseWslStatus("")).toEqual({ virtualization: false });
  });

  test("sizes are written for people", () => {
    expect(formatBytes(3 * 2 ** 30)).toBe("3.0 GB");
    expect(formatBytes(500 * 2 ** 20)).toBe("500 MB");
    expect(formatBytes(2048)).toBe("2 KB");
  });
});

/* ── Docker ── */

describe("Docker", () => {
  test("a machine with no Docker command gets one problem that links to Docker and blocks pentests, and nothing else is guessed", async () => {
    const { docker, calls } = fakeDocker({});
    const result = await inspectDocker(docker, fakeHost());
    expect(result).toMatchObject({ installed: false, usable: false });
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]).toMatchObject({ id: "docker.cli", status: "fail", blocks: ["pentests"] });
    expect(result.checks[0]!.fix).toContain(DOCKER_INSTALL_URL);
    // Only the lookup ran. Nothing was installed or started.
    expect(calls.every(call => call === "--version")).toBe(true);
  });

  test("Docker Desktop that is installed but not yet on the PATH is not called missing", async () => {
    const { docker } = fakeDocker({});
    const host = fakeHost({ platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, exists: path => path.includes("Docker Desktop.exe") });
    const result = await inspectDocker(docker, host);
    expect(result.checks[0]!.detail).toContain("is installed, but the docker command is not on this program's PATH");
    expect(result.checks[0]!.fix).toContain("new terminal");
  });

  test("a working Docker is described by its command, engine, buildx and the way it is reached", async () => {
    const { docker } = fakeDocker(RUNNING);
    const { checks, usable } = await inspectDocker(docker, fakeHost());
    expect(usable).toBe(true);
    expect(checks.map(item => [item.id, item.status])).toEqual([["docker.cli", "ok"], ["docker.daemon", "ok"], ["docker.buildx", "ok"], ["docker.socket", "info"]]);
    expect(find(checks, "docker.cli")!.detail).toContain("Docker version 27.5.1");
    expect(find(checks, "docker.daemon")!.detail).toContain("engine 27.5.1");
    expect(find(checks, "docker.daemon")!.detail).toContain("linux/amd64");
    expect(find(checks, "docker.buildx")!.detail).toContain("v0.19.3");
    expect(find(checks, "docker.socket")!.detail).toContain('context "desktop-linux" at unix:///var/run/docker.sock');
  });

  test("a stopped engine says what Docker said and how to start it, and names the runtime that can be started", async () => {
    const stopped = { ...RUNNING, "version --format {{json .}}": { code: 1, stdout: JSON.stringify({ Client: { Version: "27.5.1", Context: "orbstack" }, Server: null }), stderr: "Cannot connect to the Docker daemon at unix:///Users/someone/.orbstack/run/docker.sock. Is the docker daemon running?" }, "version --format {{.Server.Version}}": { code: 1 } };
    const { docker } = fakeDocker(stopped, { platform: "darwin", exists: path => path === "/Applications/OrbStack.app" });
    const { checks, usable } = await inspectDocker(docker, fakeHost({ platform: "darwin" }));
    const engine = find(checks, "docker.daemon")!;
    expect(usable).toBe(false);
    expect(engine).toMatchObject({ status: "fail", blocks: ["pentests"] });
    expect(engine.detail).toContain("Start OrbStack");
    expect(engine.detail).toContain("Docker said: Cannot connect to the Docker daemon");
    expect(engine.fix).toContain("Pentests page");
    expect(find(checks, "docker.socket")!.detail).toContain('context "orbstack"');
  });

  test("an engine that answers in a form the check does not read is taken at its word", async () => {
    const odd = { ...RUNNING, "version --format {{json .}}": { stdout: "not json at all" }, "version --format {{.Server.Version}}": { stdout: "27.5.1\n" } };
    const { checks, usable } = await inspectDocker(fakeDocker(odd).docker, fakeHost());
    expect(usable).toBe(true);
    expect(find(checks, "docker.daemon")).toMatchObject({ status: "ok", detail: "Answering: Docker 27.5.1." });
  });

  test("an account that may not use Docker is told to join the docker group, not to start Docker", async () => {
    const refused = { ...RUNNING, "version --format {{json .}}": { code: 1, stderr: "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock" }, "version --format {{.Server.Version}}": { code: 1 } };
    const { checks } = await inspectDocker(fakeDocker(refused).docker, fakeHost());
    const engine = find(checks, "docker.daemon")!;
    expect(engine.detail).toContain("this account may not use it");
    expect(engine.fix).toContain("docker group");
  });

  test("on Windows a stopped engine points at Docker Desktop", async () => {
    const stopped = { ...RUNNING, "version --format {{json .}}": { code: 1, stderr: "failed to connect to the docker API at npipe:////./pipe/docker_engine: open //./pipe/docker_engine: The system cannot find the file specified." }, "version --format {{.Server.Version}}": { code: 1 } };
    const { checks } = await inspectDocker(fakeDocker(stopped, { platform: "win32" }).docker, fakeHost({ platform: "win32" }));
    expect(find(checks, "docker.daemon")!.fix).toContain("Start Docker Desktop");
  });

  test("an engine that runs Windows containers is a problem, because the sandbox is Linux", async () => {
    const windows = { ...RUNNING, "version --format {{json .}}": { stdout: SERVER({ Os: "windows" }) } };
    const { checks, usable } = await inspectDocker(fakeDocker(windows).docker, fakeHost({ platform: "win32" }));
    expect(usable).toBe(false);
    expect(find(checks, "docker.daemon")).toMatchObject({ status: "fail", blocks: ["pentests"] });
    expect(find(checks, "docker.daemon")!.fix).toContain("Linux containers");
  });

  test("a missing buildx is a warning with the way to install it, and does not block anything", async () => {
    const answers = { ...RUNNING, "buildx version": { code: 1, stderr: "docker: 'buildx' is not a docker command." } };
    const { checks, usable } = await inspectDocker(fakeDocker(answers).docker, fakeHost());
    expect(usable).toBe(true);
    expect(find(checks, "docker.buildx")).toMatchObject({ status: "warn" });
    expect(find(checks, "docker.buildx")!.blocks).toBeUndefined();
    expect(find(checks, "docker.buildx")!.fix).toContain("buildx plugin");
  });

  test("the socket the pentest engine mounts is checked on a Linux host, and left alone where it lives in a virtual machine", async () => {
    // Rootless Docker keeps its socket under /run/user/<id>/, and the engine's container mounts /var/run/docker.sock.
    const rootless: Record<string, Answer> = { ...RUNNING, "version --format {{json .}}": { stdout: SERVER({}, "rootless") }, "context inspect": { stdout: "unix:///run/user/1000/docker.sock\n" } };
    const missing = fakeHost({ exists: () => false });
    const warned = find((await inspectDocker(fakeDocker(rootless).docker, missing)).checks, "docker.socket")!;
    expect(warned).toMatchObject({ status: "warn" });
    expect(warned.detail).toContain("/var/run/docker.sock does not exist");
    expect(warned.detail).toContain('context "rootless" at unix:///run/user/1000/docker.sock');
    // Docker Desktop, OrbStack and Colima provide the path inside their own machine; WSL 2 reaches Docker Desktop that way.
    const quiet = async (host: DoctorHost, answers = rootless) => find((await inspectDocker(fakeDocker(answers).docker, host)).checks, "docker.socket")!.status;
    expect(await quiet(fakeHost({ platform: "darwin", exists: () => false }))).toBe("info");
    expect(await quiet(fakeHost({ release: "5.15.153.1-microsoft-standard-WSL2", exists: () => false }))).toBe("info");
    expect(await quiet(fakeHost({ env: { DOCKER_HOST: "unix:///run/user/1000/docker.sock" }, exists: () => false }))).toBe("info");
    expect(await quiet(missing, RUNNING)).toBe("info");
    expect(await quiet(fakeHost({ exists: path => path === "/var/run/docker.sock" }))).toBe("info");
  });

  test("DOCKER_HOST is shown without any user name or password", async () => {
    const host = fakeHost({ env: { DOCKER_HOST: "tcp://admin:hunter2@docker.example.test:2376" } });
    const { checks } = await inspectDocker(fakeDocker(RUNNING).docker, host);
    const text = JSON.stringify(checks);
    expect(text).toContain("tcp://docker.example.test:2376");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("admin");
  });

  test("an error message that carries credentials never reaches the report", async () => {
    const leaky = { ...RUNNING, "version --format {{json .}}": { code: 1, stderr: "Cannot connect to the Docker daemon at tcp://admin:hunter2@docker.example.test:2376. Is the docker daemon running?" }, "version --format {{.Server.Version}}": { code: 1 } };
    const { checks } = await inspectDocker(fakeDocker(leaky).docker, fakeHost());
    expect(JSON.stringify(checks)).not.toContain("hunter2");
    expect(find(checks, "docker.daemon")!.detail).toContain("tcp://docker.example.test:2376");
  });
});

/* ── WSL 2 ── */

describe("WSL 2", () => {
  const FRENCH_OFF = "Version par défaut : 2\r\nWSL1 n’est pas pris en charge avec votre configuration d’ordinateur actuelle.\r\n\r\nWSL2 ne peut pas démarrer, car la virtualisation n’est pas activée sur cet ordinateur.\r\nPour plus d’informations, visitez https://aka.ms/enablevirtualization\r\n";

  test("WSL 2 that cannot start because virtualization is off is a problem while Docker is not working, and only a fact once it is", async () => {
    const host = fakeHost({ platform: "win32", run: async () => ok(FRENCH_OFF, "utf16le") });
    const failing = await inspectWsl(host, false);
    expect(failing[0]).toMatchObject({ id: "wsl.status", status: "fail", blocks: ["pentests"] });
    expect(failing[0]!.detail).toContain("virtualization is not enabled");
    expect(failing[0]!.fix).toContain("Virtual Machine Platform");
    const working = await inspectWsl(host, true);
    expect(working[0]!.status).toBe("info");
    expect(blocks(working[0]!, "pentests")).toBe(false);
  });

  test("wsl.exe is asked for UTF-8 and answered in either encoding", async () => {
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    const host = fakeHost({ platform: "win32", run: async (_command, _args, options) => { seen.push(options.env); return ok("Default Version: 2\n"); } });
    await inspectWsl(host, false);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(env => env?.WSL_UTF8 === "1")).toBe(true);
  });

  test("a healthy WSL 2 is reported with its version, in whatever language it answers", async () => {
    const host = fakeHost({
      platform: "win32",
      run: async (_command, args) => args[0] === "--version" ? ok("Version WSL : 2.3.26.0\r\nVersion du noyau : 5.15\r\n", "utf16le") : ok("Version par défaut : 2\r\n", "utf16le"),
    });
    const [item] = await inspectWsl(host, false);
    expect(item).toMatchObject({ status: "ok" });
    expect(item!.detail).toContain("2 is its default version");
    expect(item!.detail).toContain("2.3.26.0");
  });

  test("a machine without wsl.exe, a default of WSL 1 and an error exit are each a warning with a way out", async () => {
    expect((await inspectWsl(fakeHost({ platform: "win32" }), false))[0]).toMatchObject({ status: "warn" });
    expect((await inspectWsl(fakeHost({ platform: "win32" }), false))[0]!.fix).toContain("wsl --install --no-distribution");
    expect((await inspectWsl(fakeHost({ platform: "win32" }), true))[0]!.status).toBe("info");
    const one = fakeHost({ platform: "win32", run: async () => ok("Default Version: 1\n") });
    expect((await inspectWsl(one, false))[0]).toMatchObject({ status: "warn" });
    expect((await inspectWsl(one, false))[0]!.fix).toContain("wsl --set-default-version 2");
    const broken = fakeHost({ platform: "win32", run: async () => ok("Something went wrong\n", "utf8", 1) });
    const [item] = await inspectWsl(broken, false);
    expect(item).toMatchObject({ status: "warn" });
    expect(item!.detail).toContain("Something went wrong");
  });

  test("WSL is looked at only on Windows", async () => {
    let asked = 0;
    const run = async () => { asked++; return NOWHERE; };
    const { docker } = fakeDocker(RUNNING);
    const linux = await diagnose(baseInput(), docker, fakeHost({ run }));
    expect(checksOf(linux, "wsl")).toEqual([]);
    expect(asked).toBe(0);
    const windows = await diagnose(baseInput(), fakeDocker(RUNNING).docker, fakeHost({ platform: "win32", run }));
    expect(checksOf(windows, "wsl")).toHaveLength(1);
    expect(asked).toBeGreaterThan(0);
  });
});

/* ── The data folder, the port, the engine and the images ── */

describe("the data folder", () => {
  const real = (overrides: Partial<DoctorHost> = {}) => ({ ...systemHost(), platform: "linux" as const, release: "6.8.0", env: {}, run: async () => NOWHERE, ...overrides });
  const checksFor = async (input: Partial<DoctorInput>, host: DoctorHost) => (await diagnose(baseInput(input), fakeDocker(RUNNING).docker, host)).checks;

  test("a folder that exists and can be written to is fine, and checking it leaves nothing behind", async () => {
    const home = await temporary();
    const checks = await checksFor({ home }, real());
    expect(find(checks, "data.folder")).toMatchObject({ status: "ok" });
    expect(find(checks, "data.folder")!.detail).toContain("the default folder");
    expect(find(checks, "data.disk")!.status).toBe("ok");
    expect(await readdir(home)).toEqual([]);
  });

  test("a folder that is not made yet is a fact, as long as it can be made", async () => {
    const parent = await temporary();
    const home = join(parent, "later", "deeper");
    const checks = await checksFor({ home, homeOrigin: "environment" }, real());
    expect(find(checks, "data.folder")).toMatchObject({ status: "info" });
    expect(find(checks, "data.folder")!.detail).toContain("set by OMNIWARRANT_HOME");
    expect(await readdir(parent)).toEqual([]);
    const refused = await checksFor({ home }, real({ canWrite: async () => false }));
    expect(find(refused, "data.folder")).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
  });

  test("a file where the folder should be, a folder that cannot be written and a link are problems", async () => {
    const parent = await temporary();
    const file = join(parent, "file");
    await writeFile(file, "x");
    expect(find(await checksFor({ home: file }, real()), "data.folder")).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
    expect(find(await checksFor({ home: file }, real()), "data.folder")!.detail).toContain("is a file");
    const locked = await checksFor({ home: parent, homeOrigin: "command line" }, real({ canWrite: async () => false }));
    expect(find(locked, "data.folder")).toMatchObject({ status: "fail" });
    expect(find(locked, "data.folder")!.detail).toContain("set with --home");
  });

  needsSymlink("a link is refused as a data folder, as the storage code refuses it", async () => {
    const parent = await temporary();
    await mkdir(join(parent, "real"));
    await makeLink(join(parent, "real"), join(parent, "link"));
    const checks = await checksFor({ home: join(parent, "link") }, real());
    expect(find(checks, "data.folder")).toMatchObject({ status: "fail" });
    expect(find(checks, "data.folder")!.detail).toContain("is a link");
  });

  test("the free disk space is a fact, a warning when low and a problem when almost gone", async () => {
    const at = async (free: number | undefined) => find(await checksFor({}, fakeHost({ freeBytes: async () => free })), "data.disk")!;
    expect(await at(5 * 2 ** 30)).toMatchObject({ status: "ok" });
    expect(await at(500 * 2 ** 20)).toMatchObject({ status: "warn", fix: "Free some disk space." });
    expect(await at(50 * 2 ** 20)).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
    expect(await at(undefined)).toMatchObject({ status: "info" });
  });

  test("a data folder on a Windows drive seen from WSL 2 is called slow", async () => {
    const inWsl = fakeHost({ release: "5.15.153.1-microsoft-standard-WSL2" });
    expect(find(await checksFor({ home: "/mnt/c/Users/someone/.omniwarrant" }, inWsl), "data.mount")).toMatchObject({ status: "warn" });
    expect(find(await checksFor({ home: "/home/someone/.omniwarrant" }, inWsl), "data.mount")).toBeUndefined();
    expect(find(await checksFor({ home: "/mnt/c/Users/someone/.omniwarrant" }, fakeHost()), "data.mount")).toBeUndefined();
  });

  test("saved settings that this version cannot use are named, and an unreadable settings file is a problem that blocks", async () => {
    const warned = await checksFor({ ignored: ["steps", "workers"], saved: ["port"] }, fakeHost());
    expect(find(warned, "data.settings")).toMatchObject({ status: "warn" });
    expect(find(warned, "data.settings")!.detail).toContain("steps, workers");
    const broken = await checksFor({ settings: undefined, settingsError: "Saved OmniWarrant settings are invalid. Fix /x/settings.json, or delete it to start again with the default settings." }, fakeHost());
    expect(find(broken, "data.settings")).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
    expect(find(broken, "data.settings")!.detail).toContain("settings.json");
  });

  test("the file of saved keys is checked for its readability and its keys are only counted", async () => {
    const counted = await checksFor({ credentials: { count: 2 } }, fakeHost());
    expect(find(counted, "data.credentials")).toMatchObject({ status: "ok" });
    expect(find(counted, "data.credentials")!.detail).toContain("2 provider keys are saved. Their values are never shown.");
    const unreadable = await checksFor({ credentials: { count: 0, error: "Saved credentials must have owner-only permissions (chmod 600)." } }, fakeHost());
    expect(find(unreadable, "data.credentials")).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
  });
});

describe("the data version", () => {
  const versionCheck = async (data: DoctorInput["data"]) => find((await diagnose(baseInput({ data }), fakeDocker(RUNNING).docker, fakeHost())).checks, "data.version");

  test("a folder at the version this copy reads is fine, and the last conversion is mentioned", async () => {
    expect(await versionCheck({ version: 1, supported: 1 })).toMatchObject({ status: "ok", detail: "The data folder is at data version 1; this copy reads up to 1." });
    expect((await versionCheck({ version: 1, supported: 1, converted: 5, convertedAt: "2026-12-20T10:00:00.000Z" }))!.detail).toContain("The last update converted 5 files, each kept beside the new one as a .bak copy.");
    expect((await versionCheck({ version: 1, supported: 1, converted: 1 }))!.detail).toContain("converted 1 file,");
  });

  test("data written by a newer OmniWarrant is a problem that stops scans and pentests, with the way out", async () => {
    const newer = await versionCheck({ version: 4, supported: 1 });
    expect(newer).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
    expect(newer!.detail).toContain("A newer OmniWarrant has updated this storage directory (data version 4)");
    expect(newer!.fix).toContain("--home");
  });

  test("no marker to read means no row, rather than a guess", async () => {
    expect(await versionCheck(undefined)).toBeUndefined();
  });
});

describe("the dashboard port", () => {
  const portCheck = async (port: DoctorInput["port"]) => find((await diagnose(baseInput({ port }), fakeDocker(RUNNING).docker, fakeHost())).checks, "port")!;

  test("a free port is fine, one used by another program is a problem with a port to try instead, and this dashboard on it is fine", async () => {
    expect(await portCheck({ value: 6969, origin: "default", occupant: "free" })).toMatchObject({ status: "ok" });
    const taken = await portCheck({ value: 6969, origin: "default", occupant: "other" });
    expect(taken).toMatchObject({ status: "fail", blocks: ["pentests"] });
    expect(taken.fix).toContain("omniwarrant config set port 7070");
    expect((await portCheck({ value: 7070, origin: "file", occupant: "other" })).fix).toContain("omniwarrant config set port 6969");
    expect(await portCheck({ value: 6969, origin: "default", occupant: "this dashboard", runningPort: 6969 })).toMatchObject({ status: "ok" });
  });

  test("a saved port that differs from the running one says when it takes effect", async () => {
    const moved = await portCheck({ value: 7001, origin: "file", occupant: "free", runningPort: 6969 });
    expect(moved.detail).toBe("Port 7001 is free for the dashboard. This dashboard runs on port 6969; the saved port applies the next time it starts.");
    const other = await portCheck({ value: 7001, origin: "file", occupant: "this dashboard", runningPort: 6969 });
    expect(other.detail).toBe("An OmniWarrant dashboard answers on port 7001, and this one runs on port 6969.");
    expect((await portCheck({ value: 6969, origin: "default", occupant: "this dashboard", runningPort: 6969 })).detail).toBe("The dashboard is running on port 6969.");
  });
});

describe("the sandbox and the engine", () => {
  const tags = Object.fromEntries(IMAGE_SPECS.map(spec => [spec.name, localImage(spec.name, imageTag(ENGINE, spec))]));

  test("each sandbox image is present or not yet built, and a missing one is only a fact", async () => {
    const { docker, calls } = fakeDocker({ ...RUNNING, [`image inspect --format {{.Id}} ${tags.runner}`]: {}, "image inspect": { code: 1, stderr: "No such image" } });
    const report = await diagnose(baseInput({ engine: { root: ENGINE, embedded: false } }), docker, fakeHost());
    expect(find(report.checks, "sandbox.runner")).toMatchObject({ status: "ok" });
    expect(find(report.checks, "sandbox.agent")).toMatchObject({ status: "info" });
    expect(find(report.checks, "sandbox.agent")!.detail).toContain("prepared automatically before the first pentest");
    expect(find(report.checks, "sandbox.proxy")).toMatchObject({ status: "info" });
    expect(report.pentestsReady).toBe(true);
    // Images are looked up with `image inspect` and nothing is built or pulled.
    expect(calls.filter(call => /^(build|pull|run|rm|rmi|start|stop)\b/.test(call))).toEqual([]);
  });

  test("with Docker not answering the images are not looked for", async () => {
    const report = await diagnose(baseInput({ engine: { root: ENGINE, embedded: false } }), fakeDocker({}).docker, fakeHost());
    expect(find(report.checks, "sandbox.runner")!.detail).toContain("Docker is not answering");
  });

  test("the engine's files are found, unpacked later from a standalone program, or missing", async () => {
    const at = async (engine: DoctorInput["engine"]) => find((await diagnose(baseInput({ engine }), fakeDocker(RUNNING).docker, fakeHost())).checks, "engine")!;
    expect(await at({ root: ENGINE, embedded: false })).toMatchObject({ status: "ok" });
    expect(await at({ embedded: true })).toMatchObject({ status: "info" });
    expect(await at({ embedded: false })).toMatchObject({ status: "fail", blocks: ["pentests"] });
  });

  test("what the dashboard knows about the sandbox is shown: a failed preparation is a problem, one in progress is a fact", async () => {
    const failed = await diagnose(baseInput({ sandbox: { state: "failed", detail: "Could not prepare the egress proxy. Docker reported an error." } }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(failed.checks, "sandbox.prepare")).toMatchObject({ status: "fail", blocks: ["pentests"] });
    expect(failed.pentestsReady).toBe(false);
    expect(failed.scansReady).toBe(true);
    const busy = await diagnose(baseInput({ sandbox: { state: "preparing", detail: "Building the pentest engine: step 3 of 9" } }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(busy.checks, "sandbox.prepare")).toMatchObject({ status: "info" });
    expect(busy.pentestsReady).toBe(true);
    const idle = await diagnose(baseInput({ sandbox: { state: "ready", detail: "Ready" } }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(idle.checks, "sandbox.prepare")).toBeUndefined();
  });
});

describe("providers and updates", () => {
  test("a connected provider is named by its label, never by a key, and pentests need one of the providers that can run them", async () => {
    const providers = [
      { id: "claude-code" as const, ready: true, detail: "Signed in to Claude Code." },
      { id: "openai" as const, ready: false, detail: "Connect an API key in OmniWarrant setup or set the provider environment variable." },
    ];
    const report = await diagnose(baseInput({ providers }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(report.checks, "providers.connected")).toMatchObject({ status: "ok", detail: "Connected: Claude Code." });
    expect(find(report.checks, "providers.pentest")).toMatchObject({ status: "ok", detail: "Pentests can run on Claude Code." });
    expect(report.scansReady).toBe(true);
    const none = await diagnose(baseInput({ providers: [providers[1]!] }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(none.checks, "providers.pentest")).toMatchObject({ status: "warn", blocks: ["pentests"] });
    expect(find(none.checks, "providers.pentest")!.detail).toContain("Claude Code, Codex or a custom OpenAI-compatible endpoint");
    expect(none.pentestsReady).toBe(false);
    // Anthropic's API runs pentests, with the others that do.
    const claude = await diagnose(baseInput({ providers: [{ id: "anthropic" as const, ready: true, detail: "ANTHROPIC_API_KEY is configured in the environment." }] }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(claude.checks, "providers.pentest")).toMatchObject({ status: "ok", detail: "Pentests can run on Anthropic API." });
    const custom = await diagnose(baseInput({ providers: [{ id: "custom:00000000-0000-4000-8000-000000000001", ready: true, detail: "Lab at https://llm.example.test/v1" }] }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(custom.checks, "providers.pentest")).toMatchObject({ status: "ok" });
  });

  test("a custom endpoint's address is shown without a user name, a password or a token", async () => {
    const providers = [{ id: "custom:00000000-0000-4000-8000-000000000002" as const, ready: true, detail: "Lab at https://user:pw@llm.example.test/v1?api_key=sk-test-in-the-address" }];
    const report = await diagnose(baseInput({ providers }), fakeDocker(RUNNING).docker, fakeHost());
    expect(report.providers[0]!.detail).toBe("Lab at https://llm.example.test/v1");
    expect(JSON.stringify(report)).not.toContain("sk-test-in-the-address");
  });

  test("no provider at all is a problem that stops scans and pentests", async () => {
    const report = await diagnose(baseInput({ providers: [{ id: "openai", ready: false, detail: "Set OPENAI_API_KEY." }] }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(report.checks, "providers.connected")).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
    expect(report).toMatchObject({ scansReady: false, pentestsReady: false, ok: false });
    expect(verdict(report)[0]).toBe("Scans cannot start yet: Model provider.");
  });

  test("with no update source or signing key the report says nothing is looked for, and what is turned on is stated as it is", async () => {
    const update = { current: "9.9.9", available: false, configured: false, keys: [], canInstall: false, reason: "Updates are off: this copy of OmniWarrant has no release repository and no signing key yet, so it neither looks for updates nor installs one.", automatic: false, state: "idle" as const };
    const report = await diagnose(baseInput({ update }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(report.checks, "updates.source")!.detail).toContain("neither looks for updates nor installs one");
    expect(find(report.checks, "updates.key")!.detail).toContain("the installer refuses unsigned archives");
    expect(find(report.checks, "updates.automatic")!.detail).toContain("Off (the default)");
    const on = await diagnose(baseInput({ update: { ...update, configured: true, repository: "owner/name", keys: ["a".repeat(64)], available: true, latest: "10.0.0", canInstall: true }, settings: { ...baseInput().settings!, updateCheck: true } }), fakeDocker(RUNNING).docker, fakeHost());
    expect(find(on.checks, "updates.automatic")!.detail).toContain("This doctor never does.");
    expect(find(on.checks, "updates.available")!.detail).toContain("Version 10.0.0 was found at the last check");
    expect(find(on.checks, "updates.key")!.detail).toContain("aaaaaaaa aaaaaaaa");
    const off = await diagnose(baseInput({ update, settings: { ...baseInput().settings!, updateCheck: true } }), fakeDocker(RUNNING).docker, fakeHost({ env: { OMNIWARRANT_NO_UPDATE_CHECK: "1" } }));
    expect(find(off.checks, "updates.automatic")!.detail).toContain("OMNIWARRANT_NO_UPDATE_CHECK=1");
  });
});

/* ── Where each setting comes from ── */

describe("where each setting comes from", () => {
  test("a value is from the settings file, the environment or the default, and the variable is named", async () => {
    const input = baseInput({
      saved: ["workers", "port", "context"], port: { value: 7001, origin: "file", occupant: "free" }, homeOrigin: "environment",
      settings: { provider: "openai", model: "gpt-from-env", workers: 3, maxScanUsd: 50, steps: 20, context: "private words about my company", reasoning: "high", port: 7001 },
    });
    const report = await diagnose(input, fakeDocker(RUNNING).docker, fakeHost({ env: { OPENAI_MODEL: "gpt-from-env", OPENAI_REASONING_EFFORT: "high" } }));
    const row = (key: string) => report.settings.find(setting => setting.key === key)!;
    expect(row("data folder")).toMatchObject({ origin: "environment", variable: "OMNIWARRANT_HOME" });
    expect(row("workers")).toMatchObject({ value: "3", origin: "file" });
    expect(row("steps")).toMatchObject({ value: "20", origin: "default" });
    expect(row("model")).toMatchObject({ value: "gpt-from-env", origin: "environment", variable: "OPENAI_MODEL" });
    expect(row("reasoning")).toMatchObject({ value: "high", origin: "environment", variable: "OPENAI_REASONING_EFFORT" });
    expect(row("dashboard port")).toMatchObject({ value: "7001", origin: "file" });
    expect(row("provider")).toMatchObject({ origin: "default" });
    // The text of the instructions is the user's own and is never listed.
    expect(row("system instructions")).toMatchObject({ value: "30 characters", origin: "file" });
    expect(JSON.stringify(report)).not.toContain("private words");
    expect(originLabel(row("model"))).toBe("environment (OPENAI_MODEL)");
    expect(originLabel(row("workers"))).toBe("settings file");
  });

  test("a saved model wins over the environment, the command line port is named, and the update kill switch shows as the environment", async () => {
    const input = baseInput({ saved: ["model"], port: { value: 7070, origin: "command line", occupant: "free" } });
    const report = await diagnose(input, fakeDocker(RUNNING).docker, fakeHost({ env: { OPENAI_MODEL: "gpt-ignored", OMNIWARRANT_NO_UPDATE_CHECK: "1" } }));
    const row = (key: string) => report.settings.find(setting => setting.key === key)!;
    expect(row("model")).toMatchObject({ origin: "file" });
    expect(row("dashboard port")).toMatchObject({ value: "7070", origin: "command line" });
    expect(row("automatic update check")).toMatchObject({ value: "off", origin: "environment", variable: "OMNIWARRANT_NO_UPDATE_CHECK" });
  });

  test("counting the size of each part of a request shows as on until the settings file turns it off", async () => {
    const row = async (input: DoctorInput) => (await diagnose(input, fakeDocker(RUNNING).docker, fakeHost())).settings.find(setting => setting.key === "pentest usage request sizes")!;
    expect(await row(baseInput())).toMatchObject({ value: "on", origin: "default" });
    expect(await row(baseInput({ saved: ["contextSizes"], settings: { ...baseInput().settings!, contextSizes: true } }))).toMatchObject({ value: "on", origin: "file" });
    expect(await row(baseInput({ saved: ["contextSizes"], settings: { ...baseInput().settings!, contextSizes: false } }))).toMatchObject({ value: "off", origin: "file" });
  });

  test("when the settings cannot be read only the data folder is listed, and the report still finishes", async () => {
    const report = await diagnose(baseInput({ settings: undefined, settingsError: "Saved OmniWarrant settings are invalid.", engine: { embedded: false } }), fakeDocker(RUNNING).docker, fakeHost());
    expect(report.settings.map(setting => setting.key)).toEqual(["data folder"]);
    expect(report.ok).toBe(false);
  });
});

/* ── Reading the whole report ── */

describe("the report", () => {
  test("a machine with everything in place is ready for scans and pentests, and the report has no problem", async () => {
    const report = await diagnose(baseInput({ engine: { root: ENGINE, embedded: false } }), fakeDocker(RUNNING).docker, fakeHost());
    expect(report).toMatchObject({ ok: true, scansReady: true, pentestsReady: true, version: "9.9.9", home: "/data/.omniwarrant" });
    expect(report.summary.fail).toBe(0);
    expect(verdict(report)).toEqual(["Scans can start.", "Pentests can start."]);
    expect(headline(report.summary)).not.toContain("problem");
  });

  test("without Docker scans can still start and the blockers of pentests are named", async () => {
    const report = await diagnose(baseInput({ engine: { root: ENGINE, embedded: false } }), fakeDocker({}).docker, fakeHost());
    expect(report).toMatchObject({ ok: false, scansReady: true, pentestsReady: false });
    expect(verdict(report)).toEqual(["Scans can start.", "Pentests cannot start yet: Docker command."]);
    expect(headline(report.summary)).toBe("1 problem to look at.");
  });

  test("checks come in the order of the groups, and the counts add up", async () => {
    const report = await diagnose(baseInput({ engine: { root: ENGINE, embedded: false } }), fakeDocker(RUNNING).docker, fakeHost({ platform: "win32", run: async () => ok("Default Version: 2\n") }));
    const order = CHECK_GROUPS.map(group => group.id);
    const seen = report.checks.map(item => order.indexOf(item.group));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(Object.values(report.summary).reduce((a, b) => a + b, 0)).toBe(report.checks.length);
    expect(summarize(report.checks)).toEqual(report.summary);
    expect(countsLine({ ok: 1, info: 2, warn: 1, fail: 3 })).toBe("1 ok, 2 notes, 1 warning, 3 problems.");
  });

  test("the text report has every group and setting, cleans what came from outside, and says nothing was sent", async () => {
    const report = await diagnose(baseInput({ home: "/data/\u001b[31mfolder\u0007", engine: { root: ENGINE, embedded: false } }), fakeDocker(RUNNING).docker, fakeHost());
    const text = renderDoctor(report);
    for (const group of CHECK_GROUPS) if (checksOf(report, group.id).length) expect(text).toContain(group.title);
    expect(text).toContain("Settings and where each value comes from");
    expect(text).toContain("openai ready");
    expect(text).toContain("Nothing was sent anywhere and no key is shown.");
    expect(text).not.toMatch(/[\u001b\u0007]/);
    // The panel's Copy button gives the same words, only without the terminal cleaning.
    expect(renderReport(report)).toContain("\u001b[31mfolder");
  });
});

/* ── The command ── */

describe("omniwarrant doctor", () => {
  /** Runs a command in this process and returns what it printed and the exit code it set. */
  async function run(args: string[], home: string, doctor: { docker?: Docker; host?: DoctorHost }) {
    // Restored with `?? 0` below: Bun ignores `process.exitCode = undefined`, and a code left by the command would make the whole run exit 1.
    const lines: string[] = [], log = console.log, exitCode = process.exitCode;
    console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
    process.exitCode = undefined;
    try {
      await runCli(args, new LocalWorkspace({ home }), { doctor });
      return { out: lines.join("\n"), code: process.exitCode ?? 0 };
    } finally { console.log = log; process.exitCode = exitCode ?? 0; }
  }
  const freePort = async () => { const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }); const port = probe.port!; await probe.stop(true); return port; };

  test("it is a command of its own, not an alias of providers, and its help says what it looks at and that nothing is sent", () => {
    expect(commandName("doctor")).toBe("doctor");
    expect(commandName("providers")).toBe("providers");
    expect(helpFor("doctor")).toContain("Docker (command, engine, buildx, socket)");
    expect(helpFor("doctor")).toContain("nothing is sent anywhere, no key is shown and nothing is changed");
    expect(helpFor("providers")).not.toContain("Alias: doctor");
    expect(help).toContain("doctor ");
    expect(help).not.toContain("(alias: doctor)");
  });

  test("it takes --json and --port and nothing else", () => {
    const check = (args: string[]) => { const { positionals, values } = parseCli(args); validateCli(positionals, values); };
    expect(() => check(["doctor"])).not.toThrow();
    expect(() => check(["doctor", "--json", "--port", "7070"])).not.toThrow();
    expect(() => check(["doctor", "extra"])).toThrow("Usage: omniwarrant doctor");
    expect(() => check(["doctor", "--all"])).toThrow("--all is not supported here");
    expect(() => check(["doctor", "--openai"])).toThrow("--openai is not supported here");
  });

  test("--json prints the report with the providers exactly as omniwarrant providers --json prints them", async () => {
    const home = await temporary("doctor-cli"), port = await freePort();
    const { docker } = fakeDocker(RUNNING);
    const doctor = await run(["doctor", "--json", "--port", String(port)], home, { docker, host: fakeHost({ exists: () => true }) });
    const report = JSON.parse(doctor.out) as DoctorReport;
    expect(report.version).toBe((await import("../package.json")).version);
    expect(report.home).toContain("omniwarrant-doctor-cli-");
    const providers = JSON.parse((await run(["providers", "--json"], home, {})).out);
    expect(Array.isArray(providers)).toBe(true);
    expect(report.providers.map(item => item.id)).toEqual(providers.map((item: { id: string }) => item.id));
    expect(report.providers.map(item => item.ready)).toEqual(providers.map((item: { ready: boolean }) => item.ready));
    expect(find(report.checks, "port")!.detail).toContain(`Port ${port} is free`);
    expect(report.settings.find(setting => setting.key === "dashboard port")).toMatchObject({ value: String(port), origin: "command line" });
  }, 60_000);

  test("the exit code is 1 when a check found a problem and 0 when none did, and nothing is changed in the data folder", async () => {
    const home = await temporary("doctor-exit"), port = await freePort();
    const withoutDocker = await run(["doctor", "--port", String(port)], home, { docker: fakeDocker({}).docker, host: fakeHost() });
    expect(withoutDocker.code).toBe(1);
    expect(withoutDocker.out).toContain("installation check");
    expect(withoutDocker.out).toContain("FAIL  Docker command");
    expect(withoutDocker.out).toContain(`To fix: Get Docker (OmniWarrant never installs it): ${DOCKER_INSTALL_URL}`);
    expect(await readdir(home)).toEqual([]);
  }, 60_000);

  /** Every file under a folder with its content, to see that a command left it as it was. */
  async function snapshot(home: string) {
    const files = new Map<string, string>();
    for (const name of await readdir(home, { recursive: true })) {
      const text = await readFile(join(home, name), "utf8").catch(() => undefined);
      if (text !== undefined) files.set(name, text);
    }
    return files;
  }

  test("it only looks: a data folder from an older OmniWarrant is not converted, and no copy or marker is written", async () => {
    const home = await temporary("doctor-legacy"), port = await freePort();
    await writeFile(join(home, "settings.json"), JSON.stringify({ workers: 5, telemetry: true }));
    const before = await snapshot(home);
    const result = await run(["doctor", "--json", "--port", String(port)], home, { docker: fakeDocker(RUNNING).docker, host: fakeHost() });
    const report = JSON.parse(result.out) as DoctorReport;
    expect(report.settings.find(setting => setting.key === "workers")).toMatchObject({ value: "5", origin: "file" });
    expect([...(await snapshot(home)).entries()]).toEqual([...before.entries()]);
  }, 60_000);

  test("data from a newer OmniWarrant is reported as a problem, where every other command refuses to start on it, and nothing is changed", async () => {
    const home = await temporary("doctor-newer"), port = await freePort();
    await writeFile(join(home, "data-version.json"), JSON.stringify({ schemaVersion: DATA_VERSION + 1, program: "9.9.9" }));
    const before = await snapshot(home);
    const result = await run(["doctor", "--json", "--port", String(port)], home, { docker: fakeDocker(RUNNING).docker, host: fakeHost() });
    const report = JSON.parse(result.out) as DoctorReport;
    expect(find(report.checks, "data.version")).toMatchObject({ status: "fail" });
    expect(report).toMatchObject({ ok: false, scansReady: false, pentestsReady: false });
    expect(result.code).toBe(1);
    expect([...(await snapshot(home)).entries()]).toEqual([...before.entries()]);
    await expect(run(["scans", "--json"], home, {})).rejects.toThrow("newer OmniWarrant");
  }, 60_000);

  test("a port that is not a port is refused before anything is checked", async () => {
    const home = await temporary("doctor-port");
    await expect(runCli(["doctor", "--port", "70000"], new LocalWorkspace({ home }), { doctor: { docker: fakeDocker({}).docker, host: fakeHost() } })).rejects.toThrow();
    await expect(runCli(["doctor", "--port", "abc"], new LocalWorkspace({ home }), { doctor: { docker: fakeDocker({}).docker, host: fakeHost() } })).rejects.toThrow();
  });
});

/* ── A real workspace: nothing secret, nothing sent ── */

describe("an installation with saved settings and keys", () => {
  const SAVED_KEY = "sk-test-saved-doctor-key-0001", ENV_KEY = "sk-test-environment-doctor-key-0002";

  async function withKeyInEnvironment<T>(action: () => Promise<T>): Promise<T> {
    const original = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = ENV_KEY;
    try { return await action(); } finally { if (original === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = original; }
  }
  async function installation() {
    const home = await temporary("doctor-real");
    await writeFile(join(home, "settings.json"), JSON.stringify({ workers: 3, port: 7001, context: "private instructions about the company", steps: 999 }));
    await writeFile(join(home, "credentials.json"), JSON.stringify({ openai: SAVED_KEY, morph: "sk-test-morph-doctor-key-0003" }), { mode: 0o600 });
    return { home, workspace: new LocalWorkspace({ home }) };
  }

  test("no key, no instruction text and no token appears in the report, in any form", async () => {
    const { workspace } = await installation();
    const report = await withKeyInEnvironment(() => diagnoseInstall(workspace, { port: { occupant: async () => "free" }, docker: fakeDocker(RUNNING).docker, host: fakeHost() }));
    const text = `${JSON.stringify(report)}\n${renderDoctor(report)}\n${renderReport(report)}`;
    for (const secret of [SAVED_KEY, ENV_KEY, "sk-test-morph-doctor-key-0003", "private instructions about the company"]) expect(text).not.toContain(secret);
    const openai = report.providers.find(item => item.id === "openai")!;
    expect(openai).toMatchObject({ ready: true, credentialSource: "environment" });
    expect(openai.detail).toBe("OPENAI_API_KEY is configured in the environment.");
    expect(find(report.checks, "data.credentials")!.detail).toContain("2 provider keys are saved");
  });

  test("what is in the settings file is told from what is not usable, and the origin of each value follows", async () => {
    const { workspace } = await installation();
    const report = await diagnoseInstall(workspace, { port: { occupant: async () => "free" }, docker: fakeDocker(RUNNING).docker, host: fakeHost() });
    expect(find(report.checks, "data.settings")).toMatchObject({ status: "warn" });
    expect(find(report.checks, "data.settings")!.detail).toContain("steps");
    const row = (key: string) => report.settings.find(setting => setting.key === key)!;
    expect(row("workers")).toMatchObject({ value: "3", origin: "file" });
    expect(row("dashboard port")).toMatchObject({ value: "7001", origin: "file" });
    expect(row("steps")).toMatchObject({ value: "20", origin: "default" });
    expect(row("system instructions")).toMatchObject({ value: "38 characters", origin: "file" });
    // Nothing was saved about the sizes of a request's parts: they are counted, and the default says so.
    expect(row("pentest usage request sizes")).toMatchObject({ value: "on", origin: "default" });
  });

  test("a saved switch for counting the size of each part of a request is read from the settings file and shown as off", async () => {
    const { home, workspace } = await installation();
    await writeFile(join(home, "settings.json"), JSON.stringify({ contextSizes: false }));
    const report = await diagnoseInstall(workspace, { port: { occupant: async () => "free" }, docker: fakeDocker(RUNNING).docker, host: fakeHost() });
    expect(report.settings.find(setting => setting.key === "pentest usage request sizes")).toMatchObject({ value: "off", origin: "file" });
    expect(find(report.checks, "data.settings")).toMatchObject({ status: "ok" });
  });

  test("looking at the installation sends nothing: no request leaves, even for a copy with an update source and automatic checks on", async () => {
    const { home, workspace } = await installation();
    await writeFile(join(home, "settings.json"), JSON.stringify({ updateCheck: true }));
    const requests: string[] = [];
    const spy = (async (input: unknown) => { requests.push(String(input)); throw new Error("no network in a test"); }) as unknown as typeof fetch;
    const key = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const original = globalThis.fetch;
    globalThis.fetch = spy;
    try {
      const report = await diagnoseInstall(workspace, {
        port: { occupant: async () => "free" }, docker: fakeDocker(RUNNING).docker, host: fakeHost(),
        updates: { repository: "owner/name", keys: [key], fetch: spy },
      });
      expect(find(report.checks, "updates.source")!.detail).toContain("github.com/owner/name");
      expect(find(report.checks, "updates.automatic")!.detail).toContain("This doctor never does.");
    } finally { globalThis.fetch = original; }
    expect(requests).toEqual([]);
  });

  test("an unreadable settings file is reported, not thrown, and the rest of the report is still made", async () => {
    const home = await temporary("doctor-broken");
    await writeFile(join(home, "settings.json"), "{ not json");
    const report = await diagnoseInstall(new LocalWorkspace({ home }), { port: { occupant: async () => "free" }, docker: fakeDocker(RUNNING).docker, host: fakeHost() });
    expect(find(report.checks, "data.settings")).toMatchObject({ status: "fail", blocks: ["scans", "pentests"] });
    expect(find(report.checks, "data.settings")!.detail).toContain("settings.json");
    expect(find(report.checks, "docker.cli")).toMatchObject({ status: "ok" });
    expect(report.scansReady).toBe(false);
  });

  needsPosix("a file of keys that other accounts can read is a problem, and its content is not shown", async () => {
    const home = await temporary("doctor-keys");
    await writeFile(join(home, "credentials.json"), JSON.stringify({ openai: SAVED_KEY }), { mode: 0o644 });
    const report = await diagnoseInstall(new LocalWorkspace({ home }), { port: { occupant: async () => "free" }, docker: fakeDocker(RUNNING).docker, host: fakeHost() });
    expect(find(report.checks, "data.credentials")).toMatchObject({ status: "fail" });
    expect(find(report.checks, "data.credentials")!.detail).toContain("owner-only permissions");
    expect(JSON.stringify(report)).not.toContain(SAVED_KEY);
  });
});

describe("the real machine", () => {
  test("free space is read, a folder is tested for writing without leaving anything, and a program that is not there is not started", async () => {
    const folder = await temporary("doctor-host");
    const host = systemHost();
    expect(await host.freeBytes(folder)).toBeGreaterThan(0);
    expect(await host.canWrite(folder)).toBe(true);
    expect(await host.canWrite(join(folder, "missing", "deeper"))).toBe(false);
    expect(await readdir(folder)).toEqual([]);
    expect(await host.entry(folder)).toBe("directory");
    expect(await host.entry(join(folder, "missing"))).toBe("missing");
    const nothing = await host.run("omniwarrant-no-such-program", [], { timeoutMs: 5000 });
    expect(nothing.started).toBe(false);
  });

  test("a program that does run gives back its exit code and its output as bytes", async () => {
    const host = systemHost();
    const result = await host.run(process.execPath, ["--version"], { timeoutMs: 20_000 });
    expect(result).toMatchObject({ started: true, code: 0 });
    expect(decodeConsoleText(result.stdout).trim().length).toBeGreaterThan(0);
  });
});

describe("blocking", () => {
  const item = (status: DoctorCheck["status"], what?: DoctorCheck["blocks"]): DoctorCheck => ({ id: "x", group: "docker", title: "X", status, detail: "", ...(what ? { blocks: what } : {}) });

  test("only a warning or a problem that names what it blocks stands in the way", () => {
    expect(blocks(item("fail", ["pentests"]), "pentests")).toBe(true);
    expect(blocks(item("warn", ["pentests"]), "pentests")).toBe(true);
    expect(blocks(item("fail", ["pentests"]), "scans")).toBe(false);
    expect(blocks(item("ok", ["pentests"]), "pentests")).toBe(false);
    expect(blocks(item("info", ["pentests"]), "pentests")).toBe(false);
    expect(blocks(item("fail"), "pentests")).toBe(false);
  });
});
