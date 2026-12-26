import type { Chat } from "../../src/shared/chat";
import { chatUsageTotals } from "../../src/shared/chat-usage";
import { isPricedProvider } from "../../src/shared/prices";
import { priceSettingsHref } from "./model-prices";
import { intlLocale, t } from "./i18n";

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

const number = (count: number) => count.toLocaleString(intlLocale);

/**
 * The separator after the messages the Assistant reads in digest form, or nothing while it reads them all. A digest that does not
 * match the chat (its last message is not where it says) is ignored, as the server ignores it.
 */
export function summarySeparator(chat: Pick<Chat, "messages" | "digest">): SummarySeparator | undefined {
  const digest = chat.digest;
  if (!digest || digest.count < 1 || digest.count >= chat.messages.length || chat.messages[digest.count - 1]?.id !== digest.through) return undefined;
  const dropped = digest.dropped <= 0 ? ""
    : digest.dropped === 1 ? t("The oldest 1 exchange no longer has a line there.") : t("The oldest {count} exchanges no longer have a line there.", { count: number(digest.dropped) });
  const note = t("To keep the conversation within the model's window, the Assistant reads a short digest of the messages above, and the state of their action cards, instead of their full text. They stay here, word for word.");
  return {
    after: digest.count - 1,
    label: digest.count === 1 ? t("1 earlier message summarized") : t("{count} earlier messages summarized", { count: number(digest.count) }),
    note: dropped ? `${note} ${dropped}` : note,
    lines: digest.lines.map(line => line.replace(/^-\s*/, "")),
  };
}

/** A count of tokens as a person reads it: 950, 12.3K, 1.25M. */
export function compactCount(count: number): string {
  const trim = (value: number, digits: number) => Number(value.toFixed(digits)).toLocaleString(intlLocale, { maximumFractionDigits: digits, useGrouping: false });
  if (count < 1000) return String(Math.max(0, Math.round(count)));
  if (count < 999_500) { const thousands = count / 1000; return t("{count}K", { count: trim(thousands, thousands < 10 ? 2 : thousands < 100 ? 1 : 0) }); }
  const millions = count / 1e6;
  return t("{count}M", { count: trim(millions, millions < 10 ? 2 : millions < 100 ? 1 : 0) });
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

const ESTIMATE_NOTE = t("Added up from what each answer's provider reported. A cost is an estimate from the model's price per million tokens, not an invoice.");

/** The line that says what the conversation has used, or nothing while no answer has made a request. */
export function costLine(chat: Pick<Chat, "messages">): CostLine | undefined {
  const totals = chatUsageTotals(chat.messages);
  if (totals.answers === 0) return undefined;
  if (totals.reported === 0) {
    const unknown = totals.answers === 1
      ? t("1 answer made requests, and the provider reported nothing about what they used. No figure is guessed.")
      : t("{count} answers made requests, and the provider reported nothing about what they used. No figure is guessed.", { count: number(totals.answers) });
    return { text: t("Usage unknown"), note: `${unknown} ${ESTIMATE_NOTE}` };
  }
  const missing = totals.requests - totals.reported;
  const amounts = { input: compactCount(totals.inputTokens), output: compactCount(totals.outputTokens) };
  const tokens = missing > 0 ? t("at least {input} in · {output} out", amounts) : t("{input} in · {output} out", amounts);
  const notes = [ESTIMATE_NOTE];
  if (totals.cachedTokens > 0) notes.push(t("{count} of the input was read from the provider's cache.", { count: compactCount(totals.cachedTokens) }));
  if (missing > 0) notes.push(missing === 1 ? t("1 request reported nothing, so the figures are at least what is shown.") : t("{count} requests reported nothing, so the figures are at least what is shown.", { count: number(missing) }));
  if (totals.unknown > 0) notes.push(totals.unknown === 1 ? t("1 answer reported no usage at all.") : t("{count} answers reported no usage at all.", { count: number(totals.unknown) }));

  let priceHref: string | undefined;
  let cost: string;
  if (totals.cost === "known") cost = t("{amount} estimated", { amount: chatMoney(totals.costUsd) });
  else if (totals.cost === "partial") cost = t("at least {amount} estimated", { amount: chatMoney(totals.costUsd) });
  else cost = t("cost unknown");
  if (totals.cost === "partial" || totals.cost === "unknown") {
    // The newest answer that reported tokens without a price says which model to price.
    const unpriced = [...chat.messages].reverse().find(message => message.usage && message.usage.reported > 0 && message.usage.costUsd === undefined);
    if (unpriced?.provider && isPricedProvider(unpriced.provider)) {
      priceHref = priceSettingsHref(unpriced.provider, unpriced.model);
      notes.push(totals.unpriced === 1
        ? t("1 answer ran on a model with no known price. Set its price in Settings to estimate the cost.")
        : t("{count} answers ran on a model with no known price. Set its price in Settings to estimate the cost.", { count: number(totals.unpriced) }));
    } else {
      notes.push(totals.unpriced === 1
        ? t("1 answer ran on a provider that bills by plan, not by token, so there is no price to estimate from.")
        : t("{count} answers ran on a provider that bills by plan, not by token, so there is no price to estimate from.", { count: number(totals.unpriced) }));
    }
  }
  return { text: `${tokens} · ${cost}`, note: notes.join(" "), ...(priceHref ? { priceHref } : {}) };
}
