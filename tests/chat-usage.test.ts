import { describe, expect, test } from "bun:test";
import { UsageMeter, meterPrice } from "../src/core/chat-usage";
import { chatUsageSchema, chatUsageTotals, type ChatUsage } from "../src/shared/chat-usage";
import type { PriceView } from "../src/shared/prices";

const PRICE = { prices: { input: 3, cachedInput: 0.3, output: 15 }, source: "entered" as const };
const answer = (usage?: ChatUsage) => ({ usage });

describe("counting what one answer used", () => {
  test("an answer that made no request has no usage at all", () => {
    expect(new UsageMeter(PRICE).snapshot()).toBeUndefined();
  });

  test("adds the tokens each request reported, and the cached part is a share of the input", () => {
    const meter = new UsageMeter();
    meter.add(1000, 200, 400);
    meter.add(3000, 50, 0);
    expect(meter.snapshot()).toEqual({ requests: 2, reported: 2, inputTokens: 4000, cachedTokens: 400, outputTokens: 250 });
  });

  test("estimates the cost the way a scan does, from the price per million tokens", () => {
    const meter = new UsageMeter(PRICE);
    meter.add(1000, 200, 400);
    // 600 plain input tokens at $3, 400 cached at $0.30, 200 output at $15, per million.
    expect(meter.snapshot()).toMatchObject({ costUsd: (600 * 3 + 400 * 0.3 + 200 * 15) / 1e6, priceSource: "entered" });
    meter.add(2000, 100, 0);
    expect(meter.snapshot()!.costUsd).toBeCloseTo((600 * 3 + 400 * 0.3 + 200 * 15 + 2000 * 3 + 100 * 15) / 1e6, 9);
  });

  test("with no price the tokens are counted and the cost is left out: unknown, never zero", () => {
    const meter = new UsageMeter();
    meter.add(1000, 200);
    const usage = meter.snapshot()!;
    expect(usage.inputTokens).toBe(1000);
    expect("costUsd" in usage).toBe(false);
    expect("priceSource" in usage).toBe(false);
  });

  test("a request that reports nothing is counted as made, but its tokens are unknown, not zero", () => {
    const meter = new UsageMeter(PRICE);
    meter.add(0, 0, 0);
    expect(meter.snapshot()).toEqual({ requests: 1, reported: 0 });
    meter.add(500, 100, 0);
    meter.add(0, 0);
    // The answer made three requests and knows what one of them used: the figures are for that one only.
    expect(meter.snapshot()).toMatchObject({ requests: 3, reported: 1, inputTokens: 500, outputTokens: 100 });
  });

  test("a request that reports only its output, or only its input, is a report", () => {
    const meter = new UsageMeter();
    meter.add(0, 40);
    meter.add(60, 0);
    expect(meter.snapshot()).toMatchObject({ requests: 2, reported: 2, inputTokens: 60, outputTokens: 40 });
  });

  test("a count that makes no sense is taken for nothing, and what is saved always fits the file", () => {
    const meter = new UsageMeter(PRICE);
    meter.add(Number.NaN, -5, 10);
    meter.add(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1);
    expect(meter.snapshot()).toEqual({ requests: 2, reported: 0 });
    // More cached than sent cannot be: the cache cannot serve more than it was asked for.
    meter.add(100, 10, 5000);
    expect(meter.snapshot()).toMatchObject({ inputTokens: 100, cachedTokens: 100 });
    // Absurd values are held at what the schema takes, so saving an answer cannot fail on its usage.
    const huge = new UsageMeter({ prices: { input: 1000, cachedInput: 1000, output: 1000 }, source: "entered" });
    for (let index = 0; index < 5; index++) huge.add(9e9, 9e9, 0);
    expect(chatUsageSchema.safeParse(huge.snapshot()).success).toBe(true);
    expect(huge.snapshot()!.costUsd).toBe(1e6);
  });

  test("the price comes from a known source only", () => {
    const entered: PriceView = { source: "entered", prices: { input: 1, cachedInput: 0.1, output: 5, cacheWrite: 1 }, warnings: [] };
    expect(meterPrice(entered)).toEqual({ prices: entered.prices!, source: "entered" });
    expect(meterPrice({ ...entered, source: "builtin" })?.source).toBe("builtin");
    expect(meterPrice({ source: "unknown", warnings: [] })).toBeUndefined();
    expect(meterPrice(undefined)).toBeUndefined();
  });
});

describe("what a whole conversation has used", () => {
  test("a conversation with no usage adds up to nothing", () => {
    const totals = chatUsageTotals([{}, answer(), answer(undefined)]);
    expect(totals).toMatchObject({ answers: 0, requests: 0, reported: 0, cost: "none", costUsd: 0 });
  });

  test("adds up the answers: tokens, requests and the costs that are known", () => {
    const totals = chatUsageTotals([
      {}, answer({ requests: 2, reported: 2, inputTokens: 3000, cachedTokens: 1000, outputTokens: 400, costUsd: 0.02, priceSource: "entered" }),
      {}, answer({ requests: 1, reported: 1, inputTokens: 500, cachedTokens: 0, outputTokens: 100, costUsd: 0.005, priceSource: "entered" }),
    ]);
    expect(totals).toMatchObject({ answers: 2, requests: 3, reported: 3, unknown: 0, inputTokens: 3500, cachedTokens: 1000, outputTokens: 500, unpriced: 0, cost: "known" });
    expect(totals.costUsd).toBeCloseTo(0.025, 9);
  });

  test("an answer with no price makes the cost partial, and a chat with none is unknown, never free", () => {
    const priced: ChatUsage = { requests: 1, reported: 1, inputTokens: 500, cachedTokens: 0, outputTokens: 100, costUsd: 0.005, priceSource: "entered" };
    const unpriced: ChatUsage = { requests: 1, reported: 1, inputTokens: 700, cachedTokens: 0, outputTokens: 300 };
    expect(chatUsageTotals([answer(priced), answer(unpriced)])).toMatchObject({ unpriced: 1, cost: "partial", costUsd: 0.005, inputTokens: 1200 });
    const none = chatUsageTotals([answer(unpriced), answer(unpriced)]);
    expect(none).toMatchObject({ unpriced: 2, cost: "unknown", costUsd: 0 });
  });

  test("an answer whose provider reported nothing is unknown: it adds no tokens and no cost, and is counted", () => {
    const silent: ChatUsage = { requests: 2, reported: 0 };
    const known: ChatUsage = { requests: 1, reported: 1, inputTokens: 500, cachedTokens: 0, outputTokens: 100, costUsd: 0.005 };
    expect(chatUsageTotals([answer(silent)])).toMatchObject({ answers: 1, requests: 2, reported: 0, unknown: 1, inputTokens: 0, cost: "none" });
    expect(chatUsageTotals([answer(silent), answer(known)])).toMatchObject({ answers: 2, requests: 3, reported: 1, unknown: 1, inputTokens: 500, cost: "known" });
  });
});
