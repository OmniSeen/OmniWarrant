import { citationFields, evidenceCheckOf, citationSummary } from "../../src/shared/citations";
import type { PentestReportFinding } from "../../src/shared/pentest";
import { severityNoteSentence } from "../../src/shared/severity";
import { assessEvidence, verificationHint, type Verification } from "../../src/shared/verification";
import { msg, t } from "./i18n";

/**
 * "Why this finding is reliable": the reasons a pentest finding is trusted, or the reasons it is not, put in one place on its page.
 * Everything here is read from the finding's own record and said in words; nothing is judged beyond what the record holds.
 *
 * Two kinds of line are kept apart. What this tool saw for itself (the independent replay's verdict, its own two runs of the
 * proof-of-concept script, the quoted lines it looked up) carries a tone. What the tester only claims (its confidence) never does,
 * and is called an estimate: it is not a check, and no amount of it makes a finding more verified (src/shared/verification.ts).
 */

export type TrustTone = "good" | "warn" | "muted";

export interface TrustRow {
  key: "replay" | "proof" | "control" | "quotes" | "confidence" | "severity" | "left-open";
  label: string;
  text: string;
  tone: TrustTone;
}

export interface TrustBasis {
  /** True when the finding was verified by proof of concept or validated by replay. */
  reliable: boolean;
  heading: string;
  /** What the finding's verification state means, in one sentence. */
  lead: string;
  rows: TrustRow[];
  /** The validator's own words, or the line that says nobody wrote any. */
  reason: string;
  reasonRecorded: boolean;
}

export const TRUST_HEADINGS = {
  reliable: msg("Why this finding is reliable"),
  notConfirmed: msg("Why this finding is not confirmed"),
  unknown: msg("How far this finding can be trusted"),
} as const;
export const NOT_VALIDATED = msg("This finding has not been validated independently.");
export const CONFIDENCE_NOTE = msg("the tester's own estimate, not something this tool checked");
export const UNRECORDED = msg("Not recorded for this run.");

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const capital = (value: string): string => (value ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : value);

/** What the independent replay said, as a sentence. A verdict off the list is "not recorded", never a guess. */
function replayRow(validation: unknown): TrustRow {
  const row = (sentence: string, tone: TrustTone): TrustRow => ({ key: "replay", label: t("Independent replay"), text: sentence, tone });
  switch (validation) {
    case "validated": return row(t("A separate agent replayed the steps and saw the effect."), "good");
    case "uncertain": return row(t("A separate agent replayed the steps and could not settle whether the effect is real."), "warn");
    case "rejected": return row(t("A separate agent replayed the steps and did not see the effect."), "warn");
    case "pending": return row(t("No verdict yet: the replay has not finished or did not answer."), "muted");
    default: return row(t(UNRECORDED), "muted");
  }
}

/** The script's own result when this tool ran it: what it showed, in the words of the closed lists the engine writes. */
function proofRow(poc: Record<string, unknown>, hasProof: boolean): TrustRow {
  const row = (sentence: string, tone: TrustTone): TrustRow => ({ key: "proof", label: t("Proof of concept"), text: sentence, tone });
  if (!hasProof) return row(t("No proof-of-concept script was recorded for this finding."), "muted");
  if (poc.status === "proven") return row(t("This tool ran the script and it showed the effect."), "good");
  switch (poc.attack_result) {
    case "no-script": return row(t("No proof-of-concept script was produced."), "muted");
    case "timed-out": return row(t("This tool ran the script and it did not finish in time."), "warn");
    case "no-effect": return row(t("This tool ran the script and it did not show the effect."), "warn");
    case "effect": return row(t("This tool ran the script and it showed the effect, but the proof does not hold (see the control run)."), "warn");
    default: {
      const reason = text(poc.reason);
      return row(reason ? t("Not proven: {reason}", { reason: `${reason.replace(/\.+$/, "")}.` }) : t("Not proven."), "warn");
    }
  }
}

/**
 * The control run: the script run again on the nearest legitimate request, which must not show the effect. It is what tells an attack
 * from a normal request, so a script without one proves little. A proven script has one that came out clean by construction, which a
 * report from before the result was written down still says through its status.
 */
function controlRow(poc: Record<string, unknown>): TrustRow {
  const row = (sentence: string, tone: TrustTone): TrustRow => ({ key: "control", label: t("Control run"), text: sentence, tone });
  const result = typeof poc.control_result === "string" && poc.control_result ? poc.control_result : poc.status === "proven" ? "no-effect" : "";
  switch (result) {
    case "no-effect": return row(t("The nearest legitimate request did not show the effect, as it should not: the script tells an attack from a normal request."), "good");
    case "effect": return row(t("The nearest legitimate request also reported success, so the script's check proves nothing."), "warn");
    case "timed-out": return row(t("The control run did not finish, so the script was not shown to tell an attack from a normal request."), "warn");
    case "not-run": return row(t("No control run was made: the script did not show the effect first."), "muted");
    default: return row(t(UNRECORDED), "muted");
  }
}

/** Whether the lines quoted as evidence were found in what the run's commands sent and printed; nothing when the run did not check. */
function quotesRow(finding: object): TrustRow | undefined {
  const check = evidenceCheckOf(finding);
  const summary = citationSummary(finding, t);
  if (!check || !summary) return undefined;
  const states = citationFields.map(field => check[field]?.state).filter((state): state is NonNullable<typeof state> => state !== undefined);
  const tone: TrustTone = states.some(state => state === "not_found") ? "warn" : states.length > 0 && states.every(state => state === "found") ? "good" : "muted";
  return { key: "quotes", label: t("Quoted lines"), text: t("Looked up in what the run's commands sent and printed. {summary}.", { summary: capital(summary) }), tone };
}

/** The tester's stated confidence. It is a claim, so it has no tone and it says so. */
function confidenceRow(confidence: unknown): TrustRow {
  const value = text(confidence).toLowerCase();
  const known = value === "high" || value === "medium" || value === "low";
  const level = value === "high" ? t("high@@confidence") : value === "medium" ? t("medium@@confidence") : t("low@@confidence");
  return {
    key: "confidence", label: t("Tester's confidence"), tone: "muted",
    text: known ? t("{confidence} ({note}).", { confidence: capital(level), note: t(CONFIDENCE_NOTE) }) : t(UNRECORDED),
  };
}

/** Everything the page says about why a pentest finding is, or is not, to be trusted. Reads a record defensively: an older run lacks fields. */
export function trustBasisOf(finding: PentestReportFinding): TrustBasis {
  const found = assessEvidence(finding);
  const state: Verification | undefined = found?.verification;
  const poc = record(finding.poc);
  const hasProof = finding.poc !== undefined && finding.poc !== null && typeof finding.poc === "object";
  const reliable = state === "verified" || state === "validated";

  const rows: TrustRow[] = [replayRow(finding.validation), proofRow(poc, hasProof)];
  if (hasProof) rows.push(controlRow(poc));
  const quotes = quotesRow(finding);
  if (quotes) rows.push(quotes);
  rows.push(confidenceRow(finding.confidence));
  const note = severityNoteSentence(typeof finding.severity_note === "string" ? finding.severity_note : undefined);
  if (note) rows.push({ key: "severity", label: t("Severity note"), text: note, tone: "muted" });
  const missing = Array.isArray(finding.gaps) ? finding.gaps.length : 0;
  const tried = Array.isArray(finding.counterevidence) ? finding.counterevidence.length : 0;
  if (missing + tried > 0) {
    const things = !missing ? "" : missing === 1 ? t("1 thing is missing from the proof") : t("{count} things are missing from the proof", { count: missing });
    const attempts = !tried ? "" : tried === 1 ? t("1 attempt did not succeed") : t("{count} attempts did not succeed", { count: tried });
    const left = things && attempts ? t("{things} and {attempts}", { things, attempts }) : things || attempts;
    rows.push({ key: "left-open", label: t("Left open"), text: t("{left}. See \"What the proof does not show\" below.", { left: capital(left) }), tone: "warn" });
  }

  const reason = text(finding.validation_reason);
  return {
    reliable,
    heading: t(!state ? TRUST_HEADINGS.unknown : reliable ? TRUST_HEADINGS.reliable : TRUST_HEADINGS.notConfirmed),
    lead: t(verificationHint(state)),
    rows,
    reason: reason || t(NOT_VALIDATED),
    reasonRecorded: reason !== "",
  };
}
