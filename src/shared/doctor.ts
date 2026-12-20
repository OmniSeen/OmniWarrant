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
  { id: "docker", title: "Docker (needed for pentests)" },
  { id: "wsl", title: "WSL 2 (Windows)" },
  { id: "sandbox", title: "Pentest sandbox" },
  { id: "providers", title: "Model providers" },
  { id: "updates", title: "Updates" },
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

export const STATUS_LABEL: Record<CheckStatus, string> = { ok: "ok", info: "info", warn: "warning", fail: "problem" };

/** The checks of one group, in the order they were made. */
export const checksOf = (report: Pick<DoctorReport, "checks">, group: CheckGroup): DoctorCheck[] => report.checks.filter(check => check.group === group);

/** A check that stands in the way of starting `what`. */
export const blocks = (check: DoctorCheck, what: "scans" | "pentests"): boolean =>
  (check.status === "fail" || check.status === "warn") && !!check.blocks?.includes(what);

/** The sentences at the top of a report: whether scans and pentests can start, and what stands in the way. */
export function verdict(report: Pick<DoctorReport, "scansReady" | "pentestsReady" | "checks">): string[] {
  const stands = (what: "scans" | "pentests") => report.checks.filter(check => blocks(check, what)).map(check => check.title);
  const lines: string[] = [];
  if (report.scansReady) lines.push("Scans can start.");
  else lines.push(`Scans cannot start yet${stands("scans").length ? `: ${stands("scans").join("; ")}` : ""}.`);
  if (report.pentestsReady) lines.push("Pentests can start.");
  else lines.push(`Pentests cannot start yet${stands("pentests").length ? `: ${stands("pentests").join("; ")}` : ""}.`);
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
export function headline(summary: Record<CheckStatus, number>): string {
  if (!summary.fail && !summary.warn) return "Everything that was checked looks fine.";
  const many = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  return `${[summary.fail ? many(summary.fail, "problem") : "", summary.warn ? many(summary.warn, "warning") : ""].filter(Boolean).join(" and ")} to look at.`;
}
