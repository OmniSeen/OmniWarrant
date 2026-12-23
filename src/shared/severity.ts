/**
 * How a pentest finding's severity was settled: three ratings, in the order they were made. The engine records them
 * in each finding of a run's report.json as `severity_trace` (engine/src/ph4/severity.py, which also keeps the rubric
 * and the minimums).
 *
 * - declared: what the tester's own report amounts to. The tester states how sure it is (high, medium or low), not a
 *   severity, and a finding nobody validates has always been rated at that level, so that is what is recorded.
 * - validated: what the independent validator rated by the rubric after replaying the finding. Null when no
 *   validator rated it: the finding was never validated, or the validator never answered.
 * - final: what the report says, after the minimum for the finding's class of weakness. A minimum only ever raises
 *   a rating, never lowers one. It is always the finding's `severity`.
 *
 * The record is read as untrusted data: a trace that is unreadable, or that ends at a different severity than the
 * finding shows, is dropped, never shown as if it explained the severity.
 */

export const severityLevels = ["critical", "high", "medium", "low"] as const;
export type SeverityLevel = typeof severityLevels[number];

export interface SeverityTrace {
  declared: SeverityLevel;
  validated: SeverityLevel | null;
  final: SeverityLevel;
}

export function isSeverityLevel(value: unknown): value is SeverityLevel {
  return typeof value === "string" && (severityLevels as readonly string[]).includes(value);
}

/** The trace in a report's finding, or undefined when there is none (a run from before it was kept) or it cannot be read. */
export function readSeverityTrace(value: unknown): SeverityTrace | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { declared, validated, final } = value as Record<string, unknown>;
  if (!isSeverityLevel(declared) || !isSeverityLevel(final)) return undefined;
  if (validated !== null && validated !== undefined && !isSeverityLevel(validated)) return undefined;
  return { declared, validated: validated ?? null, final };
}

type WithTrace<T> = Omit<T, "severity_trace"> & { severity_trace?: SeverityTrace };

/**
 * A finding with its trace settled: the one the run recorded when it is readable and ends at the finding's own
 * severity, none otherwise. Nothing is written back and nothing is made up for a run saved before it was kept.
 */
export function withSeverityTrace<T extends { severity?: unknown; severity_trace?: unknown }>(finding: T): WithTrace<T> {
  const { severity_trace, ...rest } = finding;
  const trace = readSeverityTrace(severity_trace);
  return (trace && trace.final === rest.severity ? { ...rest, severity_trace: trace } : rest) as WithTrace<T>;
}

/**
 * The trace of a finding as a screen reads it, or undefined when it has none. The trace ends at the rating the run gave. When the owner
 * rated the finding otherwise (src/shared/triage.ts), `severity` is theirs and `originalSeverity` is the run's: the trace is read against that.
 */
export function severityTraceOf(finding: object): SeverityTrace | undefined {
  const trace = readSeverityTrace((finding as { severity_trace?: unknown }).severity_trace);
  const { severity, originalSeverity } = finding as { severity?: unknown; originalSeverity?: unknown };
  return trace && trace.final === (originalSeverity ?? severity) ? trace : undefined;
}

export const SEVERITY_STEP_HINTS = {
  declared: "What the tester's report amounts to. The tester says how sure it is, not how severe the finding is, so this follows its confidence: the rating a finding gets when nobody validates it.",
  validated: "What the independent validator rated by the severity rubric after replaying the finding. Empty when no validator rated it.",
  final: "What the report shows, after the minimum for this kind of weakness. A minimum only ever raises a rating, never lowers one.",
} as const;
export const SEVERITY_NOT_VALIDATED = "Not validated";
export const SEVERITY_UNRECORDED = "This run did not record how the severity was rated.";

export interface SeverityStep {
  key: keyof SeverityTrace;
  label: string;
  /** Null for a validated rating nobody made. */
  level: SeverityLevel | null;
  hint: string;
}

/** The three ratings in the order they were made, for a screen to list. */
export function severitySteps(trace: SeverityTrace): SeverityStep[] {
  return [
    { key: "declared", label: "Declared", level: trace.declared, hint: SEVERITY_STEP_HINTS.declared },
    { key: "validated", label: "Validated", level: trace.validated, hint: SEVERITY_STEP_HINTS.validated },
    { key: "final", label: "Final", level: trace.final, hint: SEVERITY_STEP_HINTS.final },
  ];
}

/** The engine's note about a minimum that raised a rating ("raised from medium: CWE-918 is at least high") as a sentence. */
export function severityNoteSentence(note: string | undefined): string {
  const text = (note ?? "").trim().replace(/\.+$/, "");
  return text ? `Severity ${text.replace(/^raised/, "was raised")}.` : "";
}

/** The three ratings on one line, for an agent or a written summary; empty when the finding has no trace. */
export function severityTrailText(finding: object): string {
  const trace = severityTraceOf(finding);
  if (!trace) return "";
  const note = (finding as { severity_note?: unknown }).severity_note;
  const raised = typeof note === "string" && note.trim() ? ` (${note.trim()})` : "";
  return `declared ${trace.declared}, ${trace.validated ? `validated ${trace.validated}` : "not validated"}, final ${trace.final}${raised}`;
}
