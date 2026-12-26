import type { Finding, Sweep, SweepDisposition, SweepOccurrence } from "../harnesses/code-scanning/types";
import { msg, say } from "./i18n-mark";

/**
 * What a scan's page and its command line say about the sweep, and the count that checks it.
 *
 * Every candidate ends as confirmed, eliminated or downgraded, and the scan states the count:
 * `candidates = confirmed + eliminated + downgraded`. The candidates are the findings the report holds (the
 * reports folded into another one included) and the places that a sweep looked at and no finding holds, where
 * places that share a line are one, whichever sweeps looked at them. The count is checked against a second list,
 * the ids that the hunters and the sweeps say they filed: a candidate in that list and not in the report has been
 * lost, and the count says so instead of adding up without it.
 */

/** How each disposition reads, and the order the dispositions are listed in. */
export const DISPOSITION_LABELS: Record<SweepDisposition, string> = { finding: msg("Finding"), eliminated: msg("Eliminated"), downgraded: msg("Downgraded") };
/** Why a sweep did not run, as the scanner writes it (src/harnesses/code-scanning/scanner.ts), marked here so that the dashboard can translate it. */
export const SWEEP_UNAVAILABLE_REASON = msg("The model did not return a usable sweep.");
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
  /** Of the candidates, the places that a sweep looked at and no finding holds: each is eliminated or downgraded. Places that share a line are one. */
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

type Looked = Pick<SweepOccurrence, "file" | "line" | "endLine" | "disposition">;
/** How far a disposition is from settled: the least settled of the sweeps that looked at a place is what the place stands as. */
const UNSETTLED: Record<SweepDisposition, number> = { eliminated: 0, downgraded: 1, finding: 2 };

/**
 * The places that sweeps looked at, each counted once. Places that share a line are one place, whichever sweeps looked
 * at them and however each drew its lines: two sweeps that judge the same lines for different defects record each its own
 * range, and a sweep that settled a place before keeps its range for the next one only when both looked for the same
 * cause. A place several sweeps looked at stands as the least settled of what they said, so that a sweep which left a question
 * open about it is never hidden by another one that eliminated its own defect there. The result is in file and line
 * order, and what was passed in is left as it was.
 */
export function mergePlaces(places: readonly Looked[]): Looked[] {
  const byFile = new Map<string, Looked[]>();
  for (const place of places) { const list = byFile.get(place.file); if (list) list.push(place); else byFile.set(place.file, [place]); }
  const merged: Looked[] = [];
  for (const file of [...byFile.keys()].sort()) {
    let current: Looked | undefined;
    for (const place of [...byFile.get(file)!].sort((a, b) => a.line - b.line || a.endLine - b.endLine)) {
      if (current && place.line <= current.endLine) {
        current.endLine = Math.max(current.endLine, place.endLine);
        if (UNSETTLED[place.disposition] > UNSETTLED[current.disposition]) current.disposition = place.disposition;
      } else merged.push(current = { file, line: place.line, endLine: place.endLine, disposition: place.disposition });
    }
  }
  return merged;
}

export function scanTally(report: Tallied): ScanTally {
  const held = new Map<string, Finding["validation"]>(), looked: Looked[] = [];
  const where: Pick<Finding, "file" | "line" | "endLine">[] = [];
  let merged = 0;
  for (const finding of report.findings) {
    held.set(finding.id, finding.validation); where.push(finding);
    for (const duplicate of finding.duplicateReports ?? []) { held.set(duplicate.id, duplicate.validation); where.push(duplicate); merged++; }
  }
  // A place is counted once however many sweeps looked at it, and however each drew its lines (see mergePlaces). A place
  // that a finding holds (a hunter can file one after a sweep went by) is that finding, and is not counted a second time.
  for (const { sweep } of sweepRows(report.findings)) {
    if (sweep.status !== "swept") continue;
    for (const place of sweep.occurrences) {
      if (place.findingId || where.some(f => f.file === place.file && f.line <= place.endLine && place.line <= f.endLine)) continue;
      looked.push(place);
    }
  }
  const places = mergePlaces(looked);
  const filed = new Set<string>();
  for (const task of report.execution?.tasks ?? []) for (const id of task.findingIds ?? []) filed.add(id);
  const count = (state: Finding["validation"]) => [...held.values()].filter(value => value === state).length;
  const eliminatedPlaces = places.filter(place => place.disposition === "eliminated").length;
  const confirmed = count("validated"), eliminated = count("rejected") + eliminatedPlaces, downgraded = count("uncertain") + places.length - eliminatedPlaces, undecided = count("pending");
  const missing = [...filed].filter(id => !held.has(id));
  return { candidates: held.size + places.length, confirmed, eliminated, downgraded, undecided, merged, places: places.length, missing, balanced: !undecided && !missing.length };
}

/** "9 candidates = 4 confirmed + 3 eliminated + 2 downgraded", with what does not add up said after it. */
export function tallyLine(tally: ScanTally): string {
  const { candidates, confirmed, eliminated, downgraded, undecided } = tally;
  const values = { candidates: candidates === 1 ? say("1 candidate") : say("{count} candidates", { count: candidates }), confirmed, eliminated, downgraded, undecided };
  const equation = undecided
    ? say("{candidates} = {confirmed} confirmed + {eliminated} eliminated + {downgraded} downgraded + {undecided} undecided", values)
    : say("{candidates} = {confirmed} confirmed + {eliminated} eliminated + {downgraded} downgraded", values);
  const places = tally.places ? ` ${say("({places} of them places that only a sweep looked at)", { places: tally.places })}` : "";
  const missing = tally.missing.length;
  const lost = missing ? `. ${missing === 1 ? say("1 candidate filed during the review is not in the report") : say("{count} candidates filed during the review are not in the report", { count: missing })}` : "";
  return `${equation}${places}${lost}`;
}

export function sweepCounts(sweep: Sweep): Record<SweepDisposition, number> {
  const counts: Record<SweepDisposition, number> = { finding: 0, eliminated: 0, downgraded: 0 };
  for (const occurrence of sweep.occurrences) counts[occurrence.disposition]++;
  return counts;
}

const findingCount = (n: number) => n === 1 ? say("{count} finding", { count: n }) : say("{count} findings", { count: n });
const otherPlaces = (n: number) => n === 1 ? say("1 other place") : say("{count} other places", { count: n });
/** "1 finding", "2 findings", "3 eliminated": only the first of the three dispositions has a plural in English. */
const counted = (key: SweepDisposition, n: number) => {
  if (key === "finding") return findingCount(n);
  if (key === "eliminated") return n === 1 ? say("1 eliminated") : say("{count} eliminated", { count: n });
  return n === 1 ? say("1 downgraded") : say("{count} downgraded", { count: n });
};

/** One sentence on what a sweep found, for a hint and for the command line. */
export function sweepSentence(sweep: Sweep): string {
  // A reason this version does not know is shown as it is.
  if (sweep.status !== "swept") return sweep.reason ? say(sweep.reason) : say("The sweep did not run.");
  const counts = sweepCounts(sweep), n = sweep.occurrences.length;
  const settled = DISPOSITION_ORDER.filter(key => counts[key]).map(key => counted(key, counts[key]));
  const outOfScope = sweep.outOfScope === 1 ? say("1 place in tests and documentation left out") : say("{count} places in tests and documentation left out", { count: sweep.outOfScope });
  const left = [sweep.unreviewed ? say("{count} more not reviewed, to bound the cost", { count: sweep.unreviewed }) : "", sweep.outOfScope ? outOfScope : ""].filter(Boolean);
  const places = n === 1 ? say("1 other place with the same pattern") : say("{count} other places with the same pattern", { count: n });
  const head = !n ? say("No other place with the same pattern") : settled.length ? say("{places}: {list}", { places, list: settled.join(", ") }) : places;
  return `${head}${left.length ? ` (${left.reduce((first, second) => say("{first}; {second}", { first, second }))})` : ""}.`;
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
    text: n === 1 && !more ? say("1 occurrence") : say("{count} occurrences", { count: `${n}${more ? "+" : ""}` }),
    hint: `${say("The sweep searched the code for other places with the same pattern.")} ${sweepSentence(sweep)}`,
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
/** What the sweeps say between them: a place that two sweeps both settled is in each one's list and adds to each. The count check (`scanTally`) counts it once. */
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
  if (!totals.swept && !totals.unavailable) return say("No confirmed finding has been swept.");
  const parts = [totals.swept === 1 ? say("1 finding swept") : say("{count} findings swept", { count: totals.swept })];
  if (totals.swept) {
    const places = otherPlaces(totals.occurrences);
    parts.push(totals.occurrences ? say("{places}: {list}", { places, list: DISPOSITION_ORDER.filter(key => totals.counts[key]).map(key => counted(key, totals.counts[key])).join(", ") }) : places);
  }
  if (totals.unreviewed) parts.push(say("{count} more not reviewed", { count: totals.unreviewed }));
  if (totals.unavailable) parts.push(totals.unavailable === 1 ? say("1 finding not swept") : say("{count} findings not swept", { count: totals.unavailable }));
  return parts.join(" · ");
}
