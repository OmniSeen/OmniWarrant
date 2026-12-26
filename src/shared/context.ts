import { z } from "zod";
import { fill, formatNumber, msg, say } from "./i18n-mark";
import { canRunPentests, customRefId, isCliProgram, isCustomRef, providerIds, type CustomEndpoint, type PentestApi, type ProviderRef } from "./providers";

/**
 * How much conversation a pentest's model takes, and whether the conversation is shortened when it nears that size.
 * Set per provider (the provider's own card in Settings), read when a pentest run starts, and sent to the engine in the
 * engagement's model block as `context_window_tokens` and `compaction` (src/harnesses/pentest/pentests.ts; the engine
 * reads them in src/harnesses/pentest/engine/src/ph4/context.py and writes the values it used to the run's journal).
 */

/** A context window is entered in thousands of tokens, from this to this. */
export const MIN_CONTEXT_WINDOW_K = 32;
export const MAX_CONTEXT_WINDOW_K = 1000;
/** What the engine uses when nothing names a window (LoopConfig.context_window_tokens in engine/src/ph4/loop.py). */
export const ENGINE_WINDOW_TOKENS = 1_050_000;
/** Compaction starts when the conversation reaches this share of the window (LoopConfig.compaction_ratio). */
export const COMPACTION_RATIO = 0.85;
/** Where the engine's own compaction begins, on an endpoint with none: old command outputs are cleared from this share of the window (context.py CLEAR_RATIO). */
export const CLEARING_RATIO = 0.6;
/** The window of a Claude Code or Codex model whose program does not say it. */
export const CLI_WINDOW_K = 200;

export const compactionChoices = ["auto", "off"] as const;
export type CompactionChoice = (typeof compactionChoices)[number];

/** One provider's choices. A key that is missing means "the provider's default" (contextDefaults). */
export const providerContextSchema = z.object({
  windowK: z.number().int().min(MIN_CONTEXT_WINDOW_K, fill(msg("The context window is at least {min}K."), { min: MIN_CONTEXT_WINDOW_K })).max(MAX_CONTEXT_WINDOW_K, fill(msg("The context window is at most {max}K."), { max: MAX_CONTEXT_WINDOW_K })).optional(),
  compaction: z.enum(compactionChoices).optional(),
}).strict();
export type ProviderContext = z.infer<typeof providerContextSchema>;

/** Up to this many providers may hold a choice: the built-in ones and every custom endpoint. */
const MAX_CONTEXT_ENTRIES = providerIds.length + 20;
const providerRefKey = z.string().refine(value => (providerIds as readonly string[]).includes(value) || isCustomRef(value), msg("Unknown provider."));
/** The choices of every provider that has any, keyed by provider ref (`openai`, `morph`, `custom:<endpoint id>`). */
export const providerContextsSchema = z.record(providerRefKey, providerContextSchema)
  .refine(map => Object.keys(map).length <= MAX_CONTEXT_ENTRIES, msg("Too many providers have a context setting."));
export type ProviderContexts = z.infer<typeof providerContextsSchema>;

/**
 * What a provider gets when the person has not chosen. OpenAI's own API compacts the conversation on its side, and
 * its default model (gpt-5-mini) takes 400K tokens, so it starts with both. Every other provider starts as it always
 * did: no compaction, and the engine's own window (nothing is sent), because OmniWarrant cannot know what a gateway
 * or a model on this machine supports.
 */
export function contextDefaults(ref: ProviderRef, modelWindow?: number): { windowK?: number; compaction: CompactionChoice } {
  if (ref === "openai") return { windowK: 400, compaction: "auto" };
  // Claude Code and Codex say what each model takes: that is the default, and 200K only when the program does not say.
  return isCliProgram(ref) ? { windowK: modelWindow ? windowKOf(modelWindow) : CLI_WINDOW_K, compaction: "auto" } : { compaction: "off" };
}

/** A model's window in thousands, inside what a person may enter. */
export function windowKOf(tokens: number): number {
  return Math.min(MAX_CONTEXT_WINDOW_K, Math.max(MIN_CONTEXT_WINDOW_K, Math.floor(tokens / 1000)));
}

/** What a run on this provider asks the engine for. */
export interface RunContext {
  /** The window in tokens. Absent when nothing names one: the engine then uses ENGINE_WINDOW_TOKENS. */
  windowTokens?: number;
  compaction: boolean;
}

export function runContext(ref: ProviderRef, contexts: ProviderContexts | undefined, modelWindow?: number): RunContext {
  const saved = contexts?.[ref];
  const defaults = contextDefaults(ref, modelWindow);
  const windowK = saved?.windowK ?? defaults.windowK;
  return {
    ...(windowK !== undefined ? { windowTokens: windowK * 1000 } : {}),
    compaction: canCompact(ref) && (saved?.compaction ?? defaults.compaction) === "auto",
  };
}

/**
 * Whether the conversation can be shortened on this provider. It cannot on Anthropic's API: Claude's thinking is signed, and is only
 * valid in a conversation that is left exactly as it was, so the engine clears nothing there and does not use the API's own
 * compaction (engine/src/ph4/anthropic_compat.py). A run on it never asks the engine to compact.
 */
export function canCompact(ref: ProviderRef): boolean {
  return ref !== "anthropic";
}

/** The window as a person reads it: 128000 is "128K", 1050000 is "1,050K". */
export function windowLabel(tokens: number): string {
  return `${formatNumber(Math.round(tokens / 1000))}K`;
}

/**
 * Reads what a person typed in the window field. Empty means the provider's default. Anything but a whole number of
 * thousands inside the limits is refused with the reason, so it is never saved.
 */
export function parseWindowK(text: string): { windowK?: number; error?: string } {
  const trimmed = text.trim();
  if (!trimmed) return {};
  const typed = trimmed.replace(/\s*k$/i, "");
  if (!/^\d{1,7}$/.test(typed)) return { error: say("Enter a whole number of thousands of tokens, from {min} to {max}, or leave it empty for the default.", { min: MIN_CONTEXT_WINDOW_K, max: MAX_CONTEXT_WINDOW_K }) };
  const windowK = Number(typed);
  if (windowK < MIN_CONTEXT_WINDOW_K || windowK > MAX_CONTEXT_WINDOW_K) return { error: say("The context window is from {min}K to {max}K.", { min: MIN_CONTEXT_WINDOW_K, max: MAX_CONTEXT_WINDOW_K }) };
  return { windowK };
}

/**
 * What leaving the window field does, given what is typed and the window already saved: a refusal with its reason, the value to save
 * (null: back to the provider's default), or nothing when the field says what is already saved.
 */
export function windowEdit(text: string, saved: number | undefined): { error: string } | { save: number | null } | undefined {
  const parsed = parseWindowK(text);
  if (parsed.error) return { error: parsed.error };
  return parsed.windowK === saved ? undefined : { save: parsed.windowK ?? null };
}

/**
 * The patch that saves one provider's choices: every provider's other entries stay as they are, and an entry that
 * has nothing left in it is removed, so that "the default" is never written down as if it were a choice.
 */
export function withProviderContext(contexts: ProviderContexts | undefined, ref: ProviderRef, change: { windowK?: number | null; compaction?: CompactionChoice | null }): ProviderContexts {
  const next: ProviderContext = { ...contexts?.[ref] };
  if (change.windowK === null) delete next.windowK;
  else if (change.windowK !== undefined) next.windowK = change.windowK;
  if (change.compaction === null) delete next.compaction;
  else if (change.compaction !== undefined) next.compaction = change.compaction;
  const { [ref]: _old, ...others } = contexts ?? {};
  return Object.keys(next).length ? { ...others, [ref]: next } : others;
}

/** Choices for custom endpoints that no longer exist are dropped, so a removed endpoint leaves nothing behind. */
export function pruneProviderContexts(contexts: ProviderContexts | undefined, endpointIds: readonly string[]): ProviderContexts | undefined {
  if (!contexts) return contexts;
  const kept = Object.fromEntries(Object.entries(contexts).filter(([ref]) => !isCustomRef(ref) || endpointIds.includes(ref.slice("custom:".length))));
  return Object.keys(kept).length === Object.keys(contexts).length ? contexts : kept;
}

/** The providers whose card has these settings: the ones that can run a pentest, and every custom endpoint. */
export function canSetContext(ref: ProviderRef): boolean {
  return canRunPentests(ref);
}

/** Which API a provider is spoken to through, as a pentest uses it. Undefined for a provider that cannot run one. */
export function providerApi(ref: ProviderRef, endpoints: readonly Pick<CustomEndpoint, "id" | "api">[] = []): PentestApi | undefined {
  if (ref === "openai") return "responses";
  if (ref === "anthropic") return "anthropic_messages";
  if (ref === "morph") return "chat_completions";
  if (isCliProgram(ref)) return "cli";
  return isCustomRef(ref) ? endpoints.find(endpoint => endpoint.id === customRefId(ref))?.api : undefined;
}

/** Who shortens the conversation: the provider's own API (Responses), OmniWarrant (clearing old command outputs, then summarizing the earlier part), or nobody (Anthropic). */
export function compactionMethod(api: PentestApi): "provider" | "local" | "none" {
  return api === "responses" ? "provider" : api === "chat_completions" || api === "cli" ? "local" : "none";
}

/** The window and the compaction a run on this provider will use, in words, saying which are the provider's defaults. */
export function contextSummary(ref: ProviderRef, contexts: ProviderContexts | undefined, modelWindow?: number): string {
  const saved = contexts?.[ref];
  const resolved = runContext(ref, contexts, modelWindow);
  const window = resolved.windowTokens === undefined
    ? say("Context window {size} (the engine's default)", { size: windowLabel(ENGINE_WINDOW_TOKENS) })
    : saved?.windowK === undefined
      ? say("Context window {size} (default)", { size: windowLabel(resolved.windowTokens) })
      : say("Context window {size}", { size: windowLabel(resolved.windowTokens) });
  const compaction = saved?.compaction === undefined
    ? (resolved.compaction ? say("compaction automatic (default)") : say("compaction off (default)"))
    : (resolved.compaction ? say("compaction automatic") : say("compaction off"));
  return say("{window}, {compaction}.", { window, compaction });
}

/** What compaction does for this provider, in a sentence, so the person knows who shortens the conversation and when. */
export function compactionNote(ref: ProviderRef, endpoints: readonly Pick<CustomEndpoint, "id" | "api">[], contexts: ProviderContexts | undefined, modelWindow?: number): string {
  if (!canCompact(ref)) return say("Compaction is not available on Anthropic's API: the conversation is never shortened, because Claude's earlier thinking is only valid in a conversation that is left as it was. A smaller window still lowers how much one command's output may carry.");
  const resolved = runContext(ref, contexts, modelWindow);
  if (!resolved.compaction) return say("Compaction is off: nothing shortens the conversation, so a long pentest can outgrow the model's window. A smaller window still lowers how much one command's output may carry.");
  const percent = Math.round(COMPACTION_RATIO * 100);
  const clearing = Math.round(CLEARING_RATIO * 100);
  const api = providerApi(ref, endpoints);
  return api !== undefined && compactionMethod(api) === "local"
    ? say("This endpoint has no compaction of its own, so OmniWarrant clears the oldest command outputs from what it sends once the conversation reaches {clearing}% of the window, and from {percent}% it also replaces the earlier part of the conversation with a summary. The scope, the rules and the test accounts are written again from the engagement before every request, so a summary never holds them. A request the endpoint refuses as too long is shortened and sent once more. The outputs are cleared only from what is sent: the run's record keeps them in full.", { clearing, percent })
    : say("The provider shortens the conversation itself once it reaches {percent}% of the window. If it refuses the request, the run goes on without compaction and says so.", { percent });
}

/**
 * A warning when the settings would start compaction too late: it is on, but no window is set, so it would start at 85% of the
 * engine's own window, far above what most models take. Undefined when there is nothing to say.
 */
export function contextWarning(ref: ProviderRef, contexts: ProviderContexts | undefined, maxWindow?: number): string | undefined {
  const typed = contexts?.[ref]?.windowK;
  if (typed !== undefined && maxWindow !== undefined && typed * 1000 > maxWindow) return say("This model takes at most {max}K: a larger window would make its requests be refused.", { max: formatNumber(windowKOf(maxWindow)) });
  const resolved = runContext(ref, contexts);
  if (!resolved.compaction || resolved.windowTokens !== undefined) return undefined;
  return say("No window is set, so compaction would start only at {tokens} tokens. Enter your model's own window so it starts in time.", { tokens: formatNumber(Math.floor(ENGINE_WINDOW_TOKENS * COMPACTION_RATIO)) });
}
