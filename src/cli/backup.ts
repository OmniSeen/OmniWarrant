import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BackupError } from "../core/backup";
import type { LocalWorkspace } from "../core/workspace";
import { DEFAULT_KEEP, EVIDENCE_NOTE, KEY_NOTE, LEFT_OUT_SENTENCE, backupLines, formatSize, formatWhen, plural, previewLines, restoredLines, restoreWarning } from "../shared/backup";
import type { CliValues } from "./args";
import { getDashboardStatus, runtimePorts, type DashboardStatus } from "./dashboard";
import { safe } from "./display";

type PortLook = Pick<DashboardStatus, "state" | "activeScans">;
/** What these commands need to know of the dashboards of a data folder, taken together. */
interface Look extends PortLook {
  /** The ports of the dashboards that are up (running, or started without controls), and the saved port: when every port was asked. */
  up?: readonly number[];
  saved?: number;
}

/** What a test can replace in these commands: the look at the dashboards, which is the only thing here that talks to a program. */
export interface BackupDependencies {
  /** The dashboards of this data folder, if any is running, and how much they have running, taken together. Only this machine is asked. */
  dashboard?: (workspace: Pick<LocalWorkspace, "home" | "getConfiguration">) => Promise<Look>;
  /** What the dashboard on one port says, asked for each port a dashboard may be on. A test replaces it, so that no real port is asked. */
  portStatus?: (workspace: Pick<LocalWorkspace, "home">, port: number) => Promise<PortLook>;
}

/** Which of two states says more about a dashboard: one that is up with its controls, one without, another program on the port, nobody. */
const RANK: Record<DashboardStatus["state"], number> = { stopped: 0, occupied: 1, unmanaged: 2, running: 3 };
const isUp = (state: DashboardStatus["state"]) => state === "running" || state === "unmanaged";

/**
 * Every dashboard of this data folder that may be running, as one look. `omniwarrant --port 7001` saves its port nowhere, and neither
 * `backup` nor `restore` takes a --port, so the ports asked are the saved one and each one a dashboard keeps a state file for in the
 * data folder. A pentest in one of them holds no lock file, so what it says about itself is all there is to see.
 */
async function dashboardOf(workspace: Pick<LocalWorkspace, "home" | "getConfiguration">, dependencies: BackupDependencies): Promise<Look> {
  if (dependencies.dashboard) return dependencies.dashboard(workspace);
  // Settings that cannot be read are no reason to refuse: they may be what the restore is for. The default port is then the one asked.
  const saved = await workspace.getConfiguration().then(settings => settings.port, () => 6969);
  const ports = [...new Set([saved, ...await runtimePorts(workspace.home)])];
  const ask = dependencies.portStatus ?? getDashboardStatus;
  const looks = await Promise.all(ports.map(async (port): Promise<PortLook & { port: number }> => {
    try { return { port, ...await ask(workspace, port) }; }
    catch { return { port, state: "stopped", activeScans: 0 }; }
  }));
  return {
    state: looks.reduce<DashboardStatus["state"]>((most, look) => (RANK[look.state] > RANK[most] ? look.state : most), "stopped"),
    activeScans: looks.reduce((total, look) => total + look.activeScans, 0),
    up: looks.filter(look => isUp(look.state)).map(look => look.port),
    saved,
  };
}

/** A scan or a pentest a dashboard is running is invisible from here but for what it says about itself. */
const dashboardBusy = (workspace: Pick<LocalWorkspace, "home" | "getConfiguration">, dependencies: BackupDependencies, options: { anyDashboard?: boolean } = {}) => async () => {
  const dashboard = await dashboardOf(workspace, dependencies);
  if (options.anyDashboard && isUp(dashboard.state)) return "The dashboard is running.";
  return dashboard.activeScans > 0 ? "The dashboard is running a scan or a pentest." : undefined;
};

/** "7001", "7001 and 7002", "7001, 7002 and 7003". */
const listed = (items: readonly number[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Why a restore does not go ahead while a dashboard is up, and the command that stops each one: --port only where it is not the saved port. */
function dashboardUp(look: Look): string {
  const ports = look.up ?? [];
  const stop = (port: number) => (port === look.saved ? "omniwarrant dashboard stop" : `omniwarrant dashboard stop --port ${port}`);
  const after = "then restore again, or restore from Settings > Data in the dashboard.";
  if (ports.length === 0 || (ports.length === 1 && ports[0] === look.saved)) return `The dashboard is running, and it would go on writing to the data it is replacing. Stop it with omniwarrant dashboard stop, ${after}`;
  if (ports.length === 1) return `The dashboard on port ${ports[0]} is running, and it would go on writing to the data it is replacing. Stop it with ${stop(ports[0]!)}, ${after}`;
  return `Dashboards on ports ${listed(ports)} are running, and they would go on writing to the data they are replacing. Stop each of them (${ports.map(stop).join(", ")}), ${after}`;
}

function keepOf(values: Pick<CliValues, "keep">): number | undefined {
  if (values.keep === undefined) return undefined;
  return /^\d+$/.test(values.keep) ? Number(values.keep) : Number.NaN;
}

/** `omniwarrant backup [list] [--keep N] [--to DIRECTORY] [--json]` */
export async function runBackup(workspace: LocalWorkspace, positionals: string[], values: Pick<CliValues, "keep" | "to" | "json">, dependencies: BackupDependencies = {}): Promise<void> {
  const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  if (positionals[1] === "list") {
    const listing = await workspace.backups.list(values.to === undefined ? undefined : resolve(values.to));
    if (values.json) return json(listing);
    if (!listing.backups.length) return console.log(`No backups in ${safe(listing.directory)}. Make one with: omniwarrant backup`);
    console.log(`Backups in ${safe(listing.directory)}, newest first:`);
    for (const entry of listing.backups) console.log(`  ${safe(entry.name)}  ${formatWhen(entry.createdAt)}  ${formatSize(entry.bytes)}${entry.kind === "before-restore" ? "  (kept before a restore)" : ""}`);
    return;
  }
  const keep = keepOf(values);
  const report = await workspace.backups.create({ ...(keep === undefined ? {} : { keep }), ...(values.to === undefined ? {} : { to: values.to }), alsoBusy: dashboardBusy(workspace, dependencies) });
  if (values.json) return json({ ...report, left_out: LEFT_OUT_SENTENCE });
  const [first, ...more] = backupLines(report, keep ?? DEFAULT_KEEP);
  console.log(safe(first));
  console.log(`Archive: ${safe(report.path)}`);
  for (const line of more) console.log(safe(line));
  console.log(LEFT_OUT_SENTENCE);
  console.log(KEY_NOTE);
  console.log(EVIDENCE_NOTE);
}

/** The archive a person names: a file where they said, or a backup of this program's by its name in the backup folder. */
async function archiveFor(workspace: LocalWorkspace, name: string): Promise<string> {
  const given = resolve(name);
  if (await stat(given).then(info => info.isFile(), () => false)) return given;
  const kept = join(workspace.backups.directory, name);
  return !/[\\/]/.test(name) && await stat(kept).then(info => info.isFile(), () => false) ? kept : given;
}

/** `omniwarrant restore <archive> [--yes] [--json]`: checks the archive and says what it would do; with --yes, does it. */
export async function runRestore(workspace: LocalWorkspace, positionals: string[], values: Pick<CliValues, "yes" | "json">, dependencies: BackupDependencies = {}): Promise<void> {
  const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  const archive = await archiveFor(workspace, positionals[1]!);
  if (!values.yes) {
    const info = await workspace.backups.inspect(archive);
    if (values.json) return json({ applied: false, backup: info });
    for (const line of previewLines(info)) console.log(safe(line));
    console.log(restoreWarning(workspace.backups.directory));
    console.log(`\nNothing was changed. To restore, run: omniwarrant restore ${safe(positionals[1]!)} --yes`);
    return;
  }
  // A running dashboard would go on writing to the folder that is being replaced: it is stopped first. The one in the browser restores from inside.
  const dashboard = await dashboardOf(workspace, dependencies);
  if (isUp(dashboard.state)) throw new BackupError("busy", dashboardUp(dashboard));
  // The restore asks again before it replaces anything, and a dashboard started since is one more reason to stop.
  const report = await workspace.backups.restore(archive, { alsoBusy: dashboardBusy(workspace, dependencies, { anyDashboard: true }) });
  if (values.json) return json({ applied: true, ...report });
  for (const line of restoredLines(report)) console.log(safe(line));
  if (report.safetyCopy) console.log(`  ${safe(report.safetyCopy.path)}`);
  if (report.restored.testAccountsLeftOut) console.log(`${plural(report.restored.testAccountsLeftOut, "pentest")} in it need${report.restored.testAccountsLeftOut === 1 ? "s" : ""} the test accounts and header values added again.`);
}
