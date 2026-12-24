import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { open, readdir, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { LocalWorkspace } from "../core/workspace";
import { atomicJson, atomicText, isMissing, privateDirectory, processAlive, processLock, readRegular, regularDirectory } from "../core/files";
import { startDashboard } from "../server";
import { SIGN_IN_PARAMETER, TOKEN_HEADER } from "../server/session";
import { standalone } from "../server/embedded";
import { openBrowser } from "./browser";
import { safe } from "./display";
import { Updater, automaticChecksOn } from "../core/updates";
import { diagnoseInstall } from "../core/doctor-install";

const runtimeSchema = z.object({
  version: z.literal(1), home: z.string(), port: z.number().int(), pid: z.number().int().positive(),
  instanceId: z.string().uuid(), token: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
type Runtime = z.infer<typeof runtimeSchema>;
const healthSchema = z.object({ app: z.literal("omniwarrant"), home: z.string(), instanceId: z.string().optional(), activeScans: z.number().int().nonnegative().optional() });

export interface DashboardStatus {
  state: "stopped" | "running" | "unmanaged" | "occupied";
  url: string;
  activeScans: number;
  detail?: string;
}

function checkedPort(port: number): number { return z.number().int().min(1).max(65535).parse(port); }
function runtimePath(home: string, port: number): string { return join(home, `dashboard-${port}.json`); }
function sessionKeyPath(home: string, port: number): string { return join(home, `dashboard-${port}.session-key`); }
function dashboardUrl(port: number): string { return `http://127.0.0.1:${checkedPort(port)}`; }
async function readRuntime(home: string, port: number): Promise<Runtime | undefined> {
  try {
    await regularDirectory(home);
    const parsed = runtimeSchema.safeParse(JSON.parse(await readRegular(runtimePath(home, port), 4096)));
    return parsed.success && parsed.data.home === home && parsed.data.port === port ? parsed.data : undefined;
  } catch { return undefined; }
}
/**
 * The key that signs the browsers this dashboard signs in, kept beside its state file (owner-only) so that a dashboard that restarts, after an
 * update for one, still knows them. Made once. When it cannot be kept the dashboard still starts, with a key of its own, and its browsers have
 * to be signed in again after a restart.
 */
async function loadSessionKey(home: string, port: number): Promise<string> {
  const path = sessionKeyPath(home, port);
  try {
    const kept = (await readRegular(path, 256)).trim();
    if (/^[a-f0-9]{64}$/.test(kept)) return kept;
  } catch { /* none yet, or one that cannot be read: a new one is made */ }
  const key = randomBytes(32).toString("hex");
  try { await atomicText(path, `${key}\n`); } catch { /* kept in memory only */ }
  return key;
}
async function withRuntimeLock<T>(home: string, port: number, action: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 4000;
  for (;;) {
    let release: () => Promise<void>;
    try { release = await processLock(join(home, `dashboard-${port}.state.lock`)); }
    catch (error) {
      if (!(error instanceof Error) || !/Another process owns|Storage recovery is busy/.test(error.message) || Date.now() >= deadline) throw error;
      await Bun.sleep(25); continue;
    }
    try { return await action(); } finally { await release(); }
  }
}
async function portOpen(port: number): Promise<boolean> {
  return new Promise(resolveResult => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const finish = (value: boolean) => { socket.destroy(); resolveResult(value); };
    socket.setTimeout(500, () => finish(true));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}
async function health(port: number) {
  const response = await fetch(`${dashboardUrl(port)}/api/health`, { signal: AbortSignal.timeout(2000), redirect: "error" });
  if (!response.ok) { await response.body?.cancel(); return undefined; }
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024) { await reader.cancel(); return undefined; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const parsed = healthSchema.safeParse(JSON.parse(Buffer.concat(chunks, size).toString("utf8")));
  return parsed.success ? parsed.data : undefined;
}

export async function getDashboardStatus(workspace: Pick<LocalWorkspace, "home">, port: number): Promise<DashboardStatus> {
  const url = dashboardUrl(port);
  let current: Awaited<ReturnType<typeof health>>;
  try { current = await health(port); }
  catch {
    return await portOpen(port)
      ? { state: "occupied", url, activeScans: 0, detail: "Another service is using this port or the dashboard is not responding." }
      : { state: "stopped", url, activeScans: 0 };
  }
  if (!current || current.home !== workspace.home) return { state: "occupied", url, activeScans: 0, detail: "This port belongs to another service or another OmniWarrant data directory." };
  const runtime = await readRuntime(workspace.home, port);
  const activeScans = current.activeScans ?? 0;
  if (runtime && runtime.instanceId === current.instanceId && processAlive(runtime.pid)) return { state: "running", url, activeScans };
  return { state: "unmanaged", url, activeScans, detail: "This dashboard was started without local lifecycle controls. Stop it in its original terminal." };
}

/**
 * The ports that a dashboard of this data folder keeps a state file for (`dashboard-<port>.json`), lowest first. A dashboard started
 * with `omniwarrant --port 7001` has its port saved nowhere else. The files are only listed, never read: what is in one is a token. A
 * dashboard that was killed leaves its file, and asking its port then finds nobody.
 */
export async function runtimePorts(home: string): Promise<number[]> {
  const ports = new Set<number>();
  for (const name of await readdir(home).catch(() => [] as string[])) {
    const match = /^dashboard-([1-9]\d{0,4})\.json$/.exec(name);
    if (match && Number(match[1]) <= 65535) ports.add(Number(match[1]));
  }
  return [...ports].sort((a, b) => a - b);
}

/** Who answers on a port: nobody, an OmniWarrant dashboard of this data folder, or another program. Only local requests are made. */
export async function portOccupant(workspace: Pick<LocalWorkspace, "home">, port: number): Promise<"free" | "this dashboard" | "other"> {
  const status = await getDashboardStatus(workspace, port);
  return status.state === "stopped" ? "free" : status.state === "occupied" ? "other" : "this dashboard";
}

/**
 * A link that signs a browser in to the running dashboard of this data folder: it works once, for two minutes. The dashboard gives the code to
 * whoever shows it the token of `dashboard-<port>.json`, which only the owner of the folder can read, and only from this machine. Nothing is
 * returned for a dashboard that has no such record (one started without lifecycle controls) or that does not answer.
 */
export async function signInLink(home: string, port: number): Promise<string | undefined> {
  const runtime = await readRuntime(home, port);
  if (!runtime) return undefined;
  try {
    const response = await fetch(`${dashboardUrl(port)}/api/session`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard", [TOKEN_HEADER]: runtime.token },
      body: "{}", signal: AbortSignal.timeout(5000), redirect: "error",
    });
    if (!response.ok) { await response.body?.cancel(); return undefined; }
    const answer = z.object({ code: z.string().regex(/^[a-f0-9]{48}$/) }).safeParse(await response.json());
    return answer.success ? `${dashboardUrl(port)}/?${SIGN_IN_PARAMETER}=${answer.data.code}` : undefined;
  } catch { return undefined; }
}

/** The line that gives a person who asked for no browser a way in: the sign-in link, when the dashboard can give one. */
export async function signInNote(home: string, port: number): Promise<string | undefined> {
  const link = await signInLink(home, port);
  return link ? `Sign in (this link works once, for two minutes): ${link}` : undefined;
}

/** Opens the dashboard in the browser, signed in when it can be (a link with a one-time code), and says where it is when no browser opens. */
async function openSignedIn(home: string, port: number, url: string, managed: boolean): Promise<void> {
  const target = (managed ? await signInLink(home, port) : undefined) ?? url;
  // A machine with no way to open a browser (a server, a minimal Linux) still has a running dashboard.
  await openBrowser(target).catch(() => console.error(`Open ${target} in your browser.`));
}

/** Opens only an identified OmniWarrant dashboard belonging to this data directory. */
export async function openDashboard(workspace: Pick<LocalWorkspace, "home">, port: number): Promise<DashboardStatus> {
  const status = await getDashboardStatus(workspace, port);
  if (status.state !== "running" && status.state !== "unmanaged") throw new Error(status.detail ?? "The dashboard is not running.");
  await openSignedIn(workspace.home, port, status.url, status.state === "running");
  return status;
}

export async function stopDashboard(workspace: Pick<LocalWorkspace, "home">, port: number): Promise<DashboardStatus> {
  const status = await getDashboardStatus(workspace, port);
  if (status.state === "stopped") return status;
  if (status.state !== "running") throw new Error(status.detail ?? "This dashboard cannot be stopped from here.");
  const runtime = await readRuntime(workspace.home, port);
  if (!runtime) throw new Error("The dashboard owner record changed. Check its status and retry.");
  const response = await fetch(`${status.url}/api/shutdown`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard", "X-OmniWarrant-Token": runtime.token },
    body: JSON.stringify({ instanceId: runtime.instanceId }), signal: AbortSignal.timeout(5000), redirect: "error",
  });
  if (!response.ok) throw new Error("The dashboard owner changed or shutdown was rejected. Check its status and retry.");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const current = await health(port).catch(() => undefined);
    if (current && current.instanceId !== runtime.instanceId) return getDashboardStatus(workspace, port);
    if (!current) {
      const status = await getDashboardStatus(workspace, port);
      if (status.state === "stopped") {
        const remaining = await readRuntime(workspace.home, port);
        if (remaining?.instanceId !== runtime.instanceId || !processAlive(remaining.pid)) return status;
      }
    }
    await Bun.sleep(100);
  }
  throw new Error("Shutdown was requested, but the dashboard is still finishing its scans. Check its status shortly.");
}

/** Foreground runner shared by explicit dashboard commands and detached launches. */
export async function runDashboard(workspace: LocalWorkspace, port: number, noOpen = false): Promise<Bun.Server<void> | undefined> {
  // A dashboard never starts on data written by a newer OmniWarrant (and the first start after an update converts it).
  await workspace.prepareData();
  const url = dashboardUrl(port);
  const runtime: Runtime = { version: 1, home: workspace.home, port, pid: process.pid, instanceId: crypto.randomUUID(), token: randomBytes(32).toString("hex") };
  let server: Bun.Server<void> | undefined;
  let stopping: Promise<void> | undefined;
  const stop = () => {
    stopping ??= (async () => {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
      try { await workspace.shutdown(); }
      finally {
        await server?.stop(true);
        await withRuntimeLock(workspace.home, port, async () => {
          const current = await readRuntime(workspace.home, port);
          if (current?.instanceId === runtime.instanceId) await unlink(runtimePath(workspace.home, port)).catch(error => { if (!isMissing(error)) throw error; });
        });
      }
    })();
    return stopping;
  };
  const onSignal = () => { void stop().catch(() => console.error("OmniWarrant could not finish shutting down cleanly.")); };
  // After an update the executable on disk is the new version: stop, then start it on the same port.
  const restart = async () => {
    await stop();
    const child = await launchDetached(workspace.home, port);
    child.unref();
    // Nothing should keep this process alive once the server has stopped; leave if something does.
    setTimeout(() => process.exit(0), 500).unref();
  };
  const updater = new Updater({
    home: workspace.home, afterInstall: restart, outbound: workspace.outbound,
    // Off unless the person turned it on in Settings; a copy with no release repository or key never asks anyway.
    automatic: async () => automaticChecksOn((await workspace.getConfiguration()).updateCheck),
  });
  await privateDirectory(workspace.home);
  try {
    await withRuntimeLock(workspace.home, port, async () => {
      // The installation check the Settings page shows: the same one `omniwarrant doctor` prints, for the port this dashboard really listens on.
      const diagnose = async (options: { refresh: boolean }) => diagnoseInstall(workspace, {
        refreshProviders: options.refresh, sandbox: workspace.pentests.sandboxState,
        port: { occupant: async checked => checked === port ? "this dashboard" : portOccupant(workspace, checked), runningPort: port },
      });
      const sessionKey = await loadSessionKey(workspace.home, port);
      server = startDashboard({ workspace, port, updater, diagnose, lifecycle: { home: workspace.home, instanceId: runtime.instanceId, token: runtime.token, activeScans: () => workspace.activeScanCount, shutdown: stop, sessionKey } });
      try { await atomicJson(runtimePath(workspace.home, port), runtime); }
      catch (error) {
        try { await workspace.shutdown(); } finally { await server.stop(true); }
        throw error;
      }
    });
  }
  catch (error) {
    const existing = await getDashboardStatus(workspace, port);
    if (existing.state !== "running" && existing.state !== "unmanaged") throw error;
    console.log(`OmniWarrant is already running at ${url}`);
    if (!noOpen) await openSignedIn(workspace.home, port, url, existing.state === "running");
    return undefined;
  }
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  console.log(`OmniWarrant dashboard: ${url}\nData: ${safe(workspace.home)}\nPress Ctrl+C to stop.`);
  if (!noOpen) await openSignedIn(workspace.home, port, url, true);
  // Started by a person in a terminal who asked for no browser: the way in is a link they open themselves. A dashboard that was started in the
  // background has no terminal, and its log is not the place for it.
  else if (process.stdout.isTTY) { const note = await signInNote(workspace.home, port); if (note) console.log(note); }
  return server;
}

/** Starts the same runner in an independent process that survives its launcher. */
export async function startDashboardBackground(workspace: Pick<LocalWorkspace, "home">, port: number, options: { open?: boolean; entrypoint?: string; startupTimeoutMs?: number } = {}): Promise<DashboardStatus> {
  const startupTimeoutMs = z.number().int().min(100).max(60_000).parse(options.startupTimeoutMs ?? 15_000);
  const current = await getDashboardStatus(workspace, port);
  if (current.state === "running" || current.state === "unmanaged") {
    if (options.open !== false) await openDashboard(workspace, port);
    return current;
  }
  if (current.state === "occupied") throw new Error(current.detail);
  const logPath = join(workspace.home, `dashboard-${port}.log`);
  let exited: number | null | undefined;
  const child = await launchDetached(workspace.home, port, options.entrypoint, code => { exited = code; });
  child.unref();
  let started: DashboardStatus;
  try {
    const deadline = Date.now() + startupTimeoutMs;
    for (;;) {
      const status = await getDashboardStatus(workspace, port);
      if (status.state === "running") {
        if ((await readRuntime(workspace.home, port))?.pid !== child.pid) await terminateLaunch(child);
        started = status; break;
      }
      if (exited !== undefined) throw new Error(`The dashboard did not start. Check ${safe(logPath)} for details.`);
      if (Date.now() >= deadline) throw new Error(`The dashboard did not start within its deadline. Check ${safe(logPath)} for details.`);
      await Bun.sleep(100);
    }
  } catch (error) { await terminateLaunch(child); throw error; }
  if (options.open !== false) await openDashboard(workspace, port);
  return started;
}

/** Starts `omniwarrant dashboard` for this data folder in its own process group, writing to the dashboard log. */
async function launchDetached(home: string, port: number, entrypoint?: string, onExit?: (code: number | null) => void): Promise<ChildProcess> {
  const script = entrypoint ?? process.argv[1];
  if (!standalone && !script) throw new Error("Could not locate the OmniWarrant executable. Run omniwarrant dashboard from a terminal.");
  await privateDirectory(home);
  const log = await open(join(home, `dashboard-${port}.log`), constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  let child: ChildProcess | undefined;
  try {
    const info = await log.stat();
    if (!info.isFile() || info.nlink !== 1) throw new Error("Dashboard logs must be stored in a regular file without hard links.");
    if (process.platform !== "win32") await log.chmod(0o600);
    const launcher = standalone && !entrypoint ? [] : [resolve(script!)];
    child = spawn(process.execPath, [...launcher, "dashboard", "--port", String(port), "--home", home, "--no-open"], {
      detached: true, stdio: ["ignore", log.fd, log.fd], env: process.env,
    });
    if (onExit) child.once("exit", onExit);
    const spawned = child;
    await new Promise<void>((resolveSpawn, reject) => { spawned.once("spawn", resolveSpawn); spawned.once("error", reject); });
    return child;
  } catch (error) { if (child) await terminateLaunch(child); throw error; }
  finally { await log.close(); }
}

/** Only terminate the process group created by this failed launch, never a stored PID. */
async function terminateLaunch(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const stop = (signal: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid!, signal);
    } catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "ESRCH")) throw error; }
  };
  const wait = (milliseconds: number) => new Promise<void>(resolveWait => {
    if (child.exitCode !== null || child.signalCode !== null) { resolveWait(); return; }
    const done = () => { clearTimeout(timer); child.removeListener("exit", done); resolveWait(); };
    const timer = setTimeout(done, milliseconds);
    child.once("exit", done);
  });
  stop("SIGTERM");
  await wait(1500);
  if (child.exitCode === null && child.signalCode === null) {
    stop("SIGKILL");
    await wait(1000);
  }
}

/**
 * The running dashboard of this data folder, if there is one: on each port given, first to last. Only 127.0.0.1 is asked, and only an
 * OmniWarrant that answers for this very data folder counts. A pentest run belongs to the process that started it, so the dashboard is the
 * only one that knows which runs are working and the only one that can stop one (`omniwarrant pentest`).
 */
export async function ownDashboard(workspace: Pick<LocalWorkspace, "home">, ports: readonly number[]): Promise<DashboardStatus | undefined> {
  for (const port of new Set(ports)) {
    const status = await getDashboardStatus(workspace, port);
    if (status.state === "running" || status.state === "unmanaged") return status;
  }
  return undefined;
}

/** The most the command line reads of one answer of the dashboard. */
const MAX_ANSWER_BYTES = 256 * 1024 * 1024;
/** The only routes `omniwarrant pentest` asks: the list of pentests, one pentest with its runs, and the Stop of one run. */
const PENTEST_READS = /^\/api\/pentests(?:\/[a-f0-9-]{36})?$/;
const PENTEST_STOP = /^\/api\/pentests\/[a-f0-9-]{36}\/runs\/[a-f0-9-]{36}\/cancel$/;

/**
 * Asks one of three routes of this machine's own dashboard (`url` is the one `ownDashboard` found: 127.0.0.1 and a port, nothing else), the
 * way the dashboard's own pages do: the list of pentests, one pentest with its runs, and the Stop of one run. Nothing else can be asked
 * with it, so it cannot start or resume a run, change a setting or stop the dashboard. A POST carries the same header the pages send and an
 * empty JSON object. The dashboard answers only its owner, so every request also carries the token of this data folder's record for that
 * port (`home`), which the owner alone can read. Returns the answer's text; a refusal is thrown with the dashboard's own sentence.
 */
export async function pentestRoute(url: string, path: string, method: "GET" | "POST" = "GET", home?: string): Promise<string> {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url)) throw new Error("Only this machine's own dashboard can be asked.");
  if (!(method === "POST" ? PENTEST_STOP : PENTEST_READS).test(path)) throw new Error("Only the pentest routes that list, read and stop can be asked.");
  // The dashboard answers its owner only: the token of this data folder's own record for this port (`home`), sent to this address and no other.
  const token = home === undefined ? undefined : (await readRuntime(home, Number(new URL(url).port)))?.token;
  const headers: Record<string, string> = { ...(method === "POST" ? { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" } : {}), ...(token ? { [TOKEN_HEADER]: token } : {}) };
  let response: Response;
  try {
    response = await fetch(`${url}${path}`, {
      // Stopping a run waits for its sandbox to stop, as the dashboard's own Stop button does.
      method, redirect: "error", signal: AbortSignal.timeout(method === "POST" ? 120_000 : 60_000), headers,
      ...(method === "POST" ? { body: "{}" } : {}),
    });
  } catch (error) {
    throw new Error(error instanceof Error && error.name === "TimeoutError" ? "The dashboard did not answer in time." : "The dashboard did not answer. Check it with omniwarrant dashboard status.");
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_ANSWER_BYTES) { await reader.cancel(); throw new Error("The dashboard's answer is larger than the command line reads."); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
  }
  const text = Buffer.concat(chunks, size).toString("utf8");
  if (response.ok) return text;
  let sentence: unknown;
  try { sentence = (JSON.parse(text) as { error?: unknown }).error; } catch { /* not a JSON answer */ }
  throw new Error(typeof sentence === "string" && sentence ? sentence : `The dashboard answered ${response.status}.`);
}
