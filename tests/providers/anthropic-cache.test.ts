import { describe, expect, test } from "bun:test";
import { CACHE_CONTROL, MAX_BREAKPOINTS, cachedSystem, cachedTools, messageBreakpoints, withBreakpoints, type Message } from "../../src/providers/anthropic-cache";

/*
 * The pieces a Claude request is marked for the provider's prompt cache with. The whole loop, against a stand-in for the
 * provider's cache, is in tests/providers/anthropic.test.ts; these are the rules each piece keeps by itself.
 */

const MARK = { cache_control: { type: "ephemeral" } } as const;

describe("the tool list and the system prompt", () => {
  test("a breakpoint ends the tool list, and no other tool carries one", () => {
    const tools = [{ name: "a" }, { name: "b" }, { name: "c" }];
    expect(cachedTools(tools)).toEqual([{ name: "a" }, { name: "b" }, { name: "c", ...MARK }]);
    expect(cachedTools([{ name: "only" }])).toEqual([{ name: "only", ...MARK }]);
    expect(cachedTools([])).toEqual([]);
    expect(CACHE_CONTROL).toEqual(MARK.cache_control);
  });

  test("the tools themselves are not changed, so a list built once is the same list on every round", () => {
    const tools = [{ name: "a" }, { name: "b" }];
    cachedTools(tools);
    cachedTools(tools);
    expect(tools).toEqual([{ name: "a" }, { name: "b" }]);
    expect(JSON.stringify(cachedTools(tools))).toBe(JSON.stringify(cachedTools(tools)));
  });

  test("the system prompt becomes one text block that ends a cached prefix", () => {
    expect(cachedSystem("Review the code.")).toEqual([{ type: "text", text: "Review the code.", ...MARK }]);
  });

  test("a system prompt with no text cannot be cached and is sent as it was, not refused", () => {
    expect(cachedSystem("")).toBe("");
    expect(cachedSystem("  \n ")).toBe("  \n ");
  });
});

describe("which messages end a cached prefix", () => {
  const round = (step: number, steps: number, length: number, written?: number, allowTools = true) =>
    messageBreakpoints({ step, steps, allowTools, length, ...(written === undefined ? {} : { written }) });

  test("the first round marks the task prompt, so the second can read it", () => {
    expect(round(0, 4, 1)).toEqual([0]);
  });

  test("each later round reads where the round before it ended and marks its own end", () => {
    expect(round(1, 4, 3, 0)).toEqual([0, 2]);
    expect(round(2, 4, 5, 2)).toEqual([2, 4]);
  });

  test("a checkpoint message that follows the results is part of the end", () => {
    expect(round(2, 4, 6, 2)).toEqual([2, 5]);
  });

  test("the round before the last only reads: no round after it can read what it would write", () => {
    expect(round(3, 4, 7, 4)).toEqual([4]);
    expect(round(1, 2, 3, 0)).toEqual([0]);
  });

  test("the last round takes the tools away, which makes the provider ignore the entries of the conversation, so it marks nothing in it", () => {
    expect(round(4, 4, 9, 6)).toEqual([]);
    expect(round(2, 2, 5, 2)).toEqual([]);
    expect(round(0, 0, 1)).toEqual([]);
  });

  test("a run with one round of tools has nothing in its messages that a later request could read", () => {
    expect(round(0, 1, 1)).toEqual([]);
    expect(round(1, 1, 3)).toEqual([]);
  });

  test("a pass with no tools to call answers at once, and nothing follows it", () => {
    expect(round(0, 4, 1, undefined, false)).toEqual([]);
    expect(round(0, 0, 1, undefined, false)).toEqual([]);
  });

  test("a mark that does not point into the conversation is not made", () => {
    expect(round(1, 4, 3, 7)).toEqual([2]);
    expect(round(1, 4, 3, -1)).toEqual([2]);
    expect(round(1, 4, 3, 2)).toEqual([2]);
    expect(round(1, 4, 3, 0.5)).toEqual([2]);
    expect(round(0, 4, 0)).toEqual([]);
  });

  test("with the tools and the system prompt, no request of any run is over the provider's limit", () => {
    for (let steps = 0; steps <= 30; steps++) {
      let length = 1, written: number | undefined;
      for (let step = 0; step <= steps; step++) {
        // The checkpoints the client adds before a request.
        if (step > 0 && (step === Math.floor(steps * 0.75) || step === steps - 1)) length++;
        const marks = messageBreakpoints({ step, steps, allowTools: true, length, ...(written === undefined ? {} : { written }) });
        expect(new Set(marks).size).toBe(marks.length);
        expect(marks.every(mark => mark >= 0 && mark < length)).toBe(true);
        expect(2 + marks.length).toBeLessThanOrEqual(MAX_BREAKPOINTS);
        written = marks.includes(length - 1) ? length - 1 : undefined;
        length += 2;
      }
    }
  });
});

describe("marking the conversation as it is sent", () => {
  const history = (): Message[] => [
    { role: "user", content: "Review the project." },
    { role: "assistant", content: [{ type: "thinking", thinking: "Look at the routes.", signature: "signed" }, { type: "tool_use", id: "a", name: "read_file", input: { path: "app.ts", start: 1 } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "one" }, { type: "tool_result", tool_use_id: "b", content: "two" }] },
    { role: "user", content: "Checkpoint: two rounds remain." },
  ];

  test("the last block of each marked message carries the marker, and the rest of the conversation is as it was", () => {
    const messages = history();
    const sent = withBreakpoints(messages, [0, 2]);
    expect(sent[0]).toEqual({ role: "user", content: [{ type: "text", text: "Review the project.", ...MARK }] });
    expect(sent[1]).toBe(messages[1]!);
    expect(sent[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "one" }, { type: "tool_result", tool_use_id: "b", content: "two", ...MARK }] });
    expect(sent[3]).toBe(messages[3]!);
    expect(sent).toHaveLength(messages.length);
  });

  test("the conversation itself is never marked, so the next request starts from an unmarked one", () => {
    const messages = history();
    withBreakpoints(messages, [0, 2, 3]);
    expect(messages).toEqual(history());
    expect(typeof messages[0]!.content).toBe("string");
    expect(JSON.stringify(messages)).not.toContain("cache_control");
  });

  test("no marks leave the conversation as it was, and a mark outside it marks nothing", () => {
    const messages = history();
    expect(withBreakpoints(messages, [])).toEqual(messages);
    expect(withBreakpoints(messages, [9, -1])).toEqual(messages);
  });

  test("a block that cannot end a cached prefix is left alone: thinking, a text with no text, a message with nothing in it", () => {
    const messages: Message[] = [
      { role: "user", content: [{ type: "thinking", thinking: "x", signature: "y" }] },
      { role: "user", content: [{ type: "redacted_thinking", data: "x" }] },
      { role: "user", content: "   " },
      { role: "user", content: [{ type: "text", text: "" }] },
      { role: "user", content: [{ type: "text" }] },
      { role: "user", content: [] },
    ];
    const sent = withBreakpoints(messages, [0, 1, 2, 3, 4, 5]);
    for (const [index, message] of sent.entries()) expect(message).toBe(messages[index]!);
  });
});
