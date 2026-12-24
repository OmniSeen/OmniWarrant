import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { processAlive, readRegular } from "./files";

/**
 * The ports a dashboard of this data folder keeps a state file for (`dashboard-<port>.json`), lowest first. A dashboard started with
 * `omniwarrant --port 7001` has its port saved nowhere else. The files are only listed, never read: what is in one is a token. A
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

/**
 * Whether the dashboard that wrote this state file may still be serving: false only when the file says which process it was and that process
 * is gone. A file that cannot be read, or does not say, keeps its port off limits: the safe side. Only the process number is read, never the token.
 */
async function maybeServing(home: string, port: number): Promise<boolean> {
  try {
    const pid = (JSON.parse(await readRegular(join(home, `dashboard-${port}.json`), 4096)) as { pid?: unknown }).pid;
    return !(typeof pid === "number" && !processAlive(pid));
  } catch { return true; }
}

const serving = new Set<number>();

/**
 * Said by the dashboard this process serves (src/server/index.ts), with the port it really listens on (one the system picked, when it was asked for
 * 0): every pentest this process starts keeps it off limits. It is a list of this process, not a call to the workspace, so that a dashboard asks
 * nothing of the workspace before a request comes.
 */
export function noteServingPort(port: number | undefined): void {
  if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535) serving.add(port);
}

/** The most dashboard ports of this process that are named: a process serves one, and one that started many (a test run) keeps the newest. */
export const MAX_SERVING_PORTS = 8;

/** The ports the dashboards of this process listen on, the newest first, at most MAX_SERVING_PORTS of them. */
export function servingPorts(): number[] {
  return [...serving].reverse().slice(0, MAX_SERVING_PORTS);
}

/** The most dashboard ports a run is handed: the engine takes 32 and always adds the default one itself (engine/src/ph4/engagement.py). */
export const MAX_CONTROL_PORTS = 31;

/**
 * The ports of OmniWarrant's own dashboard on this machine, for a pentest that is about to run: the port this process serves, the port
 * saved in Settings, and the ports of the dashboards of this data folder whose state file does not say that its process is gone. The egress proxy never connects to any of them
 * through localhost, 127.0.0.1, ::1 or host.docker.internal, whatever the scope says: the dashboard is the test's own control plane, its API asks
 * for the owner's token or a signed-in browser (src/server/session.ts) and a dashboard that asks for nothing (a test, the development server) would
 * take the sandbox for a person, so the sandbox never reaches it at all. This only ever adds ports to what the engine keeps off limits.
 *
 * The ones that matter most come first, so that a data folder with many old state files cannot push the running dashboard's port out.
 */
export async function controlPorts(options: { home: string; saved?: number; running?: Iterable<number> }): Promise<number[]> {
  const valid = (port: unknown): port is number => typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
  // A dashboard that was killed leaves its file, and its port may be a service of the person's now: it is not kept off limits for that.
  const listed = await runtimePorts(options.home);
  const serving = (await Promise.all(listed.map(port => maybeServing(options.home, port)))).flatMap((yes, index) => (yes ? [listed[index]!] : []));
  const ordered = [...(options.running ?? []), ...(options.saved === undefined ? [] : [options.saved]), ...serving];
  return [...new Set(ordered.filter(valid))].slice(0, MAX_CONTROL_PORTS).sort((a, b) => a - b);
}
