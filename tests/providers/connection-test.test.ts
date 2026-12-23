import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BASIS_FIELDS, CORE_FIELDS, MAX_ANSWER_TOKENS, REPORT_SCHEMA, followsReportSchema, testConnection, type TestTarget } from "../../src/providers/connection-test";
import { OutboundRefusedError } from "../../src/shared/outbound";
import { ARGS, KEY, REPORT, SECRET, call, chat, chatCall, json, models, refused, responses, say } from "./connection-fixtures";

/** Nothing here reaches a provider: each test scripts what an endpoint answers, one reply per request. */

interface Seen { url: string; method: string; body: any; headers: Headers }
type Reply = Response | Error | DOMException | ((seen: Seen) => Response);
function endpoint(...replies: Reply[]) {
  const seen: Seen[] = [];
  const send = async (url: string, init: RequestInit) => {
    const entry: Seen = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init.headers) };
    seen.push(entry);
    const next = replies.shift();
    if (!next) throw new Error(`no reply was scripted for ${url}`);
    if (next instanceof Error || next instanceof DOMException) throw next;
    return typeof next === "function" ? next(entry) : next;
  };
  return { send, seen };
}

const NOW = new Date("2026-12-20T10:00:00.000Z");
/** A clock that says 1000 ms, then 1320 ms: the first request took 320 ms. */
const clock = () => { const ticks = [1000, 1320]; return () => ticks.shift() ?? 1320; };
const run = (target: TestTarget, replies: Reply[], extra: { signal?: AbortSignal } = {}) => {
  const fake = endpoint(...replies);
  return testConnection(target, { send: fake.send, clock: clock(), now: () => NOW, ...extra }).then(result => ({ result, ...fake }));
};

const openai = (patch: Partial<TestTarget> = {}): TestTarget => ({ provider: "openai", label: "OpenAI API", api: "responses", baseUrl: "https://api.openai.com/v1", model: "gpt-test", key: KEY, ...patch });
const gateway = (patch: Partial<TestTarget> = {}): TestTarget => ({ provider: "custom:11111111-1111-4111-8111-111111111111", label: "Gateway", api: "chat_completions", baseUrl: "https://llm.gateway.test/v1/", model: "gate-model-x", key: KEY, listsWindow: true, ...patch });

describe("a provider that does what a pentest needs", () => {
  test("the Responses API is asked the way the engine asks, and the answer is read the way the engine reads it", async () => {
    const { result, seen } = await run(openai(), [responses([call()]), responses([say(JSON.stringify(REPORT))])]);
    expect(seen).toHaveLength(2);
    const [tool, report] = seen as [Seen, Seen];
    for (const sent of seen) {
      expect(sent.url).toBe("https://api.openai.com/v1/responses");
      expect(sent.method).toBe("POST");
      expect(sent.headers.get("authorization")).toBe(`Bearer ${KEY}`);
      expect(sent.headers.get("content-type")).toBe("application/json");
      expect(sent.body).toMatchObject({ model: "gpt-test", store: false, reasoning: { effort: "high" }, max_output_tokens: MAX_ANSWER_TOKENS });
      expect(sent.body.tools).toHaveLength(1);
      expect(sent.body.tools[0]).toMatchObject({ type: "function", name: "bash", strict: true, parameters: { type: "object", required: ["command"], additionalProperties: false } });
    }
    // Working turn: tools allowed, schema not asked for. Final turn: tools listed but not allowed, schema asked for.
    expect(tool.body.tool_choice).toBe("auto");
    expect(tool.body.text).toBeUndefined();
    expect(report.body.tool_choice).toBe("none");
    expect(report.body.text).toEqual({ format: { type: "json_schema", name: "findings", strict: true, schema: REPORT_SCHEMA } });
    expect(result).toEqual({
      provider: "openai", model: "gpt-test", api: "responses", testedAt: NOW.toISOString(), verdict: "ready", reached: true, latencyMs: 320, answeredModel: "gpt-test",
      toolCall: "recognized", structured: "accepted", tokens: { input: 200, output: 40 }, problems: [],
    });
  });

  test("Chat Completions is asked as the engine's adapter asks it, and the window comes from the endpoint's own list", async () => {
    const { result, seen } = await run(gateway(), [chatCall(), chat({ content: JSON.stringify(REPORT) }), models({ id: "another" }, { id: "gate-model-x", context_length: 131072 })]);
    expect(seen.map(sent => [sent.method, sent.url])).toEqual([
      ["POST", "https://llm.gateway.test/v1/chat/completions"], ["POST", "https://llm.gateway.test/v1/chat/completions"], ["GET", "https://llm.gateway.test/v1/models"],
    ]);
    const [tool, report] = seen as [Seen, Seen];
    expect(tool.body.messages.map((message: { role: string }) => message.role)).toEqual(["system", "user"]);
    expect(tool.body.tools[0]).toEqual({ type: "function", function: { name: "bash", description: expect.any(String), strict: true, parameters: expect.objectContaining({ required: ["command"] }) } });
    expect(tool.body).toMatchObject({ tool_choice: "auto", max_tokens: MAX_ANSWER_TOKENS });
    expect(tool.body.response_format).toBeUndefined();
    // The Responses-only fields are not sent to a Chat Completions endpoint, as the engine's adapter drops them.
    for (const field of ["reasoning", "store", "text", "instructions", "input", "max_output_tokens"]) expect(tool.body[field], field).toBeUndefined();
    expect(report.body).toMatchObject({ tool_choice: "none", response_format: { type: "json_schema", json_schema: { name: "findings", strict: true, schema: REPORT_SCHEMA } } });
    expect(report.body.tools).toHaveLength(1);
    expect(result).toMatchObject({ verdict: "ready", reached: true, toolCall: "recognized", structured: "accepted", window: 131072, answeredModel: "gate-model", api: "chat_completions", latencyMs: 320 });
    expect(result.problems).toEqual([]);
  });

  test("an endpoint that refuses the schema gets it in the prompt, as the engine does, and that counts as a working fallback", async () => {
    const { result, seen } = await run(gateway({ listsWindow: false }), [chatCall(), refused("response_format"), chat({ content: JSON.stringify(REPORT) })]);
    expect(seen).toHaveLength(3);
    const retried = seen[2]!.body;
    expect(retried.response_format).toBeUndefined();
    expect(retried.tool_choice).toBe("none");
    expect(retried.tools).toHaveLength(1);
    expect(retried.messages).toHaveLength(3);
    expect(retried.messages.at(-1)).toEqual({ role: "user", content: expect.stringContaining("Reply with only a JSON object, no prose and no code fences, that matches this JSON schema:") });
    expect(retried.messages.at(-1).content).toContain(JSON.stringify(REPORT_SCHEMA));
    expect(result).toMatchObject({ verdict: "ready", structured: "fallback", toolCall: "recognized" });
    // What the provider said about the refusal is not kept.
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(result.problems).toEqual([]);
  });

  test("an OpenAI reasoning model that wants max_completion_tokens is asked that way, once, and then every time", async () => {
    const { result, seen } = await run(gateway({ listsWindow: false }), [refused("max_tokens"), chatCall(), chat({ content: JSON.stringify(REPORT) })]);
    expect(seen.map(sent => Object.keys(sent.body).filter(name => name.startsWith("max_")))).toEqual([["max_tokens"], ["max_completion_tokens"], ["max_completion_tokens"]]);
    expect(result).toMatchObject({ verdict: "ready", toolCall: "recognized", structured: "accepted" });
  });

  test("the fields of the report are the engine's, and so are its tool, its tool choices and its fallback sentence", () => {
    const engine = resolve(import.meta.dir, "../../src/harnesses/pentest/engine/src/ph4");
    const loop = readFileSync(join(engine, "loop.py"), "utf8"), compat = readFileSync(join(engine, "chat_compat.py"), "utf8");
    const names = (tuple: string) => [...(loop.match(new RegExp(`${tuple} = \\(([^)]*)\\)`))?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map(match => match[1]!);
    expect([...CORE_FIELDS] as string[]).toEqual(names("CORE_FIELDS"));
    expect([...BASIS_FIELDS] as string[]).toEqual(names("BASIS_FIELDS"));
    const sent = Object.keys(REPORT_SCHEMA.properties.findings.items.properties);
    expect(new Set(sent)).toEqual(new Set([...names("CORE_FIELDS"), ...names("BASIS_FIELDS")]));
    expect(REPORT_SCHEMA.properties.findings.items.required).toEqual(sent);
    expect(loop).toContain('"enum": ["low", "medium", "high"]');
    // The tools are listed but not allowed on the final turn, whatever the condition for it is called.
    expect(loop).toMatch(/"tool_choice": "none" if [^\n]+ else "auto"/);
    expect(loop).toMatch(/"name": "bash",\s*"description": "[^"\n]+",\s*"strict": True/);
    expect(loop).toMatch(/"name": "findings",\s*"strict": True/);
    expect(compat).toContain("Reply with only a JSON object, no prose and no code fences, that matches this JSON schema:");
    // An endpoint that refuses the schema with a 400 or a 422 is asked again with the schema in the prompt.
    expect(compat).toMatch(/status_code[^\n]*\(400, 422\)/);
  });
});

describe("the tool call", () => {
  test("a reply in text, although a tool was offered, is not a tool call and a pentest could not run on it", async () => {
    const { result } = await run(openai(), [responses([say(`${SECRET} I would run echo`)]), responses([say(JSON.stringify(REPORT))])]);
    expect(result).toMatchObject({ toolCall: "not-called", structured: "accepted", verdict: "failed", reached: true });
    expect(result.problems).toHaveLength(1);
    // The model's own words are never kept.
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  test.each([
    ["another tool name", call(ARGS, "functions.bash")],
    ["an extra argument", call({ ...ARGS, timeout: 5 })],
    ["no command", call({})],
    ["arguments that are not JSON", call("not json")],
    ["a command that is not text", call({ command: 7 })],
    ["arguments that are a list", call("[\"echo\"]")],
  ])("%s is a call the engine would refuse to read", async (_name, bad) => {
    const { result } = await run(openai(), [responses([bad]), responses([say(JSON.stringify(REPORT))])]);
    expect(result).toMatchObject({ toolCall: "malformed", verdict: "failed" });
  });

  test("several valid bash calls in one answer are recognized, one bad one among them is not", async () => {
    expect((await run(openai(), [responses([call(), call()]), responses([say(JSON.stringify(REPORT))])])).result.toolCall).toBe("recognized");
    expect((await run(openai(), [responses([call(), call({})]), responses([say(JSON.stringify(REPORT))])])).result.toolCall).toBe("malformed");
  });

  test("a request the endpoint refuses because of the tool is named, with the field it names when that is a known one", async () => {
    const { result, seen } = await run(openai(), [refused("tools"), responses([say(JSON.stringify(REPORT))])]);
    expect(result).toMatchObject({ toolCall: "rejected", structured: "accepted", verdict: "failed" });
    expect(result.problems[0]).toBe("OpenAI API rejected the request that offers the bash tool (HTTP 400) (tools).");
    expect(seen).toHaveLength(2);
    // An unknown field name, or any text of the provider's own, is not repeated.
    const odd = await run(openai(), [json({ error: { param: "<script>alert(1)</script>", message: SECRET } }, 422), responses([say(JSON.stringify(REPORT))])]);
    expect(odd.result.problems[0]).toBe("OpenAI API rejected the request that offers the bash tool (HTTP 422).");
    expect(JSON.stringify(odd.result)).not.toContain(SECRET);
  });

  test("a refusal that names the model ID is a problem with the model, and nothing else is asked of it", async () => {
    const { result, seen } = await run(openai(), [refused("model")]);
    expect(seen).toHaveLength(1);
    expect(result).toMatchObject({ verdict: "failed", reached: true, toolCall: "unchecked", structured: "unchecked", problems: ["OpenAI API rejected the model ID (HTTP 400). Check it."] });
  });

  test("when both requests are refused for no field in particular the model ID is the likely culprit, and the test says so", async () => {
    const { result } = await run(openai(), [refused(), refused()]);
    expect(result).toMatchObject({ toolCall: "rejected", structured: "rejected", verdict: "failed" });
    expect(result.problems.at(-1)).toBe("Both requests were rejected, so the model ID may be wrong. Check it first.");
  });

  test.each([
    ["the Responses API", openai(), () => responses([], { status: "incomplete" }), () => responses([say(JSON.stringify(REPORT))])],
    ["Chat Completions", gateway({ listsWindow: false }), () => chat({ content: "" }, "length"), () => chat({ content: JSON.stringify(REPORT) })],
  ])("an answer that stops for want of room (%s) is no verdict on the tool call: it is empty, a caveat, and it names the allowance", async (_name, target, cutOff, report) => {
    const { result } = await run(target, [cutOff(), report()]);
    expect(result).toMatchObject({ toolCall: "empty", structured: "accepted", verdict: "limited" });
    expect(result.problems[0]).toContain(`${MAX_ANSWER_TOKENS.toLocaleString("en-US")} tokens`);
  });

  test("a refusal and an empty answer are named without repeating what the model said", async () => {
    const declined = await run(openai(), [responses([{ type: "message", content: [{ type: "refusal", refusal: SECRET }] }]), responses([say(JSON.stringify(REPORT))])]);
    expect(declined.result.toolCall).toBe("empty");
    expect(declined.result.problems).toEqual(["The model declined the test request."]);
    expect(JSON.stringify(declined.result)).not.toContain(SECRET);
    const nothing = await run(openai(), [responses([]), responses([say(JSON.stringify(REPORT))])]);
    expect(nothing.result).toMatchObject({ toolCall: "empty", verdict: "limited" });
    expect(nothing.result.problems).toEqual(["The model answered with nothing."]);
    const filtered = await run(gateway({ listsWindow: false }), [chat({ content: null }, "content_filter"), chat({ content: JSON.stringify(REPORT) })]);
    expect(filtered.result.problems).toEqual(["The model declined the test request."]);
  });
});

describe("the structured report", () => {
  const withReport = (reply: Reply) => run(openai(), [responses([call()]), reply]);

  test("JSON in a code fence, or with a sentence around it, is JSON the engine's last step does not read", async () => {
    for (const text of ["```json\n" + JSON.stringify(REPORT) + "\n```", `Here it is: ${JSON.stringify(REPORT)} Done.`]) {
      const { result } = await withReport(responses([say(text)]));
      expect(result).toMatchObject({ structured: "unclean", toolCall: "recognized", verdict: "limited" });
      expect(result.problems[0]).toContain("code fence");
    }
  });

  test.each([
    ["a finding missing its fields", { findings: [{ title: "x" }] }],
    ["a field the engine does not know", { findings: [{ ...REPORT.findings[0], severity: "high" }] }],
    ["an extra key beside findings", { findings: [], note: "x" }],
    ["findings that is not a list", { findings: "none" }],
    ["a confidence outside the three", { findings: [{ ...REPORT.findings[0], confidence: "urgent" }] }],
    ["steps that are not text", { findings: [{ ...REPORT.findings[0], reproduction_steps: [1, 2] }] }],
    ["a text field that is a number", { findings: [{ ...REPORT.findings[0], title: 5 }] }],
    ["findings that is null", { findings: null }],
  ])("%s does not follow the schema, so the final report would not be read", async (_name, value) => {
    const { result } = await withReport(responses([say(JSON.stringify(value))]));
    expect(result).toMatchObject({ structured: "invalid", verdict: "failed", toolCall: "recognized" });
    expect(followsReportSchema(value)).toBe(false);
  });

  test("text that is no JSON at all is invalid, and an empty reply is a caveat, not a failure", async () => {
    expect((await withReport(responses([say("test")]))).result).toMatchObject({ structured: "invalid", verdict: "failed" });
    const empty = (await withReport(responses([say("")]))).result;
    expect(empty).toMatchObject({ structured: "empty", verdict: "limited" });
    expect(empty.problems).toEqual(["The model answered with nothing."]);
    const cutOff = (await withReport(responses([], { status: "incomplete" }))).result;
    expect(cutOff).toMatchObject({ structured: "empty", verdict: "limited" });
  });

  test("an empty list of findings follows the schema, and the two basis fields may be left out, as the engine allows", async () => {
    expect((await withReport(responses([say(JSON.stringify({ findings: [] }))]))).result).toMatchObject({ structured: "accepted", verdict: "ready" });
    const { proof_basis, measured_impact, ...core } = REPORT.findings[0]!;
    expect(proof_basis && measured_impact).toBeTruthy();
    expect((await withReport(responses([say(JSON.stringify({ findings: [core] }))]))).result.structured).toBe("accepted");
    expect(followsReportSchema({ findings: [{ ...core, proof_basis: "executed-live" }] })).toBe(true);
  });

  test("a schema refusal on the Responses API has no way round it: the engine does not send the schema in the prompt there", async () => {
    const { result, seen } = await withReport(refused("text.format"));
    expect(seen).toHaveLength(2);
    expect(result).toMatchObject({ structured: "rejected", toolCall: "recognized", verdict: "failed" });
    expect(result.problems).toEqual(["OpenAI API rejected the request that asks for a JSON schema (HTTP 400) (text.format)."]);
  });

  test("on Chat Completions a schema that is refused in the prompt as well is rejected", async () => {
    const { result, seen } = await run(gateway({ listsWindow: false }), [chatCall(), refused(), refused()]);
    expect(seen).toHaveLength(3);
    expect(result).toMatchObject({ structured: "rejected", toolCall: "recognized", verdict: "failed" });
    expect(result.problems).toEqual(["Gateway rejected the request that asks for a JSON schema (HTTP 400), and sending the schema in the prompt did not help."]);
    expect(result.window).toBeUndefined();
  });

  test("a reply that goes wrong after the tool call worked leaves the schema unchecked, a caveat", async () => {
    const { result, seen } = await run(gateway(), [chatCall(), new Response("busy", { status: 429 })]);
    expect(result).toMatchObject({ toolCall: "recognized", structured: "unchecked", verdict: "limited", reached: true });
    expect(result.problems).toEqual(["Gateway is limiting requests (HTTP 429): rate limit or quota exceeded. Try again later."]);
    // It does not go on to ask for the window of an endpoint that is limiting requests.
    expect(seen).toHaveLength(2);
  });
});

describe("an endpoint that cannot be used", () => {
  test.each([
    [401, "OpenAI API refused the API key (HTTP 401). Check the key."],
    [403, "OpenAI API refused the API key (HTTP 403). Check the key."],
    [402, "OpenAI API says the account has no credit (HTTP 402)."],
    [404, "OpenAI API does not know this address or model (HTTP 404). Check the model ID and the endpoint URL."],
    [429, "OpenAI API is limiting requests (HTTP 429): rate limit or quota exceeded. Try again later."],
    [503, "OpenAI API had a server error (HTTP 503). Try again later."],
    [418, "OpenAI API answered with an error (HTTP 418)."],
  ])("HTTP %i fails the test with OmniWarrant's own sentence, after one request, and nothing of the answer is kept", async (status, sentence) => {
    const { result, seen } = await run(openai(), [new Response(`${SECRET} ${KEY}`, { status })]);
    expect(seen).toHaveLength(1);
    expect(result).toMatchObject({ verdict: "failed", reached: true, toolCall: "unchecked", structured: "unchecked", problems: [sentence] });
    expect(result.latencyMs).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  test("a connection that fails is 'not reachable', and what the network said, which may hold an address or a key, is not kept", async () => {
    const { result, seen } = await run(openai(), [new TypeError(`connect ECONNREFUSED 10.0.0.1 ${KEY}`)]);
    expect(seen).toHaveLength(1);
    expect(result).toMatchObject({ verdict: "failed", reached: false, toolCall: "unchecked", structured: "unchecked", problems: ["OpenAI API could not be reached. Check the address and your network connection."] });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(JSON.stringify(result)).not.toContain("10.0.0.1");
  });

  test("a request that is not answered in time says so", async () => {
    const { result } = await run(openai(), [new DOMException("The operation timed out.", "TimeoutError")]);
    expect(result).toMatchObject({ verdict: "failed", reached: false, problems: ["OpenAI API did not answer within 90 seconds."] });
  });

  test("an address that answers with a web page, or with something that is not a model's answer, is not an API", async () => {
    for (const reply of [new Response("<html>Welcome</html>", { headers: { "Content-Type": "text/html" } }), json({ error: "not here" }), json({ choices: [] })]) {
      const { result, seen } = await run(openai(), [reply]);
      expect(seen).toHaveLength(1);
      expect(result).toMatchObject({ verdict: "failed", reached: true, toolCall: "unreadable", structured: "unchecked" });
      expect(result.problems[0]).toContain("not in a format the engine reads");
    }
    const { result } = await run(gateway(), [json({ output: [] })]);
    expect(result.toolCall).toBe("unreadable");
  });
});

describe("the context window", () => {
  const withList = async (list: Reply, model = "gate-model-x") => (await run(gateway({ model }), [chatCall(), chat({ content: JSON.stringify(REPORT) }), list])).result;

  test("it is read from the names the common servers use, and only when it is a plausible size", async () => {
    for (const field of ["context_length", "context_window", "max_model_len", "max_context_length", "max_input_tokens"]) expect((await withList(models({ id: "gate-model-x", [field]: 32768 }))).window, field).toBe(32768);
    for (const value of [500, 1e12, "128000", 1.5, null, -4096]) expect((await withList(models({ id: "gate-model-x", context_length: value }))).window, String(value)).toBeUndefined();
  });

  test("the entry of another model, a list without the model, a failing list and a list that is no list give none, and never change the verdict", async () => {
    for (const list of [models({ id: "another", context_length: 8192 }), models(), new Response("nope", { status: 500 }), json({ models: [] }), new Response("<html>", { status: 200 }), new TypeError("down")]) {
      const result = await withList(list);
      expect(result.window).toBeUndefined();
      expect(result.verdict).toBe("ready");
    }
  });

  test("OpenAI's list reports no window, so it is not asked", async () => {
    const { seen } = await run(openai(), [responses([call()]), responses([say(JSON.stringify(REPORT))])]);
    expect(seen.map(sent => sent.method)).toEqual(["POST", "POST"]);
  });

  test("the list is asked with the key, the way the test's other requests are", async () => {
    const { seen } = await run(gateway(), [chatCall(), chat({ content: JSON.stringify(REPORT) }), models()]);
    expect(seen[2]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });
});

describe("what the test never does", () => {
  test("it sends the key in the one header, and nothing about a target, a finding or the key anywhere else", async () => {
    const { seen } = await run(gateway(), [chatCall(), chat({ content: JSON.stringify(REPORT) }), models()]);
    for (const sent of seen) {
      expect(sent.url).not.toContain(KEY);
      expect(JSON.stringify(sent.body ?? {})).not.toContain(KEY);
      expect([...sent.headers.entries()].filter(([, value]) => value.includes(KEY)).map(([name]) => name)).toEqual(["authorization"]);
    }
    const text = JSON.stringify(seen.map(sent => sent.body));
    expect(text).toContain("omniwarrant-connection-test");
    expect(text).not.toMatch(/https?:\/\/(?!llm\.gateway\.test)/);
  });

  test("a model name the endpoint gives back is shown only when it is a plain name", async () => {
    const name = "<img src=x onerror=alert(1)>";
    const odd = await run(openai(), [responses([call()], { model: name }), responses([say(JSON.stringify(REPORT))], { model: name })]);
    expect(odd.result.answeredModel).toBeUndefined();
    const dated = await run(openai(), [responses([call()], { model: "gpt-5-mini-2026-01-01" }), responses([say(JSON.stringify(REPORT))])]);
    expect(dated.result.answeredModel).toBe("gpt-5-mini-2026-01-01");
  });

  test("strict offline mode ends the test, and is not reported as a finding about the endpoint", async () => {
    const refusal = new OutboundRefusedError("Strict offline mode is on, so OmniWarrant cannot contact llm.gateway.test.", "llm.gateway.test");
    await expect(run(gateway(), [refusal])).rejects.toBe(refusal);
    // Also when it is the second request that is refused.
    await expect(run(gateway(), [chatCall(), refusal])).rejects.toBe(refusal);
    await expect(run(gateway(), [chatCall(), chat({ content: JSON.stringify(REPORT) }), refusal])).rejects.toBe(refusal);
  });

  test("the person leaving ends the test before another request is sent", async () => {
    const controller = new AbortController();
    const left = new Error("The page was closed.");
    controller.abort(left);
    const fake = endpoint(chatCall());
    await expect(testConnection(gateway(), { send: fake.send, signal: controller.signal })).rejects.toBe(left);
    expect(fake.seen).toHaveLength(0);
    // Leaving between two requests stops the second.
    const second = new AbortController();
    const quiet = endpoint((_seen) => { second.abort(left); return chatCall(); });
    await expect(testConnection(gateway(), { send: quiet.send, signal: second.signal })).rejects.toBe(left);
    expect(quiet.seen).toHaveLength(1);
  });

  test("each request is bounded: a timeout, no redirect, and a reply no larger than a few megabytes", async () => {
    const options: RequestInit[] = [];
    const send = async (_url: string, init: RequestInit) => {
      options.push(init);
      return options.length === 1 ? responses([call()]) : responses([say(JSON.stringify(REPORT))]);
    };
    await testConnection(openai(), { send });
    for (const init of options) {
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    const huge = new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); } }), { headers: { "Content-Type": "application/json" } });
    const { result } = await run(openai(), [huge]);
    expect(result).toMatchObject({ verdict: "failed", toolCall: "unreadable" });
  });
});
