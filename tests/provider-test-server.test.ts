import { afterEach, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { UntrustedReads, needsCard } from "../src/core/chat-approvals";
import { LocalWorkspace } from "../src/core/workspace";
import { OUTBOUND_FILE } from "../src/core/outbound";
import type { listProviderModels } from "../src/providers/models";
import { startDashboard } from "../src/server";
import { connectionRows, privacyChannels } from "../src/shared/privacy";
import { providerHosts, type OutboundEntry } from "../src/shared/outbound";
import { NOT_TESTABLE, type ProviderTestResponse } from "../src/shared/provider-test";
import { KEY, REPORT, SECRET, call, chat, chatCall, json, models, responses, say } from "./providers/connection-fixtures";

/**
 * The connection test through the workspace and the dashboard: which request each kind of provider gets, that it goes through the
 * outbound gate and is on the record, that strict offline mode refuses it, and that it is never made unless a person presses the button.
 * Every provider is a fake: the runtime's fetch is replaced, and nothing leaves this machine.
 */

const roots: string[] = [], servers: Bun.Server<void>[] = [], workspaces: LocalWorkspace[] = [];
const realFetch = globalThis.fetch;
const environment = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, MORPH_API_KEY: process.env.MORPH_API_KEY, OPENAI_MODEL: process.env.OPENAI_MODEL, MORPH_MODEL: process.env.MORPH_MODEL };
afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const [name, value] of Object.entries(environment)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

interface Sent { url: string; method: string; headers: Headers; body: any }
/** Replaces the runtime's fetch: what a provider is asked is remembered and answered by `answer`. Requests to the dashboard still go through. */
function providers(answer: (sent: Sent) => Response | Promise<Response>) {
  const asked: Sent[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).hostname === "127.0.0.1") return realFetch(input, init);
    const sent: Sent = { url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    asked.push(sent);
    return answer(sent);
  }) as typeof fetch;
  return asked;
}
/** A provider that does everything a pentest needs, on either API. */
const capable = (sent: Sent): Response => {
  const final = sent.body?.tool_choice === "none";
  if (sent.url.endsWith("/responses")) return responses(final ? [say(JSON.stringify(REPORT))] : [call()]);
  if (sent.url.endsWith("/chat/completions")) return final ? chat({ content: JSON.stringify(REPORT) }) : chatCall();
  return models({ id: "gate-model", context_length: 65536 });
};

async function fixture(options: { listModels?: typeof listProviderModels } = {}) {
  for (const name of Object.keys(environment)) delete process.env[name];
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-provider-test-")));
  roots.push(home);
  const workspace = new LocalWorkspace({ home, listModels: options.listModels ?? (async () => []) });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const request = (path: string, method = "POST", body: unknown = {}, headers: Record<string, string> = { "X-OmniWarrant-Client": "dashboard" }) => realFetch(`${url}${path}`, {
    method, headers: { "Content-Type": "application/json", ...headers }, ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  const test = async (path: string, body: unknown = {}) => {
    const response = await request(path, "POST", body);
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as ProviderTestResponse & { error?: string } };
  };
  return { home, workspace, request, test };
}
const ENDPOINT_ID = "22222222-2222-4222-8222-222222222222";
const endpoint = (patch: Record<string, unknown> = {}) => ({ id: ENDPOINT_ID, name: "Gateway", baseUrl: "https://llm.gateway.test/v1", api: "chat_completions", auth: "bearer", header: "", ...patch });
const entries = async (home: string): Promise<OutboundEntry[]> => (await readFile(join(home, OUTBOUND_FILE), "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line) as OutboundEntry);

test("OpenAI is tested over the Responses API with its saved key, and the result holds nothing but OmniWarrant's own words", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("openai", KEY);
  const asked = providers(capable);
  const { status, text, body } = await app.test("/api/providers/openai/test", { model: "gpt-5-mini" });
  expect(status).toBe(200);
  expect(body.test).toMatchObject({ provider: "openai", model: "gpt-5-mini", api: "responses", verdict: "ready", toolCall: "recognized", structured: "accepted", reached: true });
  expect(body.test.latencyMs).toBeGreaterThanOrEqual(0);
  // Two requests, no model list (OpenAI's list reports no window), both to the Responses endpoint, with the key in the one header.
  expect(asked.map(sent => `${sent.method} ${sent.url}`)).toEqual(["POST https://api.openai.com/v1/responses", "POST https://api.openai.com/v1/responses"]);
  expect(asked.every(sent => sent.headers.get("authorization") === `Bearer ${KEY}`)).toBe(true);
  expect(asked[0]!.body.model).toBe("gpt-5-mini");
  expect(text).not.toContain(KEY);
});

test("without a model in the request, the provider's own model is the one tested", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("openai", KEY);
  await app.workspace.updateSettings({ models: { openai: "gpt-saved" } });
  const asked = providers(capable);
  expect((await app.test("/api/providers/openai/test")).body.test.model).toBe("gpt-saved");
  expect(asked[0]!.body.model).toBe("gpt-saved");
});

test("Morph is tested over Chat Completions at its own address, and its model list may give the window", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("morph", KEY);
  const asked = providers(capable);
  const { status, body } = await app.test("/api/providers/morph/test", { model: "gate-model" });
  expect(status).toBe(200);
  expect(body.test).toMatchObject({ provider: "morph", api: "chat_completions", verdict: "ready", window: 65536 });
  expect(asked.map(sent => `${sent.method} ${sent.url}`)).toEqual([
    "POST https://api.morphllm.com/v1/chat/completions", "POST https://api.morphllm.com/v1/chat/completions", "GET https://api.morphllm.com/v1/models",
  ]);
});

test("a custom endpoint is tested at its own address, in its own API, with its key where it wants it", async () => {
  const app = await fixture();
  await app.workspace.updateSettings({ customEndpoints: [endpoint({ auth: "header", header: "api-key" })] as never });
  await app.workspace.configureCredential(`custom:${ENDPOINT_ID}`, KEY);
  const asked = providers(capable);
  const { status, text, body } = await app.test(`/api/providers/custom:${ENDPOINT_ID}/test`, { model: "gate-model" });
  expect(status).toBe(200);
  expect(body.test).toMatchObject({ provider: `custom:${ENDPOINT_ID}`, api: "chat_completions", verdict: "ready", window: 65536 });
  expect(asked.map(sent => sent.url)).toEqual(["https://llm.gateway.test/v1/chat/completions", "https://llm.gateway.test/v1/chat/completions", "https://llm.gateway.test/v1/models"]);
  for (const sent of asked) {
    expect(sent.headers.get("api-key")).toBe(KEY);
    expect(sent.headers.get("authorization")).toBeNull();
  }
  expect(text).not.toContain(KEY);
});

test("an endpoint that takes no key is tested without one, over the Responses API when it speaks that", async () => {
  const app = await fixture();
  await app.workspace.updateSettings({ customEndpoints: [endpoint({ auth: "none", api: "responses" })] as never });
  const asked = providers(capable);
  const { status, body } = await app.test(`/api/providers/custom:${ENDPOINT_ID}/test`, { model: "local-model" });
  expect(status).toBe(200);
  expect(body.test).toMatchObject({ api: "responses", verdict: "ready" });
  expect(asked.map(sent => sent.url)).toEqual(["https://llm.gateway.test/v1/responses", "https://llm.gateway.test/v1/responses", "https://llm.gateway.test/v1/models"]);
  expect(asked.every(sent => sent.headers.get("authorization") === null)).toBe(true);
});

test("the test goes through the gate: each request is on the record as a connection test, with no path, key or content", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("morph", KEY);
  providers(capable);
  expect((await app.test("/api/providers/morph/test", { model: "gate-model" })).status).toBe(200);
  await app.workspace.outbound.flush();
  const recorded = await entries(app.home);
  expect(recorded.map(entry => `${entry.host} ${entry.reason} ${entry.via} ${entry.outcome} ${entry.status}`)).toEqual(Array(3).fill("api.morphllm.com connection-test app done 200"));
  expect(recorded.every(entry => typeof entry.sent === "number")).toBe(true);
  const text = await readFile(join(app.home, OUTBOUND_FILE), "utf8");
  for (const forbidden of [KEY, "/chat/completions", "/v1", "bash", "omniwarrant-connection-test"]) expect(text, forbidden).not.toContain(forbidden);
  // The Privacy screen shows it in words, under its own name.
  const view = await app.workspace.privacy();
  expect(connectionRows(view.totals).map(row => row.why)).toEqual(["Connection test"]);
  expect(view.channels.find(channel => channel.id === "connection-test")?.reasons).toEqual(["connection-test"]);
});

test("a provider that fails is a result, not an error: the endpoint's words and the key do not come back", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("openai", KEY);
  providers(() => new Response(`${SECRET} ${KEY}`, { status: 401 }));
  const { status, text, body } = await app.test("/api/providers/openai/test", { model: "gpt-5-mini" });
  expect(status).toBe(200);
  expect(body.test).toMatchObject({ verdict: "failed", reached: true, toolCall: "unchecked", problems: ["OpenAI API refused the API key (HTTP 401). Check the key."] });
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain(KEY);
  // A connection that fails outright is the same: the network's own message is not sent back.
  providers(() => { throw new TypeError(`connect ECONNREFUSED ${KEY}`); });
  const down = await app.test("/api/providers/openai/test", { model: "gpt-5-mini" });
  expect(down.body.test).toMatchObject({ verdict: "failed", reached: false });
  expect(down.text).not.toContain(KEY);
  expect(down.text).not.toContain("ECONNREFUSED");
});

test("a provider that is not set up says what to do, and nothing is sent", async () => {
  const app = await fixture();
  const asked = providers(capable);
  const noKey = await app.test("/api/providers/openai/test", { model: "gpt-5-mini" });
  expect(noKey).toMatchObject({ status: 400, body: { error: "Add the API key for OpenAI API in Settings." } });
  const unknown = await app.test(`/api/providers/custom:${ENDPOINT_ID}/test`, { model: "m" });
  expect(unknown).toMatchObject({ status: 400, body: { error: "Set up the custom endpoint in Settings." } });
  // A custom endpoint with no model to test: the model is asked for, by name.
  await app.workspace.updateSettings({ customEndpoints: [endpoint({ auth: "none" })] as never });
  const noModel = await app.test(`/api/providers/custom:${ENDPOINT_ID}/test`);
  expect(noModel.status).toBe(400);
  expect(noModel.body.error).toContain("requires a model");
  expect(asked).toEqual([]);
});

test("only providers the connection test can speak to are tested, even with a key saved (Anthropic runs pentests, but its API is not tested yet)", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("anthropic", KEY);
  const asked = providers(capable);
  for (const provider of ["anthropic", "codex", "claude-code"]) {
    const result = await app.test(`/api/providers/${provider}/test`, { model: "any" });
    expect(result, provider).toMatchObject({ status: 400, body: { error: NOT_TESTABLE } });
  }
  expect(asked).toEqual([]);
  // The workspace itself says the same, to anything that calls it.
  await expect(app.workspace.testProvider("anthropic")).rejects.toThrow(NOT_TESTABLE);
});

test("the request is checked: a post from the dashboard only, with a model or nothing", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("openai", KEY);
  const asked = providers(capable);
  expect((await app.request("/api/providers/openai/test", "POST", {}, {})).status).toBe(403);
  expect((await app.request("/api/providers/openai/test", "GET")).status).toBe(405);
  expect((await app.test("/api/providers/openai/test", { model: "" })).status).toBe(400);
  expect((await app.test("/api/providers/openai/test", { key: "other" })).status).toBe(400);
  expect((await app.test("/api/providers/openai/test", { model: "m", extra: 1 })).status).toBe(400);
  expect((await app.request("/api/providers/openai/test", "POST", "not an object")).status).toBe(400);
  expect((await app.request("/api/providers/nothing/test", "POST", {})).status).toBe(404);
  expect(asked).toEqual([]);
});

test("strict offline mode refuses the test of any provider but the chosen one, says why, and records the refusal", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("openai", KEY);
  await app.workspace.configureCredential("morph", KEY);
  await app.workspace.updateSettings({ provider: "morph", model: "gate-model", strictOffline: true });
  const asked = providers(capable);
  const refused = await app.test("/api/providers/openai/test", { model: "gpt-5-mini" });
  expect(refused.status).toBe(409);
  expect(refused.body.error).toBe("Strict offline mode is on, so OmniWarrant cannot contact api.openai.com. It only connects to api.morphllm.com, morphllm.com. Turn the mode off in Settings, under Privacy, to allow this.");
  expect(asked).toEqual([]);
  await app.workspace.outbound.flush();
  expect((await entries(app.home)).map(entry => `${entry.host} ${entry.reason} ${entry.outcome}`)).toEqual(["api.openai.com connection-test refused"]);
  // The chosen provider is still tested.
  expect((await app.test("/api/providers/morph/test", { model: "gate-model" })).body.test.verdict).toBe("ready");
  expect(asked.length).toBe(3);
});

test("a test is not made when the person has already gone", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("openai", KEY);
  const asked = providers(capable);
  const gone = new AbortController();
  gone.abort(new Error("The page was closed."));
  await expect(app.workspace.testProvider("openai", { model: "gpt-5-mini", signal: gone.signal })).rejects.toThrow("The page was closed.");
  expect(asked).toEqual([]);
});

test("nothing is tested on its own: opening Settings, the model lists and the Privacy screen send no test", async () => {
  const app = await fixture();
  await app.workspace.configureCredential("openai", KEY);
  await app.workspace.configureCredential("morph", KEY);
  const asked = providers(capable);
  for (const path of ["/api/settings", "/api/privacy", "/api/providers/openai/models", "/api/providers/morph/models"]) expect((await app.request(path, "GET")).status, path).toBeLessThan(500);
  await app.workspace.outbound.flush();
  expect(asked).toEqual([]);
  expect((await entries(app.home)).filter(entry => entry.reason === "connection-test")).toEqual([]);
  // The Privacy screen lists the test as something that happens when a button is pressed: no switch, never on.
  const channel = privacyChannels({ provider: providerHosts("openai"), updateCheck: false, updatesConfigured: false }).find(item => item.id === "connection-test")!;
  expect(channel).toMatchObject({ state: "used", stateLabel: "Only when you press Test connection", reasons: ["connection-test"] });
  expect(channel.setting).toBeUndefined();
});

/** The code with its comments blanked: a word in a comment is not a call. */
function code(file: string): string {
  return readFileSync(join(resolve(import.meta.dir, ".."), file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
}
function sources(directory: string): string[] {
  const root = resolve(import.meta.dir, "..");
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}
const FILES = [...sources("src"), ...sources("web/src")].sort();
const callers = (name: string) => FILES.filter(file => new RegExp(`\\b${name}\\(`).test(code(file)));

test("only a button starts a test: the workspace is asked from one route, the engine from the workspace, the page from a click", () => {
  // The one other caller is the Assistant's test_provider, which only a person's Run button on its card can set off.
  expect(callers("testProvider")).toEqual(["src/core/chat-reach.ts", "src/core/workspace.ts", "src/server/index.ts"]);
  expect(needsCard("test_provider", new UntrustedReads())).toBe(true);
  expect(code("src/core/chat-reach.ts").match(/\.testProvider\(/g)).toHaveLength(1);
  expect(callers("testConnection")).toEqual(["src/core/workspace.ts", "src/providers/connection-test.ts"]);
  expect(callers("runProviderTest")).toEqual(["web/src/components/ProviderTest.tsx", "web/src/provider-test.ts"]);
  // The one call in a page is inside the button's click, not in an effect or at load.
  expect(code("web/src/components/ProviderTest.tsx")).toMatch(/onClick=\{\(\) => \{[^}]*runProviderTest\(/);
  expect(code("web/src/components/ProviderTest.tsx")).not.toMatch(/useEffect|useLayoutEffect/);
  // The route starts one only for a POST.
  expect(code("src/server/index.ts")).toMatch(/if \(method !== "POST"\) throw new HttpError\(405, "Method not allowed\."\);\s*if \(!workspace\.testProvider\)/);
});
