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

/** The most dashboard ports a run is handed: the engine takes 32 and always adds the default one itself (engine/src/ph4/engagement.py). */
export const MAX_CONTROL_PORTS = 31;

/**
 * The ports of OmniWarrant's own dashboard on this machine, for a pentest that is about to run: the port this process serves, the port
 * saved in Settings, and the ports of the dashboards of this data folder whose state file does not say that its process is gone. The egress proxy never connects to any of them
 * through localhost, 127.0.0.1, ::1 or host.docker.internal, whatever the scope says: the dashboard cannot tell a request the sandbox makes
 * from a person's click, so the sandbox must never reach it. This only ever adds ports to what the engine keeps off limits.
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
