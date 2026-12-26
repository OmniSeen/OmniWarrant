/**
 * How a finding was proven, and what its impact measured.
 *
 * The pentest engine says, for every finding, how its evidence was obtained, from a closed list that
 * src/harnesses/pentest/engine/src/ph4/proof.py keeps in step with this one. The point is honesty: a
 * conclusion nobody triggered must not read as one that was.
 *
 * - executed-live: requests were sent to the target and its real responses showed the effect.
 * - executed-lab: the effect was reproduced only inside the sandbox, not on the target.
 * - static: the effect was not triggered; the conclusion comes from reading.
 *
 * A code scan reads source and runs nothing, so every finding it makes is static, and nothing a scan or a
 * model writes can change that (see proofBasisOf). A written proof of concept stays "not run".
 */

import { msg, say } from "./i18n-mark";

export const proofBases = ["executed-live", "executed-lab", "static"] as const;
export type ProofBasis = typeof proofBases[number];

/** The most a measured impact keeps; the engine cuts at the same length. */
export const MEASURED_IMPACT_LIMIT = 600;

export function isProofBasis(value: unknown): value is ProofBasis {
  return typeof value === "string" && (proofBases as readonly string[]).includes(value);
}

// Marked for translation: the dashboard shows these through t(); the agent Markdown keeps them in English.
const LABELS: Record<ProofBasis, string> = { "executed-live": msg("Executed live"), "executed-lab": msg("Executed in the lab"), static: msg("Static") };
const SHORT: Record<ProofBasis, string> = { "executed-live": msg("Live"), "executed-lab": msg("Lab"), static: msg("Static") };
const HINTS: Record<ProofBasis, string> = {
  "executed-live": msg("Executed live: requests were sent to the target and its real responses showed the effect."),
  "executed-lab": msg("Executed in the lab: the effect was reproduced inside the sandbox only, not on the target."),
  static: msg("Static: the effect was not triggered. The conclusion comes from reading code, responses or configuration."),
};
export const UNRECORDED_HINT = msg("This run did not record how the finding was proven.");

/** The words for a basis; a finding without one says it was not recorded. */
export const proofBasisLabel = (basis: ProofBasis | undefined): string => (basis ? LABELS[basis] : msg("Not recorded"));
/** One word for a crowded list row. */
export const proofBasisShort = (basis: ProofBasis | undefined): string => (basis ? SHORT[basis] : msg("Not recorded"));
export const proofBasisHint = (basis: ProofBasis | undefined): string => (basis ? HINTS[basis] : UNRECORDED_HINT);

/** The measured impact as the screens and the report show it: trimmed and cut at the limit. */
export function boundedMeasuredImpact(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= MEASURED_IMPACT_LIMIT ? trimmed : `${trimmed.slice(0, MEASURED_IMPACT_LIMIT).trimEnd()} [truncated]`;
}

interface Proven { validation?: unknown; poc?: { status?: unknown } | null }

/**
 * The basis of a finding saved before runs recorded one. Only what the run's own record proves is
 * claimed: a proof of concept that the harness ran against the target, or an independent replay that saw
 * the effect, are both live executions. Anything else is left unrecorded, never guessed.
 */
export function legacyProofBasis(finding: Proven): ProofBasis | undefined {
  return finding.poc?.status === "proven" || finding.validation === "validated" ? "executed-live" : undefined;
}

type WithProof<T> = Omit<T, "proof_basis" | "measured_impact"> & { proof_basis?: ProofBasis; measured_impact?: string };

/**
 * A pentest finding with its two proof fields settled: what the run recorded, or, for a run saved before
 * they existed, what its own record proves (legacyProofBasis). An unreadable value is dropped, never kept
 * as a stronger claim than the record supports. Nothing is written back: older files stay as they were.
 */
export function withProofFields<T extends Proven & { proof_basis?: unknown; measured_impact?: unknown }>(finding: T): WithProof<T> {
  const { proof_basis, measured_impact, ...rest } = finding;
  const basis = isProofBasis(proof_basis) ? proof_basis : legacyProofBasis(finding);
  const measured = typeof measured_impact === "string" ? boundedMeasuredImpact(measured_impact) : undefined;
  return { ...rest, ...(basis ? { proof_basis: basis } : {}), ...(measured !== undefined ? { measured_impact: measured } : {}) } as WithProof<T>;
}

/**
 * The basis a screen shows for a finding of the inbox. A pentest finding has the one its run recorded
 * (undefined when it did not). Anything else is a code scan's, which reads source and never runs it, so it
 * is static whatever the record says.
 */
export function proofBasisOf(finding: object): ProofBasis | undefined {
  return "source" in finding && finding.source === "pentest" ? pentestProofBasis(finding) : "static";
}

/** The basis a pentest finding's run recorded, or undefined when it did not (and its record proves nothing). */
export function pentestProofBasis(finding: object): ProofBasis | undefined {
  const basis = (finding as { proof_basis?: unknown }).proof_basis;
  return isProofBasis(basis) ? basis : undefined;
}

/** The measured impact of a pentest finding as the screens show it, or undefined when none was recorded. */
export function measuredImpactOf(finding: object): string | undefined {
  const text = (finding as { measured_impact?: unknown }).measured_impact;
  return typeof text === "string" && text.trim() ? text.trim() : undefined;
}

/** How many pentest findings were proven each way; findings whose run did not record a basis are counted apart. */
export function proofCounts(findings: readonly object[]): Record<ProofBasis | "unrecorded", number> {
  const counts = { "executed-live": 0, "executed-lab": 0, static: 0, unrecorded: 0 };
  for (const finding of findings) counts[pentestProofBasis(finding) ?? "unrecorded"] += 1;
  return counts;
}

/** The counts in words for a summary line ("2 executed live, 1 static"); empty when there are no findings. */
export function proofSummary(findings: readonly object[]): string {
  const counts = proofCounts(findings);
  return [
    counts["executed-live"] ? say("{count} executed live", { count: counts["executed-live"] }) : "",
    counts["executed-lab"] ? say("{count} executed in the lab", { count: counts["executed-lab"] }) : "",
    counts.static ? say("{count} static", { count: counts.static }) : "",
    counts.unrecorded ? say("{count} not recorded", { count: counts.unrecorded }) : "",
  ].filter(Boolean).join(", ");
}
