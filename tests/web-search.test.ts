import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatToolSet } from "../src/core/chat-tools";
import { dashboardApproval } from "../src/core/run-consent";
import { searchWords } from "../src/core/web-search";
import { LocalWorkspace, type WorkspaceOptions } from "../src/core/workspace";
import { OpenAIClient } from "../src/harnesses/code-scanning/openai";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store } from "../src/harnesses/code-scanning/store";
import { benchApproval } from "../src/harnesses/pentest/bench/consent";
import { Docker } from "../src/harnesses/pentest/docker";
import { searchDesk, type HarnessLauncher, type LaunchOptions } from "../src/harnesses/pentest/runner";
import type { CliRequest, CliRunner } from "../src/providers/cli-process";
import { inspectSearchEvent, webSearcher } from "../src/providers/web-search";
import type { Chat } from "../src/shared/chat";
import type { PentestEvent } from "../src/shared/pentest";
import { WEB_SEARCH_MARK } from "../src/shared/web-search";
import { setupProviders } from "../web/src/pages/pentests/fallback-choice";

/** Web search: off until switched on, the provider's own search, and a request that holds only the words. Every provider here is a fake. */

const roots: string[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
});
async function folder(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-search-test-")));
  roots.push(root);
  return root;
}

const openaiReply = {
  status: "completed", usage: { input_tokens: 700, output_tokens: 50, input_tokens_details: { cached_tokens: 100 } },
  output: [{ type: "web_search_call", status: "completed" }, { type: "message", content: [{ type: "output_text", text: "Version 2.4.50 fixes it.", annotations: [
    { type: "url_citation", url: "https://example.org/advisory", title: "Advisory" }, { type: "url_citation", url: "javascript:alert(1)", title: "x" },
  ] }] }],
};

interface Sent { url: string; body: Record<string, unknown> }
function provider(reply: (sent: Sent[]) => unknown = () => openaiReply) {
  const sent: Sent[] = [];
  const fetcher = async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return Response.json(reply(sent));
  };
  return { sent, fetcher };
}

async function workspaceOf(options: WorkspaceOptions = {}) {
  const home = options.home ?? await folder();
  const { sent, fetcher } = provider();
  const launched: LaunchOptions[] = [];
  const launcher: HarnessLauncher = launch => {
    launched.push(launch);
    let release = () => {};
    const done = new Promise<number>(resolve => { release = () => resolve(130); });
    return { done, stop: () => release() };
  };
  const workspace = new LocalWorkspace({
    home, searchFetch: fetcher, listModels: async () => [{ id: "fixture-model", label: "fixture-model" }],
    pentests: { root: home, skipChecks: true, launcher, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })) },
    ...options,
  });
  workspaces.push(workspace);
  await workspace.configureCredential("openai", "fixture-openai-key");
  const pentest = () => workspace.pentests.create({ name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true } });
  const launchedAfter = async (count: number) => {
    for (let attempt = 0; attempt < 2000 && launched.length <= count; attempt++) await Bun.sleep(10);
    return launched[count]!;
  };
  return { workspace, sent, pentest, launched, launchedAfter };
}
const model = { provider: "openai", model: "fixture-model" };

describe("on unless switched off", () => {
  test("switched off, nothing is searched, no tool is offered and no consent names a search", async () => {
    const { workspace, sent, pentest } = await workspaceOf();
    expect((await workspace.getConfiguration()).webSearch).toBe(true);
    expect(sent).toEqual([]);
    await workspace.updateSettings({ webSearch: false });
    expect(await workspace.webSearcher(model)).toBeUndefined();
    expect((await workspace.privacy()).channels.find(channel => channel.id === "web-search")).toMatchObject({ state: "off", setting: "webSearch" });
    expect(chatToolSet(false).definitions.some(tool => tool.name === "web_search")).toBe(false);
    const named = await workspace.pentests.consentProviders((await pentest()).id);
    expect(named).toEqual(["OpenAI API"]);
    expect(sent).toEqual([]);
  }, 60_000);

  test("switched on, OpenAI searches its index with the words alone, it is recorded, and switching off stops the next search", async () => {
    const { workspace, sent } = await workspaceOf();
    await workspace.updateSettings({ webSearch: true });
    const search = (await workspace.webSearcher(model))!;
    const found = await search("apache 2.4.49 traversal", AbortSignal.timeout(5000));
    expect(found).toEqual({ answer: "Version 2.4.50 fixes it.", sources: [{ title: "Advisory", url: "https://example.org/advisory" }], usage: { input: 700, output: 50, cached: 100 } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.openai.com/v1/responses");
    expect(sent[0]!.body).toMatchObject({ input: [{ role: "user", content: "apache 2.4.49 traversal" }], store: false, tools: [{ type: "web_search", external_web_access: false }] });
    expect((await workspace.privacy()).recent).toEqual([expect.objectContaining({ reason: "web-search", host: "api.openai.com" })]);
    await workspace.updateSettings({ webSearch: false });
    await expect(search("apache", AbortSignal.timeout(5000))).rejects.toThrow("switched off");
    expect(sent).toHaveLength(1);
  });

  test("strict offline mode and a provider with no search have none", async () => {
    const { workspace } = await workspaceOf();
    await workspace.updateSettings({ webSearch: true });
    for (const other of ["morph", "codex", "custom:abc"]) expect(await workspace.webSearcher({ provider: other, model: "m" })).toBeUndefined();
    await workspace.updateSettings({ strictOffline: true });
    expect(await workspace.webSearcher(model)).toBeUndefined();
  });
});

describe("the other providers", () => {
  const unused: CliRunner = async () => { throw new Error("no program"); };

  test("Anthropic is given its search tool without code execution, and a paused search is sent back as it is", async () => {
    const paused = { stop_reason: "pause_turn", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } }] };
    const done = { stop_reason: "end_turn", usage: { input_tokens: 20, cache_read_input_tokens: 4, output_tokens: 8 }, content: [
      { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://example.org/b", title: "B" }] },
      { type: "text", text: "Found it.", citations: [{ type: "web_search_result_location", url: "https://example.org/a", title: "A" }] },
    ] };
    const { sent, fetcher } = provider(all => all.length === 1 ? paused : done);
    const found = await webSearcher({ provider: "anthropic", model: "claude-fixture", key: "k", send: fetcher, runner: unused })!("apache", AbortSignal.timeout(5000));
    expect(found.answer).toBe("Found it.");
    expect(found.sources.map(source => source.url)).toEqual(["https://example.org/b", "https://example.org/a"]);
    expect(found.usage).toEqual({ input: 34, output: 13, cached: 4 });
    expect(sent[0]!.body.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 3 }]);
    expect((sent[1]!.body.messages as unknown[])[1]).toEqual({ role: "assistant", content: paused.content });
  });

  test("Claude Code gets WebSearch and no other tool, only the words, and is stopped when it does anything else", async () => {
    const calls: CliRequest[] = [];
    const lines = [
      { type: "system", subtype: "init", tools: ["WebSearch", "StructuredOutput"], mcp_servers: [] },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "apache" } }] } },
      { type: "result", subtype: "success", usage: { input_tokens: 3, output_tokens: 4 }, structured_output: { answer: "Found.", sources: [{ title: "A", url: "https://example.org/a" }] } },
    ];
    const runner: CliRunner = async request => {
      calls.push(request);
      for (const line of lines) request.onStdoutLine?.(JSON.stringify(line));
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const search = webSearcher({ provider: "claude-code", model: "default", send: async () => new Response(), runner })!;
    expect(await search("apache traversal", AbortSignal.timeout(5000))).toEqual({ answer: "Found.", sources: [{ title: "A", url: "https://example.org/a" }], usage: { input: 3, output: 4, cached: 0 } });
    const [{ command, args, input }] = calls as [CliRequest];
    expect(command).toBe("claude");
    expect(input).toBe("apache traversal");
    for (const flag of ["--tools", "--allowedTools"]) expect(args[args.indexOf(flag) + 1]).toBe("WebSearch");
    expect(args).not.toContain("WebFetch");
    const bash = { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } };
    const fetch_ = { type: "system", subtype: "init", tools: ["WebSearch", "WebFetch"], mcp_servers: [] };
    for (const event of [bash, fetch_]) expect(() => inspectSearchEvent(JSON.stringify(event))).toThrow("did more than search");
  });
});

test("secrets, a pentest's hosts and addresses never go into search words", () => {
  expect(searchWords("  apache\n2.4.49  ")).toBe("apache 2.4.49");
  expect(searchWords("what is at 10.0.0.8")).toBe("what is at 10.0.0.8"); // the Assistant may be asked about an address
  const keep = { forbidden: ["staging.example.com"], secrets: ["hunter2-secret"] };
  for (const words of ["login staging.example.com", "see http://elsewhere.test/x", "exploit 10.0.0.8", "password hunter2-secret", "key sk-proj-abcdefghijklmnopqrstuvwxyz123456", "ab"]) {
    expect(() => searchWords(words, keep)).toThrow();
  }
  expect(searchWords("nginx 1.18 request smuggling", keep)).toBe("nginx 1.18 request smuggling");
});

test("a pentest searches only when its consent named the search: a dialog that leaves it out is refused, and a benchmark never does", async () => {
  const { workspace, sent, pentest, launched, launchedAfter } = await workspaceOf();
  await workspace.updateSettings({ webSearch: true });
  const saved = await pentest();
  const named = (await workspace.pentests.consentProviders(saved.id))!;
  expect(named).toEqual(["OpenAI API", `OpenAI API${WEB_SEARCH_MARK}`]);
  expect(await workspace.pentests.defaultConsentProviders()).toEqual(named);
  expect(setupProviders({ provider: "openai", providerLabel: "OpenAI" }, null, true)).toEqual(["OpenAI", `OpenAI${WEB_SEARCH_MARK}`]);
  expect(setupProviders({ provider: "morph", providerLabel: "Morph" }, null, true)).toEqual(["Morph"]);

  const answer = { agreed: true as const, authorizedBy: "Jordan Lee", targets: ["staging.example.com"] };
  expect(dashboardApproval(answer, "start", saved, Date.now(), named)).toMatchObject({ ok: false });
  const consent = dashboardApproval({ ...answer, providers: [...named] }, "start", saved, Date.now(), named);
  if (!consent.ok) throw new Error(consent.message);
  await workspace.pentests.startRun(saved.id, consent.approval);
  const options = await launchedAfter(launched.length);
  await expect(options.search!("staging.example.com admin")).rejects.toThrow("never names a target");
  expect(sent).toEqual([]);
  expect(await options.search!("apache traversal")).toMatchObject({ answer: "Version 2.4.50 fixes it." });

  // Without a consent that names it, a run gets no search.
  const other = await workspace.pentests.create({ name: "Other", targetUrl: "https://other.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-13", confirmed: true } });
  const before = launched.length;
  await workspace.pentests.startRun(other.id);
  expect((await launchedAfter(before)).search).toBeUndefined();

  const bench = benchApproval(saved, { authorizedBy: "Jordan Lee", providers: ["OpenAI API"], confirmedAt: Date.now() }, named);
  if (!bench.ok) throw new Error(bench.message);
  expect(bench.approval.providers).toEqual(["OpenAI API"]);
}, 90_000);

test("the desk answers the engine's searches and puts the words on the run's activity", async () => {
  const delivered: unknown[] = [], said: PentestEvent[] = [];
  const desk = searchDesk(async words => ({ answer: String(words) }), async (file, content) => { delivered.push([file, JSON.parse(content)]); }, event => said.push(event));
  expect(desk({ at: "", event: "intel_request", id: "0123456789abcdef" })).toBe(false);
  expect(desk({ at: "", event: "search_request", id: "../x", words: "a" })).toBe(true);
  desk({ at: "", event: "search_request", id: "0123456789abcdef", words: "apache" });
  await Bun.sleep(20);
  expect(delivered).toEqual([["0123456789abcdef.json", { ok: true, answer: { answer: "apache" } }]]);
  expect(said.map(event => event.text)).toEqual(["Web search: apache"]);
});

test("the Assistant searches through the provider, counts what it cost and marks what it read", async () => {
  const requests: { tools?: { name: string }[]; input: { type?: string; output?: string }[] }[] = [];
  const call = { type: "function_call", name: "web_search", arguments: JSON.stringify({ words: "apache traversal" }), call_id: "call-1" };
  const client = new OpenAIClient("fixture", "fixture-model", undefined, async (_url, init) => {
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ status: "completed", usage: { input_tokens: 10, output_tokens: 2 }, output: [requests.length === 1 ? call : { type: "message", content: [{ type: "output_text", text: "Fixed in 2.4.50." }] }] });
  });
  const { workspace, sent } = await workspaceOf({ clientFactory: () => client });
  await workspace.updateSettings({ webSearch: true, provider: "openai", model: "fixture-model" });
  let chat: Chat = await workspace.createChat({ message: "Is 2.4.49 vulnerable?", provider: "openai", root: null });
  for (let attempt = 0; attempt < 500 && chat.messages.some(message => message.state === "pending"); attempt++) { await Bun.sleep(10); chat = await workspace.getChat(chat.id); }
  const reply = chat.messages[1]!;
  expect(reply).toMatchObject({ state: "complete", content: "Fixed in 2.4.50." });
  expect(requests[0]!.tools!.map(tool => tool.name)).toContain("web_search");
  expect(requests[1]!.input.at(-1)!.output).toContain("OMNIWARRANT_DATA");
  expect(requests[1]!.input.at(-1)!.output).toContain("https://example.org/advisory");
  expect(sent).toHaveLength(1);
  expect(reply.steps).toContain("Searched the web for: apache traversal");
  expect(reply.outsideReads).toContain("web search results");
  expect(reply.usage).toMatchObject({ inputTokens: 720, outputTokens: 54 });
}, 60_000);

test("a chat about one project, which reads its source, is given no web search", async () => {
  const offered: string[][] = [];
  const client = new OpenAIClient("fixture", "fixture-model", undefined, async (_url, init) => {
    offered.push((JSON.parse(String(init.body)) as { tools: { name: string }[] }).tools.map(tool => tool.name));
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Done." }] }] });
  });
  const home = await folder(), project = await folder();
  await mkdir(join(project, "src"));
  const report = newReport(project, "fixture-model");
  report.state = "complete";
  report.finishedAt = report.startedAt;
  await new Store(project, home).save(report);
  const { workspace, sent } = await workspaceOf({ home, clientFactory: () => client });
  await workspace.updateSettings({ webSearch: true, provider: "openai", model: "fixture-model" });
  let chat: Chat = await workspace.createChat({ message: "Read it.", provider: "openai", root: project });
  for (let attempt = 0; attempt < 500 && chat.messages.some(message => message.state === "pending"); attempt++) { await Bun.sleep(10); chat = await workspace.getChat(chat.id); }
  expect(offered[0]).toContain("read_file");
  expect(offered[0]).not.toContain("web_search");
  expect(sent).toEqual([]);
}, 60_000);
