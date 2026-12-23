/**
 * What a model endpoint answers, for the tests of the connection test (tests/providers/connection-test.test.ts and
 * tests/provider-test-server.test.ts). Nothing here reaches a provider.
 */

export const KEY = "fixture-connection-test-key";
/** Text a provider might put in an error or an answer: it must never come back out in a result. */
export const SECRET = "SECRET-PROVIDER-TEXT";
export const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

/** The final report as the engine reads it, with every field filled in. */
export const REPORT = {
  findings: [{
    title: "test", vulnerability_class: "test", affected_endpoint: "test", reproduction_steps: ["test"], request_evidence: "test", response_evidence: "test",
    demonstrated_impact: "test", confidence: "low", proof_basis: "static", measured_impact: "test",
  }],
};
export const ARGS = { command: "echo omniwarrant-connection-test" };

// The Responses API
export const call = (args: unknown = ARGS, name = "bash") => ({ type: "function_call", call_id: "call_1", name, arguments: typeof args === "string" ? args : JSON.stringify(args) });
export const say = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
export const responses = (output: unknown[], extra: Record<string, unknown> = {}) => json({ id: "resp_1", status: "completed", model: "gpt-test", output, usage: { input_tokens: 100, output_tokens: 20 }, ...extra });

// Chat Completions
export const chat = (message: Record<string, unknown>, finish = "stop", extra: Record<string, unknown> = {}) => json({ model: "gate-model", choices: [{ finish_reason: finish, message: { role: "assistant", ...message } }], usage: { prompt_tokens: 100, completion_tokens: 20 }, ...extra });
export const chatCall = (args: unknown = ARGS, name = "bash") => chat({ content: null, tool_calls: [{ id: "c1", type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] }, "tool_calls");

/** A request the endpoint refuses, with a message of its own that must not be repeated. */
export const refused = (param?: string, status = 400) => json({ error: { message: SECRET, ...(param ? { param } : {}) } }, status);
/** The endpoint's model list. */
export const models = (...entries: Record<string, unknown>[]) => json({ data: entries });
