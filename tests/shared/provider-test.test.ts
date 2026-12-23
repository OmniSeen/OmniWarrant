import { expect, test } from "bun:test";
import { NOT_TESTABLE, canTestProvider, describeProviderTest, formatLatency, providerTestInputSchema, testedAgo, type ProviderTestResult } from "../../src/shared/provider-test";

const result = (patch: Partial<ProviderTestResult> = {}): ProviderTestResult => ({
  provider: "openai", model: "gpt-test", api: "responses", testedAt: "2026-12-20T10:00:00.000Z", verdict: "ready", reached: true, latencyMs: 320,
  toolCall: "recognized", structured: "accepted", problems: [], ...patch,
});

test("only providers that can run a pentest, and that the test knows how to speak to, can be tested", () => {
  for (const ref of ["openai", "morph", "custom:11111111-1111-4111-8111-111111111111"]) expect(canTestProvider(ref), ref).toBe(true);
  // Anthropic runs pentests but its Messages API is not one the test speaks to yet; Codex and Claude Code run none; "custom" alone is not an endpoint; an unknown name is not a provider.
  for (const ref of ["anthropic", "codex", "claude-code", "custom", "", "gpt", "constructor", "__proto__", "toString", "hasOwnProperty"]) expect(canTestProvider(ref), ref).toBe(false);
  expect(NOT_TESTABLE).toContain("OpenAI, Morph and custom endpoints");
});

test("the request names a model or nothing, and nothing else", () => {
  expect(providerTestInputSchema.parse({})).toEqual({});
  expect(providerTestInputSchema.parse({ model: "  gpt-5-mini " })).toEqual({ model: "gpt-5-mini" });
  for (const bad of [{ model: "" }, { model: "   " }, { model: "x".repeat(201) }, { model: 5 }, { key: "k" }, { model: "m", extra: true }, "gpt"]) expect(providerTestInputSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
});

test("a latency is milliseconds below ten seconds and seconds above", () => {
  expect(formatLatency(320)).toBe("320 ms");
  expect(formatLatency(319.6)).toBe("320 ms");
  expect(formatLatency(0)).toBe("0 ms");
  expect(formatLatency(-5)).toBe("0 ms");
  expect(formatLatency(9_999)).toBe("9999 ms");
  expect(formatLatency(12_345)).toBe("12.3 s");
});

test("the age of a test is said in words", () => {
  const now = new Date("2026-12-20T12:00:00.000Z");
  const at = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
  expect(testedAgo(at(5), now)).toBe("just now");
  expect(testedAgo(at(120), now)).toBe("2 min ago");
  expect(testedAgo(at(3 * 3600), now)).toBe("3 h ago");
  expect(testedAgo(at(3 * 86_400), now)).toBe("3 days ago");
  // A clock that is a little behind, or a date that cannot be read, says nothing wrong.
  expect(testedAgo(new Date(now.getTime() + 5000).toISOString(), now)).toBe("just now");
  expect(testedAgo("yesterday", now)).toBe("");
});

test("a test that found everything is a green badge with its speed, and a line for each thing checked", () => {
  const summary = describeProviderTest(result({ window: 131072, answeredModel: "gpt-test", tokens: { input: 1234, output: 56 } }));
  expect(summary.tone).toBe("good");
  expect(summary.badge).toBe("Connected · 320 ms");
  expect(summary.checks.map(check => [check.id, check.tone])).toEqual([["connection", "good"], ["tool", "good"], ["structured", "good"], ["window", "good"], ["cost", "muted"]]);
  expect(summary.checks.find(check => check.id === "connection")!.text).toBe("The endpoint answered in 320 ms.");
  expect(summary.checks.find(check => check.id === "window")!.text).toBe("131,072 tokens, as the endpoint reports it.");
  expect(summary.checks.find(check => check.id === "cost")!.text).toBe("1,234 input and 56 output tokens.");
  expect(summary.model).toBe("gpt-test");
  expect(summary.problems).toEqual([]);
});

test("a window the endpoint does not report is said to be unreported, never filled in", () => {
  expect(describeProviderTest(result()).checks.find(check => check.id === "window")).toMatchObject({ tone: "muted", text: "Not reported by the endpoint." });
  expect(describeProviderTest(result()).checks.some(check => check.id === "cost")).toBe(false);
});

test("a fallback for the schema is as good as the schema, and says how it works", () => {
  const summary = describeProviderTest(result({ structured: "fallback" }));
  expect(summary).toMatchObject({ tone: "good", badge: "Connected · 320 ms" });
  expect(summary.checks.find(check => check.id === "structured")).toMatchObject({ tone: "good" });
  expect(summary.checks.find(check => check.id === "structured")!.text).toContain("sends the schema in the prompt");
});

test("a caveat is an amber badge that says so, a failure is a red one, and an endpoint that was never reached says that", () => {
  expect(describeProviderTest(result({ verdict: "limited", structured: "unclean" }))).toMatchObject({ tone: "warn", badge: "Connected · 320 ms · limited" });
  expect(describeProviderTest(result({ verdict: "limited", latencyMs: 12_000 })).badge).toBe("Connected · 12.0 s · limited");
  const failed = describeProviderTest(result({ verdict: "failed", toolCall: "not-called", problems: ["It answered in text."] }));
  expect(failed).toMatchObject({ tone: "bad", badge: "Test failed", problems: ["It answered in text."] });
  expect(failed.checks.find(check => check.id === "tool")!.tone).toBe("bad");
  const unreachable = describeProviderTest(result({ verdict: "failed", reached: false, toolCall: "unchecked", structured: "unchecked", problems: ["It could not be reached."] }));
  expect(unreachable).toMatchObject({ tone: "bad", badge: "Not reachable" });
  expect(unreachable.checks.map(check => [check.id, check.tone])).toEqual([["connection", "bad"], ["tool", "muted"], ["structured", "muted"], ["window", "muted"]]);
});

test("every state of the tool call and of the schema has a line, and only the good ones are green", () => {
  const tools = ["recognized", "not-called", "malformed", "rejected", "empty", "unreadable", "unchecked"] as const;
  const structured = ["accepted", "fallback", "unclean", "invalid", "rejected", "empty", "unreadable", "unchecked"] as const;
  const tone = (check: "tool" | "structured", value: string) => describeProviderTest(result(check === "tool" ? { toolCall: value as never } : { structured: value as never })).checks.find(item => item.id === check)!;
  for (const state of tools) expect(tone("tool", state).text.length, state).toBeGreaterThan(10);
  for (const state of structured) expect(tone("structured", state).text.length, state).toBeGreaterThan(10);
  expect(tools.filter(state => tone("tool", state).tone === "good")).toEqual(["recognized"]);
  expect(structured.filter(state => tone("structured", state).tone === "good")).toEqual(["accepted", "fallback"]);
});

test("the model line names the model that answered when the endpoint says it is another", () => {
  expect(describeProviderTest(result({ answeredModel: "gpt-test" })).model).toBe("gpt-test");
  expect(describeProviderTest(result({ answeredModel: "gpt-test-2026-01-01" })).model).toBe("gpt-test (the endpoint says it answered with gpt-test-2026-01-01)");
});
