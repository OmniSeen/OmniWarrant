import type { Chat } from "../../src/shared/chat";
import { chatUsageTotals } from "../../src/shared/chat-usage";
import { isPricedProvider } from "../../src/shared/prices";
import { priceSettingsHref } from "./model-prices";

/*
 * What the Assistant's chat says about itself under its messages: where the older messages stop being sent to the model word for
 * word, and what the conversation has used. Pure functions, so the rules (what is shown, and what is said when a number is not
 * known) are tested without a browser. Nothing is invented: a figure the provider did not report is shown as unknown.
 */

export interface SummarySeparator {
  /** The index of the last message that is summarized; the separator goes after it. */
  after: number;
  label: string;
  note: string;
  /** What the Assistant is given in their place: one line for each exchange, without the leading dash. */
  lines: string[];
}

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

/**
 * The separator after the messages the Assistant reads in digest form, or nothing while it reads them all. A digest that does not
 * match the chat (its last message is not where it says) is ignored, as the server ignores it.
 */
export function summarySeparator(chat: Pick<Chat, "messages" | "digest">): SummarySeparator | undefined {
  const digest = chat.digest;
  if (!digest || digest.count < 1 || digest.count >= chat.messages.length || chat.messages[digest.count - 1]?.id !== digest.through) return undefined;
  const dropped = digest.dropped > 0 ? ` The oldest ${plural(digest.dropped, "exchange")} no longer ${digest.dropped === 1 ? "has" : "have"} a line there.` : "";
  return {
    after: digest.count - 1,
    label: `${plural(digest.count, "earlier message")} summarized`,
    note: `To keep the conversation within the model's window, the Assistant reads a short digest of the messages above, and the state of their action cards, instead of their full text. They stay here, word for word.${dropped}`,
    lines: digest.lines.map(line => line.replace(/^-\s*/, "")),
  };
}

/** A count of tokens as a person reads it: 950, 12.3K, 1.25M. */
export function compactCount(count: number): string {
  const trim = (value: number, digits: number) => Number(value.toFixed(digits)).toString();
  if (count < 1000) return String(Math.max(0, Math.round(count)));
  if (count < 999_500) { const thousands = count / 1000; return `${trim(thousands, thousands < 10 ? 2 : thousands < 100 ? 1 : 0)}K`; }
  const millions = count / 1e6;
  return `${trim(millions, millions < 10 ? 2 : millions < 100 ? 1 : 0)}M`;
}

/** An amount of dollars, kept in thousandths while it is small: what one answer costs is often a few cents. */
export function chatMoney(usd: number): string {
  if (usd <= 0) return "$0.00";
  if (usd < 0.001) return "<$0.001";
  return usd < 0.1 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

export interface CostLine {
  /** The line under the messages: tokens, then the cost. */
  text: string;
  /** What to know about the figures, for a tooltip. */
  note: string;
  /** Where the price of the model is set, when setting one would give the conversation a cost. */
  priceHref?: string;
}

const ESTIMATE_NOTE = "Added up from what each answer's provider reported. A cost is an estimate from the model's price per million tokens, not an invoice.";

/** The line that says what the conversation has used, or nothing while no answer has made a request. */
export function costLine(chat: Pick<Chat, "messages">): CostLine | undefined {
  const totals = chatUsageTotals(chat.messages);
  if (totals.answers === 0) return undefined;
  if (totals.reported === 0) {
    return { text: "Usage unknown", note: `${plural(totals.answers, "answer")} made requests, and the provider reported nothing about what they used. No figure is guessed. ${ESTIMATE_NOTE}` };
  }
  const missing = totals.requests - totals.reported;
  const least = missing > 0 ? "at least " : "";
  const tokens = `${least}${compactCount(totals.inputTokens)} in · ${compactCount(totals.outputTokens)} out`;
  const notes = [ESTIMATE_NOTE];
  if (totals.cachedTokens > 0) notes.push(`${compactCount(totals.cachedTokens)} of the input was read from the provider's cache.`);
  if (missing > 0) notes.push(`${plural(missing, "request")} reported nothing, so the figures are at least what is shown.`);
  if (totals.unknown > 0) notes.push(`${plural(totals.unknown, "answer")} reported no usage at all.`);

  let priceHref: string | undefined;
  let cost: string;
  if (totals.cost === "known") cost = `${chatMoney(totals.costUsd)} estimated`;
  else if (totals.cost === "partial") cost = `at least ${chatMoney(totals.costUsd)} estimated`;
  else cost = "cost unknown";
  if (totals.cost === "partial" || totals.cost === "unknown") {
    // The newest answer that reported tokens without a price says which model to price.
    const unpriced = [...chat.messages].reverse().find(message => message.usage && message.usage.reported > 0 && message.usage.costUsd === undefined);
    if (unpriced?.provider && isPricedProvider(unpriced.provider)) {
      priceHref = priceSettingsHref(unpriced.provider, unpriced.model);
      notes.push(`${plural(totals.unpriced, "answer")} ran on a model with no known price. Set its price in Settings to estimate the cost.`);
    } else {
      notes.push(`${plural(totals.unpriced, "answer")} ran on a provider that bills by plan, not by token, so there is no price to estimate from.`);
    }
  }
  return { text: `${tokens} · ${cost}`, note: notes.join(" "), ...(priceHref ? { priceHref } : {}) };
}
