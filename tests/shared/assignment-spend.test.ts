import { expect, test } from "bun:test";
import { readAssignmentSpend, readRunAssignmentSpend } from "../../src/shared/assignment-spend";

/**
 * What an assignment cost, and what a run like this one would need, as a run's files carry it. The engine writes it (engine/src/ph4/spend_plan.py);
 * the dashboard only reads it, and nothing in a file on disk is trusted: every field is typed and cut, and an unknown stays unknown.
 */

test("an assignment's spend is read as the engine wrote it, with the allowance it was given", () => {
  expect(readAssignmentSpend({ usd: 0.341234, tokens: 12_345, turns: 12, seconds: 61.5, limit_usd: 0.83, limit_tokens: 27_000, limit_turns: 1900, extended: true }))
    .toEqual({ usd: 0.341234, tokens: 12_345, turns: 12, seconds: 61.5, limitUsd: 0.83, limitTokens: 27_000, limitTurns: 1900, extended: true });
  expect(readAssignmentSpend({ usd: 0, tokens: 0, turns: 0, seconds: 0 })).toEqual({ usd: 0, tokens: 0, turns: 0, seconds: 0, extended: false });
});

test("a model with no price has no dollar figure, not a zero", () => {
  const read = readAssignmentSpend({ usd: null, tokens: 4000, turns: 4, seconds: 3 })!;
  expect(read.usd).toBeUndefined();
  expect("usd" in read).toBe(false);
  expect(read.tokens).toBe(4000);
});

test("an allowance of zero is no allowance, and a figure that is not a count is not one", () => {
  const read = readAssignmentSpend({ usd: 1, tokens: 10.9, turns: 3, seconds: -4, limit_usd: 0, limit_tokens: 0, limit_turns: "many", extended: "yes" })!;
  expect(read).toEqual({ usd: 1, tokens: 10, turns: 3, seconds: 0, extended: false });
});

test("a value that is not a spend is not read as one", () => {
  for (const value of [undefined, null, 3, "spent", [], {}, { tokens: 4 }, { turns: 4 }, { tokens: "4", turns: 4 }, { tokens: -1, turns: 4 }, { tokens: NaN, turns: 4 }]) {
    expect(readAssignmentSpend(value)).toBeUndefined();
  }
});

test("a figure beyond what a run can cost is cut, not shown", () => {
  const read = readAssignmentSpend({ usd: 1e30, tokens: 1e30, turns: 1, seconds: 1e30 })!;
  expect(read.usd).toBe(1e7);
  expect(read.tokens).toBe(1e12);
  expect(read.seconds).toBe(1e12);
});

const RECORD = {
  reserve: { percent: 5, usd: 3.5, tokens: 50_000 },
  finished: 3, extended: 1, cut: 1, not_started: 4,
  average: { usd: 4, tokens: 4000, turns: 4, minutes: 7.5 },
  advice: { assignments: 7, testing_share: 0.7, usd: 43, tokens: 42_106, turns: 43 },
};

test("a report's record is read as the engine wrote it", () => {
  expect(readRunAssignmentSpend(RECORD)).toEqual({
    reserve: { percent: 5, usd: 3.5, tokens: 50_000 },
    finished: 3, extended: 1, cut: 1, notStarted: 4,
    average: { usd: 4, tokens: 4000, turns: 4, minutes: 7.5 },
    advice: { assignments: 7, testingShare: 0.7, usd: 43, tokens: 42_106, turns: 43 },
  });
});

test("a record of a model with no price carries no dollar figure", () => {
  const read = readRunAssignmentSpend({ ...RECORD, reserve: { percent: 5, tokens: 50_000 }, average: { tokens: 4000, turns: 4, minutes: 1 }, advice: { assignments: 7, testing_share: 1, tokens: 42_106 } })!;
  expect(read.reserve).toEqual({ percent: 5, tokens: 50_000 });
  expect(read.average).toEqual({ tokens: 4000, turns: 4, minutes: 1 });
  expect(read.advice).toEqual({ assignments: 7, testingShare: 1, tokens: 42_106 });
});

test("a record with no assignment to say anything about, or that is not a record, is not read", () => {
  for (const value of [undefined, null, 3, "x", [], {}, { reserve: {} }, { finished: "3" }]) expect(readRunAssignmentSpend(value)).toBeUndefined();
  // A run that closed with none ended and none started still has a record: it says so.
  expect(readRunAssignmentSpend({ finished: 0, not_started: 0 })).toMatchObject({ finished: 0, notStarted: 0 });
});

test("an average or advice that is missing a part, or damaged, is left out whole", () => {
  const read = readRunAssignmentSpend({ ...RECORD, average: { usd: 4, tokens: "many", turns: 4 }, advice: { assignments: 0, usd: 43 } })!;
  expect(read.average).toBeUndefined();
  expect(read.advice).toBeUndefined();
  expect(readRunAssignmentSpend({ ...RECORD, average: [], advice: "lots" })!.average).toBeUndefined();
});

test("the share testing gets is never read as zero or as more than the whole", () => {
  expect(readRunAssignmentSpend({ ...RECORD, advice: { assignments: 2, testing_share: 0, usd: 5 } })!.advice!.testingShare).toBe(1);
  expect(readRunAssignmentSpend({ ...RECORD, advice: { assignments: 2, testing_share: 7, usd: 5 } })!.advice!.testingShare).toBe(1);
});
