import { describe, expect, test } from "bun:test";
import { chatMoney, compactCount, costLine, summarySeparator } from "../../web/src/chat-notes";
import type { Chat, ChatDigest, ChatMessage } from "../../src/shared/chat";
import type { ChatUsage } from "../../src/shared/chat-usage";

const at = "2026-12-20T10:00:00.000Z";
const user = (id: string): ChatMessage => ({ id, role: "user", content: "Question", at });
const answer = (id: string, usage?: ChatUsage, provider = "openai", model = "gpt-x"): ChatMessage => ({ id, role: "assistant", content: "Answer", at, state: "complete", provider, model, ...(usage ? { usage } : {}) });
const messages = (count: number): ChatMessage[] => Array.from({ length: count }, (_, index) => (index % 2 === 0 ? user(`m${index}`) : answer(`m${index}`)));
const digest = (over: Partial<ChatDigest> = {}): ChatDigest => ({ count: 4, through: "m3", lines: ['- asked "One"; answered "Uno"', '- asked "Two"; answered "Dos"'], dropped: 0, at, ...over });
const used = (over: Partial<ChatUsage> = {}): ChatUsage => ({ requests: 1, reported: 1, inputTokens: 1500, cachedTokens: 0, outputTokens: 300, ...over });

describe("the separator between the summarized messages and the ones sent whole", () => {
  test("goes after the last summarized message, and says how many there are", () => {
    const separator = summarySeparator({ messages: messages(8), digest: digest() });
    expect(separator).toMatchObject({ after: 3, label: "4 earlier messages summarized", lines: ['asked "One"; answered "Uno"', 'asked "Two"; answered "Dos"'] });
    expect(separator!.note).toContain("They stay here, word for word.");
    expect(separator!.note).not.toContain("no longer");
  });

  test("says when the oldest exchanges have no line any more", () => {
    expect(summarySeparator({ messages: messages(8), digest: digest({ dropped: 1 }) })!.note).toContain("The oldest 1 exchange no longer has a line there.");
    expect(summarySeparator({ messages: messages(8), digest: digest({ dropped: 12 }) })!.note).toContain("The oldest 12 exchanges no longer have a line there.");
    expect(summarySeparator({ messages: messages(8), digest: digest({ count: 1, through: "m0" }) })!.label).toBe("1 earlier message summarized");
  });

  test("is not shown while the whole conversation is read, or for a digest that does not match the chat", () => {
    expect(summarySeparator({ messages: messages(8) })).toBeUndefined();
    expect(summarySeparator({ messages: messages(8), digest: digest({ through: "elsewhere" }) })).toBeUndefined();
    expect(summarySeparator({ messages: messages(4), digest: digest() })).toBeUndefined();
    expect(summarySeparator({ messages: messages(8), digest: digest({ count: 0 }) })).toBeUndefined();
  });
});

describe("figures as a person reads them", () => {
  test("a count of tokens", () => {
    const read = [0, 7, 999, 1000, 1234, 12_340, 123_400, 999_499, 999_500, 1_250_000, 12_500_000, 150_000_000].map(compactCount);
    expect(read).toEqual(["0", "7", "999", "1K", "1.23K", "12.3K", "123K", "999K", "1M", "1.25M", "12.5M", "150M"]);
  });

  test("an amount of dollars keeps its thousandths while it is small", () => {
    const read = [0, 0.0004, 0.0012, 0.012, 0.0999, 0.1, 12.3].map(chatMoney);
    expect(read).toEqual(["$0.00", "<$0.001", "$0.001", "$0.012", "$0.100", "$0.10", "$12.30"]);
  });
});

describe("the line under the messages", () => {
  const chatOf = (...items: ChatMessage[]): Pick<Chat, "messages"> => ({ messages: items });

  test("is not there before any answer made a request", () => {
    expect(costLine(chatOf())).toBeUndefined();
    expect(costLine(chatOf(user("u1"), answer("a1")))).toBeUndefined();
    expect(costLine(chatOf(user("u1"), answer("a1", { requests: 0, reported: 0 })))).toBeUndefined();
  });

  test("gives the tokens and the estimated cost of the conversation", () => {
    const line = costLine(chatOf(user("u1"), answer("a1", used({ costUsd: 0.0123, priceSource: "entered" })), user("u2"), answer("a2", used({ inputTokens: 2500, outputTokens: 700, cachedTokens: 1000, costUsd: 0.02 }))))!;
    expect(line.text).toBe("4K in · 1K out · $0.032 estimated");
    expect(line.note).toContain("not an invoice");
    expect(line.note).toContain("1K of the input was read from the provider's cache.");
    expect(line.priceHref).toBeUndefined();
  });

  test("says unknown, and not zero, when the provider reported nothing", () => {
    const line = costLine(chatOf(user("u1"), answer("a1", { requests: 2, reported: 0 })))!;
    expect(line.text).toBe("Usage unknown");
    expect(line.note).toContain("No figure is guessed.");
    expect(line.text).not.toMatch(/\$|0 in/);
  });

  test("calls the figures a floor when some requests reported nothing", () => {
    const line = costLine(chatOf(user("u1"), answer("a1", used({ requests: 3, reported: 1, costUsd: 0.01 }))))!;
    expect(line.text).toBe("at least 1.5K in · 300 out · $0.010 estimated");
    expect(line.note).toContain("2 requests reported nothing, so the figures are at least what is shown.");
  });

  test("leaves the cost unknown for a model with no price, and points at where to set one", () => {
    const line = costLine(chatOf(user("u1"), answer("a1", used(), "anthropic", "claude-x")))!;
    expect(line.text).toBe("1.5K in · 300 out · cost unknown");
    expect(line.priceHref).toBe("#/settings?price=anthropic&model=claude-x");
    expect(line.note).toContain("1 answer ran on a model with no known price. Set its price in Settings to estimate the cost.");
  });

  test("a price known for some answers only gives a floor, and points at the newest model with no price", () => {
    const line = costLine(chatOf(
      user("u1"), answer("a1", used({ costUsd: 0.05 }), "openai", "priced"),
      user("u2"), answer("a2", used(), "openai", "older-unpriced"),
      user("u3"), answer("a3", used(), "openai", "newer-unpriced"),
    ))!;
    expect(line.text).toBe("4.5K in · 900 out · at least $0.050 estimated");
    expect(line.priceHref).toBe("#/settings?price=openai&model=newer-unpriced");
    expect(line.note).toContain("2 answers ran on a model with no known price.");
  });

  test("a provider that bills by plan has no price to set, and says why", () => {
    const line = costLine(chatOf(user("u1"), answer("a1", used(), "codex", "gpt-6-sol")))!;
    expect(line.text).toBe("1.5K in · 300 out · cost unknown");
    expect(line.priceHref).toBeUndefined();
    expect(line.note).toContain("bills by plan, not by token");
  });
});
