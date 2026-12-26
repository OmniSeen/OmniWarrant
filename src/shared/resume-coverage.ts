/*
 * What the run's page says about an assignment that a continued run did not start again. When a run is continued, the engine (its resume.py)
 * does not hand out the assignments an earlier part finished: it writes each of them to the graph as it was closed and marks it with the number
 * of the part that finished it. The screens only read that mark; what counts as finished is decided there, once.
 */

import { say } from "./i18n-mark";

/** The field the engine writes on such an assignment (resume.py: MARKER). */
export const COVERED_MARKER = "covered_in_part";

/** The number of the part that finished an assignment a later part did not start again, or undefined for any other assignment. `data` is the assignment's data on the run's graph. */
export function coveredInPart(data: Record<string, unknown>): number | undefined {
  const part = data[COVERED_MARKER];
  return typeof part === "number" && Number.isInteger(part) && part >= 1 && part <= 1000 ? part : undefined;
}

/** What the assignment's row says: "Covered in part 1". */
export function coveredLine(part: number): string {
  return say("Covered in part {part}", { part });
}

/** What the list of assignments adds to its count: how many were not started again by the part the page shows. Empty when none. */
export function coveredNote(parts: readonly (number | undefined)[]): string {
  const count = parts.filter((part) => part !== undefined).length;
  if (!count) return "";
  return count === 1 ? say("1 covered in an earlier part") : say("{count} covered in an earlier part", { count });
}
