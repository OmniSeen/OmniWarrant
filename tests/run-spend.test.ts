import { expect, test } from "bun:test";
import type { AssignmentSpend, RunAssignmentSpend } from "../src/shared/assignment-spend";
import { adviceLine, averageLine, budgetStop, endedLine, reserveLine, spendCell, spendLine } from "../web/src/pages/pentests/run-spend";

/**
 * What the run's page says of what each assignment cost, how they ended and what a run like this one would need. Plain functions of what
 * the engine recorded: a model with no price shows counts, never a dollar figure of zero.
 */

const spend = (extra: Partial<AssignmentSpend> = {}): AssignmentSpend => ({ usd: 0.341234, tokens: 12_345, turns: 12, seconds: 61, limitUsd: 0.83, extended: false, ...extra });

test("the Spend column shows dollars where the model has a price, and says what the assignment was given", () => {
  const cell = spendCell(spend());
  expect(cell.text).toBe("$0.34");
  expect(cell.title).toBe("Spent $0.34 of a $0.83 allowance · 12,345 tokens · 12 model turns · 1m 1s");
  expect(spendCell(spend({ extended: true })).title).toContain("Spent $0.34 of a $0.83 allowance · extended once");
});

test("a small cost is never shown as zero, and a free one is shown as zero", () => {
  expect(spendCell(spend({ usd: 0.0042 })).text).toBe("$0.0042");
  expect(spendCell(spend({ usd: 0 })).text).toBe("$0.00");
});

test("a model with no price shows tokens, and never a dollar figure", () => {
  const { usd, limitUsd, ...unpriced } = spend({ limitTokens: 27_000 });
  void usd; void limitUsd;
  const cell = spendCell(unpriced);
  expect(cell.text).toBe("12.3K tokens");
  expect(cell.title).toBe("Used 12.3K tokens of a 27K-token allowance · 12,345 tokens · 12 model turns · 1m 1s");
  expect(cell.title).not.toContain("$");
});

test("an assignment with no spend shows a dash", () => {
  expect(spendCell(undefined)).toEqual({ text: "—", title: "" });
  const { usd, limitUsd, ...none } = spend({ tokens: 0, turns: 0, seconds: 0 });
  void usd; void limitUsd;
  expect(spendCell(none).text).toBe("—");
});

test("what an assignment has used is worded by what it was given", () => {
  expect(spendLine(spend({ limitUsd: undefined }))).toBe("Spent $0.34");
  expect(spendLine(spend({ usd: undefined, limitUsd: undefined, limitTurns: 1900 }))).toBe("Used 12.3K tokens of a 1,900 model turns allowance");
  expect(spendLine(spend({ limitUsd: 0.83, extended: true }))).toBe("Spent $0.34 of a $0.83 allowance · extended once");
});

test("an assignment the budget ended says so on its row, and any other reason is left to say what it always said", () => {
  expect(budgetStop({ reason: "assignment spend limit reached" })).toBe("Stopped at its spend allowance");
  expect(budgetStop({ reason: "assignment token limit reached" })).toBe("Stopped at its token allowance");
  expect(budgetStop({ reason: "assignment turn limit reached" })).toBe("Stopped at its model-turn allowance");
  expect(budgetStop({ reason: "not enough spend left to start another assignment", not_started: true })).toBe("Not started: the run could not pay for it");
  for (const reason of ["spend limit reached", "stalled: the same command failed", "assignment limit reached", "", undefined, 3]) {
    expect(budgetStop({ reason })).toBeUndefined();
  }
  expect(budgetStop({})).toBeUndefined();
});

const run = (extra: Partial<RunAssignmentSpend> = {}): RunAssignmentSpend => ({
  reserve: { percent: 5, usd: 3.5 }, finished: 3, extended: 1, cut: 1, notStarted: 4,
  average: { usd: 4, tokens: 120_000, turns: 40, minutes: 7.5 },
  advice: { assignments: 7, testingShare: 0.7, usd: 43, tokens: 1_263_158 },
  ...extra,
});

test("how the assignments ended is one line that says what was not tested", () => {
  expect(endedLine(run())).toBe("3 assignments ended · 1 used its extension · 1 was closed at its allowance, so what it did not reach was not tested · 4 were not started because the run could not pay for them");
  expect(endedLine(run({ finished: 7, extended: 0, cut: 0, notStarted: 0 }))).toBe("7 assignments ended");
  expect(endedLine(run({ finished: 1, extended: 2, cut: 2, notStarted: 1 }))).toBe("1 assignment ended · 2 used their extension · 2 were closed at their allowance, so what they did not reach was not tested · 1 was not started because the run could not pay for it");
});

test("the average cost of an assignment is told in dollars where there is a price, and always in counts", () => {
  expect(averageLine(run())).toBe("An assignment cost $4.00, 120K tokens, 40 model turns and 7.5 minutes on average");
  expect(averageLine(run({ average: { tokens: 120_000, turns: 1, minutes: 0 } }))).toBe("An assignment cost 120K tokens and 1 model turn on average");
  expect(averageLine(run({ average: undefined }))).toBeUndefined();
});

test("what is kept back is told with its figures", () => {
  expect(reserveLine(run())).toBe("5% of what testing may use is kept back for closing and for checking what is found ($3.50 of the spend limit)");
  expect(reserveLine(run({ reserve: { percent: 5, tokens: 50_000, turns: 2 } }))).toBe("5% of what testing may use is kept back for closing and for checking what is found (50K tokens, 2 model turns)");
  expect(reserveLine(run({ reserve: { percent: 0 } }))).toBeUndefined();
});

test("the suggested budget says what it rests on, and that it is an estimate", () => {
  expect(adviceLine(run())).toBe("About $43.00: 7 assignments at about $4.00 each, out of the 70% of the budget that testing gets, less a 5% reserve. An estimate from this run alone.");
  expect(adviceLine(run({ advice: { assignments: 1, testingShare: 1, usd: 5 }, reserve: { percent: 0 } })))
    .toBe("About $5.00: 1 assignment at about $4.00 each, out of the whole budget. An estimate from this run alone.");
});

test("a model with no price is advised a count of tokens, never dollars", () => {
  const unpriced = run({ reserve: { percent: 5, tokens: 50_000 }, average: { tokens: 120_000, turns: 40, minutes: 2 }, advice: { assignments: 7, testingShare: 0.7, tokens: 1_263_158 } });
  const text = adviceLine(unpriced)!;
  expect(text).toBe("About 1,263,158 tokens: 7 assignments at about 120,000 each, out of the 70% of the budget that testing gets, less a 5% reserve. An estimate from this run alone.");
  expect(text).not.toContain("$");
  expect(adviceLine(run({ advice: undefined }))).toBeUndefined();
  expect(adviceLine(run({ average: undefined }))).toBeUndefined();
  expect(adviceLine(run({ advice: { assignments: 7, testingShare: 0.7, turns: 40 } }))).toBeUndefined();
});
