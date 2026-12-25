import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { z } from "zod";
import { version } from "../../package.json";
import { Docker } from "../harnesses/pentest/docker";
import { embeddedEngine } from "../harnesses/pentest/embedded-engine";
import { engineRoot as findEngineRoot, unpackedEngine } from "../harnesses/pentest/engine";
import { providerStatuses } from "../providers";
import { SETTINGS_FILE_MAX_BYTES, settingsPatchSchema, type Settings } from "../shared/contracts";
import type { DoctorReport, SettingOrigin } from "../shared/doctor";
import type { PentestSetup } from "../shared/pentest";
import type { ProviderStatus } from "../shared/providers";
import { standalone } from "../server/embedded";
import { readCredentials } from "./credentials";
import { secretsView } from "./secrets";
import { dataVersionView } from "./migrations";
import { diagnose, systemHost, type DoctorHost, type DoctorInput } from "./doctor";
import { readRegular } from "./files";
import { Updater, type UpdaterOptions } from "./updates";
import type { LocalWorkspace } from "./workspace";

export interface InstallOptions {
  /**
   * The dashboard's port. `override` is a port chosen on the command line, to see whether it is usable;
   * `occupant` says who answers on a port, and `runningPort` is the port this very dashboard listens on.
   */
  port: { override?: number; occupant: (port: number) => Promise<"free" | "this dashboard" | "other">; runningPort?: number };
  /** Ask the Codex and Claude Code programs for their login again instead of reusing an answer from the last few seconds. */
  refreshProviders?: boolean;
  /** What the dashboard already knows about preparing the sandbox (`pentests.sandboxState`). It is read from memory: nothing is asked of Docker or the network for it. */
  sandbox?: PentestSetup["sandbox"];
  /** Tests give fakes for what the machine would answer. */
  docker?: Docker;
  host?: DoctorHost;
  updates?: Pick<UpdaterOptions, "repository" | "keys" | "fetch" | "version">;
}

/** The setting names in settings.json, split into those this version can use and those whose saved value it cannot. */
async function settingsFile(home: string): Promise<{ saved: string[]; ignored: string[] }> {
  try {
    const parsed: unknown = JSON.parse(await readRegular(join(home, "settings.json"), SETTINGS_FILE_MAX_BYTES));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { saved: [], ignored: [] };
    const fields = settingsPatchSchema.shape as Record<string, z.ZodType>;
    const saved: string[] = [], ignored: string[] = [];
    // Only OmniWarrant's own names are looked at; anything else in the file is left alone.
    for (const [key, value] of Object.entries(parsed)) if (fields[key]) (fields[key].safeParse(value).success ? saved : ignored).push(key);
    return { saved, ignored };
  } catch { return { saved: [], ignored: [] }; }
}

/** How the data folder was chosen: OMNIWARRANT_HOME, --home, or neither. */
function homeOrigin(home: string, env: NodeJS.ProcessEnv): "environment" | "command line" | "default" {
  if (env.OMNIWARRANT_HOME && resolve(env.OMNIWARRANT_HOME) === home) return "environment";
  return home === resolve(homedir(), ".omniwarrant") ? "default" : "command line";
}

/**
 * Collects what this machine says about the installation and runs the checks. Read only: nothing is saved, started or
 * stopped, and nothing is sent. The update state is read as saved on disk and an update source is never asked, whatever
 * the automatic-check setting says.
 */
export async function diagnoseInstall(workspace: Pick<LocalWorkspace, "home" | "getConfiguration">, options: InstallOptions): Promise<DoctorReport> {
  const host = options.host ?? systemHost();
  const home = workspace.home;
  let settings: Settings | undefined, settingsError: string | undefined;
  try { settings = await workspace.getConfiguration(); }
  catch (error) { settingsError = error instanceof Error ? error.message : "The saved settings could not be read."; }
  const file = await settingsFile(home);
  let credentials: DoctorInput["credentials"];
  let providers: ProviderStatus[];
  let keys: Awaited<ReturnType<typeof readCredentials>> = {};
  // Whether the saved keys are encrypted, and whether the key to them can be used. It reads two small files; no key is opened here.
  const secrets = await secretsView(home).catch(() => undefined);
  try { keys = await readCredentials(home); credentials = { count: Object.keys(keys).length, ...(secrets ? { secrets } : {}) }; }
  catch (error) { credentials = { count: 0, error: error instanceof Error ? error.message : "The saved keys could not be read.", ...(secrets ? { secrets } : {}) }; }
  // The same entries `omniwarrant providers` prints. Only a key's presence and where it came from are kept.
  try { providers = await providerStatuses(options.refreshProviders ?? false, keys, settings?.customEndpoints ?? []); } catch { providers = []; }
  const value = options.port.override ?? settings?.port ?? 6969;
  const root = findEngineRoot() ?? unpackedEngine(home);
  // A fresh Updater with no automatic check: viewing it reads the saved answer and never contacts the update source.
  const update = await new Updater({ ...options.updates, home }).view().catch(() => undefined);
  const data = await dataVersionView(home).catch(() => undefined);
  return diagnose({
    version, runtime: typeof Bun === "undefined" ? `Node ${process.version}` : `Bun ${Bun.version}`, packaged: standalone,
    home, homeOrigin: homeOrigin(home, host.env), settings, ...(settingsError ? { settingsError } : {}), saved: file.saved, ignored: file.ignored, credentials,
    port: {
      value, origin: (options.port.override !== undefined ? "command line" : file.saved.includes("port") ? "file" : "default") satisfies SettingOrigin,
      occupant: await options.port.occupant(value), ...(options.port.runningPort !== undefined ? { runningPort: options.port.runningPort } : {}),
    },
    providers, ...(update ? { update } : {}), ...(data ? { data } : {}), engine: { ...(root ? { root } : {}), embedded: Object.keys(embeddedEngine).length > 0 },
    ...(options.sandbox ? { sandbox: options.sandbox } : {}),
  }, options.docker ?? new Docker(), host);
}
