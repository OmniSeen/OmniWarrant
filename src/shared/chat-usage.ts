import { z } from "zod";
import { costState, type CostState } from "./usage";

/*
 * What the Assistant's answers used, and what a whole conversation has used.
 *
 * Each answer keeps the tokens its model requests reported and, when the model's price is known, an estimate of what they cost.
 * An answer makes one request for each tool round and one for its final reply; a provider that does not say what a request used
 * leaves it out of the count. That is an unknown, not a zero: nothing here is ever invented, and a total that includes an unknown
 * says so. The numbers are shared by the server, which writes them into the chat's file (src/core/chat-usage.ts), and the
 * dashboard, which adds them up for the cost line.
 */

const tokens = z.number().int().min(0).max(1e10);

export const chatUsageSchema = z.object({
  /** Model requests the answer made: one for each tool round, and one for the reply. */
  requests: z.number().int().min(0).max(100_000),
  /** Of those, the requests whose provider said what they used. The others are unknown. */
  reported: z.number().int().min(0).max(100_000),
  /** What the reported requests sent, in all. The cached part is a share of the input. Absent when no request reported anything. */
  inputTokens: tokens.optional(),
  cachedTokens: tokens.optional(),
  outputTokens: tokens.optional(),
  /** USD, estimated from the model's price per million tokens. Absent when no price is known: that is an unknown, never zero. */
  costUsd: z.number().min(0).max(1e6).optional(),
  /** Where that price came from, so the screen can say whether it was the person's own. */
  priceSource: z.enum(["entered", "published", "builtin"]).optional(),
});
export type ChatUsage = z.infer<typeof chatUsageSchema>;

/** A conversation's answers, added up. */
export interface ChatUsageTotals {
  /** Answers that made at least one model request. */
  answers: number;
  requests: number;
  /** Requests whose provider said what they used. */
  reported: number;
  /** Answers none of whose requests reported anything: their usage is unknown. */
  unknown: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  /** The cost of the answers whose price was known. */
  costUsd: number;
  /** Answers that reported tokens at a model with no known price: their cost is unknown. */
  unpriced: number;
  /** Whether the cost is all known, partly known, not known at all, or there was nothing to price. */
  cost: CostState;
}

/** A conversation's total as the chat file keeps it, beside the answers' own figures: a copy of `chatUsageTotals`, written again at every save. */
const total = z.number().min(0);
export const chatUsageTotalsSchema = z.object({
  answers: total, requests: total, reported: total, unknown: total, inputTokens: total, cachedTokens: total, outputTokens: total,
  costUsd: total, unpriced: total, cost: z.enum(["none", "unknown", "partial", "known"]),
});

/** Adds up the usage of a chat's answers. A message without usage (a question, or an answer made before usage was kept) adds nothing. */
export function chatUsageTotals(messages: readonly { usage?: ChatUsage | undefined }[]): ChatUsageTotals {
  const totals: ChatUsageTotals = { answers: 0, requests: 0, reported: 0, unknown: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, unpriced: 0, cost: "none" };
  for (const { usage } of messages) {
    if (!usage || usage.requests === 0) continue;
    totals.answers += 1;
    totals.requests += usage.requests;
    totals.reported += usage.reported;
    if (usage.reported === 0) { totals.unknown += 1; continue; }
    totals.inputTokens += usage.inputTokens ?? 0;
    totals.cachedTokens += usage.cachedTokens ?? 0;
    totals.outputTokens += usage.outputTokens ?? 0;
    if (usage.costUsd === undefined) totals.unpriced += 1; else totals.costUsd += usage.costUsd;
  }
  totals.cost = costState({ measured: totals.answers - totals.unknown, unpriced: totals.unpriced });
  return totals;
}
