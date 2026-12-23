/*
 * What an assignment cost, and what a run like this one would need. The engine (ph4/spend_plan.py) gives each assignment of a run with
 * several workers a soft allowance out of the testers' limits, keeps a reserve back, and writes what each one cost on its work item
 * (`spend`) and, at the end, how they all ended and the budget a run like this one would need (the report's `assignment_spend`).
 * These functions only read what the engine wrote and invent nothing.
 *
 * A run's report and events are files on disk, so nothing in them is trusted: every field is typed and cut. An unknown stays unknown:
 * a model with no price has no dollar figure here (its estimate would be $0, which reads as free), only counts.
 */

/** What one assignment cost, with the allowance it was given. */
export interface AssignmentSpend {
  /** Dollars, estimated from the model's price. Absent where the model has no price. */
  usd?: number;
  tokens: number;
  turns: number;
  seconds: number;
  /** What it was given, in the dimensions that had a limit. The extension is not included: it is half of this again, once. */
  limitUsd?: number;
  limitTokens?: number;
  limitTurns?: number;
  /** It reached its allowance and was given its one extension. */
  extended: boolean;
}

/** What the report says of how a run's assignments ended, what they cost on average and what a run like this one would need. */
export interface RunAssignmentSpend {
  /** What was kept back from the testers' limits, so that closing and checking what they found had something. */
  reserve: { percent: number; usd?: number; tokens?: number; turns?: number };
  /** Assignments that ended after at least one model request. */
  finished: number;
  /** Of those, the ones that used their extension, and the ones that were closed at their allowance. */
  extended: number;
  cut: number;
  /** Assignments the run could not pay for starting, which were closed "blocked". */
  notStarted: number;
  average?: { usd?: number; tokens: number; turns: number; minutes: number };
  advice?: { assignments: number; testingShare: number; usd?: number; tokens?: number; turns?: number };
}

const MAX_COUNT = 1e12;
const MAX_USD = 1e7;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown, max: number): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(value, max) : undefined;
const whole = (value: unknown): number | undefined => {
  const number = finite(value, MAX_COUNT);
  return number === undefined ? undefined : Math.floor(number);
};
const dollars = (value: unknown): number | undefined => finite(value, MAX_USD);

/** A work item's `spend`, or undefined when it has none (an assignment that has not started, or a run from before it was kept). */
export function readAssignmentSpend(value: unknown): AssignmentSpend | undefined {
  if (!isRecord(value)) return undefined;
  const tokens = whole(value.tokens), turns = whole(value.turns);
  if (tokens === undefined || turns === undefined) return undefined;
  const usd = dollars(value.usd), limitUsd = dollars(value.limit_usd);
  const limitTokens = whole(value.limit_tokens), limitTurns = whole(value.limit_turns);
  return {
    tokens, turns, seconds: finite(value.seconds, MAX_COUNT) ?? 0, extended: value.extended === true,
    ...(usd !== undefined ? { usd } : {}),
    ...(limitUsd !== undefined && limitUsd > 0 ? { limitUsd } : {}),
    ...(limitTokens ? { limitTokens } : {}),
    ...(limitTurns ? { limitTurns } : {}),
  };
}

/** The report's `assignment_spend`, or undefined when there is none (one tester, a run from before it existed, or a damaged file). */
export function readRunAssignmentSpend(value: unknown): RunAssignmentSpend | undefined {
  if (!isRecord(value)) return undefined;
  const finished = whole(value.finished), notStarted = whole(value.not_started);
  if (finished === undefined && notStarted === undefined) return undefined;
  const reserve = isRecord(value.reserve) ? value.reserve : {};
  const average = isRecord(value.average) ? value.average : undefined;
  const advice = isRecord(value.advice) ? value.advice : undefined;
  const optional = <Key extends string>(key: Key, item: number | undefined) => (item === undefined ? {} : { [key]: item } as Record<Key, number>);
  const averageTokens = average ? whole(average.tokens) : undefined, averageTurns = average ? whole(average.turns) : undefined;
  const adviceCount = advice ? whole(advice.assignments) : undefined;
  return {
    reserve: {
      percent: finite(reserve.percent, 100) ?? 0,
      ...optional("usd", dollars(reserve.usd)), ...optional("tokens", whole(reserve.tokens)), ...optional("turns", whole(reserve.turns)),
    },
    finished: finished ?? 0, extended: whole(value.extended) ?? 0, cut: whole(value.cut) ?? 0, notStarted: notStarted ?? 0,
    ...(average && averageTokens !== undefined && averageTurns !== undefined
      ? { average: { tokens: averageTokens, turns: averageTurns, minutes: finite(average.minutes, MAX_COUNT) ?? 0, ...optional("usd", dollars(average.usd)) } }
      : {}),
    ...(advice && adviceCount
      ? { advice: { assignments: adviceCount, testingShare: finite(advice.testing_share, 1) || 1,
          ...optional("usd", dollars(advice.usd)), ...optional("tokens", whole(advice.tokens)), ...optional("turns", whole(advice.turns)) } }
      : {}),
  };
}
