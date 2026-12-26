import { expect, test } from "bun:test";
import { z } from "zod";
import { acceptedEffort, chatEffortFields, effortsFor } from "../../src/shared/efforts";
import { createClient } from "../../src/providers";
import { testConnection } from "../../src/providers/connection-test";

const FULL = ["low", "medium", "high", "xhigh", "max"] as const;

test("each provider and model lists only what it accepts", () => {
  const cases: [string, string, ReturnType<typeof effortsFor>][] = [
    ["claude-code", "claude-opus-4-8", FULL], ["claude-code", "sonnet", FULL], ["claude-code", "claude-haiku-4-5", []],
    ["anthropic", "claude-sonnet-5-6", FULL], ["anthropic", "claude-fable-5", FULL], ["anthropic", "claude-sonnet-4-6", ["low", "medium", "high", "max"]],
    ["anthropic", "claude-opus-4-5-20251101", ["low", "medium", "high"]], ["anthropic", "claude-sonnet-4-5", []], ["anthropic", "other", ["low", "medium", "high"]],
    ["codex", "gpt-6-sol", FULL], ["codex", "gpt-5.5", ["low", "medium", "high", "xhigh"]],
    ["openai", "gpt-6-sol", ["none", ...FULL]], ["openai", "gpt-6.2-sol", FULL], ["openai", "gpt-5.4-mini", ["none", "low", "medium", "high", "xhigh"]],
    ["openai", "gpt-5-mini", ["minimal", "low", "medium", "high"]], ["openai", "gpt-4.1", []], ["openai", "new-model", ["low", "medium", "high"]],
    ["morph", "morph-glm53-744b", []], ["morph", "morph-dsv41flash", ["low", "high"]],
    ["openai", "gpt-5.2-chat-latest", ["medium"]],
  ];
  for (const [provider, model, expected] of cases) expect([provider, model, effortsFor(provider, model)]).toEqual([provider, model, expected]);
});

test("a saved effort a model does not take is lowered, or left to the model", () => {
  expect(acceptedEffort("anthropic", "claude-sonnet-4-6", "xhigh")).toBe("high");
  expect(acceptedEffort("claude-code", "sonnet", "minimal")).toBeUndefined();
  expect(acceptedEffort("codex", "gpt-5.5", "max")).toBe("xhigh");
  const settings = { provider: "claude-code", model: "sonnet", workers: 1, steps: 1, context: "", port: 6969, reasoning: "none" } as const;
  expect(() => createClient(settings)).not.toThrow();
});

const endpoint = (baseUrl: string) => ({ id: "11111111-1111-1111-1111-111111111111", name: "E", baseUrl, api: "chat_completions" as const, auth: "none" as const, header: "" });
const ref = `custom:${endpoint("").id}`;

test("a Chat Completions service takes efforts only for the model families known to accept them", () => {
  const cases: [string, string, ReturnType<typeof effortsFor>][] = [
    ["https://openrouter.ai/api/v1", "openai/gpt-5-mini", ["minimal", "low", "medium", "high"]],
    ["https://openrouter.ai/api/v1", "anthropic/claude-sonnet-5", ["low", "medium", "high"]],
    ["https://openrouter.ai/api/v1", "qwen/qwen3-max", []],
    ["https://api.together.xyz/v1", "deepseek-ai/DeepSeek-V4.1-Flash", ["low", "high", "max"]],
    ["https://api.fireworks.ai/inference/v1", "accounts/fireworks/models/glm-5p2", ["high", "max"]],
    ["https://api.groq.com/openai/v1", "openai/gpt-oss-120b", ["low", "medium", "high"]],
    ["https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", []],
    ["https://api.deepseek.com/v1", "deepseek-v4-pro", ["low", "high", "max"]],
    ["https://api.deepseek.com/v1", "deepseek-chat", []],
    ["https://gateway.example/v1", "openai/gpt-oss-120b", []],
    ["http://openrouter.ai/api/v1", "openai/gpt-oss-120b", []],
  ];
  for (const [url, model, expected] of cases) expect([url, model, effortsFor(ref, model, [endpoint(url)])]).toEqual([url, model, expected]);
});

test("the client sends the effort in the service's own field, and none to an unknown endpoint", async () => {
  const sent = async (url: string, model: string) => {
    let body: Record<string, unknown> = {};
    const original = globalThis.fetch;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "{}" }, finish_reason: "stop" }] });
    }) as typeof fetch;
    try {
      const client = createClient({ provider: ref as `custom:${string}`, model, workers: 1, steps: 1, context: "", port: 6969, reasoning: "high", customEndpoints: [endpoint(url)] });
      await client.run({ name: "T", prompt: "x", schema: z.object({}), allowTools: false, steps: 1, signal: new AbortController().signal, onTool: () => null, onUsage: () => {}, onEvent: () => {} }).catch(() => {});
    } finally { globalThis.fetch = original; }
    return [body.model, body.reasoning, body.reasoning_effort];
  };
  expect(await sent("https://openrouter.ai/api/v1", "openai/gpt-oss-120b")).toEqual(["openai/gpt-oss-120b", { effort: "high" }, undefined]);
  expect(await sent("https://api.groq.com/openai/v1", "openai/gpt-oss-120b")).toEqual(["openai/gpt-oss-120b", undefined, "high"]);
  expect(await sent("https://gateway.example/v1", "openai/gpt-oss-120b")).toEqual(["openai/gpt-oss-120b", undefined, undefined]);
});

test("the provider test sends the effort it is given on Chat Completions", async () => {
  const bodies: Record<string, unknown>[] = [];
  await testConnection({ provider: ref as `custom:${string}`, label: "E", api: "chat_completions", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", key: "", reasoningEffort: "high", chatEffort: { reasoning_effort: "high" } }, {
    send: async (_url, init) => { if (init.body) bodies.push(JSON.parse(String(init.body))); return Response.json({}, { status: 500 }); },
  });
  expect(bodies[0]).toMatchObject({ model: "openai/gpt-oss-120b", reasoning_effort: "high" });
});

test("each preset service takes the efforts its documentation gives, in its own fields", () => {
  const off = { thinking: { type: "disabled" } };
  const cases: [string, string, ReturnType<typeof effortsFor>, Record<string, unknown>?][] = [
    ["https://api.groq.com/openai/v1", "qwen/qwen3.8-27b", ["none", "low", "medium", "high"], { reasoning_effort: "none" }],
    ["https://api.mistral.ai/v1", "mistral-small-latest", ["none", "high"]],
    ["https://api.x.ai/v1", "grok-4.3", ["none", "low", "medium"]],
    ["https://api.x.ai/v1", "grok-4.20-multi-agent", []],
    ["https://api.cerebras.ai/v1", "qwen-3.8-27b", ["none", "low", "medium", "high"]],
    ["https://api.moonshot.ai/v1", "kimi-k3", ["low", "high", "max"]],
    ["https://api.moonshot.cn/v1", "kimi-k2.6", ["none"], off],
    ["https://api.moonshot.ai/v1", "kimi-k2.7-code", []],
    ["https://api.z.ai/api/paas/v4", "glm-4.7", ["none"], off],
    ["https://open.bigmodel.cn/api/paas/v4", "glm-5.3", ["low", "high", "max"]],
    ["https://api.siliconflow.com/v1", "deepseek-ai/DeepSeek-V3.2", ["none"], { enable_thinking: false }],
    ["https://api.siliconflow.cn/v1", "deepseek-ai/DeepSeek-V4-Flash", ["none", "high", "max"], { enable_thinking: false }],
    ["https://api.minimax.io/v1", "MiniMax-M3", ["none"], off],
    ["https://generativelanguage.googleapis.com/v1beta/openai", "models/gemini-2.5-flash", ["none", "low", "medium", "high"], { reasoning_effort: "none" }],
    ["https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-flash-image", []],
    ["https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "qwen3.7-plus", ["none"], { enable_thinking: false }],
    ["https://api.inference.wandb.ai/v1", "Qwen/Qwen3.8-27B", ["none"], { chat_template_kwargs: { enable_thinking: false } }],
    ["https://ai-gateway.vercel.sh/v1", "openai/gpt-5-mini", ["minimal", "low", "medium", "high"]],
    ["https://api.poe.com/v1", "claude-opus-4.8", []],
    ["https://api.venice.ai/api/v1", "openai-gpt-56-sol", []],
  ];
  for (const [url, model, expected, none] of cases) {
    const endpoints = [endpoint(url)];
    expect([url, model, effortsFor(ref, model, endpoints)]).toEqual([url, model, expected]);
    if (none) expect([url, chatEffortFields(ref, model, "none", endpoints)]).toEqual([url, none]);
  }
});

test("a saved effort is never lowered into switching thinking off", () => {
  const endpoints = [endpoint("https://api.moonshot.ai/v1")];
  expect(chatEffortFields(ref, "kimi-k2.6", "high", endpoints)).toEqual({});
  expect(acceptedEffort(ref, "kimi-k2.6", "none", endpoints)).toBe("none");
  expect(acceptedEffort("openai", "gpt-5.4", "minimal")).toBeUndefined();
});

test("a Chat Completions answer given as chunks is read from its text", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ choices: [{ message: { role: "assistant", content: [
    { type: "thinking", thinking: [{ type: "text", text: "{\"a\":0}" }] }, { type: "text", text: "{\"a\":1}" },
  ] }, finish_reason: "stop" }] })) as unknown as typeof fetch;
  try {
    const client = createClient({ provider: ref as `custom:${string}`, model: "mistral-small-latest", workers: 1, steps: 1, context: "", port: 6969, reasoning: "high", customEndpoints: [endpoint("https://api.mistral.ai/v1")] });
    const answer = await client.run({ name: "T", prompt: "x", schema: z.object({ a: z.number() }), allowTools: false, steps: 1, signal: new AbortController().signal, onTool: () => null, onUsage: () => {}, onEvent: () => {} });
    expect(answer).toMatchObject({ a: 1 });
  } finally { globalThis.fetch = original; }
});
