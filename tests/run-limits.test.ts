import { describe, expect, test } from "bun:test";
import { readRunLimits } from "../src/shared/pentest-limits";
import { budgetLine, capSetup, modelUse, pauseNotice } from "../web/src/pages/pentests/run-limits";
import { savedPentest } from "./pentest-fixture";

/** What a run's page says about the caps on tokens and model turns: why it paused, what it used, and what its setup recorded. */

const limits = (tokens: object, turns: object) => {
  const read = readRunLimits({ tokens: { cap: null, used: 0, default: false, ...tokens }, turns: { cap: null, used: 0, default: false, ...turns } });
  if (!read) throw new Error("not a limits record");
  return read;
};

describe("the notice on a run that stopped at a limit", () => {
  test("it names the limit the run ended at, whichever it was", () => {
    for (const paused of ["spend", "time", "token", "turn"] as const) {
      expect(pauseNotice(paused)).toStartWith(`Paused at this pentest's ${paused} limit with work left to do. Resume continues this run`);
    }
  });

  test("a run stopped by hand says so, and Resume's allowance covers every limit", () => {
    expect(pauseNotice(undefined)).toStartWith("This run was stopped. Resume continues this run");
    expect(pauseNotice("token")).toContain("a fresh time, spend, token and turn allowance");
  });
});

describe("what a run used of the model", () => {
  test("against the caps it worked under, with the engine's default said to be one", () => {
    expect(modelUse(limits({ cap: 2_000_000_000, used: 1_200_000, default: true }, { cap: 20_000, used: 321, default: true })))
      .toBe("1,200,000 of 2,000,000,000 tokens (default cap) · 321 of 20,000 model turns (default cap)");
    expect(modelUse(limits({ cap: 50_000_000, used: 50_300_000 }, { cap: 400, used: 120 }))).toBe("50,300,000 of 50,000,000 tokens · 120 of 400 model turns");
  });

  test("with no cap, just what it used, and a single count is not plural", () => {
    expect(modelUse(limits({ used: 1_234_567 }, { used: 321 }))).toBe("1,234,567 tokens · 321 model turns");
    expect(modelUse(limits({ used: 1 }, { used: 1 }))).toBe("1 token · 1 model turn");
    expect(modelUse(limits({}, {}))).toBe("0 tokens · 0 model turns");
  });
});

describe("the caps a run's setup records", () => {
  test("a cap the owner asked for is shown as asked, whether or not the run's report is there", () => {
    expect(capSetup(50_000_000, undefined, "tokens")).toBe("50,000,000 tokens");
    expect(capSetup(50_000_000, { cap: 50_000_000, used: 5, default: false }, "tokens")).toBe("50,000,000 tokens");
    expect(capSetup(400, { cap: 400, used: 5, default: false }, "model turns")).toBe("400 model turns");
  });

  test("the report adds the default the engine chose when the owner asked for none", () => {
    expect(capSetup(undefined, { cap: 2_000_000_000, used: 0, default: true }, "tokens"))
      .toBe("2,000,000,000 tokens (the engine's default: this model has no price on file)");
  });

  test("no cap is said as such: the spend limit holds a model with a price, and a run from before the caps has nothing recorded", () => {
    expect(capSetup(undefined, { cap: null, used: 7, default: false }, "tokens")).toBe("None: the spend limit holds this model");
    expect(capSetup(undefined, undefined, "tokens")).toBe("None set");
  });
});

describe("a pentest's budget on one line", () => {
  test("time and spend, then the caps when there are any", () => {
    expect(budgetLine(savedPentest().budget)).toBe("120 min · $200.00");
    expect(budgetLine({ minutes: 60, usd: 12.5, tokens: 50_000_000 })).toBe("60 min · $12.50 · 50,000,000 tokens");
    expect(budgetLine({ minutes: 60, usd: 12.5, turns: 400 })).toBe("60 min · $12.50 · 400 turns");
    expect(budgetLine({ minutes: 60, usd: 12.5, tokens: 100_000, turns: 10 })).toBe("60 min · $12.50 · 100,000 tokens · 10 turns");
  });
});
