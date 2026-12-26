import type { FindingRecord } from "../../src/shared/contracts";
import type { PentestFindingRecord } from "../../src/shared/pentest";
import { msg, t } from "./i18n";
import { severityWord } from "./i18n/words";

/**
 * What the findings inbox decides about its list, kept apart from the component so that it can be tested: which weakness a finding is,
 * which host it was found on, how the list is grouped and in which order, and how many findings of each severity a group holds.
 * The inbox lists code findings and pentest findings side by side; a code scan reads source and has no host.
 */

/** The inbox lists code findings and pentest findings side by side. */
export type InboxFinding = FindingRecord | PentestFindingRecord;
export const isPentestFinding = (finding: InboxFinding): finding is PentestFindingRecord =>
  "source" in finding && finding.source === "pentest";

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type SeverityKey = (typeof SEVERITIES)[number];
export type SeverityCounts = Record<SeverityKey, number>;
export const emptyCounts = (): SeverityCounts => ({ critical: 0, high: 0, medium: 0, low: 0 });

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
/** 0 for critical down to 3 for low; anything else comes last. */
export const severityRank = (severity: string): number => SEVERITY_RANK[severity] ?? 4;

/** How many findings of each severity (a severity this build does not know is not counted). */
export function severityCounts(rows: readonly { severity: string }[]): SeverityCounts {
  const counts = emptyCounts();
  for (const row of rows) if (row.severity in counts) counts[row.severity as SeverityKey] += 1;
  return counts;
}

/** The sentences for "so many findings of this severity": one, and any other number. */
const COUNTED: Record<SeverityKey, readonly [string, string]> = {
  critical: [msg("1 critical"), msg("{count} critical")],
  high: [msg("1 high"), msg("{count} high")],
  medium: [msg("1 medium"), msg("{count} medium")],
  low: [msg("1 low"), msg("{count} low")],
};
/** "1 critical", "3 high": a count with its severity, in the page's language. */
export const severityCount = (count: number, severity: SeverityKey): string => t(COUNTED[severity][count === 1 ? 0 : 1], { count });

/** "2 critical, 0 high, 1 medium, 0 low": what a screen reader says for the counters. */
export const countsLabel = (counts: SeverityCounts): string => SEVERITIES.map((severity) => severityCount(counts[severity], severity)).join(", ");

/* ── Where a finding was found ── */

/** A host (and port, when it has one) in lower case, from "host", "host:port" or an address; "" when the text is none of those. */
export function hostName(text: string): string {
  const raw = text.trim();
  if (!raw) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      return new URL(raw).host.toLowerCase();
    } catch {
      return "";
    }
  }
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(raw) ? raw.toLowerCase() : "";
}

/**
 * The host a pentest finding was found on: the one it records, else the one in its endpoint ("GET https://shop.example.com/api/orders/1"),
 * else its pentest's target. A code finding has none: a scan reads source and contacts nothing.
 */
export function hostOfFinding(finding: InboxFinding): string {
  if (!isPentestFinding(finding)) return "";
  const recorded = hostName(finding.host ?? "");
  if (recorded) return recorded;
  const address = /https?:\/\/[^\s/?#]+/i.exec(finding.endpoint ?? "");
  return (address && hostName(address[0])) || hostName(finding.targetUrl ?? "");
}

/* ── What kind of weakness it is ── */

export interface Weakness {
  /** "CWE-639", "class:<the class in lower case>" or "none"; what the URL carries. */
  key: string;
  label: string;
}
const NO_WEAKNESS: Weakness = { key: "none", label: t("No valid CWE") };

/**
 * The weakness a finding is filed under: its CWE, when it is a real one (CWE-0 stands for "none usable"), else, for a pentest finding,
 * the class its tester named. The two harnesses meet on the CWE, so a code finding and a pentest finding of the same weakness share a key.
 */
export function weaknessOf(finding: InboxFinding): Weakness {
  const match = /^CWE-(\d+)$/i.exec(finding.cwe.trim());
  if (match && Number(match[1]) > 0) {
    const id = `CWE-${Number(match[1])}`;
    const name = finding.cweInfo?.status === "known" ? finding.cweInfo.name : undefined;
    return { key: id, label: name ? `${id} · ${name}` : id };
  }
  if (isPentestFinding(finding)) {
    const kind = (finding.vulnerability_class ?? "").trim().replace(/\s+/g, " ");
    if (kind) return { key: `class:${kind.toLowerCase()}`, label: kind };
  }
  return NO_WEAKNESS;
}

export interface FilterOption {
  value: string;
  label: string;
}
const ANY: FilterOption = { value: "all", label: t("Any") };
const byCountThenLabel = (a: { count: number; label: string }, b: { count: number; label: string }) =>
  b.count - a.count || a.label.localeCompare(b.label);

/** "Any", then each weakness the list holds with how many findings it has, the most frequent first. */
export function typeFilterOptions(findings: readonly InboxFinding[]): FilterOption[] {
  const found = new Map<string, { label: string; count: number }>();
  for (const finding of findings) {
    const { key, label } = weaknessOf(finding);
    const entry = found.get(key);
    // A weakness is named by the first finding that has a name for it.
    if (entry) {
      entry.count += 1;
      if (entry.label === key && label !== key) entry.label = label;
    } else found.set(key, { label, count: 1 });
  }
  const rows = [...found].map(([value, entry]) => ({ value, ...entry })).sort(byCountThenLabel);
  return [ANY, ...rows.map((row) => ({ value: row.value, label: `${row.label} (${row.count})` }))];
}

/** "Any", then each host the list holds with how many findings it has. Code findings have no host and are not listed. */
export function hostFilterOptions(findings: readonly InboxFinding[]): FilterOption[] {
  const counts = new Map<string, number>();
  for (const finding of findings) {
    const host = hostOfFinding(finding);
    if (host) counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  const rows = [...counts].map(([label, count]) => ({ label, count })).sort(byCountThenLabel);
  return [ANY, ...rows.map((row) => ({ value: row.label, label: `${row.label} (${row.count})` }))];
}

/** The filter to apply: the one asked for when the list has it, else none. A link made for another list must not hide this one. */
export const resolveFilter = (options: readonly FilterOption[], value: string): string =>
  options.some((option) => option.value === value) ? value : "all";

export const matchesType = (finding: InboxFinding, filter: string): boolean => filter === "all" || weaknessOf(finding).key === filter;
/** A code finding has no host, so it never passes a filter that names one. */
export const matchesHost = (finding: InboxFinding, filter: string): boolean => filter === "all" || hostOfFinding(finding) === filter;

/* ── Groups ── */

export type GroupBy = "project" | "severity" | "run" | "host";
export const GROUP_LABEL: Record<GroupBy, string> = { project: msg("Project"), severity: msg("Severity"), run: msg("Run"), host: msg("Host") };
export const isGroupBy = (value: string): value is GroupBy => value in GROUP_LABEL;

/** The moment a finding was made: a pentest finding records it, a code finding's scan id starts with it. */
export function foundAtOf(finding: InboxFinding): string | undefined {
  if (isPentestFinding(finding)) return Number.isFinite(Date.parse(finding.foundAt)) ? finding.foundAt : undefined;
  const stamp = Number(finding.scanId.split("-")[0]);
  return Number.isFinite(stamp) && stamp > 0 && Number.isFinite(new Date(stamp).getTime()) ? new Date(stamp).toISOString() : undefined;
}

export interface GroupInfo {
  key: string;
  label: string;
  /** Folder path for a project, target URL for a pentest, the host for a host. */
  root: string;
  /** Whether it is something a pentest tested (the icon). */
  pentest: boolean;
  /** For a run: when it was made. */
  at?: string;
}

/** The group a finding falls in when the list is grouped this way. */
export function groupInfoOf(finding: InboxFinding, by: GroupBy): GroupInfo {
  const pentest = isPentestFinding(finding);
  const name = pentest ? finding.engagementName : finding.project;
  const root = pentest ? finding.targetUrl : finding.root;
  switch (by) {
    case "severity":
      return { key: finding.severity, label: severityWord(finding.severity), root: "", pentest };
    case "run": {
      const at = foundAtOf(finding);
      return { key: pentest ? `run:${finding.engagementId}:${finding.runId}` : `scan:${finding.scanId}`, label: name, root, pentest, ...(at ? { at } : {}) };
    }
    case "host": {
      const host = hostOfFinding(finding);
      return host ? { key: `host:${host}`, label: host, root: host, pentest: true } : { key: "host:", label: t("Source code"), root: "", pentest: false };
    }
    default:
      return { key: pentest ? `pentest:${finding.engagementId}` : finding.root, label: name, root, pentest };
  }
}

export interface FindingGroup<T extends InboxFinding = InboxFinding> extends GroupInfo {
  rows: T[];
  counts: SeverityCounts;
}

/**
 * The findings in groups. Inside a group the most severe come first. The groups come worst first (the most severe finding, then the most
 * findings, then the name), except runs, which come newest first: a run is a moment, and what changed since the last one is what is asked.
 */
export function groupFindings<T extends InboxFinding>(findings: readonly T[], by: GroupBy): FindingGroup<T>[] {
  const byKey = new Map<string, FindingGroup<T>>();
  for (const finding of findings) {
    const info = groupInfoOf(finding, by);
    const group = byKey.get(info.key) ?? { ...info, rows: [], counts: emptyCounts() };
    group.rows.push(finding);
    byKey.set(info.key, group);
  }
  const list = [...byKey.values()];
  for (const group of list) {
    group.rows.sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
    group.counts = severityCounts(group.rows);
  }
  const time = (group: FindingGroup<T>) => (group.at ? Date.parse(group.at) : Number.NEGATIVE_INFINITY);
  return list.sort(
    (a, b) =>
      (by === "run" ? time(b) - time(a) || 0 : 0) ||
      severityRank(a.rows[0]!.severity) - severityRank(b.rows[0]!.severity) ||
      b.rows.length - a.rows.length ||
      a.label.localeCompare(b.label) ||
      a.key.localeCompare(b.key),
  );
}

/** What a group's header says: a run also says when it was made. */
export function groupTitle(group: GroupInfo, by: GroupBy, format: (iso: string) => string): string {
  return by === "run" && group.at ? `${group.label} · ${format(group.at)}` : group.label;
}

/**
 * The ways the list can be grouped that tell something: a grouping that would put every finding in one group is left out, and so is the
 * host of a list with no pentest finding. The one the page starts with is always there.
 */
export function groupChoices(findings: readonly InboxFinding[], preferred: GroupBy): GroupBy[] {
  const distinct = (by: GroupBy) => new Set(findings.map((finding) => groupInfoOf(finding, by).key)).size;
  return (["project", "severity", "run", "host"] as const).filter((by) => by === preferred || by === "severity" || distinct(by) > 1);
}

/** The grouping to use: the one asked for when it is offered, else the page's own. */
export const resolveGroupBy = (asked: string, choices: readonly GroupBy[], preferred: GroupBy): GroupBy =>
  isGroupBy(asked) && choices.includes(asked) ? asked : preferred;
