/*
 * Prompt caching for the Anthropic Messages API.
 *
 * A scan agent sends the same instructions, the same tool list and a conversation that only grows at its end on every
 * round of its tool loop. The provider can keep that prefix for a few minutes and bill reading it again at a fraction
 * of the price of reading it new, but only a prefix it was told to keep: a block with `cache_control` ends one, and an
 * entry matches only when everything before that block (the tools, then the system prompt, then the messages, in that
 * order) is the same as when the entry was written. Three rules follow, and the code below keeps them:
 *
 *   1. Nothing before a marked block changes from one round to the next. The tool list and the system prompt are built
 *      once per run and the conversation is only appended to. Markers go on a copy of the conversation made when a
 *      request is sent, never into the stored history: a marker left behind there would be one more breakpoint on every
 *      later request, and the provider refuses a request with more than four.
 *   2. A marker costs a write (a quarter more than plain input) wherever no entry exists yet, so it goes only where a
 *      later request can read it. The last round of a run takes the tools away (`tool_choice: none`), and the provider
 *      ignores the conversation entries written before a change of tool choice (its tool and system entries stay
 *      valid), so nothing in the messages is marked there, and the round before it only reads.
 *   3. A prompt shorter than the model's minimum (512 to 4,096 tokens, by model) is processed without caching and
 *      without an error. Marking is safe on any prompt; a short one just shows no cache reads.
 *
 * What the provider read from its cache comes back in `usage.cache_read_input_tokens` and what it wrote in
 * `usage.cache_creation_input_tokens`; `AnthropicClient` passes both on (see `onUsage`), and the scan's detail shows
 * the reads (`src/shared/scan-cache.ts`).
 */

/** A content block, as the Messages API takes and returns it. */
export type Block = { type: string; [key: string]: unknown };
export type Message = { role: "user" | "assistant"; content: string | Block[] };

/** The only kind of cache there is: an entry lives five minutes from its last use, and every use renews it. */
export const CACHE_CONTROL = { type: "ephemeral" } as const;

/** The most blocks one request may mark: a fifth is refused. The tools take one, the system prompt one and the messages two. */
export const MAX_BREAKPOINTS = 4;

/** The tool list with a breakpoint after its last definition, so the whole list is one cached prefix. The tools themselves are left as they are. */
export function cachedTools<T extends object>(tools: readonly T[]): (T & { cache_control?: typeof CACHE_CONTROL })[] {
  return tools.map((tool, index) => index === tools.length - 1 ? { ...tool, cache_control: CACHE_CONTROL } : tool);
}

/** The system prompt as one text block that ends a cached prefix. A prompt with no text cannot be cached and is sent as it was. */
export function cachedSystem(text: string): string | Block[] {
  return text.trim() ? [{ type: "text", text, cache_control: CACHE_CONTROL }] : text;
}

/** One request of a run's tool loop, as far as marking its messages is concerned. */
export interface Round {
  /** The round being sent, counted from 0. Round `steps` is the last: it takes the tools away. */
  step: number;
  /** The run's budget of tool rounds. */
  steps: number;
  /** False for a pass that answers at once, with no tools to call: nothing follows it to read what it writes. */
  allowTools: boolean;
  /** How many messages the request holds. */
  length: number;
  /** The message the previous request ended its marked prefix on, when it marked one: where this request reads from. */
  written?: number;
}

/**
 * The messages whose last block carries a breakpoint in the request for `round`, in order.
 *
 * The end of the conversation so far is marked when the next round can read it, which is every round but the last two.
 * The end of what the previous round wrote is marked too, so that the entry is found by position and not by the
 * provider's search backwards for it (it looks 20 blocks back at most). That makes two at most, with one for the tools
 * and one for the system prompt, four in all.
 */
export function messageBreakpoints(round: Round): number[] {
  const { step, steps, allowTools, length, written } = round;
  if (!allowTools || step >= steps || length < 1) return [];
  const marks: number[] = [];
  if (written !== undefined && Number.isInteger(written) && written >= 0 && written < length - 1) marks.push(written);
  if (step <= steps - 2) marks.push(length - 1);
  return marks;
}

/** A block the provider can end a cached prefix on: a thinking block cannot carry the marker, and neither can a text block with no text. */
const canEndPrefix = (block: Block) => block.type !== "thinking" && block.type !== "redacted_thinking" && (block.type !== "text" || (typeof block.text === "string" && block.text.trim() !== ""));

function withBreakpoint(message: Message): Message {
  const blocks: Block[] = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  const last = blocks.at(-1);
  if (!last || !canEndPrefix(last)) return message;
  return { ...message, content: [...blocks.slice(0, -1), { ...last, cache_control: CACHE_CONTROL }] };
}

/**
 * The conversation as it is sent: a copy in which the messages at `marks` end in a marked block. A message that is a
 * plain string becomes one text block, which the provider reads as the same thing. The conversation itself is not touched.
 */
export function withBreakpoints(messages: readonly Message[], marks: readonly number[]): Message[] {
  return messages.map((message, index) => marks.includes(index) ? withBreakpoint(message) : message);
}
