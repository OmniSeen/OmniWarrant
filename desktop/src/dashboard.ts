/**
 * How the desktop app gets to the dashboard: it runs `omniwarrant dashboard start --no-open` with Bun, which starts the background
 * dashboard or reuses the one that runs, and prints a one-time sign-in link. The app does not read the data folder or its token
 * itself. The link goes to the window and nowhere else: it is never logged, saved or put in an error message.
 *
 * Nothing here needs Electron, so tests run it against a real dashboard without a window (tests/desktop/).
 */
import { spawn } from "node:child_process";
import { delimiter, join } from "node:path";

export interface DashboardAddress {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  /** The one-time link, absent for a dashboard that cannot give one (started without lifecycle controls). */
  signIn?: string;
}

/** The two lines the command prints (src/cli/run.ts and `signInNote` in src/cli/dashboard.ts). */
export function parseDashboardOutput(output: string): DashboardAddress | undefined {
  const url = /^OmniWarrant dashboard: (http:\/\/127\.0\.0\.1:\d{1,5})\r?$/m.exec(output)?.[1];
  if (!url) return undefined;
  const signIn = /^Sign in \([^)\n]*\): (http:\/\/127\.0\.0\.1:\d{1,5}\/\?session=[a-f0-9]{48})\r?$/m.exec(output)?.[1];
  return signIn?.startsWith(`${url}/?`) ? { url, signIn } : { url };
}

/** A sentence that can be shown: whatever looks like a sign-in code is taken out. */
export function withoutSignIn(text: string): string {
  return text.replace(/session=[A-Za-z0-9]+/g, "session=…");
}

export function startArguments(cli: string, options: { port?: string; home?: string }): string[] {
  return [cli, "dashboard", "start", "--no-open",
    ...(options.port ? ["--port", options.port] : []), ...(options.home ? ["--home", options.home] : [])];
}

/**
 * The Bun that runs the dashboard: the first of the ones the app was told about, else one on PATH, else Bun's own install folder,
 * else the one that worked last time. A shim (`bun.cmd`) is not taken: it needs a shell.
 */
export function findBun(options: {
  told: readonly (string | undefined)[];
  path: string | undefined;
  home: string;
  last?: string;
  windows: boolean;
  exists: (file: string) => boolean;
}): string | undefined {
  const name = options.windows ? "bun.exe" : "bun";
  const onPath = (options.path ?? "").split(delimiter).filter(Boolean).map(folder => join(folder, name));
  return [...options.told, ...onPath, join(options.home, ".bun", "bin", name), options.last]
    .find((file): file is string => !!file && options.exists(file));
}

/** The arguments that start the app again as it is: for the shortcut and for a window pinned to the taskbar. */
export function relaunchArguments(desktop: string, bun: string): string {
  return `"${desktop}" --ow-bun="${bun}"`;
}

const MOST_OUTPUT = 64 * 1024;
/** How long after the command has ended its last words are still waited for. */
const DRAIN_MS = 500;

/** Starts or reuses the dashboard. Rejects with the command's own sentence when it could not. */
export function startDashboard(options: {
  bun: string;
  cli: string;
  port?: string;
  home?: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): Promise<DashboardAddress> {
  return new Promise((resolve, reject) => {
    const env = { ...options.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(options.bun, startArguments(options.cli, options), { cwd: options.cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "", errors = "", settled = false;
    child.stdout.setEncoding("utf8").on("data", (text: string) => { if (output.length < MOST_OUTPUT) output += text; });
    child.stderr.setEncoding("utf8").on("data", (text: string) => { if (errors.length < MOST_OUTPUT) errors += text; });
    const settle = (result: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      result();
    };
    const timer = setTimeout(() => {
      child.kill();
      settle(() => reject(new Error("The dashboard command did not answer in time.")));
    }, options.timeoutMs ?? 60_000);
    child.once("error", error => settle(() => reject(error)));
    // The dashboard started in the background may keep these pipes open (Windows hands them down), so the command has ended
    // when its process has, not when its pipes close.
    child.once("exit", code => {
      const end = () => settle(() => {
        const address = code === 0 ? parseDashboardOutput(output) : undefined;
        if (address) return resolve(address);
        const said = withoutSignIn(errors.trim().replace(/^OmniWarrant: /, ""));
        reject(new Error(said || "The dashboard command failed."));
      });
      const drain = setTimeout(end, DRAIN_MS);
      child.once("close", () => { clearTimeout(drain); end(); });
    });
  });
}
