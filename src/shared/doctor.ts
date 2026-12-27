import { fill, msg, type Translate } from "./i18n-mark";
import type { PentestSetup } from "./pentest";
import type { ProviderStatus } from "./providers";

/**
 * What `omniwarrant doctor` and the dashboard's "Installation health" panel show: a list of checks about this
 * installation, and where each setting comes from. It is built from what is on this machine and sends nothing anywhere.
 * It never holds a key, a token or a password; a provider is only said to be connected, and by which variable.
 */

/** ok: as it should be. info: a fact, or something optional that is not set up. warn: may cause trouble. fail: something will not work. */
export type CheckStatus = "ok" | "info" | "warn" | "fail";
export type CheckGroup = "omniwarrant" | "docker" | "wsl" | "sandbox" | "providers" | "updates";

/** The groups in the order they are shown, with the title each one has. */
export const CHECK_GROUPS: readonly { id: CheckGroup; title: string }[] = [
  { id: "omniwarrant", title: "OmniWarrant" },
  { id: "docker", title: msg("Docker (needed for pentests)") },
  { id: "wsl", title: "WSL 2 (Windows)" },
  { id: "sandbox", title: msg("Pentest sandbox") },
  { id: "providers", title: msg("Model providers") },
  { id: "updates", title: msg("Updates") },
];

export interface DoctorCheck {
  /** A stable name for scripts and tests, such as "docker.daemon". */
  id: string;
  group: CheckGroup;
  title: string;
  status: CheckStatus;
  /** What was found. */
  detail: string;
  /** What to do about it, when something is wrong. */
  fix?: string;
  /** What this check stops from starting while it is a warning or a problem. */
  blocks?: ("scans" | "pentests")[];
}

/** Where a setting's value comes from. */
export type SettingOrigin = "default" | "file" | "environment" | "command line";

export interface DoctorSetting {
  key: string;
  /** The value, or a description of it: the system instructions are "120 characters", never their text. */
  value: string;
  origin: SettingOrigin;
  /** The environment variable, when the origin is the environment. */
  variable?: string;
}

export interface DoctorReport {
  version: string;
  /** For example "win32 x64 · Bun 1.4.5". */
  platform: string;
  /** The folder scans, pentests and settings are saved in. */
  home: string;
  /** No check found a problem. */
  ok: boolean;
  /** Nothing stops a code scan from starting: a model provider is connected and the data folder works. */
  scansReady: boolean;
  /** Nothing stops a pentest from starting. GET /api/ready gives the dashboard's own answer to the same question. */
  pentestsReady: boolean;
  summary: Record<CheckStatus, number>;
  checks: DoctorCheck[];
  settings: DoctorSetting[];
  /** The same entries `omniwarrant providers --json` prints. */
  providers: ProviderStatus[];
}

export interface DoctorResponse { report: DoctorReport }

/** GET /api/ready: status 200 when a pentest can start, 503 with the same body when it cannot. */
export interface ReadyResponse { ready: boolean; version: string; setup: PentestSetup }

export const STATUS_LABEL: Record<CheckStatus, string> = { ok: msg("ok"), info: msg("info"), warn: msg("warning"), fail: msg("problem") };

/** The checks of one group, in the order they were made. */
export const checksOf = (report: Pick<DoctorReport, "checks">, group: CheckGroup): DoctorCheck[] => report.checks.filter(check => check.group === group);

/** A check that stands in the way of starting `what`. */
export const blocks = (check: DoctorCheck, what: "scans" | "pentests"): boolean =>
  (check.status === "fail" || check.status === "warn") && !!check.blocks?.includes(what);

/**
 * The sentences at the top of a report: whether scans and pentests can start, and what stands in the way. English unless a screen
 * hands its translator, which translates the titles of what stands in the way too.
 */
export function verdict(report: Pick<DoctorReport, "scansReady" | "pentestsReady" | "checks">, translate: Translate = fill): string[] {
  const stands = (what: "scans" | "pentests") => report.checks.filter(check => blocks(check, what)).map(check => translate(check.title)).join("; ");
  const scans = stands("scans"), pentests = stands("pentests");
  const lines: string[] = [];
  if (report.scansReady) lines.push(translate(msg("Scans can start.")));
  else lines.push(scans ? translate(msg("Scans cannot start yet: {reasons}."), { reasons: scans }) : translate(msg("Scans cannot start yet.")));
  if (report.pentestsReady) lines.push(translate(msg("Pentests can start.")));
  else lines.push(pentests ? translate(msg("Pentests cannot start yet: {reasons}."), { reasons: pentests }) : translate(msg("Pentests cannot start yet.")));
  return lines;
}

/** Counts by status. */
export function summarize(checks: readonly Pick<DoctorCheck, "status">[]): Record<CheckStatus, number> {
  const summary: Record<CheckStatus, number> = { ok: 0, info: 0, warn: 0, fail: 0 };
  for (const check of checks) summary[check.status]++;
  return summary;
}

const MARK: Record<CheckStatus, string> = { ok: "ok  ", info: "info", warn: "warn", fail: "FAIL" };

/** How a setting's origin reads: "settings file", or "environment (OMNIWARRANT_HOME)". */
export const originLabel = (setting: Pick<DoctorSetting, "origin" | "variable">): string =>
  setting.origin === "environment" ? `environment${setting.variable ? ` (${setting.variable})` : ""}` : setting.origin === "file" ? "settings file" : setting.origin;

/** A line about what the whole report found, for the end of the text and the top of the panel. */
export function countsLine(summary: Record<CheckStatus, number>): string {
  const many = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  return `${summary.ok} ok, ${many(summary.info, "note")}, ${many(summary.warn, "warning")}, ${many(summary.fail, "problem")}.`;
}

/**
 * The report as plain text: what the terminal prints, and what the panel's Copy button puts on the clipboard.
 * `clean` is applied to everything that came from outside the program (a path, what Docker said), so that the
 * terminal never receives a control character.
 */
export function renderReport(report: DoctorReport, clean: (text: string) => string = text => text): string {
  const lines = [`OmniWarrant ${clean(report.version)} installation check`, clean(report.platform), "", ...verdict(report), ""];
  for (const group of CHECK_GROUPS) {
    const checks = checksOf(report, group.id);
    if (!checks.length) continue;
    lines.push(group.title);
    for (const item of checks) {
      lines.push(`  ${MARK[item.status]}  ${clean(item.title)}`, `        ${clean(item.detail)}`);
      if (item.fix && (item.status === "warn" || item.status === "fail")) lines.push(`        To fix: ${clean(item.fix)}`);
    }
    // The same two lines per provider as `omniwarrant providers`.
    if (group.id === "providers") for (const provider of report.providers) lines.push("", `  ${clean(provider.id)} ${provider.ready ? "ready" : "setup required"}`, `    ${clean(provider.detail)}`);
    lines.push("");
  }
  const width = Math.max(0, ...report.settings.map(setting => setting.key.length));
  lines.push("Settings and where each value comes from", ...report.settings.map(setting => `  ${clean(setting.key).padEnd(width)}  ${clean(setting.value)}  [${originLabel(setting)}]`), "");
  lines.push(countsLine(report.summary));
  lines.push("Nothing was sent anywhere and no key is shown. This report names folders on this machine, which can include your user name: remove them before you share it.");
  return lines.join("\n");
}

/** One sentence for the top of the panel. */
export function headline(summary: Record<CheckStatus, number>, translate: Translate = fill): string {
  if (!summary.fail && !summary.warn) return translate(msg("Everything that was checked looks fine."));
  const problems = !summary.fail ? "" : translate(summary.fail === 1 ? msg("{count} problem") : msg("{count} problems"), { count: summary.fail });
  const warnings = !summary.warn ? "" : translate(summary.warn === 1 ? msg("{count} warning") : msg("{count} warnings"), { count: summary.warn });
  return problems && warnings ? translate(msg("{problems} and {warnings} to look at."), { problems, warnings })
    : translate(msg("{list} to look at."), { list: problems || warnings });
}

/* ── The checks' own sentences, for the panel ── */

/**
 * Every sentence a check's title, detail or fix can be (src/core/doctor.ts writes them in English, which the command line prints),
 * with a {placeholder} where the machine's own words go. The panel finds a sentence again in this list to show it in the page's
 * language; one that is not listed is shown as it came. Keep the list in step with the checks.
 */
export const CHECK_TEXTS: readonly string[] = [
  // Titles.
  msg("Docker command"), msg("Docker engine"), msg("Docker buildx"), msg("Docker socket"), msg("Data folder"), msg("Data folder location"),
  msg("Free disk space"), msg("Data version"), msg("Saved settings"), msg("Saved keys"), msg("Dashboard port"), msg("Pentest engine files"),
  msg("Sandbox preparation"), msg("Image: {label}"), msg("egress proxy"), msg("browser and testing tools"), msg("pentest engine"),
  msg("Where images come from"), msg("Model provider"), msg("Model for pentests"), msg("Update source"), msg("Release signing key"),
  msg("Automatic update check"), msg("Newer version"),
  // This copy.
  msg("Version {version}, a standalone executable, on {platform}."), msg("Version {version}, running from source, on {platform}."),
  msg("{system} (inside WSL) · {runtime}"),
  // Docker.
  msg("Docker Desktop is installed, but the docker command is not on this program's PATH."),
  msg("Docker is not installed (the docker command was not found)."),
  msg("Open a new terminal, or sign out of Windows and in again, then check again."),
  msg("Get Docker (OmniWarrant never installs it): {url}"),
  msg("{version} (found at {path})"),
  msg("Docker answers but runs {system} containers ({summary}). The sandbox needs Linux containers."),
  msg("Switch Docker Desktop to Linux containers (right-click its icon in the system tray), then check again."),
  msg("Answering: {summary}."), msg("{product} · engine {version} · {arch}"), msg("engine {version} · {arch}"),
  msg("Docker is running, but this account may not use it."), msg("Docker did not answer in time."),
  msg("Pentests run in a Docker sandbox, and Docker isn't installed. Install Docker Desktop, then come back."),
  msg("Pentests run in a Docker sandbox, and Docker isn't installed. Install Docker Desktop, OrbStack or Colima, then come back."),
  msg("Docker is not running. Start {label} to run pentests."), msg("Docker is not running. Start it to run pentests."),
  msg("{problem} Docker said: {said}"),
  msg("On Linux add this account to the docker group (sudo usermod -aG docker $USER), then sign out and in. Rootless Docker also works."),
  msg("If Docker is still starting, wait a minute and check again."),
  msg("Start Docker Desktop and wait until it says it is running, then check again."),
  msg("Start it from the Pentests page, or open the Docker app yourself, then check again."),
  msg("Start Docker, then check again."),
  msg("Present."),
  msg("The buildx plugin is missing. Docker falls back to its legacy builder, which is slower and may fail while the sandbox images are built."),
  msg("Install the Docker buildx plugin (Docker Desktop includes it; on Linux, for example, sudo apt-get install docker-buildx-plugin)."),
  msg("Docker is reached through {via}."),
  msg("Docker is reached through {via}, but /var/run/docker.sock does not exist. The pentest engine's container mounts that path."),
  msg("Make /var/run/docker.sock point to the socket of the Docker you use (rootless Docker keeps it under /run/user/<id>/), then run a pentest again."),
  msg("DOCKER_HOST at {endpoint}"), msg('context "{name}" at {endpoint}'), msg('context "{name}"'), msg("context in use at {endpoint}"), msg("context in use"),
  // WSL 2.
  msg("WSL is not installed (wsl.exe could not be started)."),
  msg("Docker Desktop on Windows runs on WSL 2. In a terminal opened as administrator run: wsl --install --no-distribution, then restart Windows."),
  msg("WSL 2 cannot start: Windows says virtualization is not enabled on this computer."),
  msg("Turn on virtualization (Intel VT-x, or AMD-V/SVM) in the computer's BIOS or UEFI settings, enable the Windows feature \"Virtual Machine Platform\" (wsl --install --no-distribution in an administrator terminal), then restart Windows."),
  msg("WSL reported a problem: {said}"), msg("WSL reported a problem."),
  msg("Run wsl --status in a terminal and follow what it says, then check again."),
  msg("WSL's default version is 1{named}. Docker Desktop's Linux engine needs WSL 2."),
  msg("Run wsl --set-default-version 2, then check again."),
  msg("WSL answers and 2 is its default version{named}."), msg("WSL answers{named}."),
  // The data folder.
  msg("set by OMNIWARRANT_HOME"), msg("set with --home"), msg("the default folder"),
  msg("{home} ({origin}) does not exist yet. It is created when OmniWarrant first saves something."),
  msg("{home} ({origin}) does not exist and cannot be created: this account may not write in {folder}."),
  msg("Choose another folder with --home or OMNIWARRANT_HOME, or fix the permissions."),
  msg("{home} ({origin}) is a link, and OmniWarrant stores data only in a real folder."),
  msg("{home} ({origin}) is a file, and OmniWarrant stores data only in a real folder."),
  msg("{home} ({origin}) cannot be read, and OmniWarrant stores data only in a real folder."),
  msg("Remove it or choose another folder with --home or OMNIWARRANT_HOME."),
  msg("{home} ({origin}); this account can write to it."),
  msg("{home} ({origin}) exists, but this account cannot write to it."),
  msg("Fix the folder's permissions, or choose another folder with --home or OMNIWARRANT_HOME."),
  msg("The data folder is on a Windows drive (/mnt/...), which WSL 2 reads slowly and without Linux file permissions."),
  msg("Keep it in the Linux file system, for example ~/.omniwarrant."),
  msg("The free space on this disk could not be read."),
  msg("{free} free where the data folder is."),
  msg("{free} free where the data folder is. Pentest reports and logs can take hundreds of megabytes."),
  msg("{size} GB"), msg("{size} MB"), msg("{size} KB"),
  msg("Free some disk space."),
  msg("Close this copy and use the newer OmniWarrant, or choose another data folder with --home."),
  msg("The data folder is at data version {version}; this copy reads up to {supported}."),
  msg("The data folder is at data version {version}; this copy reads up to {supported}. The last update converted {count} file, each kept beside the new one as a .bak copy."),
  msg("The data folder is at data version {version}; this copy reads up to {supported}. The last update converted {count} files, each kept beside the new one as a .bak copy."),
  // Saved settings and keys.
  msg("The saved settings could not be read."), msg("The saved keys could not be read."),
  msg("Fix or delete that file; OmniWarrant then starts again with its defaults."),
  msg("OmniWarrant could not use the saved {names}, so the default applies."),
  msg("Check the Settings page."),
  msg("{count} saved setting read."), msg("{count} saved settings read."),
  msg("Nothing saved yet: every setting has its default."),
  msg("Restore the key file, or set {variable} to the key. If it is lost, omniwarrant secrets reset --yes forgets what it protected, and the keys are entered again in Settings."),
  msg("Fix the file's permissions (owner only, chmod 600, on macOS and Linux), or enter the keys again in Settings."),
  msg("{count} provider key is saved. Their values are never shown."),
  msg("{count} provider keys are saved. Their values are never shown."),
  msg("{count} provider key is saved. Their values are never shown. They are encrypted at rest."),
  msg("{count} provider keys are saved. Their values are never shown. They are encrypted at rest."),
  msg("No key is saved in the data folder."),
  // The dashboard's port and the engine.
  msg("An OmniWarrant dashboard answers on port {port}, and this one runs on port {running}."),
  msg("The dashboard is running on port {port}."),
  msg("Port {port} is used by another program, or by an OmniWarrant dashboard with another data folder, so the dashboard cannot start there."),
  msg("Choose another port (omniwarrant config set port {port}) or stop the other program."),
  msg("Port {port} is free for the dashboard."),
  msg("Port {port} is free for the dashboard. This dashboard runs on port {running}; the saved port applies the next time it starts."),
  msg("Found in {root}."),
  msg("They are inside this program and are unpacked the first time a pentest starts."),
  msg("The pentest engine is missing from this install."), msg("Reinstall OmniWarrant."),
  // The sandbox.
  msg("Check Docker and your connection, then use Try again on the Pentests page."),
  msg("In progress: {detail}"),
  msg("Not looked for: the engine's files are not unpacked yet."), msg("Not looked for: Docker is not answering."),
  msg("Present ({image})."),
  msg("Not on this machine yet. It is prepared automatically before the first pentest, which takes several minutes and several gigabytes of disk."),
  msg("Pulled by digest from {registry} when a digest is recorded, otherwise built on this machine."),
  msg("Built on this machine: this copy of OmniWarrant has no image registry, so nothing is pulled."),
  // Model providers.
  msg("a custom endpoint"), msg("Connected: {names}."),
  msg("No model provider is connected, so scans and pentests cannot call a model."),
  msg("Connect one in Settings, or set OPENAI_API_KEY or ANTHROPIC_API_KEY, or sign in to Codex or Claude Code."),
  msg("Pentests can run on {names}."),
  msg("Pentests run on OpenAI, Anthropic, Morph, Claude Code, Codex or a custom OpenAI-compatible endpoint, and none of them is connected."),
  msg("Connect one of them in Settings."),
  // Updates (and why they are off or cannot be installed, src/core/updates.ts).
  msg("Releases come from github.com/{repository}, and an update is installed only when one of {count} signing key signed it."),
  msg("Releases come from github.com/{repository}, and an update is installed only when one of {count} signing keys signed it."),
  msg("Updates are off: this copy of OmniWarrant has no {missing} yet, so it neither looks for updates nor installs one."),
  msg("release repository and no signing key"), msg("release repository"), msg("signing key"),
  msg("This copy runs from source. Update it with git."), msg("There is no release download for this system."),
  msg("OmniWarrant cannot write to the folder it is installed in. Update it by hand."),
  msg("This copy of OmniWarrant has no update source, so it never looks for updates."),
  msg("{fingerprints} (SHA-256 fingerprint)."), msg("{fingerprints} (SHA-256 fingerprints)."),
  msg("None. Without a signing key an update cannot be verified, so the installer refuses unsigned archives and none is installed."),
  msg("Off: OMNIWARRANT_NO_UPDATE_CHECK=1 is set."),
  msg("On. OmniWarrant asks the update source for the newest version a few times a day. This doctor never does."),
  msg("Off (the default). OmniWarrant looks for updates only when you ask."),
  msg("Version {latest} was found at the last check ({current} is installed)."),
  msg("Version {latest} was found at the last check ({current} is installed). Run omniwarrant update."),
  msg("Version {latest} was found at the last check ({current} is installed). {reason}"),
];

/** What a placeholder may stand for, where "anything" would let it swallow the rest of a longer sentence. */
const SLOTS: Readonly<Record<string, string>> = { count: "\\d+", port: "\\d+", running: "\\d+", supported: "\\d+", origin: "[^()]*", arch: "[\\w?-]+/[\\w?-]+" };

interface CheckPattern { key: string; pattern: RegExp; names: string[]; fixed: number }
let checkPatterns: CheckPattern[] | undefined;

/** The listed sentences that have placeholders, the one with the most words of its own first. */
function patterns(): CheckPattern[] {
  if (checkPatterns) return checkPatterns;
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  checkPatterns = CHECK_TEXTS.filter(key => /\{\w+\}/.test(key)).map(key => {
    const parts = key.split(/\{(\w+)\}/);
    const source = parts.map((part, index) => (index % 2 === 0 ? literal(part) : `(${SLOTS[part] ?? "[\\s\\S]*?"})`)).join("");
    return { key, pattern: new RegExp(`^${source}$`), names: parts.filter((_, index) => index % 2 === 1), fixed: parts.filter((_, index) => index % 2 === 0).join("").length };
  }).sort((a, b) => b.fixed - a.fixed);
  return checkPatterns;
}

/**
 * A check's title, detail or fix in the page's language: the listed sentence it is, translated with what the machine said put back in
 * place (a part that is itself a listed sentence is translated too). A sentence that is not listed goes to `otherwise`.
 */
export function translateCheckText(text: string, translate: Translate, otherwise: (text: string) => string = same => same): string {
  const listed = (value: string, depth: number): string | undefined => {
    if (CHECK_TEXTS.includes(value) && !/\{\w+\}/.test(value)) return translate(value);
    if (depth > 2) return undefined;
    for (const { key, pattern, names } of patterns()) {
      const match = pattern.exec(value);
      if (!match) continue;
      return translate(key, Object.fromEntries(names.map((name, index) => {
        const part = match[index + 1] ?? "";
        // A list of names may hold a listed one ("a custom endpoint") beside product names, which stay as they are.
        return [name, listed(part, depth + 1) ?? (name === "detail" ? otherwise(part) : part.split(", ").map(item => CHECK_TEXTS.includes(item) ? translate(item) : item).join(", "))];
      })));
    }
    return undefined;
  };
  return listed(text, 0) ?? otherwise(text);
}
