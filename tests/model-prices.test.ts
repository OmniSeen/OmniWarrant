import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import type { ModelPrice, ProviderPriceResponse } from "../src/shared/prices";
import type { Settings, SettingsResponse } from "../src/shared/contracts";
import type { ProviderRef } from "../src/shared/providers";

const homes: string[] = [];
const servers: Bun.Server<void>[] = [];
const workspaces: LocalWorkspace[] = [];
const realFetch = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = realFetch;
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

const ENDPOINT = "11111111-2222-4333-8444-555555555555";
const ENDPOINT_REF = `custom:${ENDPOINT}` as ProviderRef;
const gateway = { id: ENDPOINT, name: "Team gateway", baseUrl: "https://llm.gateway.test/v1", api: "chat_completions" as const, auth: "none" as const, header: "" };
const entry = (over: Partial<ModelPrice> = {}): ModelPrice => ({ provider: "openai", model: "gpt-x", input: 2, output: 8, ...over });

/** Never reaches a provider: a request that is made fails the test, unless the test sets its own fake. */
function noNetwork() {
  globalThis.fetch = (async (input: RequestInfo | URL) => { throw new Error(`A test made a real request to ${String(input)}.`); }) as unknown as typeof fetch;
}

/** A workspace whose engine folder holds only a price list, as a stand-in for the engine's prices.json. */
async function fixture(options: { prices?: unknown; credentials?: Record<string, string>; settings?: Record<string, unknown> } = {}) {
  noNetwork();
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-prices-")));
  homes.push(home);
  await chmod(home, 0o700);
  const root = join(home, "engine");
  await mkdir(root, { recursive: true });
  const list = options.prices ?? { _as_of: "2026-12-05", _note: "fixture", "listed-model": { input: 4, cached_input: 0.4, output: 20 }, "written-model": { input: 3, cached_input: 0.3, output: 15, cache_write: 3.75 } };
  await writeFile(join(root, "prices.json"), typeof list === "string" ? list : JSON.stringify(list));
  if (options.credentials) await writeFile(join(home, "credentials.json"), JSON.stringify(options.credentials), { mode: 0o600 });
  const base = { provider: "openai", model: "listed-model", workers: 2, steps: 2, context: "", port: 6969, customEndpoints: [gateway], ...options.settings };
  await writeFile(join(home, "settings.json"), JSON.stringify(base));
  const workspace = new LocalWorkspace({ home, listModels: async () => [], pentests: { root, skipChecks: true } });
  workspaces.push(workspace);
  return { home, root, workspace };
}

/** The workspace's private choice of model for a pentest, as the pentest harness is handed it. */
const pentestModel = (workspace: LocalWorkspace, choice?: { provider: string; name: string }) =>
  (workspace as unknown as { pentestModel(choice?: { provider: string; name: string }): Promise<Record<string, unknown>> }).pentestModel(choice);
const scanLimits = (workspace: LocalWorkspace, settings: Settings) =>
  (workspace as unknown as { scanLimits(settings: Settings): Promise<{ prices?: unknown; spendUsd?: number; maxConcurrent?: number }> }).scanLimits(settings);

test("a price a person enters is dated by OmniWarrant: kept while its figures stand, dated again when they change", async () => {
  const { workspace } = await fixture();
  const before = Date.now();
  const first = await workspace.updateSettings({ modelPrices: [entry({ enteredAt: "1999-01-01T00:00:00.000Z" })] });
  const stamped = first.modelPrices?.[0]?.enteredAt;
  expect(Date.parse(stamped!)).toBeGreaterThanOrEqual(before);
  expect(Date.parse(stamped!)).toBeLessThanOrEqual(Date.now());
  await Bun.sleep(8);
  // The same figures again, and a second model: the first keeps its date, the second is dated now.
  const second = await workspace.updateSettings({ modelPrices: [entry(), entry({ model: "other" })] });
  expect(second.modelPrices?.[0]?.enteredAt).toBe(stamped);
  expect(Date.parse(second.modelPrices![1]!.enteredAt!)).toBeGreaterThan(Date.parse(stamped!));
  await Bun.sleep(8);
  const third = await workspace.updateSettings({ modelPrices: [entry({ output: 9 }), entry({ model: "other" })] });
  expect(Date.parse(third.modelPrices![0]!.enteredAt!)).toBeGreaterThan(Date.parse(stamped!));
  expect(third.modelPrices?.[1]?.enteredAt).toBe(second.modelPrices?.[1]?.enteredAt);
});

test("other settings changes leave the entered prices alone, and an empty list clears them", async () => {
  const { workspace, home } = await fixture();
  await workspace.updateSettings({ modelPrices: [entry()] });
  expect((await workspace.updateSettings({ steps: 9 })).modelPrices).toHaveLength(1);
  expect((await new LocalWorkspace({ home }).getConfiguration()).modelPrices?.[0]).toMatchObject({ provider: "openai", model: "gpt-x", input: 2, output: 8 });
  expect((await workspace.updateSettings({ modelPrices: [] })).modelPrices).toEqual([]);
});

test("a figure outside what a model can cost is refused and nothing is saved", async () => {
  const { workspace } = await fixture();
  await workspace.updateSettings({ modelPrices: [entry()] });
  for (const bad of [entry({ input: -1 }), entry({ output: 1001 }), entry({ cachedInput: Number.NaN }), entry({ provider: "codex" })]) {
    await expect(workspace.updateSettings({ modelPrices: [bad] })).rejects.toThrow();
  }
  await expect(workspace.updateSettings({ modelPrices: [entry(), entry({ input: 3 })] })).rejects.toThrow();
  expect((await workspace.getConfiguration()).modelPrices).toHaveLength(1);
  expect((await workspace.getConfiguration()).modelPrices?.[0]?.input).toBe(2);
});

test("removing an endpoint removes the prices entered for it, and prices for an endpoint that does not exist are not kept", async () => {
  const { workspace } = await fixture();
  const saved = await workspace.updateSettings({ modelPrices: [entry(), entry({ provider: ENDPOINT_REF, model: null }), entry({ provider: ENDPOINT_REF, model: "big" }), entry({ provider: `custom:${"9".repeat(36)}`, model: "ghost" })] });
  expect(saved.modelPrices?.map(item => `${item.provider}/${item.model}`)).toEqual(["openai/gpt-x", `${ENDPOINT_REF}/null`, `${ENDPOINT_REF}/big`]);
  const removed = await workspace.updateSettings({ customEndpoints: [] });
  expect(removed.modelPrices?.map(item => `${item.provider}/${item.model}`)).toEqual(["openai/gpt-x"]);
});

test("a model is priced from what the person entered, else what Morph publishes, else the built-in list, else nothing", async () => {
  const { workspace } = await fixture({ credentials: { openai: "fixture-openai-key" } });
  // Built in: listed in the engine's price list, dated by it.
  expect(await workspace.modelPrice("openai", "listed-model")).toEqual({ source: "builtin", asOf: "2026-12-05", prices: { input: 4, cachedInput: 0.4, output: 20, cacheWrite: 4 }, warnings: [] });
  expect((await workspace.modelPrice("openai", "written-model")).prices?.cacheWrite).toBe(3.75);
  // Nothing known: no cost can be estimated.
  expect(await workspace.modelPrice("openai", "unlisted-model")).toEqual({ source: "unknown", warnings: [] });
  expect(await workspace.modelPrice("anthropic", "listed-model")).toMatchObject({ source: "builtin" });
  // Entered: it replaces the built-in one, and says what it replaced.
  await workspace.updateSettings({ modelPrices: [entry({ model: "listed-model", input: 5, output: 25 }), entry({ model: "unlisted-model", input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1.25 })] });
  const replaced = await workspace.modelPrice("openai", "listed-model");
  expect(replaced).toMatchObject({ source: "entered", prices: { input: 5, cachedInput: 5, output: 25, cacheWrite: 5 }, replaces: { source: "builtin", prices: { input: 4, cachedInput: 0.4, output: 20, cacheWrite: 4 } }, warnings: [] });
  expect(Date.parse(replaced.asOf!)).toBeLessThanOrEqual(Date.now());
  const fresh = await workspace.modelPrice("openai", "unlisted-model");
  expect(fresh).toMatchObject({ source: "entered", prices: { input: 1, cachedInput: 0.1, output: 4, cacheWrite: 1.25 } });
  expect(fresh.replaces).toBeUndefined();
  // Another model of the same provider is not affected.
  expect((await workspace.modelPrice("openai", "written-model")).source).toBe("builtin");
});

test("a price entered for every model of an endpoint applies to each of them, and a model's own price comes first", async () => {
  const { workspace } = await fixture();
  expect((await workspace.modelPrice(ENDPOINT_REF, "llama-local")).source).toBe("unknown");
  await workspace.updateSettings({ modelPrices: [entry({ provider: ENDPOINT_REF, model: null, input: 0.5, output: 1.5 }), entry({ provider: ENDPOINT_REF, model: "big", input: 6, output: 30 })] });
  expect(await workspace.modelPrice(ENDPOINT_REF, "llama-local")).toMatchObject({ source: "entered", anyModel: true, prices: { input: 0.5, output: 1.5 } });
  const own = await workspace.modelPrice(ENDPOINT_REF, "big");
  expect(own).toMatchObject({ source: "entered", prices: { input: 6, output: 30 } });
  expect(own.anyModel).toBeUndefined();
});

test("a plan-based command line has no price per token, whatever is listed or entered for its model name", async () => {
  const { workspace } = await fixture();
  expect((await workspace.modelPrice("codex", "listed-model")).source).toBe("unknown");
  expect((await workspace.modelPrice("claude-code", "listed-model")).source).toBe("unknown");
});

test("an entered price still stands when Morph's price list cannot be read, and Morph's published price is used when nothing was entered", async () => {
  const { workspace } = await fixture({ credentials: { morph: "fixture-morph-key" } });
  let asked = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) !== "https://morphllm.com/api/models/json") return new Response("not found", { status: 404 });
    asked++;
    return Response.json({ data: [{
      id: "morph-test", name: "Morph: Test",
      input_modalities: [{ pricing: [{ type: "prompt", cost_usd: "0.000001" }] }],
      output_modalities: [{ type: "text", supported_parameters: { tools: {} }, pricing: [{ type: "completion", cost_usd: "0.000002" }] }],
    }] });
  }) as unknown as typeof fetch;
  expect(await workspace.modelPrice("morph", "morph-test")).toEqual({ source: "published", prices: { input: 1, cachedInput: 1, output: 2, cacheWrite: 1 }, warnings: [] });
  await workspace.updateSettings({ modelPrices: [entry({ provider: "morph", model: "morph-test", input: 3, output: 6 })] });
  expect(await workspace.modelPrice("morph", "morph-test")).toMatchObject({ source: "entered", prices: { input: 3, output: 6 }, replaces: { source: "published", prices: { input: 1, output: 2 } } });
  // The list is asked for once however many times the screen asks for a price.
  expect(asked).toBe(1);
  // A second workspace whose price list cannot be read: the entered price is still used, and an unpriced model is unknown.
  globalThis.fetch = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  const offline = new LocalWorkspace({ home: workspace.home, listModels: async () => [] });
  workspaces.push(offline);
  expect(await offline.modelPrice("morph", "morph-test")).toMatchObject({ source: "entered", prices: { input: 3, output: 6 } });
  expect((await offline.modelPrice("morph", "other-model")).source).toBe("unknown");
});

test("a pentest is handed the entered price, with its source and date, and a built-in price is left for the engine to read", async () => {
  const { workspace } = await fixture({ credentials: { openai: "fixture-openai-key" }, settings: { model: "listed-model" } });
  // Nothing entered: the engine reads its own list, so nothing is sent.
  const builtin = await pentestModel(workspace);
  expect(builtin).toMatchObject({ ok: true, model: "listed-model", ref: "openai" });
  expect(builtin.prices).toBeUndefined();
  expect(builtin.priceSource).toBeUndefined();
  // Entered: all four figures go, the cache-write one defaulting to plain input, with where they came from.
  await workspace.updateSettings({ modelPrices: [entry({ model: "listed-model", input: 5, cachedInput: 0.5, output: 25, cacheWrite: 6.25 })] });
  const entered = await pentestModel(workspace);
  expect(entered).toMatchObject({ ok: true, prices: { input: 5, cachedInput: 0.5, output: 25, cacheWrite: 6.25 }, priceSource: "entered" });
  expect(Date.parse(entered.priceAsOf as string)).toBeLessThanOrEqual(Date.now());
  // A pentest that names its own model gets that model's price, not the default's.
  expect((await pentestModel(workspace, { provider: "openai", name: "unlisted-model" })).prices).toBeUndefined();
  await workspace.updateSettings({ modelPrices: [entry({ model: "unlisted-model", input: 1, output: 2 })] });
  expect(await pentestModel(workspace, { provider: "openai", name: "unlisted-model" })).toMatchObject({ prices: { input: 1, cachedInput: 1, output: 2, cacheWrite: 1 }, priceSource: "entered" });
});

test("a custom endpoint's pentest model carries the price entered for the endpoint", async () => {
  const { workspace } = await fixture({ credentials: {}, settings: { provider: ENDPOINT_REF, model: "local-llm", models: { [ENDPOINT_REF]: "local-llm" } } });
  expect((await pentestModel(workspace)).prices).toBeUndefined();
  await workspace.updateSettings({ modelPrices: [entry({ provider: ENDPOINT_REF, model: null, input: 0, cachedInput: 0, output: 0, cacheWrite: 0 })] });
  // A free local model: every price is zero on purpose, and it still counts as priced.
  expect(await pentestModel(workspace)).toMatchObject({ ok: true, ref: ENDPOINT_REF, model: "local-llm", prices: { input: 0, cachedInput: 0, output: 0, cacheWrite: 0 }, priceSource: "entered" });
});

test("a scan's spend limit uses the entered price, and has none for a model with no price or a plan-based command line", async () => {
  const { workspace } = await fixture();
  const base: Settings = { provider: "openai", model: "unlisted-model", workers: 2, steps: 2, context: "", port: 6969, maxScanUsd: 7 };
  expect((await scanLimits(workspace, base)).prices).toBeUndefined();
  expect((await scanLimits(workspace, { ...base, model: "listed-model" })).prices).toEqual({ input: 4, cachedInput: 0.4, output: 20, cacheWrite: 4 });
  await workspace.updateSettings({ modelPrices: [entry({ model: "unlisted-model", input: 1, output: 2 })] });
  const priced = await scanLimits(workspace, { ...base, modelPrices: (await workspace.getConfiguration()).modelPrices });
  expect(priced).toMatchObject({ spendUsd: 7, prices: { input: 1, cachedInput: 1, output: 2 } });
  const plan = await scanLimits(workspace, { ...base, provider: "codex", model: "listed-model", modelPrices: (await workspace.getConfiguration()).modelPrices });
  expect(plan.prices).toBeUndefined();
  expect(plan.maxConcurrent).toBe(8);
});

test("a price list that is missing, unreadable or malformed prices nothing and stops nothing", async () => {
  for (const prices of ["{ not json", "[]", "\"text\"", { "listed-model": { input: "4", output: 20 } }, { "listed-model": { input: 4 } }, { "listed-model": null }]) {
    const { workspace } = await fixture({ prices });
    expect(await workspace.modelPrice("openai", "listed-model"), JSON.stringify(prices)).toEqual({ source: "unknown", warnings: [] });
  }
  // Keys that are not models are never read as one.
  const { workspace } = await fixture();
  for (const name of ["_as_of", "_note", "__proto__", "constructor", "toString"]) expect((await workspace.modelPrice("openai", name)).source, name).toBe("unknown");
});

test("the shipped price list is dated, and each of its models has the figures the estimate needs", async () => {
  const text = await readFile(join(import.meta.dir, "..", "src", "harnesses", "pentest", "engine", "prices.json"), "utf8");
  const list = JSON.parse(text) as Record<string, unknown>;
  expect(list._as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(Number.isNaN(Date.parse(list._as_of as string))).toBe(false);
  const models = Object.entries(list).filter(([name]) => !name.startsWith("_"));
  expect(models.length).toBeGreaterThan(0);
  for (const [name, figures] of models) {
    const price = figures as Record<string, unknown>;
    for (const key of ["input", "cached_input", "output"]) expect(typeof price[key], `${name}.${key}`).toBe("number");
    if (price.cache_write !== undefined) expect(typeof price.cache_write, `${name}.cache_write`).toBe("number");
    // A model may carry the day its own price was read; it is a real date.
    if (price.as_of !== undefined) expect(Number.isNaN(Date.parse(price.as_of as string)) || !/^\d{4}-\d{2}-\d{2}$/.test(price.as_of as string), `${name}.as_of`).toBe(false);
  }
});

test("the Claude models on the shipped list have Anthropic's own figures, so a pentest on Claude has a price and a spend limit", async () => {
  const list = JSON.parse(await readFile(join(import.meta.dir, "..", "src", "harnesses", "pentest", "engine", "prices.json"), "utf8")) as Record<string, { input: number; cached_input: number; output: number; cache_write: number; as_of?: string }>;
  const claude = Object.entries(list).filter(([name]) => name.startsWith("claude-"));
  expect(claude.length).toBeGreaterThan(10);
  // Spot checks against Anthropic's pricing page of 2026-12-23: input, cache hit, output, 5-minute cache write.
  const figures = (name: string) => [list[name]!.input, list[name]!.cached_input, list[name]!.output, list[name]!.cache_write];
  expect(figures("claude-sonnet-4-6")).toEqual([3, 0.3, 15, 3.75]);
  expect(figures("claude-opus-5-6")).toEqual([4, 0.2, 20, 5]);
  expect(figures("claude-sonnet-5-6")).toEqual([2, 0.1, 10, 2.5]);
  expect(figures("claude-haiku-4-5-20251001")).toEqual(figures("claude-haiku-4-5"));
  expect(figures("claude-opus-4-8")).toEqual([5, 0.5, 25, 6.25]);
  for (const [name, price] of claude) {
    // A cache hit costs less than plain input, and a cache write more, as Anthropic bills them; every Claude price says the day it was read.
    expect(price.cached_input, name).toBeLessThan(price.input);
    expect(price.cache_write, name).toBeGreaterThan(price.input);
    expect(price.cache_write / price.input, name).toBeCloseTo(1.25, 5);
    expect(price.as_of, name).toBe("2026-12-23");
  }
  // A model with no price of its own says nothing it does not know: Haiku 5.5 is priced by the length of the prompt, and left out.
  expect(list["claude-haiku-5-5"]).toBeUndefined();
});

test("a Claude model's built-in price carries its own date, and the models that have none keep the list's", async () => {
  const { workspace } = await fixture({ prices: {
    _as_of: "2026-12-05", "listed-model": { input: 4, cached_input: 0.4, output: 20 },
    "claude-sonnet-4-6": { input: 3, cached_input: 0.3, output: 15, cache_write: 3.75, as_of: "2026-12-23" },
  } });
  expect(await workspace.modelPrice("anthropic", "claude-sonnet-4-6")).toMatchObject({ source: "builtin", asOf: "2026-12-23", prices: { input: 3, cachedInput: 0.3, output: 15, cacheWrite: 3.75 } });
  expect(await workspace.modelPrice("openai", "listed-model")).toMatchObject({ source: "builtin", asOf: "2026-12-05" });
  // A pentest on Claude is then priced, so its spend limit applies.
  expect(await pentestModelPriced(workspace)).toBe(true);
});

/** Whether a pentest chosen on Claude is handed a price, or the engine's own list is to price it (the model is on that list). */
async function pentestModelPriced(workspace: LocalWorkspace): Promise<boolean> {
  await workspace.configureCredential("anthropic", "fixture-anthropic-key");
  const model = await pentestModel(workspace, { provider: "anthropic", name: "claude-sonnet-4-6" });
  return model.ok === true && model.api === "anthropic_messages" && (await workspace.modelPrice("anthropic", "claude-sonnet-4-6")).source === "builtin";
}

async function dashboard() {
  const app = await fixture({ credentials: { openai: "fixture-openai-key" } });
  const server = startDashboard({ workspace: app.workspace, port: 0, devOrigins: [] });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const call = (path: string, method = "GET", body?: unknown) => realFetch(`${url}${path}`, {
    method, headers: { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { ...app, call };
}

test("the dashboard says what a model costs and where the figure comes from", async () => {
  const { call } = await dashboard();
  const built = await call("/api/providers/openai/price?model=listed-model");
  expect(built.status).toBe(200);
  expect((await built.json() as ProviderPriceResponse).price).toMatchObject({ source: "builtin", asOf: "2026-12-05", prices: { input: 4, output: 20 } });
  const unknown = await call("/api/providers/openai/price?model=unlisted-model");
  expect((await unknown.json() as ProviderPriceResponse).price).toEqual({ source: "unknown", warnings: [] });
  const saved = await call("/api/settings", "PATCH", { modelPrices: [entry({ model: "unlisted-model", input: 1, output: 2 })] });
  expect(saved.status).toBe(200);
  expect((await saved.json() as SettingsResponse).settings.modelPrices?.[0]).toMatchObject({ model: "unlisted-model", input: 1, output: 2 });
  expect(((await (await call("/api/providers/openai/price?model=unlisted-model")).json()) as ProviderPriceResponse).price).toMatchObject({ source: "entered", prices: { input: 1, output: 2 } });
});

test("the price route asks for a model, takes only GET, and is for the providers that bill per token", async () => {
  const { call } = await dashboard();
  expect((await call("/api/providers/openai/price")).status).toBe(400);
  expect((await call("/api/providers/openai/price?model=")).status).toBe(400);
  expect((await call(`/api/providers/openai/price?model=${"x".repeat(201)}`)).status).toBe(400);
  expect((await call("/api/providers/openai/price?model=m", "POST", {})).status).toBe(405);
  expect((await call("/api/providers/openai/price?model=m", "DELETE")).status).toBe(405);
  expect((await call("/api/providers/codex/price?model=m")).status).toBe(404);
  expect((await call("/api/providers/claude-code/price?model=m")).status).toBe(404);
  expect((await call("/api/providers/custom:not-an-id/price?model=m")).status).toBe(404);
  expect((await call(`/api/providers/${ENDPOINT_REF}/price?model=m`)).status).toBe(200);
});

test("the dashboard refuses a price outside the limits when settings are saved, and keeps what was saved before", async () => {
  const { call } = await dashboard();
  await call("/api/settings", "PATCH", { modelPrices: [entry()] });
  for (const bad of [[entry({ input: -3 })], [entry({ output: 100000 })], [entry({ provider: "codex" })], [{ provider: "openai", model: "m", input: 1 }]]) {
    expect((await call("/api/settings", "PATCH", { modelPrices: bad })).status, JSON.stringify(bad)).toBe(400);
  }
  const settings = (await (await call("/api/settings")).json()) as SettingsResponse;
  expect(settings.settings.modelPrices).toHaveLength(1);
});

test("a price is saved as figures only: no key or secret goes into the settings file with it", async () => {
  const { workspace, home } = await fixture({ credentials: { openai: "fixture-openai-key-1234" } });
  await workspace.updateSettings({ modelPrices: [entry()] });
  const text = await readFile(join(home, "settings.json"), "utf8");
  expect(text).not.toContain("fixture-openai-key-1234");
  expect(JSON.parse(text).modelPrices).toEqual([expect.objectContaining({ provider: "openai", model: "gpt-x", input: 2, output: 8 })]);
});
