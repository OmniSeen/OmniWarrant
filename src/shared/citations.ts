/**
 * Whether the lines a tester quoted as evidence were found in what the run's commands sent and printed.
 *
 * The pentest engine looks every line of a finding's request, of its response and of the independent replay's
 * evidence up in the commands of the run (src/harnesses/pentest/engine/src/ph4/citations.py, which keeps this list in
 * step) and records one of three answers for each of the three:
 *
 * - found: every line that could be looked up is in what the commands sent or printed.
 * - not_found: at least one line is nowhere in it, so nothing the run recorded shows the tester ever saw it.
 * - unverifiable: the check cannot say (nothing long enough to look up, or the output was cut at the size limit).
 *
 * A run saved before the check existed has no answer, and says so instead of guessing. The report is read defensively:
 * a value that is not one of the three answers, or a count that makes no sense, is dropped, never kept as a stronger
 * claim than the record supports.
 */

import { fill, msg, say, type Translate } from "./i18n-mark";

export const citationStates = ["found", "not_found", "unverifiable"] as const;
export type CitationState = typeof citationStates[number];

/** The three fields the engine checks. "validator" is the independent replay's evidence. */
export const citationFields = ["request", "response", "validator"] as const;
export type CitationField = typeof citationFields[number];

/** The answer for one field. `missing` holds the first lines that were not found, as the tester wrote them. */
export interface QuoteCheck {
  state: CitationState;
  /** How many lines were looked up (lines too short to prove anything are not counted). */
  lines: number;
  /** How many of them were found. */
  found: number;
  missing?: string[];
  /** Why the check could not say, for "unverifiable". */
  reason?: string;
}

export type EvidenceCheck = Partial<Record<CitationField, QuoteCheck>>;

/** The most lines, and the most characters of each, a check keeps; the engine cuts at the same lengths. */
export const MISSING_SHOWN = 5;
export const MISSING_LENGTH = 200;
const REASON_LENGTH = 300;
const MAX_LINES = 100_000;

export function isCitationState(value: unknown): value is CitationState {
  return typeof value === "string" && (citationStates as readonly string[]).includes(value);
}

const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_LINES ? value : undefined;

const clip = (text: string, length: number): string => (text.length <= length ? text : `${text.slice(0, length).trimEnd()}...`);

/** One field's answer as the engine wrote it, or undefined when it is not one. */
export function readQuoteCheck(value: unknown): QuoteCheck | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!isCitationState(raw.state)) return undefined;
  const lines = count(raw.lines) ?? 0;
  const found = Math.min(count(raw.found) ?? 0, lines);
  const missing = Array.isArray(raw.missing)
    ? raw.missing.filter((line): line is string => typeof line === "string" && line.trim() !== "").slice(0, MISSING_SHOWN).map(line => clip(line, MISSING_LENGTH))
    : [];
  const reason = typeof raw.reason === "string" && raw.reason.trim() ? clip(raw.reason.trim(), REASON_LENGTH) : undefined;
  return { state: raw.state, lines, found, ...(missing.length ? { missing } : {}), ...(reason ? { reason } : {}) };
}

/** A finding's three answers as the engine wrote them, or undefined when the run did not check (or wrote nothing readable). */
export function readEvidenceCheck(value: unknown): EvidenceCheck | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const check: EvidenceCheck = {};
  for (const field of citationFields) {
    const answer = readQuoteCheck(raw[field]);
    if (answer) check[field] = answer;
  }
  return Object.keys(check).length ? check : undefined;
}

/** The answers of a pentest finding as the screens show them, or undefined for a run that did not check its quotes. */
export function evidenceCheckOf(finding: object): EvidenceCheck | undefined {
  return readEvidenceCheck((finding as { evidence_check?: unknown }).evidence_check);
}

type WithCheck<T> = Omit<T, "evidence_check"> & { evidence_check?: EvidenceCheck };

/** A pentest finding with its answers settled: what the run recorded, or none. Nothing is written back to the run's files. */
export function withEvidenceCheck<T extends object>(finding: T): WithCheck<T> {
  const { evidence_check, ...rest } = finding as T & { evidence_check?: unknown };
  const check = readEvidenceCheck(evidence_check);
  return { ...rest, ...(check ? { evidence_check: check } : {}) } as WithCheck<T>;
}

const LABELS: Record<CitationState, string> = { found: msg("Quote verified"), not_found: msg("Quote not found"), unverifiable: msg("Quote not verifiable") };
const TONES: Record<CitationState, "good" | "warn" | "muted"> = { found: "good", not_found: "warn", unverifiable: "muted" };
export const NOT_CHECKED_LABEL = msg("Not checked");
export const NOT_CHECKED_HINT = msg("This run did not check whether the quoted lines were in the commands' output.");

/** The words on the badge; a field the run did not check says so. */
export const citationLabel = (check: QuoteCheck | undefined): string => say(check ? LABELS[check.state] : NOT_CHECKED_LABEL);
/** Green when every line was found, amber when one was not, grey when the check could not say. */
export const citationTone = (check: QuoteCheck | undefined): "good" | "warn" | "muted" => (check ? TONES[check.state] : "muted");

/** What the badge says when it is hovered: how many lines, and for a missing one, the first of them. */
export function citationHint(check: QuoteCheck | undefined): string {
  if (!check) return say(NOT_CHECKED_HINT);
  if (check.state === "found") {
    // A line that starts with # is the tester's own note and is not looked up, so the hint says so.
    const note = say("Lines that start with # are the tester's own notes and were not checked.");
    const found = check.lines === 1 ? say("The line quoted was found in what the run's commands sent or printed.")
      : say("All {lines} quoted lines were found in what the run's commands sent or printed.", { lines: check.lines });
    return `${found} ${note}`;
  }
  if (check.state === "not_found") {
    const lost = Math.max(1, check.lines - check.found);
    const first = check.missing?.[0];
    const counted = !check.lines
      ? lost === 1 ? say("1 quoted line was not found in what the run's commands sent or printed.")
        : say("{lost} quoted lines were not found in what the run's commands sent or printed.", { lost })
      : lost === 1 ? say("1 quoted line was not found in what the run's commands sent or printed (of {lines}).", { lines: check.lines })
        : say("{lost} quoted lines were not found in what the run's commands sent or printed (of {lines}).", { lost, lines: check.lines });
    return first ? `${counted} ${say("For example: {line}", { line: clip(first, 120) })}` : counted;
  }
  return check.reason ? say("Could not be checked: {reason}.", { reason: check.reason }) : say("Could not be checked.");
}

/** One answer in words, for a line of text: "found", "not found (2 of 4 lines)", "not verifiable". */
export function citationWords(check: QuoteCheck | undefined): string {
  if (!check) return "not checked";
  if (check.state === "found") return "found";
  if (check.state === "not_found") return `not found (${Math.max(1, check.lines - check.found)} of ${check.lines} lines)`;
  return "not verifiable";
}

/** Each field's answer as a whole phrase, so that a language can agree the words with the field. */
const SUMMARIES: Record<CitationField, Record<CitationState, string>> = {
  request: { found: msg("request: found"), not_found: msg("request: not found ({lost} of {lines} lines)"), unverifiable: msg("request: not verifiable") },
  response: { found: msg("response: found"), not_found: msg("response: not found ({lost} of {lines} lines)"), unverifiable: msg("response: not verifiable") },
  validator: { found: msg("replay: found"), not_found: msg("replay: not found ({lost} of {lines} lines)"), unverifiable: msg("replay: not verifiable") },
};

/**
 * All of a finding's answers on one line ("request: found; response: not found (2 of 4 lines)"); empty when the run did not check.
 * English unless the screen hands its translator: the copied task for an agent stays English.
 */
export function citationSummary(finding: object, translate: Translate = fill): string {
  const check = evidenceCheckOf(finding);
  if (!check) return "";
  return citationFields.flatMap(field => {
    const answer = check[field];
    return answer ? [translate(SUMMARIES[field][answer.state], { lost: Math.max(1, answer.lines - answer.found), lines: answer.lines })] : [];
  }).join("; ");
}
