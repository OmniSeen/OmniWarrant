import type { ChatAction, ChatDigest, ChatMessage } from "../shared/chat";
import { frameData } from "../providers/data-frame";

/*
 * What the Assistant is given of the conversation so far.
 *
 * The chat file keeps every message, word for word, and the dashboard shows them all. What changes is the model's view: sending the
 * whole conversation with every message would one day outgrow the model's window, and would make every later answer cost more.
 * So the newest exchanges are sent word for word, up to a budget of characters drawn from the model's window, and the oldest
 * exchanges are replaced by a short digest (one line each) kept in the chat file, under `digest`, so that the person can see what
 * the Assistant was given. Nothing here calls a model: the digest quotes the start of what was said and invents nothing.
 *
 * Three rules hold wherever the line falls:
 *  - An exchange (a question, its answer and the answer's action cards) is never split. The chat stores no tool calls or results, and
 *    the rounds of one answer stay inside one model run where each call keeps its result; the unit that could be cut apart here is
 *    the answer and its question, so they are shortened together or not at all.
 *  - An action card is never summarized. The digest has no word about a card's state, which changes when the person answers it;
 *    the cards of the shortened messages are listed ahead of everything else, in the state they have now, read from the cards.
 *  - The newest exchange is always sent whole.
 */

/** Characters of conversation sent word for word when nothing says how big the model's window is (about 13,000 tokens). */
export const DEFAULT_HISTORY_CHARS = 40_000;
export const MIN_HISTORY_CHARS = 8_000;
export const MAX_HISTORY_CHARS = 120_000;
/** The share of the window the conversation may take; the rest is for the instructions, the overview, what the tools return and the answer. */
export const HISTORY_WINDOW_SHARE = 0.2;
/** Characters to a token, counted low on purpose: JSON, code and text in other languages take more tokens than English prose. */
export const CHARS_PER_TOKEN = 3;

/** The characters of conversation to send word for word, for a window of this many tokens (unknown when absent). */
export function historyBudget(windowTokens?: number): number {
  if (windowTokens === undefined || !Number.isFinite(windowTokens) || windowTokens <= 0) return DEFAULT_HISTORY_CHARS;
  return Math.min(MAX_HISTORY_CHARS, Math.max(MIN_HISTORY_CHARS, Math.round(windowTokens * HISTORY_WINDOW_SHARE * CHARS_PER_TOKEN)));
}

/** The digest takes at most this share of the budget, this many characters and this many lines (the file's schema allows 200). */
const DIGEST_SHARE = 0.25;
const MAX_DIGEST_CHARS = 12_000;
export const MAX_DIGEST_LINES = 200;
/** The characters the lines of a digest may take, for a budget. */
export const digestBudget = (budget: number): number => Math.min(MAX_DIGEST_CHARS, Math.floor(budget * DIGEST_SHARE));
/** How much of a question and of an answer a digest line quotes. Answers open with their one-line takeaway. */
const QUESTION_CHARS = 200;
const ANSWER_CHARS = 320;
/** The cards listed ahead of a shortened conversation: cards still waiting are always listed; finished ones, the newest first, up to this many. */
const MAX_CARD_LINES = 40;
const CARD_RESULT_CHARS = 300;
const MAX_CARD_HOSTS = 5;

export interface HistoryTurn { role: string; content: string }

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** At most `limit` characters, ending in an ellipsis when cut, and never in the middle of a character made of two units. */
function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

const waiting = (action: ChatAction) => action.consent ? "waiting for the user to confirm authorization in the consent dialog, or cancel it" : "waiting for the user to run or cancel it";

/** One card as the model reads it: what it does, and what has become of it. */
export function cardLine(action: ChatAction, resultChars?: number): string {
  const kept = action.result ? (resultChars ? clip(action.result, resultChars) : action.result) : "";
  // An MCP server's answer is text someone else wrote, so it keeps its data frame in the conversation too.
  const result = !kept ? "" : action.tool === "use_mcp_tool" ? ` (the server answered:\n${frameData(kept, "mcp-server")})` : ` (${kept})`;
  return `- ${action.title}: ${action.state === "pending" ? waiting(action) : action.state}${result}`;
}

/** A card in the list that stands ahead of a shortened conversation: its line, and the authorization it carries, which is never shortened. */
function headCardLine(action: ChatAction): string {
  const line = cardLine(action, CARD_RESULT_CHARS);
  const consent = action.consent;
  if (!consent) return line;
  const hosts = consent.targets.slice(0, MAX_CARD_HOSTS).map(host => clip(host, 200));
  const more = consent.targets.length > MAX_CARD_HOSTS ? ` and ${consent.targets.length - MAX_CARD_HOSTS} more` : "";
  const reference = consent.reference.trim() ? `; reference ${JSON.stringify(clip(consent.reference.trim(), 120))}` : "";
  return `${line} [hosts: ${hosts.join(", ")}${more}; authorizer named on the card: ${JSON.stringify(clip(consent.authorizedBy, 120))}${reference}]`;
}

/** An assistant turn as the model sees it later: its answer plus what happened to its action cards. */
export function withActions(message: ChatMessage): string {
  const actions = (message.actions ?? []).map(action => cardLine(action));
  return actions.length ? `${message.content}\n\n[Action cards]\n${actions.join("\n")}` : message.content;
}

/** The turns of a run of messages that the model reads: those with words or cards. */
function turnsOf(messages: readonly ChatMessage[]): HistoryTurn[] {
  return messages.filter(message => message.content.trim() || message.actions?.length).map(message => ({ role: message.role, content: withActions(message) }));
}

/** What a run of messages takes in the prompt, as JSON. */
const sizeOf = (messages: readonly ChatMessage[]) => turnsOf(messages).reduce((total, turn) => total + JSON.stringify(turn).length + 1, 0);

/** Splits messages into exchanges: each starts at a question and holds the answers that follow it. */
function exchanges(messages: readonly ChatMessage[], from: number): ChatMessage[][] {
  const groups: ChatMessage[][] = [];
  for (const message of messages.slice(from)) {
    const group = groups.at(-1);
    if (message.role === "user" || !group) groups.push([message]); else group.push(message);
  }
  return groups;
}

/** One line for an exchange: the start of the question and of the answer, quoted, and how many cards the answer prepared. */
function digestLine(group: readonly ChatMessage[]): string {
  const answers = group.filter(message => message.role === "assistant");
  const asked = oneLine(group.find(message => message.role === "user")?.content ?? "");
  const reply = oneLine(answers.map(message => message.content).filter(content => content.trim()).at(-1) ?? "");
  const cards = answers.reduce((total, message) => total + (message.actions?.length ?? 0), 0);
  const parts = [`asked ${JSON.stringify(clip(asked, QUESTION_CHARS))}`, reply ? `answered ${JSON.stringify(clip(reply, ANSWER_CHARS))}` : "no answer was given"];
  if (cards) parts.push(`prepared ${cards} action card${cards === 1 ? "" : "s"} (listed with the cards)`);
  return `- ${parts.join("; ")}`;
}

/** A saved digest that still fits the conversation: it ends at the message it names, with a question after it. Otherwise it is ignored. */
function usable(saved: ChatDigest | undefined, messages: readonly ChatMessage[]): saved is ChatDigest {
  return !!saved && saved.count < messages.length && messages[saved.count - 1]?.id === saved.through && messages[saved.count]?.role === "user";
}

/** The cards of these messages, as lines. Cards still waiting or running are never left out; of the others the newest are kept. */
function cardLines(messages: readonly ChatMessage[]): { lines: string[]; omitted: number } {
  const all = messages.flatMap(message => message.actions ?? []);
  if (all.length <= MAX_CARD_LINES) return { lines: all.map(headCardLine), omitted: 0 };
  const open = (action: ChatAction) => action.state === "pending" || action.state === "running";
  const keep = new Set(all.filter(open));
  for (let index = all.length - 1; index >= 0 && keep.size < MAX_CARD_LINES; index--) keep.add(all[index]!);
  return { lines: all.filter(action => keep.has(action)).map(headCardLine), omitted: all.length - keep.size };
}

export interface HistoryPlan {
  /** What the model gets word for word, oldest first. */
  recent: HistoryTurn[];
  /** Stands for the messages before `recent`; to be saved in the chat file. Absent while nothing has been left out. */
  digest: ChatDigest | undefined;
  /** The cards of the shortened messages, in the state they have now. */
  cards: string[];
  /** Finished cards left out of `cards` because there were more than it lists. */
  omittedCards: number;
}

/**
 * Decides what the model gets of `messages` (the conversation before the new question). `saved` is the digest the chat file already
 * holds: messages it covers stay covered, so the digest only ever grows, and its text stays the same from one turn to the next.
 * Exchanges are folded into it, oldest first, until what is left fits `budget`; the newest exchange is never folded. The lines of
 * the digest are held to `digestChars`, which follows the budget unless a second try, with a smaller budget, keeps the first one's.
 */
export function planHistory(messages: readonly ChatMessage[], saved: ChatDigest | undefined, budget: number, now: string, digestChars = digestBudget(budget)): HistoryPlan {
  const kept = usable(saved, messages) ? saved : undefined;
  const groups = exchanges(messages, kept?.count ?? 0);
  const sizes = groups.map(sizeOf);
  let total = sizes.reduce((sum, size) => sum + size, 0), folded = 0;
  while (total > budget && folded < groups.length - 1) total -= sizes[folded++]!;

  let digest = kept;
  if (folded > 0) {
    const covered = groups.slice(0, folded);
    const count = (kept?.count ?? 0) + covered.reduce((sum, group) => sum + group.length, 0);
    const lines = [...(kept?.lines ?? []), ...covered.map(digestLine)];
    let dropped = kept?.dropped ?? 0;
    // The digest stays short too: the oldest lines go first, and the Assistant is told how many.
    let size = lines.reduce((sum, line) => sum + line.length + 1, 0);
    while (lines.length > 1 && (size > digestChars || lines.length > MAX_DIGEST_LINES)) { size -= lines.shift()!.length + 1; dropped += 1; }
    digest = { count, through: messages[count - 1]!.id, lines, dropped, at: now };
  }

  const shortened = digest ? cardLines(messages.slice(0, digest.count)) : { lines: [], omitted: 0 };
  return { recent: groups.slice(folded).flatMap(turnsOf), digest, cards: shortened.lines, omittedCards: shortened.omitted };
}

/**
 * The conversation as it goes into the prompt. While nothing has been left out it is exactly what it always was: the whole
 * conversation, as a list. Once something has, the cards come first, then the digest, then the newest messages word for word.
 */
export function renderHistory(plan: HistoryPlan): string {
  const { digest } = plan;
  if (!digest) return plan.recent.length ? `Conversation so far: ${JSON.stringify(plan.recent)}` : "";
  const sections = [`Conversation so far. It is long: its oldest ${digest.count} messages are shortened below, and the latest exchanges follow word for word.`];
  if (plan.cards.length) {
    const omitted = plan.omittedCards ? `\n(${plan.omittedCards} older finished card${plan.omittedCards === 1 ? " is" : "s are"} not listed.)` : "";
    sections.push(`[Action cards from the shortened messages] Their state right now. Only this list says what became of them; the digest does not.\n${plan.cards.join("\n")}${omitted}`);
  }
  const dropped = digest.dropped ? `(${digest.dropped} older exchange${digest.dropped === 1 ? " is" : "s are"} no longer listed.)\n` : "";
  sections.push(`[Digest of the shortened messages] Oldest first. It says what was discussed, not what is true now: use the tools for facts.\n${dropped}${digest.lines.join("\n")}`);
  if (plan.recent.length) sections.push(`[Latest messages, word for word] ${JSON.stringify(plan.recent)}`);
  return sections.join("\n\n");
}
