import type { ChatUsage } from "../shared/chat-usage";
import type { PriceNumbers, PriceView } from "../shared/prices";

/*
 * Counts what one Assistant answer used. The providers call `onUsage(input, output, cached)` after each model request. A provider
 * whose response carried no usage block reports 0 and 0, and a real request is never both: it always sent something. So a request
 * that reports nothing is counted as made but unknown, and its tokens are never added as zero or guessed. Nothing here sends or
 * keeps anything but counts.
 */

/** The price an answer is estimated with, and where it came from. */
export interface MeterPrice { prices: Pick<PriceNumbers, "input" | "cachedInput" | "output">; source: "entered" | "published" | "builtin" }

/** A price view as the meter uses it: none when the model has no known price (a provider on a plan, or a model nobody priced). */
export function meterPrice(view: PriceView | undefined): MeterPrice | undefined {
  return view?.prices && view.source !== "unknown" ? { prices: view.prices, source: view.source } : undefined;
}

/** Most a count may be: a provider that reports more has sent something that is not a count. */
const MAX_TOKENS = 1e10;
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), MAX_TOKENS) : 0);

export class UsageMeter {
  private requests = 0;
  private reported = 0;
  private input = 0;
  private cached = 0;
  private output = 0;
  private cost = 0;

  constructor(private readonly price?: MeterPrice) {}

  /** One model request finished. `input` includes the cached part, as the providers report it. */
  add(input: number, output: number, cached = 0): void {
    this.requests += 1;
    const sent = count(input), written = count(output);
    if (sent === 0 && written === 0) return;
    const fromCache = Math.min(count(cached), sent);
    this.reported += 1;
    this.input += sent;
    this.cached += fromCache;
    this.output += written;
    const prices = this.price?.prices;
    // The same estimate a scan makes: the part read from the cache at its price, the rest of the input at the input price.
    if (prices) this.cost += ((sent - fromCache) * prices.input + fromCache * prices.cachedInput + written * prices.output) / 1_000_000;
  }

  /** What the answer used so far, or nothing when it has not made a request. Safe to save as it is. */
  snapshot(): ChatUsage | undefined {
    if (this.requests === 0) return undefined;
    const known = this.reported > 0;
    // Each figure stays inside what the chat file's schema accepts, so that saving an answer can never fail on its usage.
    return {
      requests: Math.min(this.requests, 100_000),
      reported: Math.min(this.reported, 100_000),
      ...(known ? { inputTokens: Math.min(this.input, MAX_TOKENS), cachedTokens: Math.min(this.cached, MAX_TOKENS), outputTokens: Math.min(this.output, MAX_TOKENS) } : {}),
      ...(known && this.price ? { costUsd: Math.min(Math.round(this.cost * 1e6) / 1e6, 1e6), priceSource: this.price.source } : {}),
    };
  }
}
