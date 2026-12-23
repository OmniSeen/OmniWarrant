import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { OpenAIClient } from "../../src/harnesses/code-scanning/openai";
import { AnthropicClient } from "../../src/providers/anthropic";
import { ChatCompletionsClient } from "../../src/providers/chat-completions";
import { ContextOverflowError, saysTooLong, throwIfTooLong } from "../../src/providers/context-overflow";

/** A body the provider might send. What it says is never in an error message: it can quote the request. */
const QUOTE = "SECRET-SOURCE-EXCERPT";
const refused = (status: number, error: Record<string, unknown>) => new Response(JSON.stringify({ error: { ...error, message: `${String(error.message ?? "")} ${QUOTE}` } }), { status, headers: { "Content-Type": "application/json" } });

describe("what says that a request was too long", () => {
  test("the codes and the words the providers use", () => {
    const tooLong = [
      { error: { code: "context_length_exceeded" } },
      { error: { type: "context_length_exceeded" } },
      { error: { type: "request_too_large" } },
      { error: { type: "invalid_request_error", message: "prompt is too long: 213456 tokens > 200000 maximum" } },
      { error: { message: "This model's maximum context length is 8192 tokens. However, you requested 9000 tokens." } },
      { error: { message: "Your input exceeds the context window of this model. Please adjust your input and try again." } },
      { error: { message: "The input token count (40000) exceeds the maximum number of tokens allowed (32768)." } },
      { error: { message: "Too many tokens in the request" } },
      { error: { message: "The request is too large for this model" } },
    ];
    expect(tooLong.filter(body => !saysTooLong(body))).toEqual([]);
  });

  test("not a rate limit, a refused parameter, a bad key or something that is not an error body", () => {
    const other = [
      { error: { code: "rate_limit_exceeded", message: "Rate limit reached for requests" } },
      { error: { message: "max_tokens is too large: 99999. This model supports at most 16384 completion tokens." } },
      { error: { type: "invalid_request_error", message: "Invalid value for 'tools': unsupported" } },
      { error: { code: "invalid_api_key" } },
      { error: "context_length_exceeded" },
      { error: { message: 5 } },
      { error: null }, {}, [], "context length", null, undefined, 400,
    ];
    expect(other.filter(body => saysTooLong(body))).toEqual([]);
  });
});

describe("a refused response", () => {
  test("raises the error for a body that says so, and leaves anything else to the caller", async () => {
    await expect(throwIfTooLong(refused(400, { code: "context_length_exceeded" }), "Gateway")).rejects.toBeInstanceOf(ContextOverflowError);
    await expect(throwIfTooLong(refused(422, { message: "maximum context length is 4096 tokens" }), "Gateway")).rejects.toBeInstanceOf(ContextOverflowError);
    await expect(throwIfTooLong(refused(400, { code: "invalid_api_key" }), "Gateway")).resolves.toBeUndefined();
    await expect(throwIfTooLong(new Response("<html>Bad Request</html>", { status: 400 }), "Gateway")).resolves.toBeUndefined();
    await expect(throwIfTooLong(new Response(null, { status: 400 }), "Gateway")).resolves.toBeUndefined();
  });

  test("a payload too large is too long without reading its body; other statuses are not read at all", async () => {
    const large = new Response("x".repeat(100), { status: 413 });
    await expect(throwIfTooLong(large, "Gateway")).rejects.toThrow("Gateway refused the request because it is longer than the model's context window.");
    for (const status of [401, 404, 429, 500, 529]) {
      const response = refused(status, { code: "context_length_exceeded" });
      await expect(throwIfTooLong(response, "Gateway")).resolves.toBeUndefined();
      expect(response.bodyUsed).toBe(false);
    }
  });

  test("the error says who refused and never what the body held", async () => {
    const error = await throwIfTooLong(refused(400, { code: "context_length_exceeded", message: "too many tokens" }), "OpenAI").catch(failure => failure) as Error;
    expect(error).toBeInstanceOf(ContextOverflowError);
    expect(error.name).toBe("ContextOverflowError");
    expect(error.message).toBe("OpenAI refused the request because it is longer than the model's context window.");
    expect(error.message).not.toContain(QUOTE);
  });
});

describe("the three clients tell a request that was too long from any other refusal", () => {
  const schema = z.object({ verdict: z.string() });
  const options = () => ({ name: "Chat", prompt: "Hi", schema, steps: 1, signal: new AbortController().signal, onEvent() {}, onUsage() {}, onTool: () => ({}), textResult: (text: string) => ({ verdict: text }) });

  test("OpenAI (Responses API)", async () => {
    const client = (response: () => Response) => new OpenAIClient("fixture", "fixture", undefined, async () => response());
    const error = await client(() => refused(400, { code: "context_length_exceeded", param: "input", message: "Your input exceeds the context window of this model." })).run(options()).catch(failure => failure) as Error;
    expect(error).toBeInstanceOf(ContextOverflowError);
    expect(error.message).toBe("OpenAI refused the request because it is longer than the model's context window.");
    expect(error.message).not.toContain(QUOTE);
    await expect(client(() => refused(413, {})).run(options())).rejects.toBeInstanceOf(ContextOverflowError);
    // Any other 400 is the error it always was.
    await expect(client(() => refused(400, { code: "invalid_value", param: "model" })).run(options())).rejects.toThrow("OpenAI HTTP 400 (model). Request rejected; check model support and request parameters.");
    await expect(client(() => refused(401, {})).run(options())).rejects.toThrow("OpenAI HTTP 401. Check OPENAI_API_KEY.");
  });

  test("Anthropic", async () => {
    const client = (response: () => Response) => new AnthropicClient("fixture", "fixture", async () => response());
    const body = { type: "error", error: { type: "invalid_request_error", message: `prompt is too long: 210000 tokens > 200000 maximum ${QUOTE}` } };
    const error = await client(() => new Response(JSON.stringify(body), { status: 400 })).run(options()).catch(failure => failure) as Error;
    expect(error).toBeInstanceOf(ContextOverflowError);
    expect(error.message).toBe("Anthropic refused the request because it is longer than the model's context window.");
    expect(error.message).not.toContain(QUOTE);
    await expect(client(() => new Response("{}", { status: 413 })).run(options())).rejects.toBeInstanceOf(ContextOverflowError);
    await expect(client(() => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad field" } }), { status: 400 })).run(options()))
      .rejects.toThrow("Anthropic HTTP 400. Request rejected; check model support and request parameters.");
    await expect(client(() => new Response("not json", { status: 400 })).run(options())).rejects.toThrow("Anthropic HTTP 400.");
    await expect(client(() => new Response("{}", { status: 403 })).run(options())).rejects.toThrow("Anthropic HTTP 403. Check ANTHROPIC_API_KEY and model access.");
  });

  test("an OpenAI-compatible endpoint (Morph, a gateway, a model on this machine)", async () => {
    const client = (response: () => Response) => new ChatCompletionsClient("key", "model-x", "https://gateway.test/v1", "Gateway", async () => response());
    const error = await client(() => refused(400, { message: "This model's maximum context length is 8192 tokens." })).run(options()).catch(failure => failure) as Error;
    expect(error).toBeInstanceOf(ContextOverflowError);
    expect(error.message).toBe("Gateway refused the request because it is longer than the model's context window.");
    expect(error.message).not.toContain(QUOTE);
    await expect(client(() => refused(413, {})).run(options())).rejects.toBeInstanceOf(ContextOverflowError);
    await expect(client(() => refused(400, { message: "tools are not supported" })).run(options())).rejects.toThrow("Gateway HTTP 400. Request rejected; check that the model supports tool calling.");
    await expect(client(() => refused(404, {})).run(options())).rejects.toThrow("Gateway HTTP 404. Check the model ID and endpoint URL.");
  });

  test("a scan, which asks for structured output, gets the same error once the endpoint has been asked the other way", async () => {
    let requests = 0;
    const client = new ChatCompletionsClient("key", "model-x", "https://gateway.test/v1", "Gateway", async () => { requests++; return refused(400, { code: "context_length_exceeded" }); });
    const { textResult: _chat, ...scan } = options();
    await expect(client.run(scan)).rejects.toBeInstanceOf(ContextOverflowError);
    // The first 400 made it send the schema in words; the second was the answer.
    expect(requests).toBe(2);
  });
});
