import { describe, expect, test } from "bun:test";
import {
  EMPTY_PRICE_DRAFT, PRICE_FIELDS, draftFromEntry, estimatedCost, figure, formatPriceDate, isBlankDraft, ownEntry, parsePriceDraft, perThousandNote, priceLabel,
  priceSettingsHref, priceSummary, readPriceFocus, sameDraft, usedPriceNote, warningText, withEnteredPrice, NO_PRICE_PROTECTION, PRICE_CHANGED_NOTE, UNKNOWN_PRICE_NOTE, type PriceDraft,
} from "../web/src/model-prices";
import { resolvePrice, type ModelPrice, type PriceView } from "../src/shared/prices";

const ENDPOINT = "11111111-2222-4333-8444-555555555555";
const draft = (over: Partial<PriceDraft> = {}): PriceDraft => ({ ...EMPTY_PRICE_DRAFT, input: "3", output: "15", ...over });
const entry = (over: Partial<ModelPrice> = {}): ModelPrice => ({ provider: "openai", model: "gpt-x", input: 2, output: 8, ...over });
const prices = { input: 4, cachedInput: 0.4, output: 20, cacheWrite: 4 };

describe("reading what is typed in the four boxes", () => {
  test("takes input and output, and the two optional boxes when they hold a number", () => {
    expect(parsePriceDraft(draft())).toEqual({ ok: true, price: { input: 3, output: 15 } });
    expect(parsePriceDraft(draft({ cachedInput: "0.3", cacheWrite: "3.75" }))).toEqual({ ok: true, price: { input: 3, output: 15, cachedInput: 0.3, cacheWrite: 3.75 } });
    // A blank optional box is left out, not read as zero: it is billed like plain input.
    const blank = parsePriceDraft(draft({ cachedInput: "  ", cacheWrite: "" }));
    expect(blank).toEqual({ ok: true, price: { input: 3, output: 15 } });
    expect(Object.keys((blank as { price: object }).price)).toEqual(["input", "output"]);
  });

  test("a typed zero is a price, so a free model can be said to be free", () => {
    expect(parsePriceDraft({ input: "0", cachedInput: "0", output: "0", cacheWrite: "0" })).toEqual({ ok: true, price: { input: 0, output: 0, cachedInput: 0, cacheWrite: 0 } });
  });

  test("accepts a comma as the decimal mark, spaces around, and a bare .5", () => {
    expect(parsePriceDraft(draft({ input: " 0,25 ", output: ".5" }))).toEqual({ ok: true, price: { input: 0.25, output: 0.5 } });
    expect(parsePriceDraft(draft({ input: "12." }))).toEqual({ ok: true, price: { input: 12, output: 15 } });
  });

  test("asks for what is missing, naming the box", () => {
    expect(parsePriceDraft(draft({ input: "" }))).toEqual({ ok: false, error: "Enter the input price." });
    expect(parsePriceDraft(draft({ output: "   " }))).toEqual({ ok: false, error: "Enter the output price." });
    expect(parsePriceDraft(EMPTY_PRICE_DRAFT)).toEqual({ ok: false, error: "Enter the input price." });
  });

  test("refuses what is not a plain number, naming the box", () => {
    for (const bad of ["abc", "-1", "+2", "1e3", "1,000.50", "1.2.3", "$3", "3 USD", "0x10", "NaN", "Infinity", "--"]) {
      const result = parsePriceDraft(draft({ cachedInput: bad }));
      expect(result.ok, bad).toBe(false);
      expect((result as { error: string }).error, bad).toContain("cached input price must be a number");
    }
    expect((parsePriceDraft(draft({ output: "x" })) as { error: string }).error).toContain("output price must be a number");
  });

  test("refuses a figure above what any model costs", () => {
    expect(parsePriceDraft(draft({ input: "1000" })).ok).toBe(true);
    const result = parsePriceDraft(draft({ input: "1000.01" }));
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain("above $1,000 per million tokens");
    expect(parsePriceDraft(draft({ cacheWrite: "5000" })).ok).toBe(false);
  });

  test("boxes come back from a saved price as it was entered, a left-out price staying blank", () => {
    expect(draftFromEntry(entry({ input: 3, output: 15, cachedInput: 0.3 }))).toEqual({ input: "3", cachedInput: "0.3", output: "15", cacheWrite: "" });
    expect(draftFromEntry(undefined)).toEqual(EMPTY_PRICE_DRAFT);
    expect(draftFromEntry(entry({ input: 0.033, output: 3.3, cachedInput: 0, cacheWrite: 4 }))).toEqual({ input: "0.033", cachedInput: "0", output: "3.3", cacheWrite: "4" });
    // What comes back reads as the same price.
    const saved = entry({ input: 1.1, output: 4.4, cachedInput: 0.11 });
    expect(parsePriceDraft(draftFromEntry(saved))).toEqual({ ok: true, price: { input: 1.1, output: 4.4, cachedInput: 0.11 } });
  });

  test("tells a blank form from a filled one, and an edited one from the saved one", () => {
    expect(isBlankDraft(EMPTY_PRICE_DRAFT)).toBe(true);
    expect(isBlankDraft({ ...EMPTY_PRICE_DRAFT, input: " " })).toBe(true);
    expect(isBlankDraft(draft())).toBe(false);
    expect(sameDraft(draft(), draft({ input: "3.0", output: " 15 " }))).toBe(true);
    expect(sameDraft(draft(), draft({ input: "4" }))).toBe(false);
    expect(sameDraft(draft(), draft({ cachedInput: "3" }))).toBe(false);
    // Two drafts that are not prices yet are the same only when typed the same.
    expect(sameDraft(draft({ input: "x" }), draft({ input: "x" }))).toBe(true);
    expect(sameDraft(draft({ input: "x" }), draft({ input: "y" }))).toBe(false);
  });

  test("figures lose trailing zeros but keep what matters", () => {
    expect(figure(4)).toBe("4");
    expect(figure(0.4)).toBe("0.4");
    expect(figure(0.033)).toBe("0.033");
    expect(figure(20.5)).toBe("20.5");
    expect(figure(0)).toBe("0");
    expect(figure(1000)).toBe("1000");
  });

  test("every box is named, and only input and output are required", () => {
    expect(PRICE_FIELDS.map(field => field.label)).toEqual(["Input", "Cached input", "Output", "Cache write"]);
    expect(PRICE_FIELDS.filter(field => field.required).map(field => field.key)).toEqual(["input", "output"]);
  });

  test("a tiny figure is questioned as a price per thousand tokens, a normal one is not", () => {
    expect(perThousandNote({ input: 0.003, output: 15 })).toContain("multiplied by 1,000");
    expect(perThousandNote({ input: 3, output: 15, cacheWrite: 0.005 })).toBeDefined();
    expect(perThousandNote({ input: 0.01, output: 0.02 })).toBeUndefined();
    expect(perThousandNote({ input: 3, output: 15 })).toBeUndefined();
    // Zero is a free model, not a slip.
    expect(perThousandNote({ input: 0, output: 0, cachedInput: 0, cacheWrite: 0 })).toBeUndefined();
  });
});

describe("setting, replacing and removing a price in the list", () => {
  test("adds a model's price and leaves the others alone", () => {
    const list = [entry({ model: "a" })];
    const next = withEnteredPrice(list, "openai", "b", { input: 1, output: 2 });
    expect(next).toEqual([entry({ model: "a" }), { provider: "openai", model: "b", input: 1, output: 2 }]);
    expect(list).toHaveLength(1);
  });

  test("replaces a model's own price instead of adding a second", () => {
    const next = withEnteredPrice([entry({ model: "a" }), entry({ model: "b" })], "openai", "a", { input: 9, output: 9, cachedInput: 1 });
    expect(next.filter(item => item.model === "a")).toEqual([{ provider: "openai", model: "a", input: 9, output: 9, cachedInput: 1 }]);
    expect(next).toHaveLength(2);
  });

  test("a cached-input price dropped from the form is dropped from the entry too", () => {
    const next = withEnteredPrice([entry({ cachedInput: 0.5, cacheWrite: 3 })], "openai", "gpt-x", { input: 2, output: 8 });
    expect(next[0]).toEqual({ provider: "openai", model: "gpt-x", input: 2, output: 8 });
  });

  test("removes it with null, and removing what is not there changes nothing", () => {
    expect(withEnteredPrice([entry()], "openai", "gpt-x", null)).toEqual([]);
    expect(withEnteredPrice([entry()], "openai", "other", null)).toEqual([entry()]);
    expect(withEnteredPrice(undefined, "openai", "gpt-x", null)).toEqual([]);
  });

  test("the price of every model of an endpoint is its own entry, apart from any model's", () => {
    const ref = `custom:${ENDPOINT}`;
    const list = withEnteredPrice(withEnteredPrice(undefined, ref, "big", { input: 5, output: 9 }), ref, null, { input: 1, output: 2 });
    expect(list).toHaveLength(2);
    expect(ownEntry(list, ref, null)).toMatchObject({ model: null, input: 1 });
    expect(ownEntry(list, ref, "big")).toMatchObject({ model: "big", input: 5 });
    expect(ownEntry(list, ref, "small")).toBeUndefined();
    expect(withEnteredPrice(list, ref, null, null).map(item => item.model)).toEqual(["big"]);
  });
});

describe("what the pill says", () => {
  const entered = resolvePrice({ entered: entry({ enteredAt: "2026-12-10T08:00:00.000Z" }) });
  const unknown: PriceView = { source: "unknown", warnings: [] };

  test("entered: green, with the day it was entered", () => {
    expect(priceLabel(entered, "en-US", "UTC")).toMatchObject({ text: "Entered · Dec 10, 2026", tone: "good" });
    expect(priceLabel(resolvePrice({ entered: entry({ provider: `custom:${ENDPOINT}`, model: null, enteredAt: "2026-12-10T08:00:00.000Z" }) }), "en-US", "UTC").text).toBe("Entered for every model · Dec 10, 2026");
  });

  test("published by the provider: green, with no date, since it is read live", () => {
    expect(priceLabel(resolvePrice({ published: prices }), "en-US", "UTC")).toMatchObject({ text: "Published by the provider", tone: "good" });
  });

  test("built in: neutral, with the day the list was written, and asking for a check against the invoices", () => {
    const label = priceLabel(resolvePrice({ builtin: { prices, asOf: "2026-12-05" } }), "en-US");
    expect(label).toMatchObject({ text: "Built in · Dec 5, 2026", tone: "muted" });
    expect(label.detail).toContain("Check it against your invoices");
    expect(priceLabel(resolvePrice({ builtin: { prices } }), "en-US").text).toBe("Built in");
  });

  test("unknown: amber, and the detail says what protects the run", () => {
    const label = priceLabel(unknown);
    expect(label).toEqual({ text: "No price", tone: "warn", detail: UNKNOWN_PRICE_NOTE });
    // The spend limit cannot stop a run with no price; the clock and the counts of tokens and model turns (L1) do.
    expect(UNKNOWN_PRICE_NOTE).toContain("cannot estimate what a run costs");
    expect(UNKNOWN_PRICE_NOTE).toContain("spend limit cannot stop a run");
    expect(UNKNOWN_PRICE_NOTE).toContain("time limit");
    expect(UNKNOWN_PRICE_NOTE).toContain("limits on tokens and model turns");
    expect(UNKNOWN_PRICE_NOTE).not.toContain("Only the time limit");
    expect(UNKNOWN_PRICE_NOTE).toContain(NO_PRICE_PROTECTION);
  });

  test("while the price is being looked up it claims nothing", () => {
    expect(priceLabel(undefined)).toMatchObject({ text: "Checking the price", tone: "muted" });
  });

  test("a plain day stays that day in every time zone; a full time follows the reader's zone", () => {
    for (const zone of ["UTC", "Pacific/Auckland", "America/Los_Angeles"]) expect(formatPriceDate("2026-12-05", "en-US", zone)).toBe("Dec 5, 2026");
    expect(formatPriceDate("2026-12-10T23:30:00.000Z", "en-US", "UTC")).toBe("Dec 10, 2026");
    expect(formatPriceDate("2026-12-10T23:30:00.000Z", "en-US", "Pacific/Auckland")).toBe("Dec 11, 2026");
    expect(formatPriceDate("not a date", "en-US")).toBe("");
    expect(formatPriceDate("", "en-US")).toBe("");
  });

  test("a price whose date cannot be read shows no date rather than a wrong one", () => {
    const label = priceLabel({ ...entered, asOf: "garbage" }, "en-US");
    expect(label.text).toBe("Entered");
  });
});

describe("what a run's cost is called and what it was estimated at", () => {
  test("a cost is always called an estimate", () => {
    expect(estimatedCost(1.2345)).toBe("$1.23 estimated");
    expect(estimatedCost(0)).toBe("$0.00 estimated");
  });

  test("the four figures are listed per million tokens", () => {
    expect(priceSummary(prices)).toBe("$4 in · $0.4 cached · $20 out · $4 cache write per million tokens");
  });

  test("says which price a run was estimated at and where it came from", () => {
    expect(usedPriceNote({ source: "entered", asOf: "2026-12-10T08:00:00.000Z", prices }, "en-US", "UTC")).toBe("Estimated at the price you entered on Dec 10, 2026: $4 in · $0.4 cached · $20 out · $4 cache write per million tokens.");
    expect(usedPriceNote({ source: "published", prices }, "en-US")).toBe("Estimated at the provider's published price: $4 in · $0.4 cached · $20 out · $4 cache write per million tokens.");
    expect(usedPriceNote({ source: "builtin", asOf: "2026-12-05", prices }, "en-US")).toContain("OmniWarrant's built-in price of Dec 5, 2026");
    expect(usedPriceNote({ source: "builtin", prices }, "en-US")).toContain("OmniWarrant's built-in price:");
  });

  test("a run saved before prices were kept says nothing about its price", () => {
    expect(usedPriceNote(undefined)).toBeUndefined();
  });

  test("a run resumed at another price says that the total mixes two prices, and that they were estimates", () => {
    expect(PRICE_CHANGED_NOTE).toContain("resumed at a different price");
    expect(PRICE_CHANGED_NOTE).toContain("estimated at the earlier one");
    expect(PRICE_CHANGED_NOTE).toContain("mixes the two");
  });

  test("each caution has its own sentence", () => {
    expect(warningText("free")).toContain("the spend limit will never stop a run");
    expect(warningText("cached-above-input")).toContain("Cached input costs more than plain input");
    expect(warningText("below-known")).toContain("below the price it replaces");
  });
});

describe("the link from a cost or a model to its price", () => {
  test("opens Settings on the provider and model, for a provider that bills per token", () => {
    expect(priceSettingsHref("openai", "gpt-6-sol")).toBe("#/settings?price=openai&model=gpt-6-sol");
    expect(priceSettingsHref("morph")).toBe("#/settings?price=morph");
    const gateway = priceSettingsHref(`custom:${ENDPOINT}`, "llama 3/70b");
    expect(gateway).toBe(`#/settings?price=custom%3A${ENDPOINT}&model=llama+3%2F70b`);
  });

  test("a provider with no price per token, or none named, leads to Settings only", () => {
    for (const provider of [undefined, "", "codex", "claude-code", "custom:oops", "evil.example"]) expect(priceSettingsHref(provider, "m"), String(provider)).toBe("#/settings");
  });

  test("the link round-trips: what is written is what Settings reads back", () => {
    for (const [provider, model] of [["openai", "gpt-6-sol"], [`custom:${ENDPOINT}`, "llama 3/70b:latest"], ["anthropic", "claude x&y=z"]] as const) {
      const href = priceSettingsHref(provider, model);
      const query = href.slice(href.indexOf("?") + 1);
      expect(readPriceFocus(new URLSearchParams(query))).toEqual({ provider, model });
    }
  });

  test("reads nothing from a route that is not a price link, or that names a provider that has no price", () => {
    expect(readPriceFocus(new URLSearchParams(""))).toBeUndefined();
    expect(readPriceFocus(new URLSearchParams("price=codex&model=x"))).toBeUndefined();
    expect(readPriceFocus(new URLSearchParams("price=custom:short"))).toBeUndefined();
    expect(readPriceFocus(new URLSearchParams("model=gpt"))).toBeUndefined();
    expect(readPriceFocus(new URLSearchParams("price=openai"))).toEqual({ provider: "openai" });
    expect(readPriceFocus(new URLSearchParams("price=openai&model=%20"))).toEqual({ provider: "openai" });
    expect(readPriceFocus(new URLSearchParams(`price=openai&model=${"x".repeat(201)}`))).toEqual({ provider: "openai" });
  });
});
