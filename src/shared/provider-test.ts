import { z } from "zod";
import { isCustomRef, providerDefinitions, type ProviderRef } from "./providers";

/**
 * What a connection test found out about a provider, in terms of what a pentest needs of its model: that the endpoint
 * answers, that the model calls a tool the way the engine reads it, and that the final report can be asked for as JSON.
 * The test sends made-up text only (src/providers/connection-test.ts), never anything about a target.
 */

/** Whether the model called the fake `bash` tool. */
export type ToolCallState =
  /** It called bash with one command, the way the engine reads a call. */
  | "recognized"
  /** It answered in text although a tool was offered. */
  | "not-called"
  /** It called a tool, but not as bash with a single command string. */
  | "malformed"
  /** The endpoint refused a request that offers a tool. */
  | "rejected"
  /** The answer held nothing usable: cut off, declined or empty. */
  | "empty"
  /** The endpoint answered, but not in a shape the engine reads. */
  | "unreadable"
  /** Not checked: the endpoint could not be reached or refused the request first. */
  | "unchecked";

/** Whether the JSON schema of the final report was taken. */
export type StructuredState =
  /** The endpoint took the schema and the reply followed it. */
  | "accepted"
  /** The endpoint refused the schema; the engine then sends it in the prompt, and that reply was valid. */
  | "fallback"
  /** The reply held the JSON but with a code fence or other text around it, which the engine's last step does not read. */
  | "unclean"
  /** A reply came but does not follow the schema. */
  | "invalid"
  /** The endpoint refused the schema and there is no way around it. */
  | "rejected"
  /** The answer held nothing usable: cut off, declined or empty. */
  | "empty"
  /** The endpoint answered, but not in a shape the engine reads. */
  | "unreadable"
  /** Not checked. */
  | "unchecked";

export type TestVerdict = "ready" | "limited" | "failed";

export interface ProviderTestResult {
  provider: ProviderRef;
  /** The model that was asked. */
  model: string;
  /** The API the engine would speak to this endpoint. */
  api: "responses" | "chat_completions";
  /** When the test ran (ISO 8601). */
  testedAt: string;
  /** "ready": a pentest has what it needs. "limited": it can work, with a caveat. "failed": a pentest would fail on this. */
  verdict: TestVerdict;
  /** The endpoint answered, even if with an error. False when the connection itself failed. */
  reached: boolean;
  /** How long the first request took to come back whole, in milliseconds. */
  latencyMs?: number;
  /** The model the endpoint says answered, when it says and the name is plain. */
  answeredModel?: string;
  toolCall: ToolCallState;
  structured: StructuredState;
  /** The model's context window in tokens, only when the endpoint's model list reports one. It is never guessed. */
  window?: number;
  /** What the test cost, as the endpoint counted it. */
  tokens?: { input: number; output: number };
  /** What went wrong, in OmniWarrant's own words. Never the provider's text, never a key. */
  problems: string[];
}
export interface ProviderTestResponse { test: ProviderTestResult }

/** The request body of POST /api/providers/<provider>/test. Without a model, the one the provider is set to use. */
export const providerTestInputSchema = z.object({ model: z.string().trim().min(1).max(200).optional() }).strict();

/** The sentence for a provider that cannot be tested. */
export const NOT_TESTABLE = "The connection test is available for OpenAI, Morph and custom endpoints only.";

/** The test cannot start because of how the provider is set up: no key, no model, no endpoint, or a provider that cannot be tested. The message says what to do. */
export class ProviderTestSetupError extends Error {
  constructor(message: string) { super(message); this.name = "ProviderTestSetupError"; }
}

/** The API providers a connection test knows how to speak to. Anthropic's Messages API is not one of them yet: a pentest can run on it, but it is not tested here. */
const TESTABLE_PROVIDERS: readonly string[] = ["openai", "morph"];

/** Only a provider that can run a pentest is tested, since the test asks what a pentest needs of its model. */
export function canTestProvider(ref: string): boolean {
  if (isCustomRef(ref)) return true;
  return TESTABLE_PROVIDERS.includes(ref) && Object.hasOwn(providerDefinitions, ref) && (providerDefinitions as Record<string, { pentests: boolean }>)[ref]!.pentests;
}

/** "320 ms" below ten seconds, then "12.3 s". */
export function formatLatency(ms: number): string {
  const rounded = Math.max(0, Math.round(ms));
  return rounded < 10_000 ? `${rounded} ms` : `${(rounded / 1000).toFixed(1)} s`;
}

/** How long ago a test ran, for a line that says when it was done. */
export function testedAgo(testedAt: string, now: Date = new Date()): string {
  const then = Date.parse(testedAt);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const count = (value: number) => value.toLocaleString("en-US");

export type Tone = "good" | "warn" | "bad" | "muted";

const TOOL_LINES: Record<ToolCallState, { tone: Tone; text: string }> = {
  recognized: { tone: "good", text: "Recognized. The model called the bash tool with a command, the way the engine reads it. Nothing was run." },
  "not-called": { tone: "bad", text: "Not made. The model answered in text although a tool was offered, so it cannot drive a pentest." },
  malformed: { tone: "bad", text: "The model called a tool, but not the way the engine reads it (bash with one command)." },
  rejected: { tone: "bad", text: "The endpoint refused a request that offers a tool. Check that the model supports tool calling." },
  empty: { tone: "warn", text: "No usable answer (cut off, declined or empty), so this could not be checked." },
  unreadable: { tone: "bad", text: "The endpoint answered in a shape the engine does not read." },
  unchecked: { tone: "muted", text: "Not checked." },
};
const STRUCTURED_LINES: Record<StructuredState, { tone: Tone; text: string }> = {
  accepted: { tone: "good", text: "Accepted. The endpoint took the JSON schema and the reply followed it." },
  fallback: { tone: "good", text: "Not supported by the endpoint, so the engine sends the schema in the prompt instead. That reply was valid." },
  unclean: { tone: "warn", text: "The reply held the JSON with a code fence or other text around it, which the engine's last step does not read." },
  invalid: { tone: "bad", text: "The reply did not follow the JSON schema, so the final report would not be read." },
  rejected: { tone: "bad", text: "The endpoint refused the JSON schema, and sending it in the prompt did not work either." },
  empty: { tone: "warn", text: "No usable answer (cut off, declined or empty), so this could not be checked." },
  unreadable: { tone: "bad", text: "The endpoint answered in a shape the engine does not read." },
  unchecked: { tone: "muted", text: "Not checked." },
};

export interface TestCheck {
  id: "connection" | "tool" | "structured" | "window" | "cost";
  title: string;
  tone: Tone;
  text: string;
}

export interface TestSummary {
  /** The badge's colour. */
  tone: "good" | "warn" | "bad";
  /** The badge text: "Connected · 320 ms". */
  badge: string;
  /** One line per thing checked. */
  checks: TestCheck[];
  /** What went wrong, from the result. */
  problems: string[];
  /** Which model was asked, and which the endpoint says answered. */
  model: string;
}

/** The badge and the lines a result is shown with, in Settings and in the pentest's Model step. */
export function describeProviderTest(result: ProviderTestResult): TestSummary {
  const speed = result.latencyMs === undefined ? "" : ` · ${formatLatency(result.latencyMs)}`;
  const badge = result.verdict === "ready" ? `Connected${speed}`
    : result.verdict === "limited" ? `Connected${speed} · limited`
    : result.reached ? "Test failed" : "Not reachable";
  const tool = TOOL_LINES[result.toolCall], structured = STRUCTURED_LINES[result.structured];
  const checks: TestCheck[] = [
    result.reached && result.latencyMs !== undefined
      ? { id: "connection", title: "Connection", tone: "good", text: `The endpoint answered in ${formatLatency(result.latencyMs)}.` }
      : result.reached
        ? { id: "connection", title: "Connection", tone: "bad", text: "The endpoint answered with an error." }
        : { id: "connection", title: "Connection", tone: "bad", text: "The endpoint could not be reached." },
    { id: "tool", title: "Tool call", ...tool },
    { id: "structured", title: "Structured output", ...structured },
    result.window === undefined
      ? { id: "window", title: "Context window", tone: "muted", text: "Not reported by the endpoint." }
      : { id: "window", title: "Context window", tone: "good", text: `${count(result.window)} tokens, as the endpoint reports it.` },
    ...(result.tokens ? [{ id: "cost" as const, title: "Cost of the test", tone: "muted" as const, text: `${count(result.tokens.input)} input and ${count(result.tokens.output)} output tokens.` }] : []),
  ];
  const model = result.answeredModel && result.answeredModel !== result.model ? `${result.model} (the endpoint says it answered with ${result.answeredModel})` : result.model;
  return { tone: result.verdict === "ready" ? "good" : result.verdict === "limited" ? "warn" : "bad", badge, checks, problems: result.problems, model };
}
