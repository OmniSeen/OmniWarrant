import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { AnthropicClient, anthropicOutputSchema } from "../../src/providers/anthropic";
import { MAX_BREAKPOINTS } from "../../src/providers/anthropic-cache";
import type { AgentOptions } from "../../src/harnesses/code-scanning/openai";
import { scanTools } from "../../src/harnesses/code-scanning/tools";

const schema = z.object({ summary: z.string().min(3).max(20), count: z.number().int().min(1), tags: z.array(z.string()).max(2) });
type Result = z.infer<typeof schema>;
const result: Result = { summary: "Reviewed", count: 1, tags: [] };
const text = [{ type: "text", text: JSON.stringify(result) }];
function response(content: unknown = text, stop_reason = "end_turn", extra: Record<string, unknown> = {}) {
  return Response.json({ content, stop_reason, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 }, ...extra });
}
function options(overrides: Partial<AgentOptions<Result>> = {}): AgentOptions<Result> {
  return { name: "Review", prompt: "Review fixture", schema, steps: 3, signal: new AbortController().signal, onEvent() {}, onUsage() {}, onTool() { return "fixture source"; }, ...overrides };
}

describe("Anthropic Messages adapter", () => {
  test("supports a single bounded pass without exposing source tools", async () => {
    let body: Record<string, unknown> = {}, finish = "";
    const client = new AnthropicClient("test", "test", async (_url, init) => {
      body = JSON.parse(String(init.body)); return response();
    });
    expect(await client.run(options({steps: 0, allowTools: false, onFinish(reason) {finish = reason;}}))).toEqual(result);
    expect(body.tools).toBeUndefined(); expect(body.tool_choice).toBeUndefined();
    expect(finish).toBe("completed");
  });
  test("sends strict tool and output schemas, preserves thinking blocks, and accounts for cached usage", async () => {
    const requests: { url: string; init: RequestInit; body: Record<string, any> }[] = [];
    const toolCalls: { name: string; args: unknown }[] = [];
    const usage: number[][] = [], finishes: string[] = [];
    let gates = 0;
    const firstContent = [
      { type: "thinking", thinking: "Fixture thought", signature: "signed-value" },
      { type: "tool_use", id: "tool-1", name: "read_file", input: { path: "app.ts", start: 1 } },
    ];
    const client = new AnthropicClient("test-key", "claude-sonnet-4-6", async (url, init) => {
      requests.push({ url, init, body: JSON.parse(String(init.body)) });
      return requests.length === 1 ? response(firstContent, "tool_use") : response();
    }, "high");
    expect(await client.run(options({
      beforeRequest: async () => { gates++; },
      onTool(name, args) { toolCalls.push({ name, args }); return "fixture source"; },
      onUsage: (input, output, cached = 0) => { usage.push([input, output, cached]); },
      onFinish: reason => { finishes.push(reason); },
    }))).toEqual(result);
    expect(requests[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(new Headers(requests[0]!.init.headers).get("x-api-key")).toBe("test-key");
    expect(new Headers(requests[0]!.init.headers).get("anthropic-version")).toBe("2023-06-01");
    expect(requests[0]!.body.output_config.format.type).toBe("json_schema");
    expect(requests[0]!.body.output_config.effort).toBe("high");
    expect(requests[0]!.body.tools.map((tool: { name: string }) => tool.name)).toEqual(scanTools.map(tool => tool.name));
    expect(requests[0]!.body.tools.every((tool: { strict: boolean }) => tool.strict)).toBe(true);
    expect(requests[0]!.body.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(requests[1]!.body.messages[1]).toEqual({ role: "assistant", content: firstContent });
    // The newest block of the conversation ends the cached prefix the next round reads; the result itself is untouched.
    expect(requests[1]!.body.messages[2].content).toEqual([{ type: "tool_result", tool_use_id: "tool-1", content: JSON.stringify("fixture source"), cache_control: { type: "ephemeral" } }]);
    expect(toolCalls).toEqual([{ name: "read_file", args: { path: "app.ts", start: 1 } }]);
    expect(usage).toEqual([[15, 5, 3], [15, 5, 3]]);
    expect(gates).toBe(2);
    expect(finishes).toEqual(["completed"]);
  });

  test("simplifies provider-unsupported constraints but validates the original schema", async () => {
    const converted = anthropicOutputSchema(z.toJSONSchema(schema)) as Record<string, any>;
    expect(converted.properties.summary.minLength).toBeUndefined();
    expect(converted.properties.summary.description).toContain("minLength: 3");
    expect(converted.properties.count.minimum).toBeUndefined();
    expect(converted.properties.tags.maxItems).toBeUndefined();
    expect(converted.additionalProperties).toBe(false);
    const client = new AnthropicClient("test", "test", async () => response([{ type: "text", text: JSON.stringify({ ...result, count: 0 }) }]));
    await expect(client.run(options())).rejects.toThrow("invalid structured output");
  });

  test("enforces final tool-free round and reports tool budget exhaustion", async () => {
    const bodies: Record<string, any>[] = [], finishes: string[] = [];
    const client = new AnthropicClient("test", "test", async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1 ? response([{ type: "tool_use", id: "tool-1", name: "list_files", input: { contains: "", offset: 0 } }], "tool_use") : response();
    });
    await client.run(options({ steps: 1, onFinish: reason => { finishes.push(reason); } }));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.tool_choice).toEqual({ type: "none" });
    expect(finishes).toEqual(["completed"]);
    let calls = 0;
    const overBudget = new AnthropicClient("test", "test", async () => response([{ type: "tool_use", id: "tool-2", name: "read_file", input: {} }], "tool_use"));
    await expect(overBudget.run(options({ steps: 0, onTool() { calls++; } }))).rejects.toThrow("tool budget");
    expect(calls).toBe(0);
  });

  test("rejects truncated/refused/malformed responses without exposing response data", async () => {
    for (const reason of ["max_tokens", "pause_turn", "refusal", "unknown-secret-stop"]) {
      const client = new AnthropicClient("test", "test", async () => response(text, reason));
      const error = await client.run(options()).catch(error => error as Error);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain("unknown-secret-stop");
    }
    const refused = new AnthropicClient("test", "test", async () => response(text, "end_turn", { stop_details: { type: "refusal", explanation: "private input" } }));
    await expect(refused.run(options())).rejects.toThrow("declined");
    const malformed = new AnthropicClient("test", "test", async () => Response.json({ private: "sensitive source" }));
    const error = await malformed.run(options()).catch(error => error as Error);
    expect((error as Error).message).toContain("invalid response");
    expect((error as Error).message).not.toContain("sensitive source");
  });

  test("rejects unknown tool execution and sends a sanitized tool error", async () => {
    let requests = 0, executions = 0;
    const client = new AnthropicClient("test", "test", async (_url, init) => {
      if (++requests === 1) return response([{ type: "tool_use", id: "tool-1", name: "shell", input: { command: "do not execute" } }], "tool_use");
      const body = JSON.parse(String(init.body));
      expect(body.messages[2].content[0].is_error).toBe(true);
      return response();
    });
    await client.run(options({ onTool() { executions++; } }));
    expect(executions).toBe(0);
  });

  test("cancels requests and retry waits without another provider call", async () => {
    const controller = new AbortController();
    let requests = 0;
    const client = new AnthropicClient("test", "test", async (_url, init) => {
      requests++;
      return await new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        controller.abort(new Error("cancelled fixture"));
      });
    });
    await expect(client.run(options({ signal: controller.signal }))).rejects.toThrow("cancelled fixture");
    expect(requests).toBe(1);
    const retryController = new AbortController();
    const retrying = new AnthropicClient("test", "test", async () => { requests++; return new Response("private error", { status: 429 }); });
    await expect(retrying.run(options({ signal: retryController.signal, onEvent(event) { if (event.includes("retry")) retryController.abort(new Error("stop retries")); } }))).rejects.toThrow("stop retries");
    expect(requests).toBe(2);
  });

  test("retries transient HTTP failures and sanitizes terminal failures", async () => {
    let requests = 0;
    const events: string[] = [];
    const client = new AnthropicClient("test", "test", async () => ++requests === 1 ? new Response("private error", { status: 529, headers: { "retry-after": "1" } }) : response());
    expect(await client.run(options({ onEvent: event => { events.push(event); } }))).toEqual(result);
    expect(requests).toBe(2);
    expect(events.some(event => event.includes("retry 2/3"))).toBe(true);
    const denied = new AnthropicClient("test", "test", async () => new Response("SECRET credential echoed", { status: 401 }));
    const error = await denied.run(options()).catch(error => error as Error);
    expect((error as Error).message).toContain("ANTHROPIC_API_KEY");
    expect((error as Error).message).not.toContain("SECRET");
  });

  test("rejects missing keys and unsupported effort names without a request", () => {
    expect(() => new AnthropicClient("", "test")).toThrow("ANTHROPIC_API_KEY");
    expect(() => new AnthropicClient("test", "test", undefined, "minimal")).toThrow("reasoning must");
    expect(() => new AnthropicClient("test", "test", undefined, "none")).toThrow("reasoning must");
  });
});


test("Anthropic validates source arguments and stops batched tools when cancelled", async () => {
  let requests = 0, executions = 0;
  const invalid = new AnthropicClient("test", "test", async () => ++requests === 1
    ? response([{type: "tool_use", id: "bad", name: "read_file", input: {path: "app.ts", start: 0}}], "tool_use") : response());
  await invalid.run(options({onTool() {executions++;}}));
  expect(executions).toBe(0);
  const abort = new AbortController();
  const client = new AnthropicClient("test", "test", async () => response([
    {type: "tool_use", id: "one", name: "read_file", input: {path: "app.ts", start: 1}},
    {type: "tool_use", id: "two", name: "read_file", input: {path: "app.ts", start: 2}},
  ], "tool_use"));
  await expect(client.run(options({signal: abort.signal, onTool() {executions++; abort.abort(new Error("stop tools")); return "source";}}))).rejects.toThrow("stop tools");
  expect(executions).toBe(1);
});

/*
 * Prompt caching. A scan agent sends the same instructions, tools and conversation on every round of its loop, so
 * a Claude scan marks them for the provider's cache (src/providers/anthropic-cache.ts). The marks only pay while the
 * prefix before them stays identical from one round to the next: these tests run whole loops against a stand-in for
 * the provider's cache that follows its documented rules, and fail when a round would not read what the one before it sent.
 */
describe("Anthropic prompt caching", () => {
  type Wire = {
    tools?: Record<string, any>[]; system?: string | Record<string, any>[]; tool_choice?: unknown; output_config?: unknown;
    messages: { role: string; content: string | Record<string, any>[] }[];
  };
  type Part = "tools" | "system" | "messages";
  interface Served { total: number; read: number; written: number }
  const AUTO = { type: "auto", disable_parallel_tool_use: true };
  const MARK = { type: "ephemeral" };

  /** A request block by block, in the order the provider hashes it: tools, system, then messages (which also depend on the tool choice). */
  function blocksOf(body: Wire) {
    const list: { key: string; marked: boolean; part: Part }[] = [];
    const add = (part: Part, scope: unknown, block: Record<string, any>) => {
      const { cache_control, ...content } = block;
      list.push({ key: JSON.stringify([part, scope, content]), marked: cache_control !== undefined, part });
    };
    for (const tool of body.tools ?? []) add("tools", null, tool);
    for (const block of typeof body.system === "string" ? [{ type: "text", text: body.system }] : body.system ?? []) add("system", null, block);
    for (const message of body.messages) for (const block of typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content) add("messages", [body.tool_choice, message.role], block);
    return list;
  }
  const keysOf = (body: Wire) => blocksOf(body).map(block => block.key);
  const marksOf = (body: Wire) => blocksOf(body).flatMap((block, index) => block.marked ? [index] : []);
  const sizeOf = (body: Wire, parts: Part[]) => blocksOf(body).filter(block => parts.includes(block.part)).reduce((sum, block) => sum + block.key.length, 0);

  /**
   * The provider's cache, as its documentation describes it. An entry is written only where a block carries a
   * marker, and is the whole prefix up to that block. A request reads the longest entry that a marker finds at its
   * own block or within the 19 blocks before it. Sizes are the length of what was sent.
   */
  class StandInCache {
    private entries = new Set<string>();
    serve(body: Wire): Served {
      const list = blocksOf(body);
      const prefix = (end: number) => list.slice(0, end + 1).map(block => block.key).join("\n");
      const size = (end: number) => list.slice(0, end + 1).reduce((sum, block) => sum + block.key.length, 0);
      const marks = marksOf(body);
      expect(marks.length).toBeLessThanOrEqual(MAX_BREAKPOINTS);
      let read = -1;
      for (const mark of marks) for (let at = mark; at > mark - 20 && at >= 0; at--) if (this.entries.has(prefix(at))) { read = Math.max(read, at); break; }
      for (const mark of marks) this.entries.add(prefix(mark));
      const last = marks.at(-1) ?? -1;
      return { total: size(list.length - 1), read: size(read), written: last > read ? size(last) - size(read) : 0 };
    }
  }

  /** A run against the stand-in: the first `toolRounds` requests are answered with a tool call, the next with the result. */
  async function converse(steps: number, toolRounds: number, patch: Partial<AgentOptions<Result>> = {}) {
    const cache = new StandInCache();
    const bodies: Wire[] = [], served: Served[] = [], usage: { input: number; cached: number; written: number }[] = [];
    const client = new AnthropicClient("test", "test", async (_url, init) => {
      const body = JSON.parse(String(init.body)) as Wire;
      bodies.push(body);
      const mine = cache.serve(body);
      served.push(mine);
      const calling = bodies.length <= toolRounds;
      return Response.json({
        content: calling ? [{ type: "tool_use", id: `tool-${bodies.length}`, name: "read_file", input: { path: "app.ts", start: bodies.length } }] : text,
        stop_reason: calling ? "tool_use" : "end_turn",
        usage: { input_tokens: mine.total - mine.read - mine.written, output_tokens: 5, cache_read_input_tokens: mine.read, cache_creation_input_tokens: mine.written },
      });
    });
    await client.run(options({ steps, onTool: () => "source line ".repeat(40), onUsage: (input, _output, cached = 0, written = 0) => { usage.push({ input, cached, written }); }, ...patch }));
    return { cache, bodies, served, usage };
  }

  test("every round reads all that the round before it sent: the prefix never changes, only its end grows", async () => {
    // A budget of six rounds, tools called on the first four requests and the answer on the fifth, which follows a checkpoint message.
    const run = await converse(6, 4);
    expect(run.bodies).toHaveLength(5);
    for (let round = 1; round < run.bodies.length; round++) {
      const before = keysOf(run.bodies[round - 1]!), now = keysOf(run.bodies[round]!);
      expect(now.slice(0, before.length)).toEqual(before);
      expect(now.length).toBeGreaterThan(before.length);
      expect(run.served[round]!.read).toBe(run.served[round - 1]!.total);
    }
    expect(run.served[0]!.read).toBe(0);
    // What the provider reports comes through as the scan's counts: all the input, and the parts of it read from and written to the cache.
    expect(run.usage).toEqual(run.served.map(({ total, read, written }) => ({ input: total, cached: read, written })));
    // The instructions, the tools and the settings are the same bytes on every request of the run.
    for (const body of run.bodies.slice(1)) for (const field of ["tools", "system", "tool_choice", "output_config"] as const) expect(body[field]).toEqual(run.bodies[0]![field]);
    expect(run.bodies[0]!.tool_choice).toEqual(AUTO);
  });

  test("a request marks the last tool, the system prompt, where the last round ended and its own end, and nothing more", async () => {
    const run = await converse(6, 4);
    const ends = run.bodies.map(body => blocksOf(body).length - 1);
    const tools = scanTools.length;
    expect(run.bodies[0]!.tools!.map(tool => tool.cache_control)).toEqual([...scanTools.slice(1).map(() => undefined), MARK]);
    expect(run.bodies[0]!.system).toEqual([expect.objectContaining({ type: "text", cache_control: MARK })]);
    expect(marksOf(run.bodies[0]!)).toEqual([tools - 1, tools, ends[0]!]);
    for (let round = 1; round < run.bodies.length; round++) expect(marksOf(run.bodies[round]!)).toEqual([tools - 1, tools, ends[round - 1]!, ends[round]!]);
    // The marker is on the newest block of the conversation, whatever kind it is: the task prompt, a tool result, a checkpoint.
    const last = (round: number) => run.bodies[round]!.messages.at(-1)!;
    expect(last(0).content).toEqual([expect.objectContaining({ type: "text", cache_control: MARK })]);
    expect(last(2).content).toEqual([expect.objectContaining({ type: "tool_result", cache_control: MARK })]);
    expect(last(4).content).toEqual([expect.objectContaining({ type: "text", text: expect.stringContaining("checkpoint"), cache_control: MARK })]);
    // The marks above are all there are, round after round: an earlier round leaves none behind in the history, and the
    // model's own turns are sent back as it wrote them.
    for (const body of run.bodies) for (const message of body.messages) if (message.role === "assistant") expect(JSON.stringify(message)).not.toContain("cache_control");
  });

  test("the round before the last only reads, and the last round, which takes the tools away, marks nothing in the conversation", async () => {
    const run = await converse(2, 2);
    expect(run.bodies.map(body => body.tool_choice)).toEqual([AUTO, AUTO, { type: "none" }]);
    // Round 1 reads the task prompt that round 0 wrote and writes nothing: no round could read what it would write.
    expect(run.served[1]).toMatchObject({ read: run.served[0]!.total, written: 0 });
    expect(marksOf(run.bodies[1]!)).toHaveLength(3);
    // The last round keeps the tools and the system prompt marked, so it still reads them, and starts the conversation over.
    const final = run.bodies[2]!;
    expect(marksOf(final)).toEqual([scanTools.length - 1, scanTools.length]);
    const instructions = sizeOf(final, ["tools", "system"]);
    expect(run.served[2]).toMatchObject({ read: instructions, written: 0 });
    expect(run.served[2]!.total).toBeGreaterThan(instructions);
  });

  test("a run with one round of tools writes only its instructions and tools, which the next agent reads", async () => {
    const first = await converse(1, 1);
    expect(first.bodies).toHaveLength(2);
    expect(marksOf(first.bodies[0]!)).toEqual([scanTools.length - 1, scanTools.length]);
    expect(first.served[0]!.written).toBe(sizeOf(first.bodies[0]!, ["tools", "system"]));
    expect(first.served[1]).toMatchObject({ read: sizeOf(first.bodies[1]!, ["tools", "system"]), written: 0 });
    // A single request with no round at all (the comparison of duplicates) marks the same two blocks, so it reads what any other agent wrote.
    const second = await converse(0, 0);
    expect(second.bodies).toHaveLength(1);
    expect(marksOf(second.bodies[0]!)).toEqual([scanTools.length - 1, scanTools.length]);
  });

  test("the instructions and tools an earlier agent wrote are read by the next one, whatever its own task", async () => {
    const cache = new StandInCache();
    const ran: Served[] = [];
    for (const prompt of ["Review the access control of the orders module.", "Validate the finding about the upload handler."]) {
      const client = new AnthropicClient("test", "test", async (_url, init) => { ran.push(cache.serve(JSON.parse(String(init.body)))); return response(); });
      await client.run(options({ prompt, steps: 0 }));
    }
    expect(ran[0]!.read).toBe(0);
    expect(ran[1]!.read).toBeGreaterThan(0);
    expect(ran[1]!.read).toBe(ran[0]!.written);
  });

  test("a pass with no tools marks only its system prompt, and a custom system prompt is the one marked", async () => {
    let body!: Wire;
    const client = new AnthropicClient("test", "test", async (_url, init) => { body = JSON.parse(String(init.body)); return response(); });
    await client.run(options({ steps: 0, allowTools: false, system: "You are the Assistant." }));
    expect(body.tools).toBeUndefined();
    expect(body.system).toEqual([{ type: "text", text: "You are the Assistant.", cache_control: MARK }]);
    expect(marksOf(body)).toEqual([0]);
  });

  test("the stand-in cache is not generous: a prefix that changed is read from nowhere", async () => {
    // Without this the checks above could pass against a cache that reads everything.
    const run = await converse(6, 4);
    const doctored = structuredClone(run.bodies[1]!);
    (doctored.messages[0]!.content as Record<string, any>[])[0]!.text += " (written at 12:00:01)";
    const served = run.cache.serve(doctored);
    expect(served.read).toBe(sizeOf(doctored, ["tools", "system"]));
    expect(served.written).toBeGreaterThan(0);
  });
});

test("the cache reads and writes a response reports are passed on as parts of the input", async () => {
  const seen: (number | undefined)[][] = [];
  // 10 tokens after the last marked block, 3 read from the cache and 2 written to it: 15 in all.
  const client = new AnthropicClient("test", "test", async () => response());
  await client.run(options({ steps: 0, onUsage: (...counts) => { seen.push(counts); } }));
  expect(seen).toEqual([[15, 5, 3, 2]]);
  // A response that says nothing about the cache has neither.
  const silent = new AnthropicClient("test", "test", async () => Response.json({ content: text, stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }));
  await silent.run(options({ steps: 0, onUsage: (...counts) => { seen.push(counts); } }));
  expect(seen[1]).toEqual([10, 5, 0, 0]);
});
