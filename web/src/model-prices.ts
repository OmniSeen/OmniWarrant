import {
  MAX_PRICE_PER_MILLION, isPricedProvider, priceKey, type ModelPrice, type PriceNumbers, type PriceView, type PriceWarning, type UsedPrice,
} from "../../src/shared/prices";
import { dateLocale, intlLocale, msg, t } from "./i18n";

/*
 * What the price screens show and how they read what a person types. Pure functions, so the rules (what counts as a price,
 * how a source is worded, where a link leads) are tested without a browser.
 */

/** The four boxes of a price form, as typed. */
export interface PriceDraft { input: string; cachedInput: string; output: string; cacheWrite: string }
export type PriceField = keyof PriceDraft;
export const EMPTY_PRICE_DRAFT: PriceDraft = { input: "", cachedInput: "", output: "", cacheWrite: "" };

export const PRICE_FIELDS: readonly { key: PriceField; label: string; hint: string; required: boolean }[] = [
  { key: "input", label: t("Input"), hint: t("Tokens you send that are not read from the cache."), required: true },
  { key: "cachedInput", label: t("Cached input"), hint: t("Tokens read back from the provider's prompt cache. Left blank, they are billed like input."), required: false },
  { key: "output", label: t("Output"), hint: t("Tokens the model writes."), required: true },
  { key: "cacheWrite", label: t("Cache write"), hint: t("Tokens written to the prompt cache, where the provider bills them apart. Left blank, they are billed like input."), required: false },
];

/** What can be wrong with each box, as whole sentences: a language may not put the box's name where English does. */
const FIELD_ERRORS: Record<PriceField, { missing?: string; invalid: string; tooHigh: string }> = {
  input: {
    missing: msg("Enter the input price."),
    invalid: msg("The input price must be a number such as 3 or 0.25."),
    tooHigh: msg("The input price is above ${max} per million tokens, which no model costs. Check that it is a price per million tokens."),
  },
  cachedInput: {
    invalid: msg("The cached input price must be a number such as 3 or 0.25."),
    tooHigh: msg("The cached input price is above ${max} per million tokens, which no model costs. Check that it is a price per million tokens."),
  },
  output: {
    missing: msg("Enter the output price."),
    invalid: msg("The output price must be a number such as 3 or 0.25."),
    tooHigh: msg("The output price is above ${max} per million tokens, which no model costs. Check that it is a price per million tokens."),
  },
  cacheWrite: {
    invalid: msg("The cache write price must be a number such as 3 or 0.25."),
    tooHigh: msg("The cache write price is above ${max} per million tokens, which no model costs. Check that it is a price per million tokens."),
  },
};

/** A price as the settings keep it: input and output always, the other two only when typed. */
export interface PriceInput { input: number; output: number; cachedInput?: number; cacheWrite?: number }
export type DraftResult = { ok: true; price: PriceInput } | { ok: false; error: string };

/** A figure without trailing zeros: 4 and 4.00 both read "4", 0.40 reads "0.4". */
export function figure(value: number): string {
  return Number(value.toFixed(6)).toString();
}

/** A figure as the page's language writes it ("0.4", "0,4" in French); the boxes read either one back. */
export function shownFigure(value: number): string {
  return Number(value.toFixed(6)).toLocaleString(intlLocale, { maximumFractionDigits: 6, useGrouping: false });
}

/** The boxes of an entered price; a cached-input or cache-write price that was left out stays blank. */
export function draftFromEntry(entry: Pick<ModelPrice, "input" | "output" | "cachedInput" | "cacheWrite"> | undefined): PriceDraft {
  if (!entry) return { ...EMPTY_PRICE_DRAFT };
  return {
    input: shownFigure(entry.input), output: shownFigure(entry.output),
    cachedInput: entry.cachedInput === undefined ? "" : shownFigure(entry.cachedInput),
    cacheWrite: entry.cacheWrite === undefined ? "" : shownFigure(entry.cacheWrite),
  };
}

export const isBlankDraft = (draft: PriceDraft): boolean => PRICE_FIELDS.every(({ key }) => draft[key].trim() === "");

/** Two drafts that mean the same figures, whatever spaces or trailing zeros were typed. */
export function sameDraft(a: PriceDraft, b: PriceDraft): boolean {
  const left = parsePriceDraft(a), right = parsePriceDraft(b);
  if (left.ok && right.ok) return sameFigures(left.price, right.price);
  return PRICE_FIELDS.every(({ key }) => a[key].trim() === b[key].trim());
}

export const sameFigures = (a: PriceInput, b: PriceInput): boolean =>
  a.input === b.input && a.output === b.output && (a.cachedInput ?? null) === (b.cachedInput ?? null) && (a.cacheWrite ?? null) === (b.cacheWrite ?? null);

// A number as people write it: digits with one decimal point or comma. No signs, no exponent, no thousands separator.
const NUMBER = /^(\d+([.,]\d*)?|[.,]\d+)$/;

/** Reads the four boxes. Input and output are required; the others may stay blank. The first problem found is named. */
export function parsePriceDraft(draft: PriceDraft): DraftResult {
  const values: Partial<Record<PriceField, number>> = {};
  for (const { key, required } of PRICE_FIELDS) {
    const text = draft[key].trim();
    const errors = FIELD_ERRORS[key];
    if (text === "") {
      if (required) return { ok: false, error: t(errors.missing!) };
      continue;
    }
    if (!NUMBER.test(text)) return { ok: false, error: t(errors.invalid) };
    const value = Number(text.replace(",", "."));
    if (!Number.isFinite(value)) return { ok: false, error: t(errors.invalid) };
    if (value > MAX_PRICE_PER_MILLION) return { ok: false, error: t(errors.tooHigh, { max: MAX_PRICE_PER_MILLION.toLocaleString(intlLocale) }) };
    values[key] = value;
  }
  return {
    ok: true,
    price: {
      input: values.input!, output: values.output!,
      ...(values.cachedInput !== undefined ? { cachedInput: values.cachedInput } : {}),
      ...(values.cacheWrite !== undefined ? { cacheWrite: values.cacheWrite } : {}),
    },
  };
}

/** A tiny figure is most often a price per thousand tokens typed where a price per million goes. */
export function perThousandNote(price: PriceInput): string | undefined {
  const figures = [price.input, price.output, price.cachedInput, price.cacheWrite].filter((value): value is number => value !== undefined && value > 0);
  if (!figures.some(value => value < 0.01)) return undefined;
  return t("These figures are USD per million tokens. A price listed per thousand tokens must be multiplied by 1,000: $0.003 per thousand is 3 here.");
}

/** The list with one model's price set, replaced or (with null) removed. `model: null` is the price of every model of an endpoint. */
export function withEnteredPrice(list: readonly ModelPrice[] | undefined, provider: string, model: string | null, price: PriceInput | null): ModelPrice[] {
  const key = priceKey({ provider, model });
  const others = (list ?? []).filter(entry => priceKey(entry) !== key);
  return price ? [...others, { provider, model, ...price }] : others;
}

/** The entry that is exactly this model's own (not the endpoint-wide one). */
export function ownEntry(list: readonly ModelPrice[] | undefined, provider: string, model: string | null): ModelPrice | undefined {
  return list?.find(entry => entry.provider === provider && entry.model === model);
}

export type PillTone = "good" | "warn" | "muted";
export interface PriceLabel { text: string; tone: PillTone; detail: string }

/**
 * A date as the price pill shows it. A plain day ("2026-12-05", how the built-in list is dated) is a calendar day and stays that
 * day in every time zone; a full time is shown in the reader's.
 */
export function formatPriceDate(value: string, locale?: string, timeZone?: string): string {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(day ? `${value}T00:00:00Z` : value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale ?? dateLocale, { dateStyle: "medium", ...(day ? { timeZone: "UTC" } : timeZone ? { timeZone } : {}) }).format(date);
}

/** What the pill says about where a price comes from. `undefined` is a price still being looked up. */
export function priceLabel(view: PriceView | undefined, locale?: string, timeZone?: string): PriceLabel {
  if (!view) return { text: t("Checking the price"), tone: "muted", detail: t("Looking up the price of this model.") };
  const date = view.asOf ? formatPriceDate(view.asOf, locale, timeZone) : "";
  const dated = (text: string) => (date ? `${text} · ${date}` : text);
  switch (view.source) {
    case "entered":
      return {
        text: dated(view.anyModel ? t("Entered for every model") : t("Entered")), tone: "good",
        detail: t("You entered this price. It replaces any other, and costs are estimated from it."),
      };
    case "published":
      return { text: t("Published by the provider"), tone: "good", detail: t("The provider publishes this price. Costs are estimated from it.") };
    case "builtin":
      return {
        text: dated(t("Built in")), tone: "muted",
        detail: t("OmniWarrant ships this price, taken from secondary sources and not from the provider's pricing page. Check it against your invoices, or enter your own."),
      };
    case "unknown":
      return { text: t("No price"), tone: "warn", detail: UNKNOWN_PRICE_NOTE };
  }
}

/** What stops a run whose model has no price: the spend limit measures money, so it cannot; a count of tokens or turns and the clock can. */
export const NO_PRICE_PROTECTION = t("Without a price the spend limit cannot stop a run; the time limit and the limits on tokens and model turns do.");
/** Said where a model has no price, and on the run that had none. */
export const UNKNOWN_PRICE_NOTE = t("No price is known for this model, so OmniWarrant cannot estimate what a run costs. {protection}", { protection: NO_PRICE_PROTECTION });
/** Said on a run that was resumed at a different price. */
export const PRICE_CHANGED_NOTE = t("This run was resumed at a different price, so the parts before the resume were estimated at the earlier one and the total mixes the two.");
/** Said wherever a cost is shown. */
export const ESTIMATE_NOTE = t("A cost is always an estimate: a price per million tokens applied to the token counts the provider reports. It is not an invoice.");

export function warningText(warning: PriceWarning): string {
  switch (warning) {
    case "free": return t("Every price is zero, so this model counts as free and the spend limit will never stop a run. Enter real prices if it costs money.");
    case "cached-above-input": return t("Cached input costs more than plain input here, which no provider charges. Check the two figures.");
    case "below-known": return t("This is clearly below the price it replaces, so runs will look cheaper than they are and the spend limit will stop them late.");
  }
}

/** "$4 in · $0.4 cached · $20 out · $4 cache write", per million tokens. */
export function priceSummary(prices: PriceNumbers): string {
  return t("${input} in · ${cached} cached · ${output} out · ${cacheWrite} cache write per million tokens", {
    input: shownFigure(prices.input), cached: shownFigure(prices.cachedInput), output: shownFigure(prices.output), cacheWrite: shownFigure(prices.cacheWrite),
  });
}

/** The sentence under a run's cost: which price it was estimated at, and where that price came from. */
export function usedPriceNote(price: UsedPrice | undefined, locale?: string, timeZone?: string): string | undefined {
  if (!price) return undefined;
  const date = price.asOf ? formatPriceDate(price.asOf, locale, timeZone) : "";
  const summary = priceSummary(price.prices);
  if (price.source === "published") return t("Estimated at the provider's published price: {summary}.", { summary });
  if (price.source === "entered") return date ? t("Estimated at the price you entered on {date}: {summary}.", { date, summary }) : t("Estimated at the price you entered: {summary}.", { summary });
  return date ? t("Estimated at OmniWarrant's built-in price of {date}: {summary}.", { date, summary }) : t("Estimated at OmniWarrant's built-in price: {summary}.", { summary });
}

/** Where a run's price came from, in a few words for a small card. */
export function usedPriceShort(price: UsedPrice | undefined): string | undefined {
  if (!price) return undefined;
  return price.source === "entered" ? t("at your price") : price.source === "published" ? t("at the published price") : t("at the built-in price");
}

/** A run's cost, worded as an estimate. */
export const estimatedCost = (usd: number): string =>
  t("${amount} estimated", { amount: Number(usd.toFixed(2)).toLocaleString(intlLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }) });

/** Where "set the price" leads: Settings > Provider, opened on this provider and model. A model with no per-token price leads to Settings only. */
export function priceSettingsHref(provider?: string, model?: string): string {
  if (!provider || !isPricedProvider(provider)) return "#/settings";
  const params = new URLSearchParams({ price: provider });
  if (model) params.set("model", model);
  return `#/settings?${params.toString()}`;
}

/** The provider and model a price link points to, read back from the route's query; nothing for a provider that has no price. */
export function readPriceFocus(params: URLSearchParams): { provider: string; model?: string } | undefined {
  const provider = params.get("price") ?? "";
  if (!isPricedProvider(provider)) return undefined;
  const model = params.get("model")?.trim() ?? "";
  return { provider, ...(model && model.length <= 200 ? { model } : {}) };
}
