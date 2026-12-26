import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ownDataTools } from "../src/core/chat-approvals";
import { confirmedTools, runChatTool, type ChatActions } from "../src/core/chat-tools";
import { claudeWindows } from "../src/core/quota";
import { LocalWorkspace } from "../src/core/workspace";
import { runCli, subscriptionEnvironment, type CliRequest, type CliRunner } from "../src/providers/cli-process";
import { startDashboard } from "../src/server";
import type { ProviderQuota as Quota } from "../src/shared/quota";
import { ProviderQuota, QuotaEntry, quotaShown } from "../web/src/components/ProviderQuota";

/** Provider quotas, with a fake program runner and a fake network: no real CLI is run and nothing is contacted. */

const roots: string[] = [], workspaces: LocalWorkspace[] = [], servers: Bun.Server<void>[] = [];
const variables = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "MORPH_API_KEY"] as const;
const saved = new Map<string, string | undefined>();
beforeEach(() => { for (const name of variables) { saved.set(name, process.env[name]); delete process.env[name]; } });
afterEach(async () => {
  for (const name of variables) { const value = saved.get(name); if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(async workspace => { await workspace.outbound.flush(); await workspace.shutdown(); }));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

/** What `claude -p /usage --output-format stream-json --verbose` writes. */
const report = {
  session: {},
  rate_limits: {
    limits: [
      { kind: "session", group: "session", percent: 1, resets_at: "2026-12-26T17:40:00+00:00", scope: null, severity: "normal", is_active: true },
      { kind: "weekly_all", group: "weekly", percent: 1, resets_at: "2026-12-30T14:00:00+00:00", scope: null, severity: "normal", is_active: false },
    ],
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null, currency: null },
  },
};
const stream = (assistant: object, turns = 0) => [{ type: "system", subtype: "init" }, { type: "assistant", ...assistant }, { type: "result", num_turns: turns }].map(line => JSON.stringify(line)).join("\n") + "\n";
const codexResult = { rateLimits: { primary: { usedPercent: 42.5, windowDurationMins: 300, resetsAt: 1798300000 }, secondary: { usedPercent: 7, windowDurationMins: 10080 }, planType: "plus", credits: { hasCredits: true, unlimited: false, balance: "12.5" } } };

function fakeRunner(options: { claude?: string; codex?: object | "missing" } = {}) {
  const calls: CliRequest[] = [], written: string[] = [];
  const done = (stdout: string, stderr = "") => ({ stdout, stderr, exitCode: 0 });
  const runner: CliRunner = async request => {
    calls.push(request);
    if (request.command === "claude") {
      if (request.args.includes("auth")) return done(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
      return done(options.claude ?? stream({ usage_report: report }));
    }
    if (options.codex === "missing") throw new Error("codex could not start: private-detail");
    if (request.args.includes("login")) return done("", "Logged in using ChatGPT");
    written.push(request.input!);
    for (const reply of [{ method: "remoteControl/status/changed", params: {} }, { id: 1, result: {} }, { id: 2, result: options.codex ?? codexResult }]) {
      const next = request.converse!(JSON.stringify(reply));
      if (next === true) break;
      if (next) written.push(next);
    }
    return done("");
  };
  return { runner, calls, written };
}

type Asked = { url: string; authorization: string | null; redirect: string | undefined };
const answers: Record<string, unknown> = {
  "https://openrouter.ai/api/v1/key": { data: { limit: 20, limit_remaining: 14.5, usage: 5.5, label: "private-label" } },
  "https://api.deepseek.com/user/balance": { balance_infos: [{ currency: "CNY", total_balance: "110.00" }] },
  "https://api.moonshot.ai/v1/users/me/balance": { data: { available_balance: 49.5 } },
  "https://api.siliconflow.com/v1/user/info": { data: { totalBalance: "3.25" } },
  "https://api.morphllm.com/api/v1/account/usage": { total: { spend: 4.2 }, ultraDailyAllowance: { limit: 10, spent: 2.5, resetsAt: "2026-12-27T00:00:00Z" } },
};
function fakeFetch(override: Record<string, () => Response> = {}) {
  const asked: Asked[] = [];
  const fetch = async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    asked.push({ url, authorization: new Headers(init.headers).get("authorization"), redirect: init.redirect });
    return override[url]?.() ?? (url in answers ? Response.json(answers[url]) : new Response("no", { status: 404 }));
  };
  return { fetch, asked };
}

const endpoint = (index: number, name: string, baseUrl: string) => ({ id: `00000000-0000-4000-8000-00000000000${index}`, name, baseUrl, api: "chat_completions" as const, auth: "bearer" as const, header: "" });
const endpoints = [
  endpoint(1, "Router", "https://openrouter.ai/api/v1"), endpoint(2, "Deep", "https://api.deepseek.com"),
  endpoint(3, "Moon", "https://api.moonshot.ai/v1"), endpoint(4, "Silicon", "https://api.siliconflow.com/v1"),
  endpoint(5, "Lookalike", "https://openrouter.ai.example.com/api/v1"), endpoint(6, "Local", "http://127.0.0.1:11434/v1"),
];
const keys = endpoints.map((_, index) => `fixture-key-${index + 1}`);

async function fixture(options: Parameters<typeof fakeRunner>[0] & { override?: Record<string, () => Response> } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-quota-test-")));
  roots.push(home);
  const cli = fakeRunner(options), net = fakeFetch(options.override);
  const workspace = new LocalWorkspace({ home, listModels: async () => [], quota: { runner: cli.runner, send: net.fetch, now: () => new Date("2026-12-26T12:00:00Z") } });
  workspaces.push(workspace);
  return { home, workspace, cli, net };
}
/** Every kind of provider connected. */
async function connectAll(workspace: LocalWorkspace) {
  await workspace.updateSettings({ customEndpoints: endpoints });
  for (const [index, item] of endpoints.entries()) await workspace.configureCredential(`custom:${item.id}`, keys[index]!);
  for (const provider of ["openai", "anthropic", "morph"] as const) await workspace.configureCredential(provider, `fixture-${provider}-key`);
}
const named = (quotas: Quota[], name: string) => quotas.find(quota => quota.name === name)!;
const record = async (workspace: LocalWorkspace) => (await workspace.privacy()).recent.filter(entry => entry.reason === "quota-check");

test("nothing is asked before the person presses the button", async () => {
  const { workspace, cli, net } = await fixture();
  await connectAll(workspace);
  await workspace.getSettings();
  await workspace.privacy();
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  // Reading a page, or following a link to the route, asks nobody: only a POST from the dashboard does.
  expect((await fetch(`http://127.0.0.1:${server.port}/api/quota`)).status).toBe(405);
  expect((await fetch(`http://127.0.0.1:${server.port}/api/quota`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
  expect(cli.calls).toEqual([]);
  expect(net.asked).toEqual([]);
  expect(await record(workspace)).toEqual([]);
  // The component shows only its button until it has been pressed once.
  expect(quotaShown()).toBe(false);
  const page = renderToStaticMarkup(createElement(ProviderQuota, {}));
  expect(page).toContain("Show my quota");
  expect(page).not.toContain("Refresh");
});

test("each key is sent only to its own host, and only its numbers come back", async () => {
  const { workspace, net } = await fixture();
  await connectAll(workspace);
  const quotas = await workspace.quota();
  expect(net.asked.map(item => [item.url, item.authorization]).sort()).toEqual([
    ["https://api.deepseek.com/user/balance", `Bearer ${keys[1]}`],
    ["https://api.moonshot.ai/v1/users/me/balance", `Bearer ${keys[2]}`],
    ["https://api.morphllm.com/api/v1/account/usage", "Bearer fixture-morph-key"],
    ["https://api.siliconflow.com/v1/user/info", `Bearer ${keys[3]}`],
    ["https://openrouter.ai/api/v1/key", `Bearer ${keys[0]}`],
  ]);
  expect(net.asked.every(item => item.redirect === "error")).toBe(true);
  expect(named(quotas, "Router").balances).toEqual([{ kind: "left", amount: 14.5, currency: "USD", limit: 20 }, { kind: "spent", amount: 5.5, currency: "USD" }]);
  expect(named(quotas, "Deep").balances).toEqual([{ kind: "left", amount: 110, currency: "CNY" }]);
  expect(named(quotas, "Moon").balances).toEqual([{ kind: "left", amount: 49.5, currency: "USD" }]);
  expect(named(quotas, "Silicon").balances).toEqual([{ kind: "left", amount: 3.25, currency: "USD" }]);
  expect(named(quotas, "Morph")).toMatchObject({ balances: [{ kind: "spent", amount: 4.2, currency: "USD" }], windows: [{ label: "Daily Ultra allowance", usedPercent: 25, resetsAt: "2026-12-27T00:00:00.000Z" }], checkedAt: "2026-12-26T12:00:00.000Z" });
  expect(named(quotas, "Lookalike").reason).toBe("No quota is published for Lookalike.");
  expect(named(quotas, "Local").reason).toBe("No quota is published for Local.");
  for (const name of ["OpenAI API", "Anthropic API"]) {
    expect(named(quotas, name).reason).toContain("only an admin key sees what was spent");
    expect(named(quotas, name).billingUrl).toStartWith("https://platform.");
  }
  const text = JSON.stringify([quotas, await record(workspace)]);
  for (const secret of [...keys, "fixture-openai-key", "fixture-morph-key", "private-label"]) expect(text).not.toContain(secret);
  expect((await record(workspace)).map(entry => entry.host)).toContain("openrouter.ai");
});

test("one provider that fails hides no other, and its answer is never repeated", async () => {
  const { workspace } = await fixture({ codex: "missing", override: {
    "https://openrouter.ai/api/v1/key": () => new Response("private-error-body", { status: 401 }),
    "https://api.deepseek.com/user/balance": () => { throw new Error("private-network-detail"); },
    "https://api.moonshot.ai/v1/users/me/balance": () => Response.json({ unexpected: "private-shape" }),
    "https://api.siliconflow.com/v1/user/info": () => new Response("private", { status: 500 }),
  } });
  await connectAll(workspace);
  const quotas = await workspace.quota();
  expect(named(quotas, "Router").reason).toBe("Router refused the key, so its quota cannot be read.");
  expect(named(quotas, "Deep").reason).toBe("The quota of Deep could not be read. Try again later.");
  expect(named(quotas, "Moon").reason).toBe("The quota of Moon could not be read. Try again later.");
  expect(named(quotas, "Silicon").reason).toBe("Silicon did not answer the quota check (HTTP 500).");
  expect(named(quotas, "Morph").balances).toHaveLength(1);
  expect(named(quotas, "Claude Code").windows).toHaveLength(2);
  // A command line that is not installed is not a connected provider; asked by name, it says so.
  expect(quotas.some(quota => quota.provider === "codex")).toBe(false);
  expect((await workspace.quota("codex"))[0]!.reason).toContain("not connected");
  expect(JSON.stringify(quotas)).not.toContain("private");
});

test("Claude Code is asked with /usage in isolation, without a model call, and is on the record", async () => {
  const { workspace, cli } = await fixture();
  const [quota] = await workspace.quota("claude-code");
  expect(quota).toMatchObject({ provider: "claude-code", name: "Claude Code", balances: [], windows: [
    { label: "Session limit", usedPercent: 1, resetsAt: "2026-12-26T17:40:00.000Z" },
    { label: "Weekly limit (all models)", usedPercent: 1, resetsAt: "2026-12-30T14:00:00.000Z" },
  ] });
  expect(quota!.reason).toBeUndefined();
  expect(cli.calls.every(call => call.command === "claude" && call.input === undefined)).toBe(true);
  const usage = cli.calls.at(-1)!;
  expect(usage.args.slice(0, 3)).toEqual(["--safe-mode", "--restricted", "--setting-sources"]);
  expect(usage.args.slice(usage.args.indexOf("-p"))).toEqual(["-p", "/usage", "--output-format", "stream-json", "--verbose", "--tools", "", "--strict-mcp-config", "--max-budget-usd", "0.05"]);
  expect(usage.env.ANTHROPIC_API_KEY).toBeUndefined();
  expect((await record(workspace)).map(entry => [entry.host, entry.via, entry.outcome])).toEqual([["claude", "cli", "started"], ["claude", "cli", "started"]]);
});

test("Claude Code's report is read at either level; an old one, or a model's answer, is not a quota", async () => {
  const limits = [{ kind: "weekly_scoped", group: "weekly", percent: 12, resets_at: null, scope: { model: { display_name: "Opus" } } }];
  expect(claudeWindows(stream({ message: { usage_report: { rate_limits: { limits, extra_usage: { is_enabled: true, utilization: 30 } } } } }))).toEqual([{ label: "Weekly limit, Opus", usedPercent: 12 }, { label: "Extra usage", usedPercent: 30 }]);
  expect(claudeWindows(stream({ message: { content: [] } }))).toBeUndefined();
  expect(claudeWindows(stream({ usage_report: report }, 1))).toBeUndefined();
  const { workspace } = await fixture({ claude: stream({ message: { content: [{ type: "text", text: "private-answer" }] } }, 1) });
  const [quota] = await workspace.quota("claude-code");
  expect(quota).toMatchObject({ windows: [], reason: "Claude Code did not report a quota. Update Claude Code, then try again." });
});

test("Codex is asked over its app server, and fails with a sentence", async () => {
  const good = await fixture();
  const [quota] = await good.workspace.quota("codex");
  expect(good.cli.calls.at(-1)!.args).toEqual(["app-server"]);
  expect(good.cli.written.join("").trim().split("\n").map(line => JSON.parse(line).method)).toEqual(["initialize", "initialized", "account/rateLimits/read"]);
  expect(quota).toMatchObject({ plan: "plus", balances: [{ kind: "left", amount: 12.5, currency: "credits" }], windows: [
    { label: "Session limit", usedPercent: 42.5, resetsAt: new Date(1798300000 * 1000).toISOString() }, { label: "Weekly limit", usedPercent: 7 },
  ] });
  const bad = await fixture({ codex: { error: "private" } });
  expect((await bad.workspace.quota("codex"))[0]!.reason).toStartWith("Codex did not report a quota.");
});

test("strict offline mode refuses the check: nothing is run or sent, and the refusal is on the record", async () => {
  const { workspace, cli, net } = await fixture();
  await connectAll(workspace);
  await workspace.updateSettings({ strictOffline: true });
  const quotas = await workspace.quota();
  expect(cli.calls).toEqual([]);
  expect(net.asked).toEqual([]);
  expect(named(quotas, "Router").reason).toStartWith("Strict offline mode is on");
  expect(named(quotas, "Morph").reason).toStartWith("Strict offline mode is on");
  expect((await workspace.quota("claude-code"))[0]!.reason).toStartWith("Strict offline mode is on");
  expect(cli.calls).toEqual([]);
  const entries = await record(workspace);
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.every(entry => entry.outcome === "refused")).toBe(true);
});

test("POST /api/quota answers the dashboard, for every provider or one", async () => {
  const { workspace } = await fixture();
  await workspace.configureCredential("openai", "fixture-openai-key");
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const post = (body: unknown) => fetch(`http://127.0.0.1:${server.port}/api/quota`, { method: "POST", headers: { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" }, body: JSON.stringify(body) });
  const all = await (await post({})).json() as { quotas: Quota[] };
  expect(all.quotas.map(quota => quota.provider)).toEqual(["openai", "claude-code", "codex"]);
  const one = await (await post({ provider: "openai" })).json() as { quotas: Quota[] };
  expect(one.quotas.map(quota => quota.provider)).toEqual(["openai"]);
  expect((await post({ provider: "elsewhere" })).status).toBe(400);
  expect((await post({ url: "https://example.com" })).status).toBe(400);
});

test("the Assistant reads the quota with get_quota, which changes nothing", async () => {
  const asked: unknown[] = [];
  const actions = { quota: async (provider?: string) => { asked.push(provider); return []; } } as unknown as ChatActions;
  expect((await runChatTool(actions, "get_quota", { provider: "" })).result).toEqual({ quotas: [] });
  await runChatTool(actions, "get_quota", { provider: "morph" });
  expect(asked).toEqual([undefined, "morph"]);
  expect(ownDataTools.has("get_quota")).toBe(true);
  expect(confirmedTools.has("get_quota")).toBe(false);
});

test("an entry shows the share used, the reset time, the money left, or why it cannot be read", () => {
  const entry = (patch: Partial<Quota>) => renderToStaticMarkup(createElement(QuotaEntry, { quota: { provider: "openai", name: "Fixture", windows: [], balances: [], checkedAt: "2026-12-26T12:00:00Z", ...patch } }));
  const full = entry({ windows: [{ label: "Session limit", usedPercent: 142.26, resetsAt: "2026-12-26T17:40:00Z" }], balances: [{ kind: "left", amount: 14.5, currency: "USD", limit: 20 }] });
  expect(full).toContain("142.3% used");
  expect(full).toContain("width:100%");
  expect(full).toContain("Resets ");
  expect(full).toContain("$14.50 left of $20.00");
  expect(entry({ reason: "No quota is published for Fixture." })).toContain("No quota is published for Fixture.");
});

test("a program spoken to line by line keeps its input open and is stopped on the last answer", async () => {
  // This runtime stands in for the program: it answers each line and never ends by itself.
  const program = `let text = "", count = 0; setInterval(() => {}, 1000); process.stdin.on("data", chunk => { text += chunk; for (let end = text.indexOf("\\n"); end >= 0; end = text.indexOf("\\n")) { console.log((++count === 1 ? "got " : "then ") + text.slice(0, end)); text = text.slice(end + 1); } });`;
  const heard: string[] = [];
  const result = await runCli({
    command: process.execPath as "codex", args: ["-e", program], cwd: tmpdir(), env: subscriptionEnvironment(), signal: new AbortController().signal, timeoutMs: 20_000,
    input: "one\n", converse(line) { heard.push(line.trim()); return heard.length === 1 ? "two\n" : true; },
  });
  expect(heard).toEqual(["got one", "then two"]);
  expect(result.exitCode).toBe(0);
});

test("reads Claude Code's own sentences when its report carries no limits, and never a model's answer", async () => {
  const { claudeWindows } = await import("../src/core/quota");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, now = new Date(2026, 11, 26, 14, 0);
  const run = (turns: number, place = zone) => claudeWindows([
    JSON.stringify({ type: "assistant", usage_report: { rate_limits: { limits: null } } }),
    JSON.stringify({ type: "result", num_turns: turns, result: `You are currently using your subscription\n\nCurrent session: 1% used · 3m of 5h · resets Dec 26, 6:40pm (${place})\nCurrent week (all models): 12% used · day 3 of 7 · resets Jan 2, 3pm (${place})` }),
  ].join("\n"), now);
  expect(run(0)?.map(item => [item.usedPercent, item.resetsAt])).toEqual([[1, new Date(2026, 11, 26, 18, 40).toISOString()], [12, new Date(2027, 0, 2, 15, 0).toISOString()]]);
  expect(run(0, "Nowhere/Else")?.map(item => item.resetsAt)).toEqual([undefined, undefined]);
  expect(run(1)).toBeUndefined();
});
