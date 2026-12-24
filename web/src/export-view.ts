import {
  EXPORT_FORMATS, FORMAT_INFO, MAX_EXPORT_KEYS, chooseFindings, holdsEvidence, holdsNotes, isPentestRecord,
  type ExportFilter, type ExportFormat, type ExportRequestInput, type ExportScope, type ExportWithin, type ExportableFinding,
} from "../../src/shared/findings-export";
import { severityLevels } from "../../src/shared/severity";

/**
 * What the Export window decides, kept apart from the component so that it can be tested: which findings each choice means, what the
 * list's filters are (they are in the address), what is sent, what stops the button, and what the window says about what will be made.
 * Which findings, and what is in a file, are src/shared/findings-export.ts and src/core/findings-export.ts: the window counts with the
 * same function the server exports with.
 */

export interface ExportDraft {
  scope: ExportScope;
  format: ExportFormat;
  evidence: boolean;
  evidenceFiles: boolean;
  notes: boolean;
}

/** What the person starts from: the evidence in, the notes out, no evidence files. */
export const emptyDraft = (scope: ExportScope, format: ExportFormat = "zip"): ExportDraft => ({ scope, format, evidence: true, evidenceFiles: false, notes: false });

/** The statuses the list's tabs know; any other value in the address is the page's own default. */
const STATES = ["open", "closed", "all"] as const;

/**
 * The list's filters as the page keeps them in its address: `project` and `rejected` on the Findings page, and on every list `search`, `severity`,
 * `state`, `validated` and `disclosure`. `defaultStatus` is the one the page's list starts from when the address says nothing (the Findings page
 * starts at open findings, a scan's page and a run's at all of them).
 */
export function filterFromParams(params: URLSearchParams, defaultStatus: "open" | "all"): ExportFilter {
  const state = params.get("state") ?? "";
  const severity = params.get("severity") ?? "";
  const project = params.get("project") ?? "";
  const disclosure = params.get("disclosure") ?? "";
  const search = (params.get("search") ?? "").trim();
  return {
    ...(project && project !== "all" ? { project } : {}),
    ...((severityLevels as readonly string[]).includes(severity) ? { severity: severity as ExportFilter["severity"] } : {}),
    status: (STATES as readonly string[]).includes(state) ? state : defaultStatus,
    ...(params.get("validated") === "1" ? { validated: true } : {}),
    ...(disclosure && disclosure !== "all" ? { disclosure } : {}),
    ...(params.get("rejected") === "1" ? { rejected: true } : {}),
    ...(search ? { search: search.slice(0, 200) } : {}),
  };
}

export interface ExportCounts { selected: number; filtered: number; all: number }

/** How many findings each choice means, now, among the findings the page has loaded. */
export function scopeCounts(pool: readonly ExportableFinding[], selected: readonly string[], filter: ExportFilter): ExportCounts {
  return {
    selected: selected.length,
    filtered: chooseFindings(pool, { scope: "filtered", filter }).length,
    all: chooseFindings(pool, { scope: "all" }).length,
  };
}

/** Where the window starts: on the selection when something is ticked, otherwise on the list as it shows (or on everything, where the page says so). */
export function startScope(counts: ExportCounts, preferred: ExportScope = "filtered"): ExportScope {
  if (counts.selected > 0) return "selected";
  return preferred === "all" || counts.filtered === 0 ? "all" : "filtered";
}

/** The findings a draft means, among the ones the page has loaded: what the window says about their kind. */
export function chosenIn(pool: readonly ExportableFinding[], draft: Pick<ExportDraft, "scope">, selected: readonly string[], filter: ExportFilter): ExportableFinding[] {
  return chooseFindings(pool, { scope: draft.scope, keys: selected, filter });
}

export const countOf = (counts: ExportCounts, scope: ExportScope): number => counts[scope];
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
export const findingsCount = (count: number): string => plural(count, "finding");

export interface ScopeOption { value: ExportScope; label: string }
/** The choices of "Which findings": a selection only when something is ticked, each with how many it means. */
export function scopeOptions(counts: ExportCounts, labels: { filtered?: string; all?: string } = {}): ScopeOption[] {
  return [
    ...(counts.selected > 0 ? [{ value: "selected" as const, label: `Selected findings (${counts.selected.toLocaleString("en-US")})` }] : []),
    { value: "filtered", label: `${labels.filtered ?? "Findings in the list now"} (${counts.filtered.toLocaleString("en-US")})` },
    { value: "all", label: `${labels.all ?? "All findings"} (${counts.all.toLocaleString("en-US")})` },
  ];
}

export const formatOptions = (): { value: ExportFormat; label: string }[] => EXPORT_FORMATS.map(value => ({ value, label: FORMAT_INFO[value].label }));

/**
 * A CSV and a SARIF file hold no evidence whatever is asked, a SARIF file holds no notes, and evidence files are a ZIP's with the evidence on:
 * the options say so instead of being left on and ignored.
 */
export interface OptionState { evidence: { on: boolean; disabled: boolean }; evidenceFiles: { on: boolean; disabled: boolean }; notes: { on: boolean; disabled: boolean } }
export function optionState(draft: ExportDraft, chosen: readonly ExportableFinding[]): OptionState {
  const evidence = holdsEvidence(draft.format), notes = holdsNotes(draft.format);
  const filesPossible = draft.format === "zip" && draft.evidence && chosen.some(isPentestRecord);
  return {
    evidence: { on: evidence && draft.evidence, disabled: !evidence },
    evidenceFiles: { on: filesPossible && draft.evidenceFiles, disabled: !filesPossible },
    notes: { on: notes && draft.notes, disabled: !notes },
  };
}

/** What stops the button, said as the person would read it. */
export function exportProblem(draft: ExportDraft, counts: ExportCounts): string | undefined {
  const count = counts[draft.scope];
  if (draft.scope === "selected" && count > MAX_EXPORT_KEYS) return `Export at most ${MAX_EXPORT_KEYS} selected findings at a time: ${count} are selected.`;
  if (count < 1) return draft.scope === "selected" ? "Select at least one finding." : "No finding matches. Change the filters, or choose All findings.";
  return undefined;
}

/**
 * What goes to the server. A selection goes as its keys, the list as its filters, and everything as nothing more; a scan's or a run's page
 * also says whose findings. The options are sent as the window shows them, so that what is not offered (the evidence of a CSV) is not asked for.
 */
export function exportRequest(draft: ExportDraft, context: { selected: readonly string[]; filter: ExportFilter; within?: ExportWithin }, chosen: readonly ExportableFinding[]): ExportRequestInput {
  const options = optionState(draft, chosen);
  return {
    format: draft.format, scope: draft.scope,
    ...(draft.scope === "selected" ? { keys: [...context.selected] } : {}),
    ...(draft.scope === "filtered" ? { filter: context.filter } : {}),
    ...(draft.scope !== "selected" && context.within ? { within: context.within } : {}),
    evidence: holdsEvidence(draft.format) ? options.evidence.on : true,
    evidenceFiles: options.evidenceFiles.on,
    notes: options.notes.on,
  };
}

/** One sentence on what the button will make, shown before it is pressed. */
export function exportSummary(draft: ExportDraft, count: number, chosen: readonly ExportableFinding[]): string {
  const what = findingsCount(count);
  const options = optionState(draft, chosen);
  switch (draft.format) {
    case "markdown": return `${what} in one Markdown report${options.evidence.on ? "" : ", as a summary"}.`;
    case "csv": return `${what}, one row each, in a CSV file for a spreadsheet.`;
    case "sarif": return `${what}, the ones the review confirmed, as a SARIF 2.1.0 file for GitHub code scanning or a CI tool.`;
    case "json": return `${what} in one JSON file${options.evidence.on ? "" : ", without their evidence"}.`;
    case "zip": return `${what} in a ZIP: a report, one Markdown file for each finding and a manifest with the SHA-256 of every file${options.evidenceFiles.on ? ", and the requests and responses the runs kept as files" : ""}.`;
  }
}

/** What the window says about what the file will hold, from the findings it will have: the sentence about proofs of concept that were not run, when a code finding is in it. */
export function exportNotices(chosen: readonly ExportableFinding[], draft: ExportDraft): string[] {
  return [
    "Credentials OmniWarrant recognises by their shape are replaced with [redacted]. It cannot recognise every secret: read the file, the quoted source code especially, before you hand it on.",
    ...(chosen.some(finding => !isPentestRecord(finding)) && draft.format !== "csv" ? ["Proofs of concept of code scans were written from the source and were not run: the file says so."] : []),
    ...(optionState(draft, chosen).notes.on ? ["Your notes on the findings will be in the file."] : []),
  ];
}

/** The name the server gave the download, from its Content-Disposition; undefined when it gave none that is a plain name. */
export function fileNameFrom(disposition: string | null): string | undefined {
  const name = /filename="([A-Za-z0-9._-]{1,200})"/.exec(disposition ?? "")?.[1];
  return name && !name.startsWith(".") ? name : undefined;
}

/** What the server could not do, as it said it in the header (escaped, since a header holds ASCII only). */
export function notesFrom(header: string | null): string {
  if (!header) return "";
  try { return decodeURIComponent(header).slice(0, 600); } catch { return ""; }
}

/** The count the server reports: how many findings the file holds. */
export function countFrom(header: string | null): number | undefined {
  const count = Number(header);
  return header !== null && header.trim() !== "" && Number.isInteger(count) && count >= 0 ? count : undefined;
}

/** What the window says once the file is saved. */
export function savedMessage(name: string, count: number | undefined, notes: string): string {
  return `Saved ${name}${count === undefined ? "" : `, with ${findingsCount(count)}`}.${notes ? ` ${notes}` : ""}`;
}
