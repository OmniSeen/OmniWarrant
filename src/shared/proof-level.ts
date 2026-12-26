import { fill, msg, type Translate } from "./i18n-mark";
/**
 * How far a pentest finding's proof went, what was tried without success, and what is missing.
 *
 * The engine works all three out (src/harnesses/pentest/engine/src/ph4/evidence.py keeps the same list and
 * the same answers: both read tests/proof_level_cases.json). They come from what the harness itself saw: the
 * verdict of the independent replay, and its own two runs of the proof-of-concept script. What the tester
 * claimed never enters into it. The point is the same as proof.ts: a gap is printed, never left to be read as a pass.
 *
 * - not-reproduced: nobody but the tester has seen the effect.
 * - replayed: a fresh agent replayed the steps and saw the effect.
 * - poc-executed: the harness ran a proof-of-concept script and it showed the effect, but its control run did not finish.
 * - poc-with-control: the harness ran the script, it showed the effect, and its control run (the nearest legitimate request) did not.
 *
 * A code scan reads source and runs nothing, so it has no proof level: a written proof of concept stays "not run".
 */

export const proofLevels = ["not-reproduced", "replayed", "poc-executed", "poc-with-control"] as const;
export type ProofLevel = typeof proofLevels[number];

export function isProofLevel(value: unknown): value is ProofLevel {
  return typeof value === "string" && (proofLevels as readonly string[]).includes(value);
}

const LABELS: Record<ProofLevel, string> = {
  "not-reproduced": msg("Not reproduced"), replayed: msg("Replayed"), "poc-executed": msg("Proof of concept executed"), "poc-with-control": msg("Proof of concept and control"),
};
const SHORT: Record<ProofLevel, string> = {
  "not-reproduced": msg("Not reproduced"), replayed: msg("Replayed"), "poc-executed": msg("PoC run"), "poc-with-control": msg("PoC and control"),
};
const HINTS: Record<ProofLevel, string> = {
  "not-reproduced": msg("Not reproduced: no independent replay saw the effect and no proof-of-concept script passed. Only the tester's own report supports it."),
  replayed: msg("Replayed: a fresh agent replayed the steps and saw the effect. No proof-of-concept script passed."),
  "poc-executed": msg("Proof of concept executed: this tool ran a script and it showed the effect, but its control run did not finish, so the script was not shown to tell an attack from a normal request."),
  "poc-with-control": msg("Proof of concept and control: this tool ran a script that showed the effect, and its control run, the nearest legitimate request, did not."),
};
export const UNRECORDED_LEVEL_HINT = msg("This run did not record how far the finding was proven.");

/** The words for a level; a finding whose run did not record one says so. */
export const proofLevelLabel = (level: ProofLevel | undefined): string => (level ? LABELS[level] : msg("Not recorded"));
/** A shorter name for a crowded list row. */
export const proofLevelShort = (level: ProofLevel | undefined): string => (level ? SHORT[level] : msg("Not recorded"));
export const proofLevelHint = (level: ProofLevel | undefined): string => (level ? HINTS[level] : UNRECORDED_LEVEL_HINT);
/** Position on the ladder, 0 for the weakest; -1 for a finding with no level. */
export const proofLevelRank = (level: ProofLevel | undefined): number => (level ? proofLevels.indexOf(level) : -1);

const validations = ["validated", "uncertain", "pending", "rejected"];

/**
 * The level the harness's own checks took a finding to, from the replay's verdict and the proof of concept's result:
 * the same answer as `proof_level` in the engine. A finding the replay rejected stays "not-reproduced"; a script the
 * harness ran with its control run is the strongest level; one that showed the effect while its control run did not
 * finish is "poc-executed"; a control run that also reported success adds nothing, since the script's check proves nothing.
 */
export function proofLevelFor(validation: unknown, poc: unknown): ProofLevel {
  const result = poc && typeof poc === "object" ? poc as { status?: unknown; attack_result?: unknown; control_result?: unknown } : {};
  if (validation === "rejected") return "not-reproduced";
  if (result.status === "proven") return "poc-with-control";
  if (result.attack_result === "effect" && result.control_result === "timed-out") return "poc-executed";
  return validation === "validated" ? "replayed" : "not-reproduced";
}

/**
 * The level of a pentest finding: the one its run recorded, or, for a finding saved before runs recorded it, the one
 * its own record proves (the replay's verdict and the proof of concept's status). Undefined when neither says; a
 * value off the list is never kept as a stronger claim than the record supports.
 */
export function proofLevelOf(finding: object): ProofLevel | undefined {
  const { proof, validation, poc } = finding as { proof?: unknown; validation?: unknown; poc?: unknown };
  if (isProofLevel(proof)) return proof;
  return typeof validation === "string" && validations.includes(validation) ? proofLevelFor(validation, poc) : undefined;
}

/** An attempt that did not succeed: where it came from ("replay" or "poc") and one sentence. */
export interface CounterEvidence { source: string; text: string }
/** A datum that is missing: what it is ("validation", "poc" or "evidence") and one sentence. */
export interface EvidenceGap { what: string; text: string }

/** The most notes a finding keeps in each list, and the longest one. The engine bounds them too. */
export const MAX_EVIDENCE_NOTES = 20;
export const MAX_EVIDENCE_NOTE_LENGTH = 600;

/** The notes of a list, read defensively: only objects with a sentence, each cut at the limit. Anything else is dropped. */
function readNotes<K extends "source" | "what">(value: unknown, key: K): ({ [P in K]: string } & { text: string })[] {
  if (!Array.isArray(value)) return [];
  const notes: ({ [P in K]: string } & { text: string })[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const text = (item as { text?: unknown }).text;
    if (typeof text !== "string" || !text.trim()) continue;
    const kind = (item as Record<string, unknown>)[key];
    notes.push({ [key]: typeof kind === "string" ? kind.slice(0, 40) : "", text: text.trim().slice(0, MAX_EVIDENCE_NOTE_LENGTH) } as { [P in K]: string } & { text: string });
    if (notes.length >= MAX_EVIDENCE_NOTES) break;
  }
  return notes;
}

type WithLevel<T> = Omit<T, "proof" | "counterevidence" | "gaps"> & { proof?: ProofLevel; counterevidence?: CounterEvidence[]; gaps?: EvidenceGap[] };

/**
 * A pentest finding with its proof fields settled: what the run recorded, or, for a run saved before they existed,
 * the level its own record proves. Notes the run did not record stay absent (a run from before cannot be asked what it
 * left out); unreadable ones are dropped. Nothing is written back: older files stay as they were.
 */
export function withProofLevel<T extends object>(finding: T): WithLevel<T> {
  const { counterevidence, gaps, ...rest } = finding as T & { counterevidence?: unknown; gaps?: unknown; proof?: unknown };
  const { proof: _proof, ...plain } = rest;
  const level = proofLevelOf(finding);
  return {
    ...plain,
    ...(level ? { proof: level } : {}),
    ...(Array.isArray(counterevidence) ? { counterevidence: readNotes(counterevidence, "source") } : {}),
    ...(Array.isArray(gaps) ? { gaps: readNotes(gaps, "what") } : {}),
  } as WithLevel<T>;
}

/** How many pentest findings reached each level; findings with no level are counted apart. */
export function proofLevelCounts(findings: readonly object[]): Record<ProofLevel | "unrecorded", number> {
  const counts = { "not-reproduced": 0, replayed: 0, "poc-executed": 0, "poc-with-control": 0, unrecorded: 0 };
  for (const finding of findings) counts[proofLevelOf(finding) ?? "unrecorded"] += 1;
  return counts;
}

/** What a finding's proof was when it was written down: enough to say what changed (not the evidence itself). */
export interface ProofSnapshot { proof?: ProofLevel; validation?: string; poc?: string }

/** How a finding's proof changed when a resumed run checked it again. */
export interface ProofChange {
  was: ProofSnapshot;
  now: ProofSnapshot;
  /** Better proven than before, less, or proven as far as before but with a different verdict. */
  direction: "stronger" | "weaker" | "different";
}

export function proofSnapshot(finding: object): ProofSnapshot {
  const { validation, poc } = finding as { validation?: unknown; poc?: { status?: unknown } | null };
  const level = proofLevelOf(finding);
  return {
    ...(level ? { proof: level } : {}),
    ...(typeof validation === "string" ? { validation } : {}),
    ...(poc && typeof poc.status === "string" ? { poc: poc.status } : {}),
  };
}

const VERDICT_WORDS: Record<string, string> = {
  validated: msg("replay confirmed"), uncertain: msg("replay inconclusive"), pending: msg("never replayed"), rejected: msg("replay did not reproduce"),
};
const POC_WORDS: Record<string, string> = { proven: msg("script proven"), unproven: msg("script not proven") };

/**
 * A snapshot in a few words: "Replayed (replay confirmed; script not proven)". English unless a screen hands over its `translate`: what is
 * saved in a run's files or written for an AI agent stays English.
 */
export function describeProof(snapshot: ProofSnapshot, translate: Translate = fill): string {
  const { validation, poc } = snapshot;
  const verdict = validation ? VERDICT_WORDS[validation] : undefined, script = poc ? POC_WORDS[poc] : undefined;
  const detail = [
    validation ? (verdict ? translate(verdict) : translate(msg("replay {verdict}"), { verdict: validation })) : "",
    poc ? (script ? translate(script) : translate(msg("script {status}"), { status: poc })) : "",
  ].filter(Boolean);
  const level = translate(proofLevelLabel(snapshot.proof));
  return `${level}${detail.length ? ` (${detail.join("; ")})` : ""}`;
}

/** One sentence on how a resumed run's second check changed a finding's proof, for a screen or an agent. English unless a screen hands over its `translate`. */
export function proofChangeText(change: ProofChange, translate: Translate = fill): string {
  const vars = { was: describeProof(change.was, translate), now: describeProof(change.now, translate) };
  if (change.direction === "stronger") return translate(msg("Checked again after the run was resumed. Before: {was}. Now: {now} (stronger)."), vars);
  if (change.direction === "weaker") return translate(msg("Checked again after the run was resumed. Before: {was}. Now: {now} (weaker)."), vars);
  return translate(msg("Checked again after the run was resumed. Before: {was}. Now: {now} (a different verdict)."), vars);
}

/**
 * What changed in a finding's proof between two checks of it, or undefined when nothing did: the level, the replay's
 * verdict and the proof of concept's status are all the same.
 */
export function proofChange(before: object, after: object): ProofChange | undefined {
  const was = proofSnapshot(before), now = proofSnapshot(after);
  if (was.proof === now.proof && was.validation === now.validation && was.poc === now.poc) return undefined;
  const [from, to] = [proofLevelRank(was.proof), proofLevelRank(now.proof)];
  return { was, now, direction: from < 0 || to < 0 || from === to ? "different" : to > from ? "stronger" : "weaker" };
}
