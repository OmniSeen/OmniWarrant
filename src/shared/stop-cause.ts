/*
 * Why a pentest run, or one of its assignments, stopped: a closed list of reasons, each with a sentence a person can read.
 *
 * The engine used to say it in a free sentence ("spend cap reached", "the same command failed the same way 5 times") and this
 * app compared words to find out what kind of stop it was. The engine now records the kind (`stop_cause` in the report, on each
 * assignment of the run's graph, and on the run the app saves) and this file is the app's side of the same list:
 * src/harnesses/pentest/engine/src/ph4/stop_cause.py has the codes and the sentences, and tests/shared/stop-cause.test.ts fails
 * when the two differ.
 *
 * The free sentence is kept in the report as it always was, so a run from before the kinds existed still reads: `stopCauseOfReason`
 * classifies the sentences the engine has ever written, and a sentence it does not know is shown as it is.
 *
 * Nothing here decides anything or can start, resume or stop a run: it names what the engine already decided. The consent given to
 * start or resume a run, the scope, the traffic marker and the non-destructive default are not read or changed by it.
 */

import { msg, say } from "./i18n-mark";
import type { CapKind } from "./pentest-limits";
import { stallBadge } from "./repetition";

/** Every way testing ends. The codes are the engine's (stop_cause.py): they are what its report and the run's graph carry. */
export const STOP_CAUSES = [
  "completed", "deadline", "spend_cap", "token_cap", "turn_cap", "stalled_failure", "stalled_poll", "constant_gate",
  "assignment_limit", "not_funded", "refused", "model_error", "error", "cancelled",
] as const;
export type StopCause = (typeof STOP_CAUSES)[number];

export function isStopCause(value: unknown): value is StopCause {
  return typeof value === "string" && (STOP_CAUSES as readonly string[]).includes(value);
}

/** What a recorded value names, or undefined for anything that is not one of the list (a run from before it, a damaged file). */
export function readStopCause(value: unknown): StopCause | undefined {
  return isStopCause(value) ? value : undefined;
}

/** One sentence for each: what happened and what it means for the coverage. They are the engine's words (stop_cause.py EXPLANATIONS). */
export const STOP_EXPLANATIONS: Record<StopCause, string> = {
  completed: msg("Testing finished on its own: the work was done and nothing more was left to try."),
  deadline: msg("The pentest's time limit was reached, so testing stopped there and the coverage may be partial."),
  spend_cap: msg("The pentest's spend limit was reached, so testing stopped there and the coverage may be partial."),
  token_cap: msg("The pentest's token limit was reached, so testing stopped there and the coverage may be partial."),
  turn_cap: msg("The pentest's limit on model turns was reached, so testing stopped there and the coverage may be partial."),
  stalled_failure: msg("A tester kept running the same command and getting the same failure, so its assignment was closed. Nobody was asked: what it had proven is kept and the run moved on."),
  stalled_poll: msg("A tester kept reading the same thing and getting the same answer, so its assignment was closed. Nobody was asked: what it had proven is kept and the run moved on."),
  constant_gate: msg("A route gave the same answer to every attempt, so its assignment was closed instead of trying more values on it. Nobody was asked: what was proven is kept and the run moved on."),
  assignment_limit: msg("An assignment used up the share of the budget it was given, and its one extension, so it was closed. The run went on with the others, and what it did not reach was not tested."),
  not_funded: msg("The run could not pay for starting this assignment: what is left above the reserve was below what an assignment has cost on average. It was closed without starting, and the run can be resumed with a fresh allowance."),
  refused: msg("The model provider refused the request, so the model could not test. What it had proven before that is kept."),
  model_error: msg("The model provider kept failing, or answered in a way that could not be read, so part of the testing could not be done. What was proven before that is kept."),
  error: msg("The run stopped on an error before it could finish. What was proven before that is kept; the error is shown with the run."),
  cancelled: msg("The run was stopped before it finished, by hand or because OmniWarrant was closed."),
};

/** A few words for a pill, where the sentence is too long. */
export const STOP_LABELS: Record<StopCause, string> = {
  completed: msg("Finished"),
  deadline: msg("Time limit reached"),
  spend_cap: msg("Spend limit reached"),
  token_cap: msg("Token limit reached"),
  turn_cap: msg("Model-turn limit reached"),
  stalled_failure: msg("Same error repeated"),
  stalled_poll: msg("Same read repeated"),
  constant_gate: msg("Same answer every time"),
  assignment_limit: msg("Assignment allowance used"),
  not_funded: msg("No budget left to start it"),
  refused: msg("Refused by the model"),
  model_error: msg("The model kept failing"),
  error: msg("Stopped on an error"),
  cancelled: msg("Stopped"),
};

/**
 * The cause a free sentence of the engine stands for, for a run that was written before the engine recorded the cause, or undefined
 * for a sentence nobody here knows. These are the words the engine has written as `stop_reason`: the three caps of limits.py, the
 * time budget (alone, or with the assignments left over), a stall, a finished run, a refusal, and testing that stopped on an error.
 */
export function stopCauseOfReason(reason: unknown): StopCause | undefined {
  if (typeof reason !== "string") return undefined;
  const text = reason.trim();
  const cap = /^(spend|token|turn) cap reached$/.exec(text);
  if (cap) return `${cap[1]}_cap` as StopCause;
  if (/^time budget reached(?: with \d+ intents? left)?$/.test(text) || text === "deadline") return "deadline";
  if (/^the same command failed the same way \d+ times?$/.test(text)) return "stalled_failure";
  if (/^the same read gave the same answer \d+ times?, with a pause between$/.test(text)) return "stalled_poll";
  if (text === "refused") return "refused";
  // An assignment the owner cancelled while it worked (engine/src/ph4/control.py): stopped by hand.
  if (text === "cancelled by the owner") return "cancelled";
  if (text === "invalid_output" || text === "failed") return "model_error";
  if (/^testing stopped early: /.test(text)) return "error";
  if (text === "all intents done" || text === "completed") return "completed";
  return undefined;
}

/** What a report says of why testing ended: the recorded cause, else the cause its sentence stands for (a run from before it was recorded). */
export function stopCauseOf(report: { stop_cause?: unknown; stop_reason?: unknown } | undefined): StopCause | undefined {
  if (!report) return undefined;
  return readStopCause(report.stop_cause) ?? stopCauseOfReason(report.stop_reason);
}

/** The limit a run was paused at, as a cause. */
export function causeOfPause(paused: "spend" | "time" | "token" | "turn"): StopCause {
  return paused === "time" ? "deadline" : `${paused}_cap`;
}

/** The cap on the model's use a cause names (spend, tokens or model turns), or undefined for any other cause: time is not a cap on use. */
export function capOfCause(cause: StopCause | undefined): CapKind | undefined {
  return cause === "spend_cap" ? "spend" : cause === "token_cap" ? "token" : cause === "turn_cap" ? "turn" : undefined;
}

/**
 * Why a run stopped: what its report says, except that a run paused at a limit was stopped by that limit even when its report says
 * the work was done (the limit cut the checks of what was found short, after testing had ended on its own).
 */
export function stopCauseOfRun(run: { paused?: "spend" | "time" | "token" | "turn"; report?: { stop_cause?: unknown; stop_reason?: unknown } }): StopCause | undefined {
  const cause = stopCauseOf(run.report);
  return run.paused && (cause === undefined || cause === "completed") ? causeOfPause(run.paused) : cause;
}

/**
 * The pill on an assignment that was closed before it finished. A tester that repeated itself keeps the pill it always had ("Blocked:
 * same error 5 times", or "Stopped early: ..." when it had already proven something); an assignment that ended blocked for any other
 * cause the engine recorded gets that cause's label ("Blocked: Spend limit reached"). An assignment that ended normally, or whose data
 * names no cause, has no pill. `data` is the assignment's data on the run's graph.
 */
export function stopBadge(data: Record<string, unknown>): string | undefined {
  const stalled = stallBadge(data);
  if (stalled) return stalled;
  const cause = readStopCause(data.stop_cause);
  return cause && cause !== "completed" && data.status === "blocked" ? say("Blocked: {reason}", { reason: say(STOP_LABELS[cause]) }) : undefined;
}
