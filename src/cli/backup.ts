import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BackupError } from "../core/backup";
import type { LocalWorkspace } from "../core/workspace";
import { DEFAULT_KEEP, EVIDENCE_NOTE, KEY_NOTE, LEFT_OUT_SENTENCE, backupLines, formatSize, formatWhen, plural, previewLines, restoredLines, restoreWarning } from "../shared/backup";
import type { CliValues } from "./args";
import { getDashboardStatus, type DashboardStatus } from "./dashboard";
import { safe } from "./display";

/** What a test can replace in these commands: the look at the dashboard, which is the only thing here that talks to a program. */
export interface BackupDependencies {
  /** The dashboard of this data folder, if one is running, and how much it has running. Only this machine is asked. */
  dashboard?: (workspace: Pick<LocalWorkspace, "home" | "getConfiguration">) => Promise<Pick<DashboardStatus, "state" | "activeScans">>;
}

async function dashboardOf(workspace: Pick<LocalWorkspace, "home" | "getConfiguration">, dependencies: BackupDependencies): Promise<Pick<DashboardStatus, "state" | "activeScans">> {
  if (dependencies.dashboard) return dependencies.dashboard(workspace);
  // Settings that cannot be read are no reason to refuse: they may be what the restore is for. The default port is then the one asked.
  const port = await workspace.getConfiguration().then(settings => settings.port, () => 6969);
  return getDashboardStatus(workspace, port).catch(() => ({ state: "stopped" as const, activeScans: 0 }));
}

/** A scan or a pentest the dashboard is running is invisible from here but for what it says about itself. */
const dashboardBusy = (workspace: Pick<LocalWorkspace, "home" | "getConfiguration">, dependencies: BackupDependencies) => async () => {
  const dashboard = await dashboardOf(workspace, dependencies);
  return dashboard.activeScans > 0 ? "The dashboard is running a scan or a pentest." : undefined;
};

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
  if (dashboard.state === "running" || dashboard.state === "unmanaged") {
    throw new BackupError("busy", "The dashboard is running, and it would go on writing to the data it is replacing. Stop it with omniwarrant dashboard stop, then restore again, or restore from Settings > Data in the dashboard.");
  }
  const report = await workspace.backups.restore(archive, { alsoBusy: dashboardBusy(workspace, dependencies) });
  if (values.json) return json({ applied: true, ...report });
  for (const line of restoredLines(report)) console.log(safe(line));
  if (report.safetyCopy) console.log(`  ${safe(report.safetyCopy.path)}`);
  if (report.restored.testAccountsLeftOut) console.log(`${plural(report.restored.testAccountsLeftOut, "pentest")} in it need${report.restored.testAccountsLeftOut === 1 ? "s" : ""} the test accounts and header values added again.`);
}
