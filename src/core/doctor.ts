import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, open, statfs, unlink } from "node:fs/promises";
import { release as osRelease } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import type { Settings } from "../shared/contracts";
import { CHECK_GROUPS, blocks, summarize, type DoctorCheck, type DoctorReport, type DoctorSetting, type SettingOrigin } from "../shared/doctor";
import { DOCKER_INSTALL_URL, type PentestSetup } from "../shared/pentest";
import { IMAGE_REGISTRY } from "../shared/identity";
import { providerDefinitions, isCustomRef, type ProviderStatus } from "../shared/providers";
import { dataVersionSummary, type DataVersionView } from "../shared/data";
import { SECRET_KEY_VARIABLE, secretsSummary, type SecretsView } from "../shared/secrets";
import { formatFingerprint, type UpdateView } from "../shared/updates";
import type { Docker } from "../harnesses/pentest/docker";
import { IMAGE_SPECS, imageTag, localImage } from "../harnesses/pentest/images";

/*
 * The checks behind `omniwarrant doctor` and the dashboard's "Installation health" panel. Everything here looks at
 * this machine and nothing else: it runs the docker command, wsl.exe and the file system, never the network, a model
 * provider or a release server. A key is never read into a report: a provider is "connected" by a variable's name.
 * Every outside fact comes through a DoctorHost or a Docker with a fake runner, so the tests start nothing real.
 */

export interface RawResult { started: boolean; code: number; stdout: Uint8Array; stderr: Uint8Array }

export interface DoctorHost {
  platform: NodeJS.Platform;
  arch: string;
  /** The kernel release: how a Linux that runs inside WSL 2 is recognised. */
  release: string;
  env: NodeJS.ProcessEnv;
  exists(path: string): boolean;
  entry(path: string): Promise<"missing" | "directory" | "link" | "other" | "unreadable">;
  freeBytes(path: string): Promise<number | undefined>;
  /** Whether a file can be made in this folder. The file is removed again. */
  canWrite(folder: string): Promise<boolean>;
  /** Runs a command without a shell. `started` is false when the program could not be started at all. */
  run(command: string, args: string[], options: { timeoutMs: number; env?: NodeJS.ProcessEnv }): Promise<RawResult>;
}

const MAX_OUTPUT = 64 * 1024;

export function systemHost(): DoctorHost {
  return {
    platform: process.platform, arch: process.arch, release: osRelease(), env: process.env,
    exists: existsSync,
    entry: async path => {
      try { const info = await lstat(path); return info.isSymbolicLink() ? "link" : info.isDirectory() ? "directory" : "other"; }
      catch (error) { return error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR") ? "missing" : "unreadable"; }
    },
    freeBytes: async path => {
      try { const info = await statfs(path); return Number(info.bavail) * Number(info.bsize); } catch { return undefined; }
    },
    canWrite: async folder => {
      const probe = join(folder, `.omniwarrant-check-${crypto.randomUUID()}.tmp`);
      try { await (await open(probe, "wx", 0o600)).close(); return true; }
      catch { return false; }
      finally { await unlink(probe).catch(() => {}); }
    },
    run: (command, args, options) => new Promise(done => {
      const out: Buffer[] = [], err: Buffer[] = [];
      let size = 0, spawned = false;
      const keep = (into: Buffer[]) => (chunk: Buffer) => { if (size < 2 * MAX_OUTPUT) { into.push(chunk); size += chunk.length; } };
      let child;
      try { child = spawn(command, args, { env: options.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }); }
      catch { done({ started: false, code: -1, stdout: new Uint8Array(), stderr: new Uint8Array() }); return; }
      // Only the process started here is ever stopped, by its own handle.
      const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
      const finish = (code: number) => { clearTimeout(timer); done({ started: spawned, code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) }); };
      child.once("spawn", () => { spawned = true; });
      child.stdout?.on("data", keep(out));
      child.stderr?.on("data", keep(err));
      child.once("error", () => finish(-1));
      child.once("close", code => finish(code ?? -1));
    }),
  };
}

/* ── Reading what other programs print ── */

/** Control characters out, so what a program printed cannot move the cursor or hide text in a terminal. */
const clean = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").replace(/\s+/g, " ").trim();
/** A user name and password in front of a host, as in tcp://user:password@host, never appear. */
export const withoutCredentials = (text: string) => text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1");
/** Also without what follows a web address's "?" or "#", where an access token is sometimes put. */
export const withoutSecrets = (text: string) => withoutCredentials(text).replace(/(\bhttps?:\/\/[^\s?#]+)[?#]\S*/gi, "$1");
const sentence = (text: string, max = 240) => { const value = clean(withoutSecrets(text)); return value.length > max ? `${value.slice(0, max - 1)}…` : value; };

/** wsl.exe writes UTF-16 (with or without a mark); other programs write UTF-8, which never holds a zero byte. */
export function decodeConsoleText(bytes: Uint8Array): string {
  if (!bytes.length) return "";
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || bytes.includes(0);
  const text = new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(bytes);
  return text.replace(/^\ufeff/, "");
}

/** DOCKER_HOST as it may be shown: the address without any user name or password. */
export const describeDockerHost = (value: string) => sentence(value, 200);

export function formatBytes(bytes: number): string {
  if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(1)} GB`;
  if (bytes >= 2 ** 20) return `${Math.round(bytes / 2 ** 20)} MB`;
  return `${Math.max(0, Math.round(bytes / 1024))} KB`;
}

export type DockerFailure = "permission" | "silent" | "not-running";
/** Why the docker command could not reach the engine, from what it printed. */
export function classifyDockerFailure(stderr: string, code: number): DockerFailure {
  if (/permission denied/i.test(stderr)) return "permission";
  if (!stderr.trim() && code === -1) return "silent";
  return "not-running";
}

const dockerVersionSchema = z.object({
  Client: z.object({ Version: z.string().optional(), Context: z.string().optional() }).passthrough().nullish(),
  Server: z.object({ Version: z.string().optional(), Os: z.string().optional(), Arch: z.string().optional(), Platform: z.object({ Name: z.string().optional() }).passthrough().nullish() }).passthrough().nullish(),
}).passthrough();

/** What `wsl.exe --status` says, without depending on the language it is printed in. */
export function parseWslStatus(text: string): { virtualization: boolean; defaultVersion?: 1 | 2 } {
  // Windows prints this address, whatever the language, when WSL 2 cannot start because virtualization is off.
  const virtualization = /aka\.ms\/enablevirtualization/i.test(text);
  const line = text.split(/\r?\n/).map(item => item.trim()).find(item => /[:：]\s*[12]$/.test(item));
  const digit = line ? Number(line.slice(-1)) : undefined;
  return { virtualization, ...(digit === 1 || digit === 2 ? { defaultVersion: digit } : {}) };
}

/* ── The checks ── */

const check = (id: string, group: DoctorCheck["group"], title: string, status: DoctorCheck["status"], detail: string, extra: Pick<DoctorCheck, "fix" | "blocks"> = {}): DoctorCheck =>
  ({ id, group, title, status, detail, ...(extra.fix ? { fix: extra.fix } : {}), ...(extra.blocks ? { blocks: extra.blocks } : {}) });

export interface DockerInspection { checks: DoctorCheck[]; installed: boolean; /** The engine answers and runs Linux containers: what the sandbox needs. */ usable: boolean }

/** Docker's command, engine, buildx and socket. Runs `docker` only, with the Docker object the pentests use. */
export async function inspectDocker(docker: Docker, host: DoctorHost): Promise<DockerInspection> {
  const checks: DoctorCheck[] = [];
  const cli = await docker.command();
  if (!cli) {
    // Docker Desktop is installed, but its folder is not on PATH yet: a terminal opened before the install, or a sign-in still needed.
    const installed = host.platform === "win32" && [host.env.ProgramFiles, host.env.ProgramW6432].some(base => base && host.exists(join(base, "Docker", "Docker", "Docker Desktop.exe")));
    checks.push(check("docker.cli", "docker", "Docker command", "fail",
      installed ? "Docker Desktop is installed, but the docker command is not on this program's PATH." : "Docker is not installed (the docker command was not found).",
      { fix: installed ? "Open a new terminal, or sign out of Windows and in again, then check again." : `Get Docker (OmniWarrant never installs it): ${DOCKER_INSTALL_URL}`, blocks: ["pentests"] }));
    return { checks, installed: false, usable: false };
  }
  const version = await docker.exec(["--version"], { timeoutMs: 10_000 });
  checks.push(check("docker.cli", "docker", "Docker command", "ok", `${sentence(version.stdout) || "docker"}${cli === "docker" ? "" : ` (found at ${cli})`}`));

  const [answer, buildx] = await Promise.all([
    docker.exec(["version", "--format", "{{json .}}"], { timeoutMs: 20_000 }),
    docker.exec(["buildx", "version"], { timeoutMs: 10_000 }),
  ]);
  let parsed: z.infer<typeof dockerVersionSchema> | undefined;
  try { parsed = dockerVersionSchema.parse(JSON.parse(answer.stdout)); } catch { parsed = undefined; }
  const server = parsed?.Server;
  const context = parsed?.Client?.Context;
  let usable = false;
  if (answer.code === 0 && server?.Version) {
    const os = server.Os?.toLowerCase();
    const summary = `${server.Platform?.Name ? `${sentence(server.Platform.Name, 80)} · ` : ""}engine ${sentence(server.Version, 40)} · ${sentence(`${server.Os ?? "?"}/${server.Arch ?? "?"}`, 40)}`;
    if (os && os !== "linux") {
      checks.push(check("docker.daemon", "docker", "Docker engine", "fail", `Docker answers but runs ${sentence(server.Os ?? "", 20)} containers (${summary}). The sandbox needs Linux containers.`,
        { fix: "Switch Docker Desktop to Linux containers (right-click its icon in the system tray), then check again.", blocks: ["pentests"] }));
    } else {
      usable = true;
      checks.push(check("docker.daemon", "docker", "Docker engine", "ok", `Answering: ${summary}.`));
    }
  } else {
    // The standard wording for a stopped engine: which runtime can be started from here.
    const status = await docker.status();
    const why = classifyDockerFailure(answer.stderr, answer.code);
    const said = sentence(answer.stderr.split(/\r?\n/).find(line => line.trim()) ?? "");
    if (status.state === "ready") {
      // It answers, but not in the form read above (another program standing in for docker, say): its own word is taken.
      usable = true;
      checks.push(check("docker.daemon", "docker", "Docker engine", "ok", `Answering: ${sentence(status.detail)}.`));
    } else {
      const detail = why === "permission" ? "Docker is running, but this account may not use it."
        : why === "silent" ? "Docker did not answer in time."
        : status.detail;
      const fix = why === "permission" ? "On Linux add this account to the docker group (sudo usermod -aG docker $USER), then sign out and in. Rootless Docker also works."
        : why === "silent" ? "If Docker is still starting, wait a minute and check again."
        : host.platform === "win32" ? "Start Docker Desktop and wait until it says it is running, then check again."
        : status.canStart ? "Start it from the Pentests page, or open the Docker app yourself, then check again." : "Start Docker, then check again.";
      checks.push(check("docker.daemon", "docker", "Docker engine", "fail", `${detail}${said ? ` Docker said: ${said}` : ""}`, { fix, blocks: ["pentests"] }));
    }
  }

  if (buildx.code === 0) checks.push(check("docker.buildx", "docker", "Docker buildx", "ok", sentence(buildx.stdout) || "Present."));
  else checks.push(check("docker.buildx", "docker", "Docker buildx", "warn",
    "The buildx plugin is missing. Docker falls back to its legacy builder, which is slower and may fail while the sandbox images are built.",
    { fix: "Install the Docker buildx plugin (Docker Desktop includes it; on Linux, for example, sudo apt-get install docker-buildx-plugin)." }));

  checks.push(await socketCheck(docker, host, context, usable));
  return { checks, installed: true, usable };
}

/** How the docker command reaches the engine, and whether the path the pentest engine's container mounts exists. */
async function socketCheck(docker: Docker, host: DoctorHost, context: string | undefined, usable: boolean): Promise<DoctorCheck> {
  const fromEnv = host.env.DOCKER_HOST?.trim();
  let endpoint = fromEnv ? describeDockerHost(fromEnv) : undefined;
  if (!endpoint) {
    const inspected = await docker.exec(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { timeoutMs: 10_000 });
    if (inspected.code === 0) endpoint = describeDockerHost(inspected.stdout) || undefined;
  }
  const via = `${fromEnv ? "DOCKER_HOST" : `context ${context ? `"${sentence(context, 60)}"` : "in use"}`}${endpoint ? ` at ${endpoint}` : ""}`;
  // The pentest engine's container is started with /var/run/docker.sock mounted. On a Linux host that path has to exist (rootless Docker and
  // Podman keep their socket elsewhere); Docker Desktop, OrbStack, Colima and the like provide it inside their own virtual machine.
  const linuxHost = host.platform === "linux" && !host.release.toLowerCase().includes("microsoft");
  const insideMachine = /^(desktop-linux|colima|orbstack|rancher-desktop|lima)/i.test(context ?? "");
  if (linuxHost && usable && !fromEnv && !insideMachine && !host.exists("/var/run/docker.sock")) {
    return check("docker.socket", "docker", "Docker socket", "warn", `Docker is reached through ${via}, but /var/run/docker.sock does not exist. The pentest engine's container mounts that path.`,
      { fix: "Make /var/run/docker.sock point to the socket of the Docker you use (rootless Docker keeps it under /run/user/<id>/), then run a pentest again." });
  }
  return check("docker.socket", "docker", "Docker socket", "info", `Docker is reached through ${via}.`);
}

/** WSL 2 on Windows, which Docker Desktop's Linux engine runs on. A problem here only matters while Docker itself is not working. */
export async function inspectWsl(host: DoctorHost, dockerUsable: boolean): Promise<DoctorCheck[]> {
  const trouble = (status: "fail" | "warn"): DoctorCheck["status"] => dockerUsable ? "info" : status;
  const env = { ...host.env, WSL_UTF8: "1" };
  const status = await host.run("wsl.exe", ["--status"], { timeoutMs: 15_000, env });
  if (!status.started) {
    return [check("wsl.status", "wsl", "WSL 2", trouble("warn"), "WSL is not installed (wsl.exe could not be started).",
      { fix: "Docker Desktop on Windows runs on WSL 2. In a terminal opened as administrator run: wsl --install --no-distribution, then restart Windows." })];
  }
  const text = `${decodeConsoleText(status.stdout)}\n${decodeConsoleText(status.stderr)}`;
  const { virtualization, defaultVersion } = parseWslStatus(text);
  if (virtualization) {
    return [check("wsl.status", "wsl", "WSL 2", trouble("fail"), "WSL 2 cannot start: Windows says virtualization is not enabled on this computer.",
      { fix: "Turn on virtualization (Intel VT-x, or AMD-V/SVM) in the computer's BIOS or UEFI settings, enable the Windows feature \"Virtual Machine Platform\" (wsl --install --no-distribution in an administrator terminal), then restart Windows.", blocks: dockerUsable ? undefined : ["pentests"] })];
  }
  const versionLine = await host.run("wsl.exe", ["--version"], { timeoutMs: 15_000, env });
  const wslVersion = /[:：]\s*(\d+(?:\.\d+)+)\s*$/.exec(decodeConsoleText(versionLine.stdout).split(/\r?\n/).find(line => line.trim()) ?? "")?.[1];
  const named = wslVersion ? ` (WSL ${wslVersion})` : "";
  if (status.code !== 0) {
    const said = sentence(text, 200);
    return [check("wsl.status", "wsl", "WSL 2", trouble("warn"), `WSL reported a problem${said ? `: ${said}` : "."}`, { fix: "Run wsl --status in a terminal and follow what it says, then check again." })];
  }
  if (defaultVersion === 1) {
    return [check("wsl.status", "wsl", "WSL 2", trouble("warn"), `WSL's default version is 1${named}. Docker Desktop's Linux engine needs WSL 2.`, { fix: "Run wsl --set-default-version 2, then check again." })];
  }
  return [check("wsl.status", "wsl", "WSL 2", "ok", defaultVersion === 2 ? `WSL answers and 2 is its default version${named}.` : `WSL answers${named}.`)];
}

const MIB = 2 ** 20;

/** The folder everything is saved in: where it is, who may write to it, and how much room is left. */
async function inspectData(input: DoctorInput, host: DoctorHost): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [], home = input.home;
  const origin = { environment: "set by OMNIWARRANT_HOME", "command line": "set with --home", default: "the default folder" }[input.homeOrigin];
  const kind = await host.entry(home);
  let existing = home;
  const both: DoctorCheck["blocks"] = ["scans", "pentests"];
  if (kind === "missing") {
    // Not made yet: it is made the first time something is saved. What matters is whether it can be made.
    while ((await host.entry(existing)) === "missing" && dirname(existing) !== existing) existing = dirname(existing);
    const writable = await host.canWrite(existing);
    out.push(writable
      ? check("data.folder", "omniwarrant", "Data folder", "info", `${home} (${origin}) does not exist yet. It is created when OmniWarrant first saves something.`)
      : check("data.folder", "omniwarrant", "Data folder", "fail", `${home} (${origin}) does not exist and cannot be created: this account may not write in ${existing}.`, { fix: "Choose another folder with --home or OMNIWARRANT_HOME, or fix the permissions.", blocks: both }));
  } else if (kind === "link" || kind === "other" || kind === "unreadable") {
    out.push(check("data.folder", "omniwarrant", "Data folder", "fail", `${home} (${origin}) ${kind === "link" ? "is a link" : kind === "other" ? "is a file" : "cannot be read"}, and OmniWarrant stores data only in a real folder.`,
      { fix: "Remove it or choose another folder with --home or OMNIWARRANT_HOME.", blocks: both }));
  } else {
    const writable = await host.canWrite(home);
    out.push(writable
      ? check("data.folder", "omniwarrant", "Data folder", "ok", `${home} (${origin}); this account can write to it.`)
      : check("data.folder", "omniwarrant", "Data folder", "fail", `${home} (${origin}) exists, but this account cannot write to it.`, { fix: "Fix the folder's permissions, or choose another folder with --home or OMNIWARRANT_HOME.", blocks: both }));
  }
  // A Linux that runs inside WSL 2 reaches Windows files through a slow, permission-poor mount.
  if (host.platform === "linux" && host.release.toLowerCase().includes("microsoft") && /^\/mnt\/[a-z]\//i.test(home)) {
    out.push(check("data.mount", "omniwarrant", "Data folder location", "warn", "The data folder is on a Windows drive (/mnt/...), which WSL 2 reads slowly and without Linux file permissions.", { fix: "Keep it in the Linux file system, for example ~/.omniwarrant." }));
  }
  const free = await host.freeBytes(kind === "missing" ? existing : home);
  if (free === undefined) out.push(check("data.disk", "omniwarrant", "Free disk space", "info", "The free space on this disk could not be read."));
  else if (free < 100 * MIB) out.push(check("data.disk", "omniwarrant", "Free disk space", "fail", `${formatBytes(free)} free where the data folder is.`, { fix: "Free some disk space.", blocks: both }));
  else if (free < 1024 * MIB) out.push(check("data.disk", "omniwarrant", "Free disk space", "warn", `${formatBytes(free)} free where the data folder is. Pentest reports and logs can take hundreds of megabytes.`, { fix: "Free some disk space." }));
  else out.push(check("data.disk", "omniwarrant", "Free disk space", "ok", `${formatBytes(free)} free where the data folder is.`));
  return out;
}

/** The format of the files in the data folder, against what this copy reads. Data from a newer OmniWarrant is refused, so that is a problem. */
function dataVersionCheck(view: DataVersionView): DoctorCheck {
  const { detail } = dataVersionSummary(view);
  if (view.version > view.supported) return check("data.version", "omniwarrant", "Data version", "fail", detail, { fix: "Close this copy and use the newer OmniWarrant, or choose another data folder with --home.", blocks: ["scans", "pentests"] });
  const converted = view.converted ? ` The last update converted ${view.converted} file${view.converted === 1 ? "" : "s"}, each kept beside the new one as a .bak copy.` : "";
  return check("data.version", "omniwarrant", "Data version", "ok", `The data folder is at data version ${view.version}; this copy reads up to ${view.supported}.${converted}`);
}

function settingsCheck(input: DoctorInput): DoctorCheck {
  if (input.settingsError) return check("data.settings", "omniwarrant", "Saved settings", "fail", input.settingsError, { fix: "Fix or delete that file; OmniWarrant then starts again with its defaults.", blocks: ["scans", "pentests"] });
  if (input.ignored.length) return check("data.settings", "omniwarrant", "Saved settings", "warn", `OmniWarrant could not use the saved ${input.ignored.join(", ")}, so the default applies.`, { fix: "Check the Settings page." });
  return check("data.settings", "omniwarrant", "Saved settings", "ok", input.saved.length ? `${input.saved.length} saved setting${input.saved.length === 1 ? "" : "s"} read.` : "Nothing saved yet: every setting has its default.");
}

/** The file of saved provider keys: that it can be read, and how many keys it holds. Never the keys themselves. */
export function credentialsCheck(input: Pick<DoctorInput, "credentials">): DoctorCheck {
  const { credentials } = input;
  // Sealed keys that cannot be opened read as "none saved" below, which would be wrong: say what is the matter.
  if (credentials.secrets?.state === "locked") return check("data.credentials", "omniwarrant", "Saved keys", "fail", secretsSummary(credentials.secrets).detail, { fix: `Restore the key file, or set ${SECRET_KEY_VARIABLE} to the key. If it is lost, omniwarrant secrets reset --yes forgets what it protected, and the keys are entered again in Settings.` });
  const sealed = credentials.secrets?.state === "on" ? " They are encrypted at rest." : "";
  if (credentials.error) return check("data.credentials", "omniwarrant", "Saved keys", "fail", credentials.error, { fix: "Fix the file's permissions (owner only, chmod 600, on macOS and Linux), or enter the keys again in Settings.", blocks: ["scans", "pentests"] });
  return check("data.credentials", "omniwarrant", "Saved keys", "ok", credentials.count ? `${credentials.count} provider key${credentials.count === 1 ? " is" : "s are"} saved. Their values are never shown.${sealed}` : "No key is saved in the data folder.");
}

function portCheck(input: DoctorInput): DoctorCheck {
  const { value, occupant, runningPort } = input.port;
  // A dashboard that is already running keeps its port; the saved one applies when it next starts.
  const elsewhere = runningPort !== undefined && runningPort !== value;
  if (occupant === "this dashboard") {
    return check("port", "omniwarrant", "Dashboard port", "ok", elsewhere ? `An OmniWarrant dashboard answers on port ${value}, and this one runs on port ${runningPort}.` : `The dashboard is running on port ${value}.`);
  }
  if (occupant === "other") {
    return check("port", "omniwarrant", "Dashboard port", "fail", `Port ${value} is used by another program, or by an OmniWarrant dashboard with another data folder, so the dashboard cannot start there.`,
      { fix: `Choose another port (omniwarrant config set port ${value === 6969 ? 7070 : 6969}) or stop the other program.`, blocks: ["pentests"] });
  }
  return check("port", "omniwarrant", "Dashboard port", "ok", `Port ${value} is free for the dashboard.${elsewhere ? ` This dashboard runs on port ${runningPort}; the saved port applies the next time it starts.` : ""}`);
}

function engineCheck(input: DoctorInput): DoctorCheck {
  const { root, embedded } = input.engine;
  if (root) return check("engine", "omniwarrant", "Pentest engine files", "ok", `Found in ${root}.`);
  if (embedded) return check("engine", "omniwarrant", "Pentest engine files", "info", "They are inside this program and are unpacked the first time a pentest starts.");
  return check("engine", "omniwarrant", "Pentest engine files", "fail", "The pentest engine is missing from this install.", { fix: "Reinstall OmniWarrant.", blocks: ["pentests"] });
}

/** The three images a pentest runs. Missing ones are not a problem: they are downloaded or built before the first pentest. */
async function sandboxChecks(input: DoctorInput, docker: Docker, dockerUsable: boolean): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  const { sandbox } = input;
  if (sandbox?.state === "failed") {
    out.push(check("sandbox.prepare", "sandbox", "Sandbox preparation", "fail", sentence(sandbox.detail, 400), { fix: "Check Docker and your connection, then use Try again on the Pentests page.", blocks: ["pentests"] }));
  } else if (sandbox?.state === "preparing") {
    out.push(check("sandbox.prepare", "sandbox", "Sandbox preparation", "info", `In progress: ${sentence(sandbox.detail, 200)}`));
  }
  const root = input.engine.root;
  const images = await Promise.all(IMAGE_SPECS.map(async spec => {
    const id = `sandbox.${spec.name}`, title = `Image: ${spec.label}`;
    if (!root) return check(id, "sandbox", title, "info", "Not looked for: the engine's files are not unpacked yet.");
    if (!dockerUsable) return check(id, "sandbox", title, "info", "Not looked for: Docker is not answering.");
    const image = localImage(spec.name, imageTag(root, spec));
    const present = (await docker.exec(["image", "inspect", "--format", "{{.Id}}", image], { timeoutMs: 15_000 })).code === 0;
    return present ? check(id, "sandbox", title, "ok", `Present (${image}).`)
      : check(id, "sandbox", title, "info", "Not on this machine yet. It is prepared automatically before the first pentest, which takes several minutes and several gigabytes of disk.");
  }));
  out.push(...images);
  out.push(check("sandbox.source", "sandbox", "Where images come from", "info", IMAGE_REGISTRY
    ? `Pulled by digest from ${IMAGE_REGISTRY} when a digest is recorded, otherwise built on this machine.`
    : "Built on this machine: this copy of OmniWarrant has no image registry, so nothing is pulled."));
  return out;
}

function providerChecks(statuses: readonly ProviderStatus[]): DoctorCheck[] {
  const ready = statuses.filter(item => item.ready);
  const pentest = ready.filter(item => isCustomRef(item.id) || providerDefinitions[item.id as keyof typeof providerDefinitions]?.pentests);
  const names = (list: readonly ProviderStatus[]) => list.map(item => isCustomRef(item.id) ? "a custom endpoint" : providerDefinitions[item.id as keyof typeof providerDefinitions]?.label ?? item.id).join(", ");
  return [
    ready.length
      ? check("providers.connected", "providers", "Model provider", "ok", `Connected: ${names(ready)}.`)
      : check("providers.connected", "providers", "Model provider", "fail", "No model provider is connected, so scans and pentests cannot call a model.", { fix: "Connect one in Settings, or set OPENAI_API_KEY or ANTHROPIC_API_KEY, or sign in to Codex or Claude Code.", blocks: ["scans", "pentests"] }),
    pentest.length
      ? check("providers.pentest", "providers", "Model for pentests", "ok", `Pentests can run on ${names(pentest)}.`)
      : check("providers.pentest", "providers", "Model for pentests", "warn", "Pentests run on OpenAI, Anthropic, Morph, Claude Code, Codex or a custom OpenAI-compatible endpoint, and none of them is connected.", { fix: "Connect one of them in Settings.", blocks: ["pentests"] }),
  ];
}

function updateChecks(view: UpdateView, automatic: boolean, env: NodeJS.ProcessEnv): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  out.push(view.configured
    ? check("updates.source", "updates", "Update source", "info", `Releases come from github.com/${view.repository ?? "?"}, and an update is installed only when one of ${view.keys.length} signing key${view.keys.length === 1 ? "" : "s"} signed it.`)
    : check("updates.source", "updates", "Update source", "info", view.reason ?? "This copy of OmniWarrant has no update source, so it never looks for updates."));
  out.push(view.keys.length
    ? check("updates.key", "updates", "Release signing key", "info", `${view.keys.map(formatFingerprint).join("; ")} (SHA-256 fingerprint${view.keys.length === 1 ? "" : "s"}).`)
    : check("updates.key", "updates", "Release signing key", "info", "None. Without a signing key an update cannot be verified, so the installer refuses unsigned archives and none is installed."));
  const switchedOff = env.OMNIWARRANT_NO_UPDATE_CHECK === "1";
  out.push(check("updates.automatic", "updates", "Automatic update check", "info", switchedOff ? "Off: OMNIWARRANT_NO_UPDATE_CHECK=1 is set." : automatic ? "On. OmniWarrant asks the update source for the newest version a few times a day. This doctor never does." : "Off (the default). OmniWarrant looks for updates only when you ask."));
  if (view.available && view.latest) out.push(check("updates.available", "updates", "Newer version", "info", `Version ${view.latest} was found at the last check (${view.current} is installed).${view.canInstall ? " Run omniwarrant update." : view.reason ? ` ${view.reason}` : ""}`));
  return out;
}

/* ── Where each setting comes from ── */

function settingRows(input: DoctorInput, host: DoctorHost): DoctorSetting[] {
  const saved = new Set(input.saved);
  const row = (key: string, value: string, origin: SettingOrigin, variable?: string): DoctorSetting => ({ key, value, origin, ...(variable ? { variable } : {}) });
  const rows: DoctorSetting[] = [row("data folder", input.home, input.homeOrigin, input.homeOrigin === "environment" ? "OMNIWARRANT_HOME" : undefined)];
  const engineVariable = host.env.OMNIWARRANT_PENTEST_ENGINE ? "OMNIWARRANT_PENTEST_ENGINE" : undefined;
  if (input.engine.root) rows.push(row("pentest engine files", input.engine.root, engineVariable ? "environment" : "default", engineVariable));
  const { settings } = input;
  if (!settings) return rows;
  const stored = (key: string): SettingOrigin => saved.has(key) ? "file" : "default";
  const modelVariable = ({ openai: "OPENAI_MODEL", anthropic: "ANTHROPIC_MODEL", morph: "MORPH_MODEL" } as Record<string, string>)[settings.provider];
  const modelFromEnvironment = !saved.has("model") && !saved.has("models") && modelVariable && host.env[modelVariable] ? modelVariable : undefined;
  const reasoningFromEnvironment = !saved.has("reasoning") && settings.reasoning !== undefined && host.env.OPENAI_REASONING_EFFORT === settings.reasoning;
  const defaults = settings.pentestDefaults;
  const switchedOff = host.env.OMNIWARRANT_NO_UPDATE_CHECK === "1";
  rows.push(
    row("provider", settings.provider, stored("provider")),
    row("model", settings.model, saved.has("model") || saved.has("models") ? "file" : modelFromEnvironment ? "environment" : "default", modelFromEnvironment),
    row("reasoning", settings.reasoning ?? "the model's own", reasoningFromEnvironment ? "environment" : stored("reasoning"), reasoningFromEnvironment ? "OPENAI_REASONING_EFFORT" : undefined),
    row("workers", String(settings.workers), stored("workers")),
    row("steps", String(settings.steps), stored("steps")),
    row("max spend per scan", settings.maxScanUsd === undefined ? "none" : `$${settings.maxScanUsd}`, stored("maxScanUsd")),
    // The text of the instructions is the user's own; only its size is shown.
    row("system instructions", settings.context ? `${settings.context.length} characters` : "empty", stored("context")),
    row("pentest limits", defaults && Object.keys(defaults).length ? Object.entries(defaults).map(([key, value]) => `${key} ${value}`).join(", ") : "the engine's defaults", stored("pentestDefaults")),
    row("custom endpoints", String(settings.customEndpoints?.length ?? 0), stored("customEndpoints")),
    // Whether a run's usage record counts the bytes of each part of a request: on unless it was turned off.
    row("pentest usage request sizes", settings.contextSizes === false ? "off" : "on", stored("contextSizes")),
    row("dashboard port", String(input.port.value), input.port.origin),
    row("automatic update check", switchedOff ? "off" : settings.updateCheck === true ? "on" : "off", switchedOff ? "environment" : stored("updateCheck"), switchedOff ? "OMNIWARRANT_NO_UPDATE_CHECK" : undefined),
  );
  return rows;
}

export interface DoctorInput {
  version: string;
  /** For example "Bun 1.4.5". */
  runtime: string;
  /** A standalone executable, not a source checkout. */
  packaged: boolean;
  home: string;
  homeOrigin: Exclude<SettingOrigin, "file">;
  /** The settings in effect; missing when the settings file could not be read. */
  settings?: Settings;
  settingsError?: string;
  /** The setting names in the settings file that were used, and those whose saved value this version could not use. */
  saved: string[];
  ignored: string[];
  /** The data folder's version, as its marker says. Reading it changes nothing. */
  data?: DataVersionView;
  /** How many provider keys are saved, or why the file of saved keys cannot be read. */
  credentials: { count: number; error?: string; /** Whether they are encrypted at rest, and whether the key to them can be used. */ secrets?: SecretsView };
  port: { value: number; origin: SettingOrigin; occupant: "free" | "this dashboard" | "other"; runningPort?: number };
  providers: ProviderStatus[];
  /** The update state as saved on disk. It must be read without asking anyone: a doctor never contacts an update source. */
  update?: UpdateView;
  engine: { root?: string; embedded: boolean };
  /** What the dashboard already knows about preparing the sandbox: it is under way, or it failed and why. */
  sandbox?: PentestSetup["sandbox"];
}

/** Runs every check and assembles the report. Nothing is changed on this machine and nothing is sent. */
export async function diagnose(input: DoctorInput, docker: Docker, host: DoctorHost = systemHost()): Promise<DoctorReport> {
  const insideWsl = host.platform === "linux" && host.release.toLowerCase().includes("microsoft");
  const platform = `${host.platform} ${host.arch}${insideWsl ? " (inside WSL)" : ""} · ${input.runtime}`;
  const checks: DoctorCheck[] = [
    check("install.version", "omniwarrant", "OmniWarrant", "ok", `Version ${input.version}, ${input.packaged ? "a standalone executable" : "running from source"}, on ${platform}.`),
    ...await inspectData(input, host),
    ...(input.data ? [dataVersionCheck(input.data)] : []),
    settingsCheck(input),
    credentialsCheck(input),
    portCheck(input),
    engineCheck(input),
  ];
  const dockerState = await inspectDocker(docker, host);
  checks.push(...dockerState.checks);
  if (host.platform === "win32") checks.push(...await inspectWsl(host, dockerState.usable));
  checks.push(...await sandboxChecks(input, docker, dockerState.usable));
  checks.push(...providerChecks(input.providers));
  if (input.update) checks.push(...updateChecks(input.update, input.settings?.updateCheck === true, host.env));
  const order = new Map(CHECK_GROUPS.map((group, index) => [group.id, index]));
  checks.sort((a, b) => (order.get(a.group) ?? 0) - (order.get(b.group) ?? 0));
  const summary = summarize(checks);
  return {
    version: input.version, platform, home: input.home, ok: summary.fail === 0,
    scansReady: !checks.some(item => blocks(item, "scans")), pentestsReady: !checks.some(item => blocks(item, "pentests")),
    summary, checks, settings: settingRows(input, host),
    // The same entries `omniwarrant providers` prints; a web address in one (a custom endpoint) is shown without any user name, password or token.
    providers: input.providers.map(provider => ({ ...provider, detail: withoutSecrets(provider.detail) })),
  };
}

