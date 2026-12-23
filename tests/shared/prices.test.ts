import { describe, expect, test } from "bun:test";
import {
  MAX_MODEL_PRICES, MAX_PRICE_PER_MILLION, enginePrices, findEnteredPrice, modelPriceSchema, modelPricesSchema, priceKey, priceNumbers,
  priceWarnings, pruneOrphanPrices, resolvePrice, sameUsedPrice, stampPrices, type ModelPrice, type PriceNumbers, type UsedPrice,
} from "../../src/shared/prices";
import { settingsPatchSchema, startScanSchema } from "../../src/shared/contracts";

const ENDPOINT = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const gateway = `custom:${ENDPOINT}`;
const entry = (over: Partial<ModelPrice> = {}): ModelPrice => ({ provider: "openai", model: "gpt-x", input: 2, output: 8, ...over });
const known: PriceNumbers = { input: 4, cachedInput: 0.4, output: 20, cacheWrite: 4 };

describe("a price a person enters", () => {
  test("takes the four figures, the cached-input and cache-write ones being optional", () => {
    expect(modelPriceSchema.parse({ provider: "openai", model: "m", input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1.25 })).toEqual({ provider: "openai", model: "m", input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1.25 });
    expect(modelPriceSchema.parse({ provider: "morph", model: "m", input: 1, output: 4 })).toEqual({ provider: "morph", model: "m", input: 1, output: 4 });
  });

  test("applies to OpenAI, Anthropic, Morph and custom endpoints, and to no other provider", () => {
    for (const provider of ["openai", "anthropic", "morph", gateway]) expect(modelPriceSchema.safeParse(entry({ provider })).success).toBe(true);
    // The signed-in command-line tools run on a plan: there is no price per token to enter. A custom ref must carry an endpoint id.
    for (const provider of ["codex", "claude-code", "custom", "custom:not-an-id", "custom:", ""]) {
      expect(modelPriceSchema.safeParse(entry({ provider })).success, provider).toBe(false);
    }
  });

  test("can stand for every model of one endpoint (model: null)", () => {
    expect(modelPriceSchema.safeParse(entry({ provider: gateway, model: null })).success).toBe(true);
    expect(modelPriceSchema.safeParse(entry({ model: "" })).success).toBe(false);
    expect(modelPriceSchema.safeParse(entry({ model: "   " })).success).toBe(false);
  });

  test("refuses a figure that is negative, not a number, or above what any model costs", () => {
    for (const bad of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, MAX_PRICE_PER_MILLION + 0.01, 5000]) {
      for (const field of ["input", "output", "cachedInput", "cacheWrite"] as const) {
        expect(modelPriceSchema.safeParse(entry({ [field]: bad })).success).toBe(false);
      }
    }
    expect(modelPriceSchema.safeParse({ provider: "openai", model: "m", input: "2", output: 8 }).success).toBe(false);
    expect(modelPriceSchema.safeParse({ provider: "openai", model: "m", output: 8 }).success).toBe(false);
    expect(modelPriceSchema.safeParse({ provider: "openai", model: "m", input: 2 }).success).toBe(false);
    // The edges are allowed: a free model, and the largest price.
    expect(modelPriceSchema.safeParse(entry({ input: 0, output: 0 })).success).toBe(true);
    expect(modelPriceSchema.safeParse(entry({ input: MAX_PRICE_PER_MILLION, output: MAX_PRICE_PER_MILLION })).success).toBe(true);
  });

  test("refuses a field it does not know", () => {
    expect(modelPriceSchema.safeParse({ ...entry(), apiKey: "sk-nope" }).success).toBe(false);
  });

  test("a list holds one price per model and at most the limit", () => {
    expect(modelPricesSchema.safeParse([entry(), entry({ model: "other" }), entry({ provider: "morph" })]).success).toBe(true);
    expect(modelPricesSchema.safeParse([entry(), entry({ input: 9 })]).success).toBe(false);
    expect(modelPricesSchema.safeParse([entry({ provider: gateway, model: null }), entry({ provider: gateway, model: null, output: 1 })]).success).toBe(false);
    const many = Array.from({ length: MAX_MODEL_PRICES + 1 }, (_, index) => entry({ model: `model-${index}` }));
    expect(modelPricesSchema.safeParse(many).success).toBe(false);
    expect(modelPricesSchema.safeParse(many.slice(0, MAX_MODEL_PRICES)).success).toBe(true);
  });

  test("a full list with the longest names still leaves most of the settings file's 64 KiB for the rest of the settings", () => {
    const longest = Array.from({ length: MAX_MODEL_PRICES }, (_, index) => ({
      provider: `custom:${"a".repeat(8)}-${"b".repeat(4)}-${"c".repeat(4)}-${"d".repeat(4)}-${"e".repeat(12)}`,
      model: `${index}`.padEnd(200, "m"), input: 1000, cachedInput: 1000, output: 1000, cacheWrite: 1000, enteredAt: "2026-12-23T14:40:24.123456Z",
    }));
    expect(modelPricesSchema.safeParse(longest).success).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(longest)).length).toBeLessThan(32 * 1024);
  });

  test("is saved only through the settings, and a scan can not carry it", () => {
    expect(settingsPatchSchema.safeParse({ modelPrices: [entry()] }).success).toBe(true);
    expect(settingsPatchSchema.safeParse({ modelPrices: [entry({ input: -1 })] }).success).toBe(false);
    expect(startScanSchema.safeParse({ path: "/src", modelPrices: [entry()] }).success).toBe(false);
  });
});

describe("the four prices of an entry", () => {
  test("a cached-input or cache-write price left out is billed like plain input", () => {
    expect(priceNumbers({ input: 2, output: 8 })).toEqual({ input: 2, cachedInput: 2, output: 8, cacheWrite: 2 });
    expect(priceNumbers({ input: 2, cachedInput: 0.2, output: 8 })).toEqual({ input: 2, cachedInput: 0.2, output: 8, cacheWrite: 2 });
    expect(priceNumbers({ input: 2, cachedInput: 0.2, output: 8, cacheWrite: 2.5 })).toEqual({ input: 2, cachedInput: 0.2, output: 8, cacheWrite: 2.5 });
    // A written zero is a price (free cache reads), not a blank.
    expect(priceNumbers({ input: 2, cachedInput: 0, output: 8 }).cachedInput).toBe(0);
  });

  test("go to the engine in its own names, all four", () => {
    expect(enginePrices({ input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1.25 })).toEqual({ input: 1, cached_input: 0.1, output: 4, cache_write: 1.25 });
  });
});

describe("which entered price a model gets", () => {
  const list = [entry({ provider: gateway, model: null, input: 1 }), entry({ provider: gateway, model: "big", input: 3 }), entry({ model: "gpt-x", input: 5 })];

  test("its own price, else the price entered for every model of its endpoint", () => {
    expect(findEnteredPrice(list, gateway, "big")?.input).toBe(3);
    expect(findEnteredPrice(list, gateway, "small")?.input).toBe(1);
    expect(findEnteredPrice(list, "openai", "gpt-x")?.input).toBe(5);
  });

  test("nothing when none was entered, for another model of a provider with no endpoint-wide price, or with no list", () => {
    expect(findEnteredPrice(list, "openai", "gpt-y")).toBeUndefined();
    expect(findEnteredPrice(list, "morph", "gpt-x")).toBeUndefined();
    expect(findEnteredPrice(undefined, "openai", "gpt-x")).toBeUndefined();
    expect(findEnteredPrice([], "openai", "gpt-x")).toBeUndefined();
  });

  test("an endpoint's price does not leak to another endpoint", () => {
    expect(findEnteredPrice(list, `custom:${OTHER}`, "big")).toBeUndefined();
  });
});

describe("dating the prices a person saved", () => {
  const before = [entry({ enteredAt: "2026-01-01T00:00:00.000Z" }), entry({ model: "other", enteredAt: "2026-02-02T00:00:00.000Z", cachedInput: 0.5 })];
  const now = "2026-12-20T10:00:00.000Z";

  test("an entry whose figures did not change keeps its date; a changed or new one gets now", () => {
    const next = stampPrices(before, [entry(), entry({ model: "other", cachedInput: 0.5 }), entry({ model: "third" })], now);
    expect(next.map(item => item.enteredAt)).toEqual(["2026-01-01T00:00:00.000Z", "2026-02-02T00:00:00.000Z", now]);
    const changed = stampPrices(before, [entry({ output: 9 })], now);
    expect(changed[0]?.enteredAt).toBe(now);
  });

  test("a changed cached-input or cache-write figure counts as a change", () => {
    expect(stampPrices(before, [entry({ cachedInput: 0.1 })], now)[0]?.enteredAt).toBe(now);
    expect(stampPrices(before, [entry({ cacheWrite: 2.5 })], now)[0]?.enteredAt).toBe(now);
  });

  test("a date sent by the caller is never believed", () => {
    expect(stampPrices(undefined, [entry({ enteredAt: "1999-01-01T00:00:00.000Z" })], now)[0]?.enteredAt).toBe(now);
    expect(stampPrices(before, [entry({ output: 9, enteredAt: "1999-01-01T00:00:00.000Z" })], now)[0]?.enteredAt).toBe(now);
    // Even an unchanged entry gets the date it had, not the one sent.
    expect(stampPrices(before, [entry({ enteredAt: "1999-01-01T00:00:00.000Z" })], now)[0]?.enteredAt).toBe("2026-01-01T00:00:00.000Z");
  });

  test("an entry that had no date yet gets one, and an empty list stays empty", () => {
    expect(stampPrices([entry()], [entry()], now)[0]?.enteredAt).toBe(now);
    expect(stampPrices(before, [], now)).toEqual([]);
  });

  test("an entry is told apart by its provider and its model, an endpoint-wide price being a model of its own", () => {
    expect(priceKey(entry({ model: null }))).not.toBe(priceKey(entry({ model: "gpt-x" })));
    expect(priceKey(entry())).not.toBe(priceKey(entry({ provider: "morph" })));
    expect(priceKey(entry())).toBe(priceKey(entry({ input: 99 })));
  });
});

describe("a removed endpoint", () => {
  test("takes its prices with it and leaves the others", () => {
    const list = [entry(), entry({ provider: gateway, model: null }), entry({ provider: gateway, model: "big" }), entry({ provider: `custom:${OTHER}`, model: "m" })];
    expect(pruneOrphanPrices(list, [{ id: OTHER }])).toEqual([list[0]!, list[3]!]);
    expect(pruneOrphanPrices(list, [{ id: ENDPOINT }, { id: OTHER }])).toEqual(list);
    expect(pruneOrphanPrices(list, [])).toEqual([list[0]!]);
  });
});

describe("cautions about an entered price", () => {
  test("every price at zero means the model counts as free", () => {
    expect(priceWarnings({ input: 0, cachedInput: 0, output: 0, cacheWrite: 0 })).toEqual(["free"]);
    expect(priceWarnings({ input: 0, cachedInput: 0, output: 0.1, cacheWrite: 0 })).toEqual([]);
  });

  test("cached input above plain input is flagged", () => {
    expect(priceWarnings({ input: 1, cachedInput: 2, output: 4, cacheWrite: 1 })).toEqual(["cached-above-input"]);
    expect(priceWarnings({ input: 1, cachedInput: 1, output: 4, cacheWrite: 1 })).toEqual([]);
  });

  test("a price clearly below the known one it replaces is flagged, one at or near it is not", () => {
    expect(priceWarnings({ input: 1, cachedInput: 0.1, output: 20, cacheWrite: 1 }, known)).toEqual(["below-known"]);
    expect(priceWarnings({ input: 4, cachedInput: 0.4, output: 5, cacheWrite: 4 }, known)).toEqual(["below-known"]);
    expect(priceWarnings({ input: 3.7, cachedInput: 0.4, output: 19, cacheWrite: 4 }, known)).toEqual([]);
    expect(priceWarnings({ input: 9, cachedInput: 0.4, output: 50, cacheWrite: 4 }, known)).toEqual([]);
    expect(priceWarnings({ input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1 })).toEqual([]);
  });
});

describe("the price a model is billed at", () => {
  const builtin = { prices: known, asOf: "2026-12-05" };
  const published = { input: 1, cachedInput: 0.1, output: 3, cacheWrite: 1 };

  test("what the person entered wins, with the date and what it replaces", () => {
    const view = resolvePrice({ entered: entry({ input: 4.5, output: 22, enteredAt: "2026-12-10T08:00:00.000Z" }), builtin });
    expect(view).toMatchObject({ source: "entered", asOf: "2026-12-10T08:00:00.000Z", prices: { input: 4.5, output: 22, cachedInput: 4.5, cacheWrite: 4.5 }, replaces: { source: "builtin", prices: known }, warnings: [] });
    expect(view.anyModel).toBeUndefined();
  });

  test("an entered price replaces a published one before a built-in one", () => {
    expect(resolvePrice({ entered: entry(), published, builtin }).replaces).toEqual({ source: "published", prices: published });
  });

  test("an entered price with nothing known to replace says nothing is replaced", () => {
    const view = resolvePrice({ entered: entry() });
    expect(view.source).toBe("entered");
    expect(view.replaces).toBeUndefined();
  });

  test("a price entered for every model of an endpoint is marked as such", () => {
    expect(resolvePrice({ entered: entry({ provider: gateway, model: null }) }).anyModel).toBe(true);
  });

  test("else the provider's published price (no date: it is read live), else the built-in one with its date", () => {
    expect(resolvePrice({ published, builtin })).toEqual({ source: "published", prices: published, warnings: [] });
    expect(resolvePrice({ builtin })).toEqual({ source: "builtin", prices: known, asOf: "2026-12-05", warnings: [] });
    expect(resolvePrice({ builtin: { prices: known } })).toEqual({ source: "builtin", prices: known, warnings: [] });
  });

  test("with none of them the price is unknown, and no cost can be estimated", () => {
    expect(resolvePrice({})).toEqual({ source: "unknown", warnings: [] });
    expect(resolvePrice({ entered: undefined, published: undefined, builtin: undefined }).prices).toBeUndefined();
  });

  test("an entered price carries its own cautions", () => {
    expect(resolvePrice({ entered: entry({ input: 0, output: 0, cachedInput: 0, cacheWrite: 0 }) }).warnings).toEqual(["free"]);
    expect(resolvePrice({ entered: entry({ input: 1, output: 2 }), builtin }).warnings).toEqual(["below-known"]);
  });
});

describe("whether two parts of a run were estimated at the same price", () => {
  const used = (over: Partial<UsedPrice> = {}): UsedPrice => ({ source: "entered", asOf: "2026-12-10T08:00:00.000Z", prices: known, ...over });

  test("the same four figures are the same price, whatever their source or date", () => {
    expect(sameUsedPrice(used(), used())).toBe(true);
    expect(sameUsedPrice(used(), used({ source: "builtin", asOf: "2026-12-05" }))).toBe(true);
    expect(sameUsedPrice(used(), { source: "published", prices: { ...known } })).toBe(true);
  });

  test("a different figure, including the cache-write one, is another price", () => {
    for (const key of ["input", "cachedInput", "output", "cacheWrite"] as const) {
      expect(sameUsedPrice(used(), used({ prices: { ...known, [key]: known[key] + 1 } })), key).toBe(false);
    }
  });
});
