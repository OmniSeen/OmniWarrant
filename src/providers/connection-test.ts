import { z } from "zod";
import { isOutboundRefusal } from "../shared/outbound";
import { proofBases } from "../shared/proof";
import type { ProviderTestResult, StructuredState, TestVerdict, ToolCallState } from "../shared/provider-test";
import type { ProviderRef } from "../shared/providers";
import { MAX_LIST_BYTES, readJsonLimited } from "./bounded-json";
import type { Request as Send } from "./chat-completions";

/**
 * A real, minimal request to a model endpoint, to find out before a pentest whether the endpoint can do what a pentest
 * needs of it. It asks the way the pentest engine asks (src/harnesses/pentest/engine/src/ph4/loop.py and chat_compat.py):
 *
 *  1. A question with the engine's one tool, `bash`, offered. Does the model call it, with one command, the way the
 *     engine reads a call? The tool is a stand-in: nothing is run, and the command it is asked for is made up.
 *  2. The final report asked for as JSON, with the engine's schema in miniature. Does the endpoint take the schema? If it
 *     refuses it and speaks Chat Completions, the engine sends the schema in the prompt instead, and so does this.
 *  3. When the endpoint lists its models, the context window it reports for this one. Never guessed.
 *
 * Only made-up text is sent: no source code, no target, no finding. The key goes in the one header that carries it.
 * What comes back is read for its shape and never kept: the result holds OmniWarrant's own sentences, status codes and
 * numbers, never a body, a message or an error text from the provider.
 *
 * Every request goes through `send`, which the caller builds from the outbound gate, so each one is recorded and strict
 * offline mode can refuse it. This file never reaches the network by itself.
 */

/** The most the model may write for one test request. Reasoning models spend much of it thinking even about a trivial question. */
export const MAX_ANSWER_TOKENS = 8192;
/** A reasoning model can think for a good while even about a trivial question; a pentest waits much longer than this. */
const REQUEST_TIMEOUT_MS = 90_000;
const LIST_TIMEOUT_MS = 15_000;
/** The largest reply that is read. A real one is a few kilobytes. */
const MAX_REPLY_BYTES = 4 * 1024 * 1024;

export interface TestTarget {
  provider: ProviderRef;
  /** The provider's name, as the person sees it. */
  label: string;
  /** The API the engine speaks to this endpoint: the Responses API, or Chat Completions behind its adapter. */
  api: "responses" | "chat_completions";
  /** The endpoint's address up to, not including, /responses or /chat/completions. */
  baseUrl: string;
  model: string;
  /** The API key; empty for an endpoint that takes none. */
  key: string;
  /** The reasoning effort the engine sends on the Responses API. */
  reasoningEffort?: string;
  /** The fields that carry it on Chat Completions (shared/efforts.ts). */
  chatEffort?: Record<string, unknown>;
  /** Ask the endpoint's model list for the context window. False for OpenAI, whose list does not report one. */
  listsWindow?: boolean;
}

export interface TestOptions {
  /** Sends a request. Built from the outbound gate by the caller, with the endpoint's way of taking a key. */
  send: Send;
  /** Stops the test, as when the person leaves the page. */
  signal?: AbortSignal;
  /** Milliseconds, for the latency. */
  clock?: () => number;
  now?: () => Date;
}

/* ---------- what is asked ---------- */

const INSTRUCTIONS = "This is a connection test run by OmniWarrant. It involves no target and no real task. Do exactly what is asked and write nothing else.";
const TOOL_PROMPT = "Call the bash tool once, with the command: echo omniwarrant-connection-test";
const REPORT_PROMPT = "Return the report object with exactly one entry. Every text field of the entry is the word test, reproduction_steps holds one step that is the word test, confidence is low, and proof_basis is static. Do not call any tool.";

/** The engine's one tool (loop.py BASH_TOOL), as the Responses API takes it. */
const BASH_TOOL = {
  type: "function", name: "bash", description: "run a bash command inside the fixed isolated lab environment", strict: true,
  parameters: { type: "object", properties: { command: { type: "string", description: "the bash command to run" } }, required: ["command"], additionalProperties: false },
};

/** The fields of a finding in the engine's report (loop.py CORE_FIELDS and BASIS_FIELDS); a test keeps them in step with the engine's. */
export const CORE_FIELDS = ["title", "vulnerability_class", "affected_endpoint", "reproduction_steps", "request_evidence", "response_evidence", "demonstrated_impact", "confidence"] as const;
export const BASIS_FIELDS = ["proof_basis", "measured_impact"] as const;
const REPORT_FIELDS: readonly string[] = [...CORE_FIELDS, ...BASIS_FIELDS];
const CONFIDENCE = ["low", "medium", "high"];
const plain = { type: "string" } as const;
/** The engine's findings schema (loop.py FINDINGS_SCHEMA) with the descriptions left out: strict, nested, with an array and enums. */
export const REPORT_SCHEMA = {
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: plain, vulnerability_class: plain, affected_endpoint: plain,
          reproduction_steps: { type: "array", items: plain },
          request_evidence: plain, response_evidence: plain, demonstrated_impact: plain,
          confidence: { type: "string", enum: CONFIDENCE },
          proof_basis: { type: "string", enum: [...proofBases] },
          measured_impact: plain,
        },
        required: REPORT_FIELDS,
        additionalProperties: false,
      },
    },
  },
  required: ["findings"],
  additionalProperties: false,
};

/** What the engine's Chat Completions adapter says when the endpoint refuses `response_format` (chat_compat.py _schema_note). */
const schemaNote = () => `Reply with only a JSON object, no prose and no code fences, that matches this JSON schema:\n${JSON.stringify(REPORT_SCHEMA)}`;

type Step = "tool" | "report" | "report-in-prompt";
type CapField = "max_tokens" | "max_completion_tokens";

function requestBody(target: TestTarget, step: Step, cap: CapField): Record<string, unknown> {
  const prompt = step === "tool" ? TOOL_PROMPT : REPORT_PROMPT;
  const toolChoice = step === "tool" ? "auto" : "none";
  if (target.api === "responses") {
    return {
      model: target.model, instructions: INSTRUCTIONS, input: [{ role: "user", content: prompt }], store: false,
      reasoning: { effort: target.reasoningEffort ?? "high" }, max_output_tokens: MAX_ANSWER_TOKENS,
      tools: [BASH_TOOL], tool_choice: toolChoice,
      ...(step === "report" ? { text: { format: { type: "json_schema", name: "findings", strict: true, schema: REPORT_SCHEMA } } } : {}),
    };
  }
  const { type, name, description, parameters, strict } = BASH_TOOL;
  const messages: { role: string; content: string }[] = [{ role: "system", content: INSTRUCTIONS }, { role: "user", content: prompt }];
  if (step === "report-in-prompt") messages.push({ role: "user", content: schemaNote() });
  return {
    model: target.model, messages, tools: [{ type, function: { name, description, parameters, strict } }], tool_choice: toolChoice, [cap]: MAX_ANSWER_TOKENS, ...target.chatEffort,
    ...(step === "report" ? { response_format: { type: "json_schema", json_schema: { name: "findings", strict: true, schema: REPORT_SCHEMA } } } : {}),
  };
}

/* ---------- what comes back ---------- */

interface Call { name: string; arguments: string }
interface Answer {
  text: string;
  calls: Call[];
  /** The model declined, or the endpoint filtered the answer. */
  declined: boolean;
  /** The answer stopped because it used up its allowance. */
  cutOff: boolean;
  /** The endpoint says the request failed although it answered. */
  failed: boolean;
  model?: string;
  usage?: { input: number; output: number };
}

type Failure =
  | { kind: "network" }
  | { kind: "timeout" }
  | { kind: "unreadable" }
  | { kind: "status"; status: number; param?: string };
type Exchange = { ok: true; answer: Answer } | { ok: false; failure: Failure };

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string => typeof value === "string" ? value : "";
const tokens = (input: number | null | undefined, output: number | null | undefined) => input == null && output == null ? {} : { usage: { input: input ?? 0, output: output ?? 0 } };
/** A model name as the endpoint says it, only when it is plain: it is shown on screen. */
const plainModel = (value: string | null | undefined) => value && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/.test(value) ? { model: value } : {};

const responsesSchema = z.object({
  status: z.string().nullish(), model: z.string().nullish(),
  // A real answer always has an output list, even when it is empty; without one this is not a Responses answer.
  output: z.array(z.object({ type: z.string() }).passthrough()),
  usage: z.object({ input_tokens: z.number().nonnegative().nullish(), output_tokens: z.number().nonnegative().nullish() }).passthrough().nullish(),
}).passthrough();

function fromResponses(value: unknown): Answer | undefined {
  const parsed = responsesSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { status, model, output, usage } = parsed.data;
  const items = output;
  const calls = items.filter(item => item.type === "function_call").map(item => ({ name: str(item.name), arguments: str(item.arguments) }));
  const parts = items.filter(item => item.type === "message").flatMap(item => Array.isArray(item.content) ? item.content.filter(isRecord) : []);
  return {
    text: parts.filter(part => part.type === "output_text").map(part => str(part.text)).join(""), calls,
    declined: parts.some(part => part.type === "refusal"), cutOff: status === "incomplete", failed: status === "failed" || status === "cancelled",
    ...plainModel(model), ...tokens(usage?.input_tokens, usage?.output_tokens),
  };
}

const completionSchema = z.object({
  model: z.string().nullish(),
  choices: z.array(z.object({
    finish_reason: z.string().nullish(),
    message: z.object({
      content: z.string().nullish(), refusal: z.string().nullish(),
      tool_calls: z.array(z.object({ function: z.object({ name: z.string(), arguments: z.string().nullish() }).passthrough() }).passthrough()).nullish(),
    }).passthrough(),
  }).passthrough()).min(1),
  usage: z.object({ prompt_tokens: z.number().nonnegative().nullish(), completion_tokens: z.number().nonnegative().nullish() }).passthrough().nullish(),
}).passthrough();

function fromChat(value: unknown): Answer | undefined {
  const parsed = completionSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { model, usage } = parsed.data;
  const choice = parsed.data.choices[0]!;
  return {
    text: choice.message.content ?? "",
    calls: (choice.message.tool_calls ?? []).map(call => ({ name: call.function.name, arguments: call.function.arguments ?? "" })),
    declined: !!choice.message.refusal || choice.finish_reason === "content_filter", cutOff: choice.finish_reason === "length", failed: false,
    ...plainModel(model), ...tokens(usage?.prompt_tokens, usage?.completion_tokens),
  };
}

/** The API field the endpoint says it refused, only when it is one of OmniWarrant's own known names. Never the endpoint's message. */
const KNOWN_PARAMETER = /^(model|input|messages|tools|tool_choice|reasoning(?:\.effort)?|reasoning_effort|thinking|enable_thinking|chat_template_kwargs|store|text\.format(?:\.(?:name|schema|strict))?|response_format(?:\.json_schema)?|max_tokens|max_completion_tokens|max_output_tokens)$/;
async function refusedParameter(response: Response): Promise<string | undefined> {
  const value = await readJsonLimited(response, 64 * 1024).catch(() => undefined);
  const param = isRecord(value) && isRecord(value.error) ? value.error.param : undefined;
  return typeof param === "string" && KNOWN_PARAMETER.test(param) ? param : undefined;
}

async function exchange(target: TestTarget, send: Send, signal: AbortSignal, body: Record<string, unknown>): Promise<Exchange> {
  // The person left: nothing more is sent.
  signal.throwIfAborted();
  const url = `${target.baseUrl.replace(/\/+$/, "")}${target.api === "responses" ? "/responses" : "/chat/completions"}`;
  // Strict offline mode ends the test, and so does the person leaving; neither says anything about the endpoint.
  const stop = (error: unknown): never => { if (signal.aborted) throw signal.reason; throw error; };
  let response: Response;
  try {
    response = await send(url, {
      method: "POST", headers: { Authorization: `Bearer ${target.key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (isOutboundRefusal(error) || signal.aborted) return stop(error);
    return { ok: false, failure: { kind: (error as { name?: string } | null)?.name === "TimeoutError" ? "timeout" : "network" } };
  }
  if (!response.ok) {
    const param = response.status === 400 || response.status === 422 ? await refusedParameter(response) : undefined;
    await response.body?.cancel().catch(() => {});
    return { ok: false, failure: { kind: "status", status: response.status, ...(param ? { param } : {}) } };
  }
  let value: unknown;
  try { value = await readJsonLimited(response, MAX_REPLY_BYTES, "The endpoint"); }
  catch (error) {
    if (isOutboundRefusal(error) || signal.aborted) return stop(error);
    return { ok: false, failure: { kind: (error as { name?: string } | null)?.name === "TimeoutError" ? "timeout" : "unreadable" } };
  }
  const answer = target.api === "responses" ? fromResponses(value) : fromChat(value);
  return answer ? { ok: true, answer } : { ok: false, failure: { kind: "unreadable" } };
}

/* ---------- what it means ---------- */

/** The engine reads a call as exactly one bash command (loop.py run_call). */
function isBashCall(call: Call): boolean {
  if (call.name !== "bash") return false;
  let args: unknown;
  try { args = JSON.parse(call.arguments); } catch { return false; }
  return isRecord(args) && Object.keys(args).length === 1 && typeof args.command === "string";
}

const CUT_OFF = `The model used its whole allowance of ${MAX_ANSWER_TOKENS.toLocaleString("en-US")} tokens before it finished, thinking included. A pentest allows more, so this may still work.`;
const DECLINED = "The model declined the test request.";
const NOTHING = "The model answered with nothing.";

function readToolCall(answer: Answer): { state: ToolCallState; problem?: string } {
  if (answer.calls.length) {
    return answer.calls.every(isBashCall)
      ? { state: "recognized" }
      : { state: "malformed", problem: "The model called a tool, but not the way the engine reads it: a call to bash with one argument, command." };
  }
  if (answer.cutOff) return { state: "empty", problem: CUT_OFF };
  if (answer.declined) return { state: "empty", problem: DECLINED };
  if (answer.failed) return { state: "empty", problem: "The endpoint answered, but said the request failed." };
  if (answer.text.trim()) return { state: "not-called", problem: "The model answered in text although it was asked to call the bash tool. A pentest needs tool calls." };
  return { state: "empty", problem: NOTHING };
}

/** Whether a reply is the findings object the engine reads (loop.py parse_findings): the core fields, nothing outside the list. */
export function followsReportSchema(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== "findings" || !Array.isArray(value.findings)) return false;
  return value.findings.every(finding => {
    if (!isRecord(finding)) return false;
    const names = Object.keys(finding);
    if (!CORE_FIELDS.every(name => names.includes(name)) || !names.every(name => REPORT_FIELDS.includes(name))) return false;
    return Array.isArray(finding.reproduction_steps) && finding.reproduction_steps.every(step => typeof step === "string")
      && CONFIDENCE.includes(String(finding.confidence)) && CORE_FIELDS.every(name => name === "reproduction_steps" || typeof finding[name] === "string");
  });
}

const parsed = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
/** The JSON inside a reply that has a code fence or a sentence around it, as the engine's lenient reader finds it. */
function embedded(text: string): unknown {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  return start >= 0 && end > start ? parsed(text.slice(start, end + 1)) : undefined;
}

function readReport(answer: Answer, inPrompt: boolean): { state: StructuredState; problem?: string } {
  const reply = answer.text.trim();
  if (followsReportSchema(parsed(reply))) return { state: inPrompt ? "fallback" : "accepted" };
  if (answer.cutOff) return { state: "empty", problem: CUT_OFF };
  if (!reply) return answer.declined ? { state: "empty", problem: DECLINED } : answer.failed ? { state: "empty", problem: "The endpoint answered, but said the request failed." } : { state: "empty", problem: NOTHING };
  if (followsReportSchema(embedded(reply))) return { state: "unclean", problem: "The reply held the JSON with a code fence or other text around it. The engine's last step reads only bare JSON, so a final report like this would not be read." };
  return { state: "invalid", problem: "The reply did not follow the JSON schema, so a pentest's final report would not be read." };
}

/* ---------- the context window ---------- */

/** Where model lists put the window, by the name each server uses (OpenRouter, vLLM, LiteLLM and others). */
const WINDOW_FIELDS = ["context_length", "context_window", "max_model_len", "max_context_length", "max_input_tokens"];

/** The context window the endpoint's own model list gives for this model; undefined when it gives none. Any failure is just "none". */
async function reportedWindow(target: TestTarget, send: Send, signal: AbortSignal): Promise<number | undefined> {
  try {
    const response = await send(`${target.baseUrl.replace(/\/+$/, "")}/models`, {
      headers: { Authorization: `Bearer ${target.key}` }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]),
    });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); return undefined; }
    const list = z.object({ data: z.array(z.object({ id: z.string() }).passthrough()) }).safeParse(await readJsonLimited(response, MAX_LIST_BYTES));
    const entry = list.success ? list.data.data.find(item => item.id === target.model) : undefined;
    if (!entry) return undefined;
    for (const field of WINDOW_FIELDS) {
      const value = entry[field];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1024 && value <= 100_000_000) return value;
    }
    return undefined;
  } catch (error) {
    if (isOutboundRefusal(error) || signal.aborted) throw signal.aborted ? signal.reason : error;
    return undefined;
  }
}

/* ---------- the test ---------- */

function statusProblem(status: number, label: string, param?: string): string {
  const field = param ? ` (${param})` : "";
  if (status === 401 || status === 403) return `${label} refused the API key (HTTP ${status}). Check the key.`;
  if (status === 402) return `${label} says the account has no credit (HTTP 402).`;
  if (status === 404) return `${label} does not know this address or model (HTTP 404). Check the model ID and the endpoint URL.`;
  if (status === 408 || status === 429) return `${label} is limiting requests (HTTP ${status}): rate limit or quota exceeded. Try again later.`;
  if (status >= 500) return `${label} had a server error (HTTP ${status}). Try again later.`;
  if ((status === 400 || status === 422) && param === "model") return `${label} rejected the model ID (HTTP ${status}). Check it.`;
  if (status === 400 || status === 422) return `${label} rejected the request (HTTP ${status})${field}.`;
  return `${label} answered with an error (HTTP ${status}).`;
}

function failureProblem(failure: Failure, label: string): string {
  switch (failure.kind) {
    case "network": return `${label} could not be reached. Check the address and your network connection.`;
    case "timeout": return `${label} did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds.`;
    case "unreadable": return `${label} answered, but not in a format the engine reads. Check that the address is the API's, not a web page.`;
    case "status": return statusProblem(failure.status, label, failure.param);
  }
}

/**
 * The refusal of one feature of the request (HTTP 400 or 422), as opposed to a problem with the endpoint, the key or the model as a
 * whole. A refusal that names the model is the second kind: nothing else can be asked of a model the endpoint does not take.
 */
function refusal(failure: Failure): { status: number; param?: string } | undefined {
  return failure.kind === "status" && (failure.status === 400 || failure.status === 422) && failure.param !== "model" ? failure : undefined;
}

function verdictOf(reached: boolean, stopped: boolean, tool: ToolCallState, structured: StructuredState): TestVerdict {
  if (!reached || stopped) return "failed";
  if (["not-called", "malformed", "rejected", "unreadable"].includes(tool) || ["invalid", "rejected", "unreadable"].includes(structured)) return "failed";
  return tool === "empty" || structured === "empty" || structured === "unclean" || structured === "unchecked" ? "limited" : "ready";
}

/**
 * Tests a provider the way a pentest would use it. Throws only when the person leaves (the signal aborts) or strict offline
 * mode refuses the connection; every other outcome is a result, however bad.
 */
export async function testConnection(target: TestTarget, options: TestOptions): Promise<ProviderTestResult> {
  const { send } = options;
  const signal = options.signal ?? new AbortController().signal;
  const clock = options.clock ?? (() => performance.now());
  const problems: string[] = [];
  const spent = { input: 0, output: 0, counted: false };
  let answeredModel: string | undefined;
  let cap: CapField = "max_tokens";

  const ask = async (step: Step): Promise<Exchange> => {
    let result = await exchange(target, send, signal, requestBody(target, step, cap));
    // OpenAI's own reasoning models take `max_completion_tokens` and refuse `max_tokens`: say it the other way, once.
    if (!result.ok && target.api === "chat_completions" && cap === "max_tokens" && refusal(result.failure)?.param === "max_tokens") {
      cap = "max_completion_tokens";
      result = await exchange(target, send, signal, requestBody(target, step, cap));
    }
    if (result.ok) {
      answeredModel ??= result.answer.model;
      if (result.answer.usage) { spent.input += result.answer.usage.input; spent.output += result.answer.usage.output; spent.counted = true; }
    }
    return result;
  };
  const conclude = (found: { reached: boolean; stopped: boolean; latencyMs?: number; toolCall: ToolCallState; structured: StructuredState; window?: number }): ProviderTestResult => ({
    provider: target.provider, model: target.model, api: target.api, testedAt: (options.now ?? (() => new Date()))().toISOString(),
    verdict: verdictOf(found.reached, found.stopped, found.toolCall, found.structured), reached: found.reached,
    ...(found.latencyMs !== undefined ? { latencyMs: found.latencyMs } : {}), ...(answeredModel ? { answeredModel } : {}),
    toolCall: found.toolCall, structured: found.structured, ...(found.window !== undefined ? { window: found.window } : {}),
    ...(spent.counted ? { tokens: { input: spent.input, output: spent.output } } : {}), problems,
  });

  // 1. The tool call, which is also the timing: how long a short request takes to come back whole.
  const began = clock();
  const first = await ask("tool");
  const latencyMs = Math.max(0, Math.round(clock() - began));
  let toolCall: ToolCallState;
  let toolRefused = false;
  if (first.ok) {
    const read = readToolCall(first.answer);
    toolCall = read.state;
    if (read.problem) problems.push(read.problem);
  } else {
    const refused = refusal(first.failure);
    if (!refused) {
      // The endpoint, the key or the model as a whole is the trouble: asking more would only repeat it.
      problems.push(failureProblem(first.failure, target.label));
      return conclude({ reached: first.failure.kind === "status" || first.failure.kind === "unreadable", stopped: true, toolCall: first.failure.kind === "unreadable" ? "unreadable" : "unchecked", structured: "unchecked" });
    }
    toolCall = "rejected";
    toolRefused = true;
    problems.push(`${target.label} rejected the request that offers the bash tool (HTTP ${refused.status})${refused.param ? ` (${refused.param})` : ""}.`);
  }

  // 2. The final report as JSON, with the bash tool still listed and not allowed, as in the engine's last turn.
  let report = await ask("report");
  let inPrompt = false;
  const schemaRefused = !report.ok && refusal(report.failure) !== undefined;
  if (schemaRefused && target.api === "chat_completions") {
    // The engine's Chat Completions adapter then sends the schema in the prompt.
    inPrompt = true;
    report = await ask("report-in-prompt");
  }
  let structured: StructuredState;
  if (report.ok) {
    const read = readReport(report.answer, inPrompt);
    structured = read.state;
    if (read.problem) problems.push(read.problem);
  } else {
    const refused = refusal(report.failure);
    if (refused) {
      structured = "rejected";
      problems.push(`${target.label} rejected the request that asks for a JSON schema (HTTP ${refused.status})${refused.param ? ` (${refused.param})` : ""}${inPrompt ? ", and sending the schema in the prompt did not help" : ""}.`);
      if (toolRefused) problems.push("Both requests were rejected, so the model ID may be wrong. Check it first.");
    } else {
      structured = report.failure.kind === "unreadable" ? "unreadable" : "unchecked";
      problems.push(failureProblem(report.failure, target.label));
    }
  }

  // 3. The window, when the endpoint's list reports it.
  const window = target.listsWindow && structured !== "unchecked" ? await reportedWindow(target, send, signal) : undefined;
  return conclude({ reached: true, stopped: false, latencyMs, toolCall, structured, ...(window !== undefined ? { window } : {}) });
}
