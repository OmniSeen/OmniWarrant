/*
 * How a tester that repeats itself is worded. The engine (ph4/repetition.py) tells a tester to change its approach
 * after a few repeats and closes its work item as stalled after a few more; the run's trace and the work item say
 * so. Nothing here reads a command: the wording is built from the kind of repeat and how many there were.
 */

/**
 * "failure": the same command failed the same way. "poll": the same read gave the same answer, with a pause between.
 * "gate": one route answered many different requests the same way (ph4/constant_gate.py; see shared/constant-gate.ts).
 */
export type RepeatKind = "failure" | "poll" | "gate";

export function isRepeatKind(value: unknown): value is RepeatKind {
  return value === "failure" || value === "poll" || value === "gate";
}

const WHAT: Readonly<Record<RepeatKind, string>> = { failure: "same error", poll: "same read", gate: "same answer" };

/** "same error 5 times", "same read 5 times" or "same answer 8 times"; without a usable count, just "same error". */
export function repeatPhrase(kind: RepeatKind, count: unknown): string {
  const what = WHAT[kind];
  return typeof count === "number" && Number.isInteger(count) && count > 0 ? `${what} ${count} ${count === 1 ? "time" : "times"}` : what;
}

/**
 * The pill on a work item whose tester repeated itself until the engine closed the item: "Blocked: same error 5
 * times" when it ended with nothing found, "Stopped early: same error 5 times" when it had already proven something.
 * `data` is the work item's data on the run's graph; an item that was not stalled has no pill.
 */
export function stallBadge(data: Record<string, unknown>): string | undefined {
  if (!isRepeatKind(data.stalled)) return undefined;
  return `${data.status === "blocked" ? "Blocked" : "Stopped early"}: ${repeatPhrase(data.stalled, data.stalled_after)}`;
}
