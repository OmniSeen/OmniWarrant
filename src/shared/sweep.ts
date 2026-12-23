import type { Finding, Sweep, SweepDisposition, SweepOccurrence } from "../harnesses/code-scanning/types";

/**
 * What a scan's page and its command line say about the sweep, and the count that checks it.
 *
 * Every candidate ends as confirmed, eliminated or downgraded, and the scan states the count:
 * `candidates = confirmed + eliminated + downgraded`. The candidates are the findings the report holds (the
 * reports folded into another one included) and the places that a sweep looked at and no finding holds. The
 * count is checked against a second list, the ids that the hunters and the sweeps say they filed: a candidate
 * in that list and not in the report has been lost, and the count says so instead of adding up without it.
 */

/** How each disposition reads, and the order the dispositions are listed in. */
export const DISPOSITION_LABELS: Record<SweepDisposition, string> = { finding: "Finding", eliminated: "Eliminated", downgraded: "Downgraded" };
export const DISPOSITION_ORDER = ["finding", "eliminated", "downgraded"] as const satisfies readonly SweepDisposition[];

export interface ScanTally {
  /** The findings, the reports folded into them as duplicates, and the places that only a sweep looked at. */
  candidates: number;
  /** Judged real by all three reviewers. */
  confirmed: number;
  /** Rejected, with the code that stops it cited. */
  eliminated: number;
  /** Left uncertain, or not settled: a hardening note or a question for a person. */
  downgraded: number;
  /** Still waiting for a verdict; none once a scan is complete. */
  undecided: number;
  /** Of the candidates, the ones held inside another finding as duplicate reports. */
  merged: number;
  /** Of the candidates, the places that a sweep looked at and no finding holds: each is eliminated or downgraded. */
  places: number;
  /** Ids that a hunter or a sweep says it filed and that the report does not hold. */
  missing: string[];
  /** Nothing is undecided and nothing is missing: the three outcomes add up to the candidates. */
  balanced: boolean;
}

interface Tallied {
  findings: readonly Finding[];
  execution?: { tasks: readonly { findingIds?: readonly string[] }[] } | undefined;
}

export function scanTally(report: Tallied): ScanTally {
  const held = new Map<string, Finding["validation"]>(), places = new Map<string, SweepDisposition>();
  const where: Pick<Finding, "file" | "line" | "endLine">[] = [];
  let merged = 0;
  for (const finding of report.findings) {
    held.set(finding.id, finding.validation); where.push(finding);
    for (const duplicate of finding.duplicateReports ?? []) { held.set(duplicate.id, duplicate.validation); where.push(duplicate); merged++; }
  }
  // A place is counted once however many sweeps looked at it: a later sweep keeps the range of the earlier one. A place
  // that a finding holds (a hunter can file one after a sweep went by) is that finding, and is not counted a second time.
  for (const { sweep } of sweepRows(report.findings)) {
    if (sweep.status !== "swept") continue;
    for (const place of sweep.occurrences) {
      if (place.findingId || where.some(f => f.file === place.file && f.line <= place.endLine && place.line <= f.endLine)) continue;
      places.set(`${place.file}:${place.line}-${place.endLine}`, place.disposition);
    }
  }
  const filed = new Set<string>();
  for (const task of report.execution?.tasks ?? []) for (const id of task.findingIds ?? []) filed.add(id);
  const count = (state: Finding["validation"]) => [...held.values()].filter(value => value === state).length;
  const eliminatedPlaces = [...places.values()].filter(value => value === "eliminated").length;
  const confirmed = count("validated"), eliminated = count("rejected") + eliminatedPlaces, downgraded = count("uncertain") + places.size - eliminatedPlaces, undecided = count("pending");
  const missing = [...filed].filter(id => !held.has(id));
  return { candidates: held.size + places.size, confirmed, eliminated, downgraded, undecided, merged, places: places.size, missing, balanced: !undecided && !missing.length };
}

/** "9 candidates = 4 confirmed + 3 eliminated + 2 downgraded", with what does not add up said after it. */
export function tallyLine(tally: ScanTally): string {
  const equation = `${tally.candidates} candidate${tally.candidates === 1 ? "" : "s"} = ${tally.confirmed} confirmed + ${tally.eliminated} eliminated + ${tally.downgraded} downgraded${tally.undecided ? ` + ${tally.undecided} undecided` : ""}`;
  const places = tally.places ? ` (${tally.places} of them places that only a sweep looked at)` : "";
  const lost = tally.missing.length ? `. ${tally.missing.length} candidate${tally.missing.length === 1 ? "" : "s"} filed during the review ${tally.missing.length === 1 ? "is" : "are"} not in the report` : "";
  return `${equation}${places}${lost}`;
}

export function sweepCounts(sweep: Sweep): Record<SweepDisposition, number> {
  const counts: Record<SweepDisposition, number> = { finding: 0, eliminated: 0, downgraded: 0 };
  for (const occurrence of sweep.occurrences) counts[occurrence.disposition]++;
  return counts;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "1 finding", "2 findings", "3 eliminated": only the first of the three dispositions has a plural. */
const counted = (key: SweepDisposition, n: number) => key === "finding" ? plural(n, "finding") : `${n} ${DISPOSITION_LABELS[key].toLowerCase()}`;

/** One sentence on what a sweep found, for a hint and for the command line. */
export function sweepSentence(sweep: Sweep): string {
  if (sweep.status !== "swept") return sweep.reason ?? "The sweep did not run.";
  const counts = sweepCounts(sweep), n = sweep.occurrences.length;
  const settled = DISPOSITION_ORDER.filter(key => counts[key]).map(key => counted(key, counts[key]));
  const left = [sweep.unreviewed ? `${sweep.unreviewed} more not reviewed, to bound the cost` : "", sweep.outOfScope ? `${plural(sweep.outOfScope, "place")} in tests and documentation left out` : ""].filter(Boolean);
  const head = n ? `${plural(n, "other place")} with the same pattern${settled.length ? `: ${settled.join(", ")}` : ""}` : "No other place with the same pattern";
  return `${head}${left.length ? ` (${left.join("; ")})` : ""}.`;
}

export interface OccurrencePill { text: string; hint: string; tone: "warn" | "muted" }
/**
 * The pill on a confirmed finding: how many other places the sweep found with the same pattern. "12+" when
 * more matched than a sweep looks at. None for a finding that was not swept or whose sweep did not run.
 */
export function occurrencePill(sweep: Sweep | undefined): OccurrencePill | undefined {
  if (!sweep || sweep.status !== "swept") return undefined;
  const n = sweep.occurrences.length, more = sweep.unreviewed > 0;
  return {
    text: `${n}${more ? "+" : ""} ${n === 1 && !more ? "occurrence" : "occurrences"}`,
    hint: `The sweep searched the code for other places with the same pattern. ${sweepSentence(sweep)}`,
    tone: sweepCounts(sweep).finding > 0 ? "warn" : "muted",
  };
}

/** `file:line`, or `file:line-endLine` for a range. */
export const occurrenceLocation = (occurrence: Pick<SweepOccurrence, "file" | "line" | "endLine">) =>
  `${occurrence.file}:${occurrence.line}${occurrence.endLine > occurrence.line ? `-${occurrence.endLine}` : ""}`;

export interface SweepRow { finding: Finding; sweep: Sweep }
/** The confirmed findings that have a sweep on record, the reports folded into another finding included. */
export function sweepRows(findings: readonly Finding[]): SweepRow[] {
  return findings.flatMap(finding => [finding, ...(finding.duplicateReports ?? [])])
    .flatMap(finding => finding.validation === "validated" && finding.sweep ? [{ finding: finding as Finding, sweep: finding.sweep }] : []);
}

export interface SweepTotals {
  swept: number; unavailable: number; occurrences: number; unreviewed: number; outOfScope: number;
  counts: Record<SweepDisposition, number>;
}
export function sweepTotals(rows: readonly SweepRow[]): SweepTotals {
  const totals: SweepTotals = { swept: 0, unavailable: 0, occurrences: 0, unreviewed: 0, outOfScope: 0, counts: { finding: 0, eliminated: 0, downgraded: 0 } };
  for (const { sweep } of rows) {
    if (sweep.status !== "swept") { totals.unavailable++; continue; }
    totals.swept++; totals.occurrences += sweep.occurrences.length; totals.unreviewed += sweep.unreviewed; totals.outOfScope += sweep.outOfScope;
    for (const [key, value] of Object.entries(sweepCounts(sweep))) totals.counts[key as SweepDisposition] += value;
  }
  return totals;
}

/** "3 findings swept · 7 other places: 2 findings, 4 eliminated, 1 downgraded", or what there is to say when there is none. */
export function totalsLine(totals: SweepTotals): string {
  if (!totals.swept && !totals.unavailable) return "No confirmed finding has been swept.";
  const parts = [`${plural(totals.swept, "finding")} swept`];
  if (totals.swept) parts.push(`${plural(totals.occurrences, "other place")}${totals.occurrences ? `: ${DISPOSITION_ORDER.filter(key => totals.counts[key]).map(key => counted(key, totals.counts[key])).join(", ")}` : ""}`);
  if (totals.unreviewed) parts.push(`${totals.unreviewed} more not reviewed`);
  if (totals.unavailable) parts.push(`${plural(totals.unavailable, "finding")} not swept`);
  return parts.join(" · ");
}
