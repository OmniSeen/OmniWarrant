import { describe, expect, test } from "bun:test";
import { engagementInputSchema } from "../../src/shared/pentest";
import { DEFAULT_TOKENS, DEFAULT_TURNS, MAX_TOKENS, MAX_TURNS, MIN_TOKENS, MIN_TURNS, readRunLimits } from "../../src/shared/pentest-limits";
import { settingsPatchSchema } from "../../src/shared/contracts";
import {
  ALERT_AT, EXTENSION_CEILING, budgetExtensionRequestSchema, currentLimit, extensionPlan, extensionSentence, latestMeter, pausedGauge, readExtension,
  RESUMED_MARKER, readMeter, runGauges, suggestedExtension, withLimit, type GaugeInput, type RunAllowance,
} from "../../src/shared/run-budget";

/**
 * The gauges of a run and the one way a limit is raised (src/shared/run-budget.ts). The event is the engine's `meter` event, written as the
 * engine writes it (engine/tests/test_meter.py pins the same list of fields); nothing here starts a run or reads a file.
 */

const START = "2026-12-20T10:00:00.000Z";
const at = (minutes: number) => Date.parse(START) + minutes * 60_000;

/** The meter event as the engine writes it, with what a test changes. */
function meterEvent(patch: Record<string, unknown> = {}) {
  return {
    at: "2026-12-20T10:05:00Z", event: "meter", stage: "testing", elapsed_seconds: 300.5, minutes: 120,
    spend: { used: 10, cap: 200, cut: 140 },
    tokens: { used: 1_200, input: 1_000, cached: 600, output: 200, cap: 50_000_000, cut: 35_000_000, default: false },
    turns: { used: 12, cap: 400, cut: 280, default: false },
    requests: 13, unreported: 0, ...patch,
  };
}
const meter = (patch: Record<string, unknown> = {}) => {
  const read = readMeter(meterEvent(patch));
  if (!read) throw new Error("not a meter event");
  return read;
};
const ALLOWANCE: RunAllowance = { minutes: 120, usd: 200, tokens: 50_000_000, turns: 400, partStartedAt: START };

/** A live run at `minutes` into its part, with the meter's numbers. */
function live(minutes: number, patch: Record<string, unknown> = {}, extra: Partial<GaugeInput> = {}) {
  return runGauges({ live: true, now: at(minutes), allowance: ALLOWANCE, meter: meter(patch), ...extra });
}
const gauge = (result: ReturnType<typeof runGauges>, key: string) => result.gauges.find(item => item.key === key)!;

describe("the meter event as the engine writes it", () => {
  test("it is read with every field, and its null caps stay null", () => {
    const read = meter();
    expect(read).toEqual({
      stage: "testing", elapsedSeconds: 300.5, minutes: 120, spend: { used: 10, cap: 200, cut: 140 },
      tokens: { used: 1_200, input: 1_000, cached: 600, output: 200, cap: 50_000_000, cut: 35_000_000, default: false },
      turns: { used: 12, cap: 400, cut: 280, default: false }, requests: 13, unreported: 0,
    });
    const open = meter({ tokens: { used: 5, input: 4, cached: 0, output: 1, cap: null, cut: null, default: false }, turns: { used: 1, cap: null, cut: null, default: false } });
    expect(open.tokens.cap).toBeNull();
    expect(open.turns.cut).toBeNull();
  });

  test("a spend that is null is an unknown price, and it stays null instead of becoming zero", () => {
    expect(meter({ spend: { used: null, cap: 200, cut: 140 } }).spend.used).toBeNull();
  });

  test("an event that is damaged, edited or from nowhere reads as nothing, and never as numbers that were guessed", () => {
    expect(readMeter(undefined)).toBeUndefined();
    expect(readMeter("meter")).toBeUndefined();
    expect(readMeter({ ...meterEvent(), event: "usage" })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), stage: "done" })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), elapsed_seconds: -1 })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), elapsed_seconds: "300" })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), requests: 1.5 })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), spend: { used: -1, cap: 200, cut: 140 } })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), spend: { used: 1, cap: 0, cut: 140 } })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), spend: undefined })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), tokens: { used: 1, cap: 5, cut: 3 } })).toBeUndefined();
    expect(readMeter({ ...meterEvent(), turns: { used: Number.NaN, cap: 5, cut: 3 } })).toBeUndefined();
  });

  test("the newest readable meter of a run's events is the one that counts", () => {
    const events = [
      meterEvent({ requests: 1 }), { event: "progress", text: "x" }, meterEvent({ requests: 7 }), { event: "meter", stage: "broken" }, { event: "usage" },
    ];
    expect(latestMeter(events)?.requests).toBe(7);
    expect(latestMeter([{ event: "progress" }])).toBeUndefined();
    expect(latestMeter([])).toBeUndefined();
  });

  test("a resumed part's numbers are its own: what the part before it used is not read as this part's", () => {
    const resumed = { event: "phase", text: RESUMED_MARKER, at: "2026-12-20T11:00:00Z" };
    // The first part wrote its last meter; the second has just been started and has written none.
    expect(latestMeter([meterEvent({ requests: 40 }), resumed, { event: "phase", text: "starting sandbox" }])).toBeUndefined();
    // Once the second part reports, its numbers are the ones read.
    expect(latestMeter([meterEvent({ requests: 40 }), resumed, meterEvent({ requests: 2 })])?.requests).toBe(2);
    // A third part is the same: only the lines after the last marker count.
    expect(latestMeter([meterEvent({ requests: 40 }), resumed, meterEvent({ requests: 9 }), resumed])).toBeUndefined();
    // A phase that merely resembles the marker is not one.
    expect(latestMeter([meterEvent({ requests: 5 }), { event: "phase", text: "resumed: continuing" }])?.requests).toBe(5);
  });
});

describe("the gauges of a run that works", () => {
  test("time, spend, tokens and turns, each with what it used and what it is held to", () => {
    const result = live(5);
    expect(result.gauges.map(item => item.key)).toEqual(["time", "spend", "tokens", "turns"]);
    expect(gauge(result, "time")).toMatchObject({ used: 300, cap: 7200, level: "ok" });
    expect(gauge(result, "spend")).toMatchObject({ used: 10, cap: 200, cut: 140, level: "ok" });
    expect(gauge(result, "tokens")).toMatchObject({ used: 1_200, cap: 50_000_000, split: { input: 1_000, cached: 600, output: 200 } });
    expect(gauge(result, "turns")).toMatchObject({ used: 12, cap: 400 });
    // The bar shows a share of the whole cap, with a tick where testing stops.
    expect(gauge(result, "spend").fill).toBeCloseTo(0.05);
    expect(gauge(result, "spend").tick).toBeCloseTo(0.7);
    expect(gauge(result, "time").tick).toBeNull();
  });

  test("the alert is at eighty percent of the limit that stops the run next", () => {
    expect(ALERT_AT).toBe(0.8);
    // Time has no earlier place to stop: 96 of 120 minutes is the alert, 95 is not.
    expect(gauge(live(95), "time").level).toBe("ok");
    expect(gauge(live(96), "time").level).toBe("warn");
    expect(gauge(live(119), "time").level).toBe("warn");
    expect(gauge(live(120), "time").level).toBe("reached");
  });

  test("while testing goes on, spend, tokens and turns are warned about against where testing stops, not the whole cap", () => {
    // Testing stops at $140 of the $200: $111 is under 80% of that, $112 is 80%.
    expect(gauge(live(5, { spend: { used: 111, cap: 200, cut: 140 } }), "spend").level).toBe("ok");
    expect(gauge(live(5, { spend: { used: 112, cap: 200, cut: 140 } }), "spend").level).toBe("warn");
    expect(gauge(live(5, { spend: { used: 140, cap: 200, cut: 140 } }), "spend").level).toBe("reached");
    expect(gauge(live(5, { spend: { used: 112, cap: 200, cut: 140 } }), "spend").ratio).toBeCloseTo(0.8);
    const tokens = (used: number) => live(5, { tokens: { used, input: used, cached: 0, output: 0, cap: 100, cut: 70, default: false } });
    expect(gauge(tokens(55), "tokens").level).toBe("ok");
    expect(gauge(tokens(56), "tokens").level).toBe("warn");
    expect(gauge(tokens(70), "tokens").level).toBe("reached");
    expect(live(5).testing).toBe(true);
  });

  test("once the findings are being checked the whole caps apply", () => {
    const checking = (used: number) => live(5, { stage: "checking", spend: { used, cap: 200, cut: 140 } });
    expect(checking(0).testing).toBe(false);
    expect(gauge(checking(150), "spend").level).toBe("ok");
    expect(gauge(checking(160), "spend").level).toBe("warn");
    expect(gauge(checking(200), "spend").level).toBe("reached");
  });

  test("a count with no cap has a number and no bar, and is never warned about", () => {
    const open = live(5, {
      tokens: { used: 9_000_000_000, input: 9_000_000_000, cached: 0, output: 0, cap: null, cut: null, default: false },
      turns: { used: 100_000, cap: null, cut: null, default: false },
    });
    for (const key of ["tokens", "turns"]) {
      expect(gauge(open, key)).toMatchObject({ cap: null, fill: null, tick: null, ratio: null, level: "ok" });
    }
    expect(gauge(open, "tokens").used).toBe(9_000_000_000);
  });

  test("a run that is not working is not warned about, but a limit it reached is shown as reached", () => {
    const done = (minutes: number, patch: Record<string, unknown> = {}, extra: Partial<GaugeInput> = {}) =>
      runGauges({ live: false, now: at(1000), allowance: ALLOWANCE, finishedAt: new Date(at(minutes)).toISOString(), meter: meter({ stage: "checking", ...patch }), ...extra });
    expect(gauge(done(100, { spend: { used: 170, cap: 200, cut: 140 } }), "spend").level).toBe("ok");
    expect(gauge(done(100, { spend: { used: 200, cap: 200, cut: 140 } }), "spend").level).toBe("reached");
  });

  test("the limit that paused the run is the cause, and it reads as reached even below its whole cap", () => {
    // Paused at the token limit: testing stopped at its cut, 70% of the cap.
    const paused = runGauges({
      live: false, now: at(500), allowance: ALLOWANCE, paused: "token",
      meter: meter({ stage: "checking", tokens: { used: 35_000_000, input: 30_000_000, cached: 1, output: 5_000_000, cap: 50_000_000, cut: 35_000_000, default: false } }),
    });
    expect(gauge(paused, "tokens")).toMatchObject({ level: "reached", cause: true });
    expect(gauge(paused, "spend").cause).toBe(false);
    expect(pausedGauge(paused.gauges, "token")?.key).toBe("tokens");
    expect(pausedGauge(paused.gauges, undefined)).toBeUndefined();
    for (const [pause, key] of [["time", "time"], ["spend", "spend"], ["turn", "turns"]] as const) {
      expect(pausedGauge(paused.gauges, pause)?.key).toBe(key);
    }
  });

  test("a resumed run is counted from the start of its latest part, which has a fresh allowance", () => {
    // The run began at 10:00 and its second part started three hours later; at 3h30 the part has used thirty minutes.
    const resumed = runGauges({
      live: true, now: at(210), startedAt: START, allowance: { ...ALLOWANCE, partStartedAt: new Date(at(180)).toISOString() },
    });
    expect(gauge(resumed, "time").used).toBe(30 * 60);
    expect(gauge(resumed, "time").level).toBe("ok");
  });

  test("a part that has not started its engine yet has no time to show", () => {
    const preparing = runGauges({ live: true, now: at(3), allowance: { minutes: 120, usd: 200 } });
    expect(preparing.gauges.map(item => item.key)).toEqual(["spend"]);
    expect(gauge(preparing, "spend")).toMatchObject({ used: 0, cap: 200 });
  });

  test("a finished run reads its time from the engine's own count when it has one", () => {
    const done = runGauges({ live: false, now: at(900), allowance: ALLOWANCE, finishedAt: new Date(at(130)).toISOString(), meter: meter({ stage: "checking", elapsed_seconds: 7000 }) });
    expect(gauge(done, "time").used).toBe(7000);
    const without = runGauges({ live: false, now: at(900), allowance: ALLOWANCE, finishedAt: new Date(at(130)).toISOString() });
    expect(gauge(without, "time").used).toBe(130 * 60);
  });
});

describe("what cannot be measured says so", () => {
  const unpriced = (patch: Record<string, unknown> = {}) => live(5, { spend: { used: null, cap: 200, cut: 140 }, ...patch });

  test("a model with no price has no spend gauge value, which is unmeasured and never zero", () => {
    const result = unpriced();
    expect(result.priceUnknown).toBe(true);
    expect(gauge(result, "spend")).toMatchObject({ used: null, ratio: null, level: "unmeasured" });
    // The time bar still counts, whatever the price.
    expect(gauge(result, "time").level).toBe("ok");
  });

  test("the run's own flag is enough, before the meter has written anything", () => {
    const early = runGauges({ live: true, now: at(2), allowance: ALLOWANCE, costUnknown: true });
    expect(early.priceUnknown).toBe(true);
    expect(gauge(early, "spend").used).toBeNull();
    expect(gauge(early, "spend").level).toBe("unmeasured");
  });

  test("the engine's default caps are marked as defaults, and only a cap the owner chose counts as one", () => {
    const defaults = unpriced({
      tokens: { used: 5, input: 5, cached: 0, output: 0, cap: DEFAULT_TOKENS, cut: 1_400_000_000, default: true },
      turns: { used: 1, cap: DEFAULT_TURNS, cut: 14_000, default: true },
    });
    expect(gauge(defaults, "tokens").defaultCap).toBe(true);
    expect(gauge(defaults, "turns").defaultCap).toBe(true);
    expect(defaults.ownerCaps).toBe(false);
    expect(unpriced().ownerCaps).toBe(true);
    expect(live(5, { tokens: { used: 1, input: 1, cached: 0, output: 0, cap: null, cut: null, default: false }, turns: { used: 1, cap: null, cut: null, default: false } }).ownerCaps).toBe(false);
  });

  test("answers that gave no token counts are said to make the tokens a floor", () => {
    expect(live(5, { unreported: 3 }).unreported).toBe(true);
    expect(live(5).unreported).toBe(false);
  });

  test("a run made before the meter shows what its own record can say, and leaves out what nothing tells", () => {
    const old = runGauges({ live: false, now: at(900), startedAt: START, finishedAt: new Date(at(60)).toISOString(), fallbackBudget: { minutes: 120, usd: 200 }, costUsd: 12.5 });
    expect(old.gauges.map(item => item.key)).toEqual(["time", "spend"]);
    expect(gauge(old, "time")).toMatchObject({ used: 3600, cap: 7200 });
    expect(gauge(old, "spend")).toMatchObject({ used: 12.5, cap: 200 });
    // Once its report exists, the caps and what it used of them come from there.
    const limits = readRunLimits({ tokens: { cap: 2_000_000_000, used: 5_000, default: true }, turns: { cap: null, used: 40, default: false } });
    const reported = runGauges({ live: false, now: at(900), allowance: ALLOWANCE, finishedAt: new Date(at(60)).toISOString(), limits });
    expect(gauge(reported, "tokens")).toMatchObject({ used: 5_000, cap: 2_000_000_000, defaultCap: true });
    expect(gauge(reported, "turns")).toMatchObject({ used: 40, cap: null, fill: null });
    // A run with nothing known has no gauges at all.
    expect(runGauges({ live: false, now: at(900) }).gauges).toEqual([]);
  });
});

describe("raising a limit", () => {
  const budget = { minutes: 120, usd: 200, tokens: 50_000_000, turns: 400 };

  test("the ceiling is what the pentest form and Settings accept: one more is refused by both, and the ceiling itself by neither", () => {
    const form = (patch: Record<string, number>) => engagementInputSchema.safeParse({
      name: "x", targetUrl: "https://a.example.com", authorization: { confirmed: true, authorizedBy: "A" }, budget: { minutes: 60, usd: 5, ...patch },
    }).success;
    expect(form({ minutes: EXTENSION_CEILING.minutes })).toBe(true);
    expect(form({ minutes: EXTENSION_CEILING.minutes + 1 })).toBe(false);
    expect(form({ usd: EXTENSION_CEILING.usd })).toBe(true);
    expect(form({ usd: EXTENSION_CEILING.usd + 0.01 })).toBe(false);
    expect(form({ tokens: EXTENSION_CEILING.tokens })).toBe(true);
    expect(form({ tokens: EXTENSION_CEILING.tokens + 1 })).toBe(false);
    expect(form({ turns: EXTENSION_CEILING.turns })).toBe(true);
    expect(form({ turns: EXTENSION_CEILING.turns + 1 })).toBe(false);
    expect(EXTENSION_CEILING.tokens).toBe(MAX_TOKENS);
    expect(EXTENSION_CEILING.turns).toBe(MAX_TURNS);
    const settings = (pentestDefaults: Record<string, number>) => settingsPatchSchema.safeParse({ pentestDefaults }).success;
    expect(settings({ minutes: EXTENSION_CEILING.minutes })).toBe(true);
    expect(settings({ minutes: EXTENSION_CEILING.minutes + 1 })).toBe(false);
    expect(settings({ usd: EXTENSION_CEILING.usd })).toBe(true);
    expect(settings({ usd: EXTENSION_CEILING.usd + 1 })).toBe(false);
  });

  test("the limit that paused the run, and nothing else, goes up, in a copy of the budget", () => {
    const plan = extensionPlan(budget, "spend", { limit: "spend", to: 300 });
    expect(plan).toEqual({ ok: true, extension: { limit: "spend", from: 200, to: 300 } });
    expect(withLimit(budget, "spend", 300)).toEqual({ ...budget, usd: 300 });
    // The budget it was given is not touched.
    expect(budget).toEqual({ minutes: 120, usd: 200, tokens: 50_000_000, turns: 400 });
    expect(extensionPlan(budget, "time", { limit: "time", to: 180 })).toEqual({ ok: true, extension: { limit: "time", from: 120, to: 180 } });
    expect(withLimit(budget, "time", 180)).toEqual({ ...budget, minutes: 180 });
    expect(extensionPlan(budget, "token", { limit: "token", to: 75_000_000 })).toEqual({ ok: true, extension: { limit: "token", from: 50_000_000, to: 75_000_000 } });
    expect(withLimit(budget, "token", 75_000_000).tokens).toBe(75_000_000);
    expect(extensionPlan(budget, "turn", { limit: "turn", to: 600 })).toEqual({ ok: true, extension: { limit: "turn", from: 400, to: 600 } });
    expect(withLimit(budget, "turn", 600).turns).toBe(600);
    // A budget with no cap on tokens gets one only for the limit that is raised.
    expect(withLimit({ minutes: 60, usd: 5 }, "token", 3_000_000_000)).toEqual({ minutes: 60, usd: 5, tokens: 3_000_000_000 });
  });

  test("only a run that paused at a limit can be extended, and only at that limit", () => {
    for (const paused of [undefined] as const) {
      const refused = extensionPlan(budget, paused, { limit: "spend", to: 300 });
      expect(refused.ok).toBe(false);
      expect(!refused.ok && refused.message).toContain("Only a run that paused at a limit");
    }
    const other = extensionPlan(budget, "time", { limit: "spend", to: 300 });
    expect(!other.ok && other.message).toBe("This run paused at its time limit, so that is the limit to raise.");
    for (const [paused, limit] of [["spend", "token"], ["token", "turn"], ["turn", "time"], ["time", "turn"]] as const) {
      expect(extensionPlan(budget, paused, { limit, to: 10_000_000_000 }).ok).toBe(false);
    }
  });

  test("it must go above the current limit and not past the ceiling", () => {
    const message = (result: ReturnType<typeof extensionPlan>) => (result.ok ? "" : result.message);
    expect(message(extensionPlan(budget, "spend", { limit: "spend", to: 200 }))).toBe("An extension raises the limit: 200 is not above the current 200 dollars.");
    expect(message(extensionPlan(budget, "spend", { limit: "spend", to: 150 }))).toContain("not above the current 200");
    expect(message(extensionPlan(budget, "spend", { limit: "spend", to: 0 }))).toContain("not above");
    expect(message(extensionPlan(budget, "spend", { limit: "spend", to: -5 }))).toContain("not above");
    // A cent above the ceiling is above it, whatever else is true of the number.
    expect(message(extensionPlan(budget, "spend", { limit: "spend", to: 1000.01 }))).toContain("The most this pentest's limits and Settings allow");
    expect(message(extensionPlan(budget, "spend", { limit: "spend", to: 300.001 }))).toBe("The new spend limit is in dollars and cents.");
    expect(message(extensionPlan(budget, "spend", { limit: "spend", to: 1001 }))).toBe("The most this pentest's limits and Settings allow is 1,000 dollars.");
    expect(extensionPlan(budget, "spend", { limit: "spend", to: 1000 }).ok).toBe(true);
    expect(extensionPlan(budget, "time", { limit: "time", to: 481 }).ok).toBe(false);
    expect(extensionPlan(budget, "time", { limit: "time", to: 480 }).ok).toBe(true);
    expect(extensionPlan(budget, "token", { limit: "token", to: MAX_TOKENS + 1 }).ok).toBe(false);
    expect(extensionPlan(budget, "token", { limit: "token", to: MAX_TOKENS }).ok).toBe(true);
    expect(extensionPlan(budget, "turn", { limit: "turn", to: MAX_TURNS + 1 }).ok).toBe(false);
    // A limit already at the ceiling cannot be raised at all.
    expect(extensionPlan({ ...budget, minutes: 480 }, "time", { limit: "time", to: 480 }).ok).toBe(false);
  });

  test("a number that is not whole, or not a number, is refused rather than rounded", () => {
    for (const to of [180.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(extensionPlan(budget, "time", { limit: "time", to }).ok).toBe(false);
    expect(extensionPlan(budget, "token", { limit: "token", to: 75_000_000.5 }).ok).toBe(false);
    expect(extensionPlan(budget, "turn", { limit: "turn", to: 600.1 }).ok).toBe(false);
    // Dollars have cents.
    expect(extensionPlan(budget, "spend", { limit: "spend", to: 250.25 }).ok).toBe(true);
    expect(extensionPlan(budget, "spend", { limit: "spend", to: 250.255 }).ok).toBe(false);
  });

  test("a cap the engine chose for a model with no price is raised from there, and one with nothing recorded from its default", () => {
    const limits = readRunLimits({ tokens: { cap: 3_000_000_000, used: 3_000_000_000, default: false }, turns: { cap: 25_000, used: 1, default: false } });
    const open = { minutes: 120, usd: 200 };
    expect(currentLimit("token", open, limits)).toBe(3_000_000_000);
    expect(currentLimit("token", open)).toBe(DEFAULT_TOKENS);
    expect(currentLimit("turn", open)).toBe(DEFAULT_TURNS);
    expect(currentLimit("token", budget, limits)).toBe(50_000_000);
    expect(extensionPlan(open, "token", { limit: "token", to: DEFAULT_TOKENS }).ok).toBe(false);
    const raised = extensionPlan(open, "token", { limit: "token", to: 4_000_000_000 });
    expect(raised).toEqual({ ok: true, extension: { limit: "token", from: DEFAULT_TOKENS, to: 4_000_000_000 } });
    expect(MIN_TOKENS).toBeLessThan(DEFAULT_TOKENS);
    expect(MIN_TURNS).toBeLessThan(DEFAULT_TURNS);
  });

  test("the request is a limit and a number, and nothing more", () => {
    expect(budgetExtensionRequestSchema.safeParse({ limit: "spend", to: 300 }).success).toBe(true);
    expect(budgetExtensionRequestSchema.safeParse({ limit: "spend" }).success).toBe(false);
    expect(budgetExtensionRequestSchema.safeParse({ limit: "money", to: 300 }).success).toBe(false);
    expect(budgetExtensionRequestSchema.safeParse({ limit: "spend", to: "300" }).success).toBe(false);
    expect(budgetExtensionRequestSchema.safeParse({ limit: "spend", to: 300, authorizedBy: "me" }).success).toBe(false);
    expect(budgetExtensionRequestSchema.safeParse({ limit: "spend", to: Number.POSITIVE_INFINITY }).success).toBe(false);
  });

  test("what the dialog offers first is half as much again, easy to read, above the limit and never past the ceiling", () => {
    expect(suggestedExtension("time", 120)).toBe(180);
    expect(suggestedExtension("spend", 200)).toBe(300);
    expect(suggestedExtension("spend", 0.1)).toBe(1.1);
    expect(suggestedExtension("token", 50_000_000)).toBe(75_000_000);
    expect(suggestedExtension("token", DEFAULT_TOKENS)).toBe(3_000_000_000);
    expect(suggestedExtension("turn", 400)).toBe(600);
    expect(suggestedExtension("time", 400)).toBe(480);
    expect(suggestedExtension("spend", 900)).toBe(1000);
    expect(suggestedExtension("time", 480)).toBeUndefined();
    expect(suggestedExtension("spend", 1000)).toBeUndefined();
    expect(suggestedExtension("token", MAX_TOKENS)).toBeUndefined();
    for (const [limit, from] of [["time", 10], ["time", 479], ["spend", 0.1], ["spend", 999.5], ["turn", 10], ["turn", 999_999], ["token", MIN_TOKENS], ["token", MAX_TOKENS - 1]] as const) {
      const offered = suggestedExtension(limit, from)!;
      expect(offered).toBeGreaterThan(from);
      expect(extensionPlan({ minutes: from, usd: from, tokens: from, turns: from }, limit, { limit, to: offered }).ok).toBe(true);
    }
  });

  test("it is written on the run's record in words, and read back only when it makes sense", () => {
    expect(extensionSentence({ limit: "spend", from: 200, to: 300 })).toBe("Raised the spend limit from $200.00 to $300.00 for this continuation.");
    expect(extensionSentence({ limit: "time", from: 120, to: 180 })).toBe("Raised the time limit from 120 minutes to 180 minutes for this continuation.");
    expect(extensionSentence({ limit: "token", from: 50_000_000, to: 75_000_000 })).toBe("Raised the token limit from 50,000,000 tokens to 75,000,000 tokens for this continuation.");
    expect(extensionSentence({ limit: "turn", from: 400, to: 600 })).toBe("Raised the model turn limit from 400 model turns to 600 model turns for this continuation.");
    expect(readExtension({ limit: "spend", from: 200, to: 300 })).toEqual({ limit: "spend", from: 200, to: 300 });
    expect(readExtension({ limit: "spend", from: 300, to: 200 })).toBeUndefined();
    expect(readExtension({ limit: "money", from: 1, to: 2 })).toBeUndefined();
    expect(readExtension({ limit: "spend", from: "1", to: 2 })).toBeUndefined();
    expect(readExtension(null)).toBeUndefined();
  });
});
