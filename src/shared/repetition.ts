/*
 * How a tester that repeats itself is worded. The engine (ph4/repetition.py) tells a tester to change its approach
 * after a few repeats and closes its work item as stalled after a few more; the run's trace and the work item say
 * so. Nothing here reads a command: the wording is built from the kind of repeat and how many there were.
 */

import { say } from "./i18n-mark";

/**
 * "failure": the same command failed the same way. "poll": the same read gave the same answer, with a pause between.
 * "gate": one route answered many different requests the same way (ph4/constant_gate.py; see shared/constant-gate.ts).
 */
export type RepeatKind = "failure" | "poll" | "gate";

export function isRepeatKind(value: unknown): value is RepeatKind {
  return value === "failure" || value === "poll" || value === "gate";
}


/** "same error 5 times", "same read 5 times" or "same answer 8 times"; without a usable count, just "same error". */
export function repeatPhrase(kind: RepeatKind, count: unknown): string {
  const times = typeof count === "number" && Number.isInteger(count) && count > 0 ? count : undefined;
  switch (kind) {
    case "failure":
      return times === undefined ? say("same error") : times === 1 ? say("same error 1 time") : say("same error {count} times", { count: times });
    case "poll":
      return times === undefined ? say("same read") : times === 1 ? say("same read 1 time") : say("same read {count} times", { count: times });
    case "gate":
      return times === undefined ? say("same answer") : times === 1 ? say("same answer 1 time") : say("same answer {count} times", { count: times });
  }
}

/**
 * The pill on a work item whose tester repeated itself until the engine closed the item: "Blocked: same error 5
 * times" when it ended with nothing found, "Stopped early: same error 5 times" when it had already proven something.
 * `data` is the work item's data on the run's graph; an item that was not stalled has no pill.
 */
export function stallBadge(data: Record<string, unknown>): string | undefined {
  if (!isRepeatKind(data.stalled)) return undefined;
  const reason = repeatPhrase(data.stalled, data.stalled_after);
  return data.status === "blocked" ? say("Blocked: {reason}", { reason }) : say("Stopped early: {reason}", { reason });
}
