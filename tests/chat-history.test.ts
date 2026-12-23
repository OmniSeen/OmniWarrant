import { describe, expect, test } from "bun:test";
import {
  CHARS_PER_TOKEN, DEFAULT_HISTORY_CHARS, HISTORY_WINDOW_SHARE, MAX_DIGEST_LINES, MAX_HISTORY_CHARS, MIN_HISTORY_CHARS,
  cardLine, historyBudget, planHistory, renderHistory, withActions,
} from "../src/core/chat-history";
import { chatDigestSchema, type ChatAction, type ChatDigest, type ChatMessage } from "../src/shared/chat";

const NOW = "2026-12-20T10:00:00.000Z";
const text = (label: string, length: number) => `${label} ${"x".repeat(Math.max(0, length - label.length - 1))}`;

let counter = 0;
const message = (role: ChatMessage["role"], content: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${++counter}`, role, content, at: NOW, ...over });
/** A question and its answer, each `size` characters long and named by `n`. */
const exchange = (n: number, size = 400, actions?: ChatAction[]): ChatMessage[] => [
  message("user", text(`Q${n}`, size)),
  message("assistant", text(`A${n}`, size), { state: "complete", ...(actions ? { actions } : {}) }),
];
const conversation = (count: number, size = 400, from = 1): ChatMessage[] => Array.from({ length: count }, (_, index) => exchange(from + index, size)).flat();
const turns = (messages: readonly ChatMessage[]) => messages.map(item => ({ role: item.role, content: item.content }));

/**
 * Exchanges of 6,000 characters, with a budget of 20,000: one exchange (about 12,000) fits, two do not. The digest may take a quarter
 * of the budget, room for a few lines, so what the tests say about a line is not a matter of lines being dropped.
 */
const BIG = 6000;
const ROOMY = 20_000;

const card = (over: Partial<ChatAction> = {}): ChatAction => ({ id: "c1", tool: "delete_pentest", title: "Delete pentest Shop", detail: [], payload: {}, state: "pending", ...over });
const consentCard = (over: Partial<ChatAction> = {}): ChatAction => card({
  id: "c2", tool: "start_pentest_run", title: "Start a run of Shop", state: "pending", expiresAt: "2099-01-01T00:00:00.000Z",
  consent: { kind: "start", targets: ["shop.example.com", "api.example.com"], authorizedBy: "Kartik", reference: "ticket 12" }, ...over,
});

describe("the budget of conversation sent word for word", () => {
  test("a window of the model's own decides it, within a floor and a ceiling", () => {
    expect(historyBudget(32_000)).toBe(Math.round(32_000 * HISTORY_WINDOW_SHARE * CHARS_PER_TOKEN));
    expect(historyBudget(128_000)).toBe(76_800);
    // A huge window does not mean a huge prompt every turn: the cost of each answer grows with it.
    expect(historyBudget(1_050_000)).toBe(MAX_HISTORY_CHARS);
    // A tiny one still leaves room for a few exchanges.
    expect(historyBudget(1000)).toBe(MIN_HISTORY_CHARS);
  });

  test("no window, or one that makes no sense, gets the default", () => {
    for (const bad of [undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(historyBudget(bad)).toBe(DEFAULT_HISTORY_CHARS);
  });
});

describe("a conversation that fits", () => {
  test("is sent whole and exactly as it always was", () => {
    const messages = conversation(3);
    const plan = planHistory(messages, undefined, DEFAULT_HISTORY_CHARS, NOW);
    expect(plan.digest).toBeUndefined();
    expect(plan.cards).toEqual([]);
    expect(plan.recent).toHaveLength(6);
    expect(renderHistory(plan)).toBe(`Conversation so far: ${JSON.stringify(turns(messages))}`);
  });

  test("an empty conversation adds nothing to the prompt", () => {
    expect(renderHistory(planHistory([], undefined, DEFAULT_HISTORY_CHARS, NOW))).toBe("");
  });

  test("a message with no words and no cards (a failed answer) is not sent, as before", () => {
    const messages = [message("user", "Hi"), message("assistant", "", { state: "failed" }), ...exchange(2)];
    const plan = planHistory(messages, undefined, DEFAULT_HISTORY_CHARS, NOW);
    expect(plan.recent.map(turn => turn.role)).toEqual(["user", "user", "assistant"]);
  });

  test("an answer's cards are listed under it, in the words the model has always been given", () => {
    const answer = message("assistant", "I prepared it.", { actions: [card(), card({ id: "c3", title: "Start Docker", state: "done", result: "Docker started." })] });
    expect(withActions(answer)).toBe("I prepared it.\n\n[Action cards]\n- Delete pentest Shop: waiting for the user to run or cancel it\n- Start Docker: done (Docker started.)");
    expect(cardLine(consentCard())).toBe("- Start a run of Shop: waiting for the user to confirm authorization in the consent dialog, or cancel it");
  });
});

describe("a conversation that does not fit", () => {
  test("keeps the newest exchanges word for word and covers the oldest ones with a digest", () => {
    const messages = conversation(10, 1000);
    const plan = planHistory(messages, undefined, 5000, NOW);
    expect(plan.digest).toBeDefined();
    const digest = plan.digest!;
    // Whole exchanges only: the digest ends where an exchange ends, at the message it names.
    expect(digest.count).toBe(16);
    expect(digest.through).toBe(messages[15]!.id);
    expect(messages[digest.count]!.role).toBe("user");
    expect(digest.lines.length + digest.dropped).toBe(digest.count / 2);
    expect(digest.at).toBe(NOW);
    // The newest exchanges are exactly what is left of the conversation, unchanged, and they fit.
    expect(plan.recent).toEqual(turns(messages.slice(digest.count)));
    expect(JSON.stringify(plan.recent).length).toBeLessThanOrEqual(5000);
    expect(plan.recent.at(-1)!.content).toBe(messages.at(-1)!.content);
    // What the digest keeps is the newest of the exchanges it covers.
    expect(digest.lines.at(-1)).toContain('asked "Q8 ');
  });

  test("never cuts an exchange apart, whatever the budget", () => {
    const messages = [...conversation(4, 700), ...exchange(5, 700), message("assistant", "A second part of the same answer", { state: "complete" }), ...conversation(3, 300, 6)];
    // The exchange of Q5 has two assistant messages: it goes to the digest whole or stays whole.
    for (let budget = 100; budget <= 20_000; budget += 137) {
      const { digest, recent } = planHistory(messages, undefined, budget, NOW);
      if (!digest) { expect(recent).toHaveLength(messages.length); continue; }
      expect(messages[digest.count]!.role).toBe("user");
      expect(recent[0]!.role).toBe("user");
      expect(recent).toHaveLength(messages.length - digest.count);
    }
  });

  test("always sends the newest exchange whole, even when it alone is over the budget", () => {
    const giant = [message("user", text("Q-giant", 15_000)), message("assistant", text("A-giant", 40_000), { state: "complete" })];
    const messages = [...conversation(2, 500), ...giant];
    const plan = planHistory(messages, undefined, MIN_HISTORY_CHARS, NOW);
    expect(plan.digest?.count).toBe(4);
    expect(plan.recent.map(turn => turn.content)).toEqual(giant.map(item => item.content));
    // With nothing older to fold, a single exchange is never touched.
    expect(planHistory(giant, undefined, 100, NOW).digest).toBeUndefined();
  });

  test("the digest quotes the start of what was said and invents nothing", () => {
    const messages = [...exchange(1, 1000), ...exchange(2, 1000), ...exchange(3, 1000)];
    const { digest } = planHistory(messages, undefined, 5000, NOW);
    expect(digest!.lines).toHaveLength(1);
    const line = digest!.lines[0]!;
    expect(line.startsWith("- asked \"Q1 ")).toBe(true);
    expect(line).toContain("; answered \"A1 ");
    // Cut with an ellipsis, not carried whole.
    expect(line.length).toBeLessThan(700);
    expect(line).toContain("…");
    expect(line).not.toContain("x".repeat(400));
  });

  test("an answer that never came is said so, and the cards it prepared are counted, never described", () => {
    const messages = [
      message("user", "Delete the Shop pentest"), message("assistant", "Card ready.", { state: "complete", actions: [card({ state: "done", result: "Deleted pentest Shop." })] }),
      message("user", "Hello?"), message("assistant", "", { state: "failed" }),
      ...conversation(3, BIG),
    ];
    const { digest } = planHistory(messages, undefined, ROOMY, NOW);
    expect(digest!.lines[0]).toBe("- asked \"Delete the Shop pentest\"; answered \"Card ready.\"; prepared 1 action card (listed with the cards)");
    expect(digest!.lines[1]).toBe("- asked \"Hello?\"; no answer was given");
    // The state of a card is never in the digest: it changes when the person answers the card.
    expect(digest!.lines.join("\n")).not.toMatch(/done|Deleted|waiting|pending|cancelled/i);
  });

  test("quotes keep their meaning: quotes, line breaks and control characters stay inside the quoted text, and a character is never cut in two", () => {
    const risky = `He said "stop"\nand\ttabs \u0001 ${"😀".repeat(400)}`;
    const messages = [message("user", risky), message("assistant", risky, { state: "complete" }), ...conversation(3, BIG)];
    const { digest } = planHistory(messages, undefined, ROOMY, NOW);
    const line = digest!.lines[0]!;
    expect(line).not.toContain("\n");
    expect(() => chatDigestSchema.parse(digest)).not.toThrow();
    // Both quoted parts read back as the text they quote.
    const quoted = [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(match => JSON.parse(`"${match[1]}"`) as string);
    expect(quoted).toHaveLength(2);
    expect(quoted[0]!.startsWith('He said "stop" and tabs \u0001 ')).toBe(true);
    // No half of a two-unit character is left at a cut.
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(line)).toBe(false);
  });
});

describe("the digest across turns", () => {
  test("only grows: what it covers stays covered and its lines do not change", () => {
    const first = conversation(5, BIG);
    const one = planHistory(first, undefined, ROOMY, NOW).digest!;
    expect(one.count).toBe(8);
    expect(one.dropped).toBe(0);
    const second = [...first, ...conversation(2, BIG, 6)];
    const two = planHistory(second, one, ROOMY, "2026-12-21T10:00:00.000Z").digest!;
    expect(two.count).toBe(12);
    expect(two.lines.slice(0, one.lines.length)).toEqual(one.lines);
    expect(two.lines).toHaveLength(6);
    expect(two.through).toBe(second[11]!.id);
    expect(two.at).toBe("2026-12-21T10:00:00.000Z");
  });

  test("a turn that folds nothing more leaves it exactly as it was, even if the budget has grown since", () => {
    const messages = conversation(5, BIG);
    const one = planHistory(messages, undefined, ROOMY, NOW).digest!;
    const again = planHistory(messages, one, ROOMY, "2030-01-01T00:00:00.000Z");
    expect(again.digest).toEqual(one);
    // A person who later sets a bigger window does not get old messages back in the prompt: the digest is stable.
    const roomy = planHistory(messages, one, MAX_HISTORY_CHARS, "2030-01-01T00:00:00.000Z");
    expect(roomy.digest).toEqual(one);
    expect(roomy.recent).toHaveLength(messages.length - one.count);
  });

  test("a digest that does not belong to the conversation is ignored, and the conversation is read as it is", () => {
    const messages = conversation(6, 600);
    const good = planHistory(messages, undefined, 2500, NOW).digest!;
    const wrongId: ChatDigest = { ...good, through: "elsewhere" };
    const pastEnd: ChatDigest = { ...good, count: messages.length };
    const midExchange: ChatDigest = { ...good, count: good.count + 1, through: messages[good.count]!.id };
    for (const bad of [wrongId, pastEnd, midExchange]) {
      expect(planHistory(messages, bad, 100_000, NOW).digest).toBeUndefined();
      expect(planHistory(messages, bad, 100_000, NOW).recent).toHaveLength(messages.length);
      // Over the budget, it is rebuilt from the messages, to the same result as a first time.
      expect(planHistory(messages, bad, 2500, NOW).digest).toEqual(good);
    }
  });

  test("stays short: the oldest lines are dropped, counted, and the file's limits hold", () => {
    // A thousand tiny exchanges, with a budget that has room for most but not all of them word for word.
    const messages = Array.from({ length: 1000 }, (_, index) => [message("user", `q${index}`), message("assistant", `a${index}`, { state: "complete" })]).flat();
    const { digest, recent } = planHistory(messages, undefined, 48_000, NOW);
    expect(digest!.count).toBeGreaterThan(2 * MAX_DIGEST_LINES);
    expect(digest!.lines).toHaveLength(MAX_DIGEST_LINES);
    expect(digest!.dropped).toBe(digest!.count / 2 - MAX_DIGEST_LINES);
    // The newest lines are the ones kept, and the digest is valid for the file.
    const last = digest!.count / 2 - 1;
    expect(digest!.lines.at(-1)).toBe(`- asked "q${last}"; answered "a${last}"`);
    expect(() => chatDigestSchema.parse(digest)).not.toThrow();
    expect(renderHistory({ recent, digest, cards: [], omittedCards: 0 })).toContain(`(${digest!.dropped} older exchanges are no longer listed.)`);
    // Long lines are cut down by their size as well: the digest takes a quarter of the budget at most.
    const long = Array.from({ length: 120 }, (_, index) => exchange(index, 3000)).flat();
    const bounded = planHistory(long, undefined, MIN_HISTORY_CHARS, NOW).digest!;
    expect(bounded.lines.length).toBeGreaterThan(1);
    expect(bounded.lines.join("\n").length).toBeLessThanOrEqual(MIN_HISTORY_CHARS * 0.25);
    expect(bounded.lines.length + bounded.dropped).toBe(bounded.count / 2);
  });

  test("the schema and the module agree on how many lines a digest may hold", () => {
    const lines = Array.from({ length: MAX_DIGEST_LINES }, () => "- a");
    expect(chatDigestSchema.safeParse({ count: 2, through: "m", lines, dropped: 0, at: NOW }).success).toBe(true);
    expect(chatDigestSchema.safeParse({ count: 2, through: "m", lines: [...lines, "- b"], dropped: 0, at: NOW }).success).toBe(false);
  });
});

describe("action cards stay outside the digest", () => {
  /** Ten exchanges in which the first prepared the given cards; the budget leaves room for only the last two. */
  const withCardFirst = (first: ChatAction[]) => [...exchange(1, 800, first), ...conversation(9, 800, 2)];

  test("a card of a shortened message is listed ahead of the digest, in the state it has now", () => {
    const messages = withCardFirst([consentCard()]);
    const plan = planHistory(messages, undefined, 4000, NOW);
    expect(plan.digest!.count).toBeGreaterThanOrEqual(2);
    expect(plan.cards).toHaveLength(1);
    expect(plan.cards[0]).toContain("- Start a run of Shop: waiting for the user to confirm authorization in the consent dialog, or cancel it");
    // The authorization the card carries is part of the card and is never shortened.
    expect(plan.cards[0]).toContain("hosts: shop.example.com, api.example.com");
    expect(plan.cards[0]).toContain('authorizer named on the card: "Kartik"');
    expect(plan.cards[0]).toContain('reference "ticket 12"');
    const prompt = renderHistory(plan);
    expect(prompt.indexOf("[Action cards from the shortened messages]")).toBeGreaterThan(-1);
    expect(prompt.indexOf("[Action cards from the shortened messages]")).toBeLessThan(prompt.indexOf("[Digest of the shortened messages]"));
    expect(prompt.indexOf("[Digest of the shortened messages]")).toBeLessThan(prompt.indexOf("[Latest messages, word for word]"));
  });

  test("a card answered after the digest was written shows its new state, and the digest is not touched", () => {
    const pending = card();
    const messages = withCardFirst([pending]);
    const before = planHistory(messages, undefined, 4000, NOW);
    expect(before.cards[0]).toBe("- Delete pentest Shop: waiting for the user to run or cancel it");
    // The person runs the card later; the chat file's digest is the same one.
    pending.state = "done";
    pending.result = "Deleted pentest Shop.";
    const after = planHistory(messages, before.digest, 4000, "2031-01-01T00:00:00.000Z");
    expect(after.digest).toEqual(before.digest);
    expect(after.cards[0]).toBe("- Delete pentest Shop: done (Deleted pentest Shop.)");
    delete pending.result;
    for (const state of ["cancelled", "expired", "failed"] as const) {
      pending.state = state;
      expect(planHistory(messages, before.digest, 4000, NOW).cards[0]).toBe(`- Delete pentest Shop: ${state}`);
    }
  });

  test("a long result is cut in the list ahead of the digest, but the card's state and title are not", () => {
    const messages = withCardFirst([card({ state: "done", result: "R".repeat(2000) })]);
    const line = planHistory(messages, undefined, 4000, NOW).cards[0]!;
    expect(line.startsWith("- Delete pentest Shop: done (")).toBe(true);
    expect(line.length).toBeLessThan(400);
  });

  test("a card of a message that is still sent word for word stays with that message, as before", () => {
    const messages = [...conversation(4, 800), ...exchange(5, 300, [card()])];
    const plan = planHistory(messages, undefined, 3000, NOW);
    expect(plan.digest).toBeDefined();
    expect(plan.cards).toEqual([]);
    expect(plan.recent.at(-1)!.content).toContain("[Action cards]\n- Delete pentest Shop: waiting for the user to run or cancel it");
    expect(renderHistory(plan)).not.toContain("[Action cards from the shortened messages]");
  });

  test("however many there are, a card still waiting is never left out; only old finished ones are", () => {
    const finished = Array.from({ length: 60 }, (_, index) => card({ id: `f${index}`, title: `Finished ${index}`, state: "done", result: "ok" }));
    const waiting = card({ id: "w1", title: "Still waiting" });
    const messages = [...exchange(1, 800, [waiting, ...finished.slice(0, 30)]), ...exchange(2, 800, finished.slice(30)), ...conversation(8, 800, 3)];
    const plan = planHistory(messages, undefined, 3000, NOW);
    expect(plan.digest!.count).toBeGreaterThanOrEqual(4);
    expect(plan.cards).toHaveLength(40);
    expect(plan.cards.join("\n")).toContain("- Still waiting: waiting for the user to run or cancel it");
    expect(plan.omittedCards).toBe(21);
    // The newest finished cards are the ones kept.
    expect(plan.cards.at(-1)).toContain("Finished 59");
    expect(plan.cards.join("\n")).not.toContain("Finished 0:");
    expect(renderHistory(plan)).toContain("(21 older finished cards are not listed.)");
    // With more cards waiting than the list holds, every one of them is listed.
    const many = Array.from({ length: 55 }, (_, index) => card({ id: `p${index}`, title: `Waiting ${index}` }));
    const crowded = planHistory([...exchange(1, 800, many), ...conversation(8, 800, 2)], undefined, 3000, NOW);
    expect(crowded.cards).toHaveLength(55);
    expect(crowded.omittedCards).toBe(0);
  });

  test("the cards of a conversation with no shortened message are not listed ahead of anything", () => {
    const plan = planHistory([...exchange(1, 300, [card()]), ...exchange(2, 300)], undefined, DEFAULT_HISTORY_CHARS, NOW);
    expect(plan.cards).toEqual([]);
    // The list is part of the answer's turn, which the prompt carries as JSON.
    expect(plan.recent[1]!.content).toContain("[Action cards]\n- Delete pentest Shop");
    expect(renderHistory(plan)).toContain(JSON.stringify("[Action cards]\n- Delete pentest Shop").slice(1, -1));
  });
});
