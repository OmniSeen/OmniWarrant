import { z } from "zod";
import { msg } from "./i18n-mark";
import { isCustomRef, type CustomEndpoint } from "./providers";

/*
 * Model prices: what a model costs per million tokens, where the figure comes from, and the person's own entries.
 *
 * A price decides when a spend limit stops a run, so every figure carries its source, and a cost computed from it is only
 * ever an estimate. The sources, in the order they win:
 *   entered    the person typed it in Settings; it replaces any other
 *   published  the provider publishes it (Morph's catalog)
 *   builtin    OmniWarrant's own list (the engine's prices.json), written on a date and checked by hand
 *   unknown    nothing is known: no cost is estimated and no spend limit can apply
 */

/** USD per million tokens, for the four kinds of token a provider bills. */
export interface PriceNumbers {
  input: number;
  /** Input read from the provider's prompt cache. */
  cachedInput: number;
  output: number;
  /** Input written to the provider's prompt cache (some providers bill this above plain input). */
  cacheWrite: number;
}

export type PriceSource = "entered" | "published" | "builtin" | "unknown";

/** Cautions about an entered price; the dashboard words them. */
export type PriceWarning =
  /** Every price is zero: the model counts as free, so the spend limit can never stop a run. */
  | "free"
  /** Cached input costs more than plain input, which no provider does. */
  | "cached-above-input"
  /** The entered price is clearly below the known one it replaces: runs look cheaper than they are. */
  | "below-known";

/** One model's price as the dashboard shows it. */
export interface PriceView {
  source: PriceSource;
  /** Absent when the source is "unknown". */
  prices?: PriceNumbers;
  /** When an entered price was last changed, or when the built-in list was written; a published price is read live and has no date. */
  asOf?: string;
  /** An entered price that was typed for every model of its provider (an endpoint's price), not for this model alone. */
  anyModel?: boolean;
  /** The known price an entered one replaces. */
  replaces?: { source: "published" | "builtin"; prices: PriceNumbers };
  warnings: PriceWarning[];
}

/** The price a run's estimate was made with, kept on the run so a later change of price does not rewrite what it used. */
export interface UsedPrice {
  source: Exclude<PriceSource, "unknown">;
  asOf?: string;
  prices: PriceNumbers;
}

/** Whether two prices give the same estimate: the same four figures, wherever each came from. */
export function sameUsedPrice(a: UsedPrice, b: UsedPrice): boolean {
  return a.prices.input === b.prices.input && a.prices.cachedInput === b.prices.cachedInput
    && a.prices.output === b.prices.output && a.prices.cacheWrite === b.prices.cacheWrite;
}

/** No real model costs a thousand dollars per million tokens; a larger figure is a slip (a total, or a price in cents, typed where a price per million tokens goes). */
export const MAX_PRICE_PER_MILLION = 1000;
const price = z.number().finite().min(0).max(MAX_PRICE_PER_MILLION);

/** Providers that bill per token. The signed-in command-line tools run on a plan and have no price per token. */
export const PRICED_PROVIDER_IDS = ["openai", "anthropic", "morph"] as const;
export const isPricedProvider = (value: string): boolean => (PRICED_PROVIDER_IDS as readonly string[]).includes(value) || /^custom:[a-f0-9-]{36}$/.test(value);

/**
 * A price the person entered for one model, or for every model of a provider (`model: null`, an endpoint's price). A
 * cached-input or cache-write price left out is billed like plain input.
 */
export const modelPriceSchema = z.object({
  provider: z.string().max(80).refine(isPricedProvider, msg("Prices apply to OpenAI, Anthropic, Morph and custom endpoints.")),
  model: z.string().trim().min(1).max(200).nullable(),
  input: price,
  cachedInput: price.optional(),
  output: price,
  cacheWrite: price.optional(),
  /** When the figures were last changed. Set by OmniWarrant; a value sent with a change is ignored. */
  enteredAt: z.string().max(40).optional(),
}).strict();
export type ModelPrice = z.infer<typeof modelPriceSchema>;

/**
 * The most prices one person can keep. They live in settings.json, which is read back only up to 64 KiB, so the list is kept small
 * enough that even entries with the longest names leave room for the rest of the settings (tests/shared/prices.test.ts).
 */
export const MAX_MODEL_PRICES = 60;
export const priceKey = (entry: Pick<ModelPrice, "provider" | "model">) => `${entry.provider}\n${entry.model ?? ""}`;
export const modelPricesSchema = z.array(modelPriceSchema).max(MAX_MODEL_PRICES)
  .refine(list => new Set(list.map(priceKey)).size === list.length, msg("Each model can have one price."));

/** The four prices of an entry, with a blank cached-input or cache-write price filled in as plain input. */
export function priceNumbers(entry: { input: number; cachedInput?: number | undefined; output: number; cacheWrite?: number | undefined }): PriceNumbers {
  return { input: entry.input, cachedInput: entry.cachedInput ?? entry.input, output: entry.output, cacheWrite: entry.cacheWrite ?? entry.input };
}

/** The entered price for a model: its own, else the price entered for every model of its provider. */
export function findEnteredPrice(list: readonly ModelPrice[] | undefined, provider: string, model: string): ModelPrice | undefined {
  return list?.find(entry => entry.provider === provider && entry.model === model) ?? list?.find(entry => entry.provider === provider && entry.model === null);
}

const sameFigures = (a: ModelPrice, b: ModelPrice) =>
  a.input === b.input && a.output === b.output && (a.cachedInput ?? null) === (b.cachedInput ?? null) && (a.cacheWrite ?? null) === (b.cacheWrite ?? null);

/**
 * Dates the list a person saved. An entry whose figures did not change keeps the date it had; a new or changed one gets
 * `now`. A date sent by the caller is never believed.
 */
export function stampPrices(previous: readonly ModelPrice[] | undefined, next: readonly ModelPrice[], now: string): ModelPrice[] {
  const before = new Map((previous ?? []).map(entry => [priceKey(entry), entry]));
  return next.map(({ enteredAt: _ignored, ...entry }) => {
    const old = before.get(priceKey(entry));
    return old?.enteredAt && sameFigures(old, entry) ? { ...entry, enteredAt: old.enteredAt } : { ...entry, enteredAt: now };
  });
}

/** Drops the prices of custom endpoints that no longer exist, so a removed endpoint leaves nothing behind. */
export function pruneOrphanPrices(list: readonly ModelPrice[], endpoints: readonly Pick<CustomEndpoint, "id">[]): ModelPrice[] {
  const refs = new Set(endpoints.map(endpoint => `custom:${endpoint.id}`));
  return list.filter(entry => !isCustomRef(entry.provider) || refs.has(entry.provider));
}

/** A known price below this share of the known one reads as a mistake or a discount the person should be reminded of. */
const BELOW_KNOWN_SHARE = 0.9;

export function priceWarnings(entered: PriceNumbers, known?: PriceNumbers): PriceWarning[] {
  const warnings: PriceWarning[] = [];
  if (entered.input === 0 && entered.cachedInput === 0 && entered.output === 0 && entered.cacheWrite === 0) warnings.push("free");
  if (entered.cachedInput > entered.input) warnings.push("cached-above-input");
  if (known && (entered.input < known.input * BELOW_KNOWN_SHARE || entered.output < known.output * BELOW_KNOWN_SHARE)) warnings.push("below-known");
  return warnings;
}

export interface KnownPrice { prices: PriceNumbers; asOf?: string }

/** The price to use for a model, and where it comes from: entered, else published by the provider, else built in, else unknown. */
export function resolvePrice(sources: { entered?: ModelPrice | undefined; published?: PriceNumbers | undefined; builtin?: KnownPrice | undefined }): PriceView {
  const known: { source: "published" | "builtin"; prices: PriceNumbers; asOf?: string } | undefined = sources.published
    ? { source: "published", prices: sources.published }
    : sources.builtin ? { source: "builtin", prices: sources.builtin.prices, ...(sources.builtin.asOf ? { asOf: sources.builtin.asOf } : {}) } : undefined;
  if (sources.entered) {
    const prices = priceNumbers(sources.entered);
    return {
      source: "entered", prices, ...(sources.entered.enteredAt ? { asOf: sources.entered.enteredAt } : {}),
      ...(sources.entered.model === null ? { anyModel: true } : {}),
      ...(known ? { replaces: { source: known.source, prices: known.prices } } : {}),
      warnings: priceWarnings(prices, known?.prices),
    };
  }
  if (known) return { source: known.source, prices: known.prices, ...(known.asOf ? { asOf: known.asOf } : {}), warnings: [] };
  return { source: "unknown", warnings: [] };
}

/** The shape the engine reads in its model block (`prices`, USD per million tokens). */
export function enginePrices(prices: PriceNumbers): { input: number; cached_input: number; output: number; cache_write: number } {
  return { input: prices.input, cached_input: prices.cachedInput, output: prices.output, cache_write: prices.cacheWrite };
}

/** What GET /api/providers/<provider>/price?model=<model> answers. */
export interface ProviderPriceResponse { price: PriceView }
