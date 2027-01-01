import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { LocalWorkspace } from "../src/core/workspace";
import { OUTBOUND_FILE, Outbound, type Fetcher } from "../src/core/outbound";
import { Updater } from "../src/core/updates";
import { Docker } from "../src/harnesses/pentest/docker";
import { IMAGE_SPECS, prepareImages } from "../src/harnesses/pentest/images";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import { createClient } from "../src/providers";
import { startDashboard } from "../src/server";
import type { Settings, SettingsResponse } from "../src/shared/contracts";
import { OutboundRefusedError, providerHosts, type OutboundEntry, type OutboundPolicy } from "../src/shared/outbound";
import type { PrivacyResponse } from "../src/shared/privacy";
import type { AgentClient, AgentOptions } from "../src/harnesses/code-scanning/openai";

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
async function home() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-wiring-")));
  homes.push(directory);
  return directory;
}
const workspaceAt = (directory: string, options: ConstructorParameters<typeof LocalWorkspace>[0] = {}) => {
  const workspace = new LocalWorkspace({ home: directory, ...options });
  workspaces.push(workspace);
  return workspace;
};
async function lines(directory: string): Promise<OutboundEntry[]> {
  const text = await readFile(join(directory, OUTBOUND_FILE), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map(line => JSON.parse(line) as OutboundEntry);
}
/** Makes any request that is not sent through the gate fail the test that made it. */
function noRawFetch() {
  globalThis.fetch = (async () => { throw new Error("A request was made outside the gate."); }) as unknown as typeof fetch;
}
const ENDPOINT = { id: "22222222-2222-4222-8222-222222222222", name: "Gateway", baseUrl: "https://llm.gateway.test/v1", auth: "bearer" as const, header: "" };
const settings = (patch: Partial<Settings>): Settings => ({ provider: "openai", model: "test-model", workers: 2, steps: 2, context: "", port: 6969, ...patch });
const run = (client: AgentClient) => {
  const options: AgentOptions<{ ok: boolean }> = {
    name: "Wiring check", prompt: "x", schema: z.object({ ok: z.boolean() }), signal: new AbortController().signal, steps: 1,
    onTool: () => ({}), onUsage: () => {}, onEvent: () => {},
  };
  return client.run(options);
};

test("every API provider's client sends its requests through the gate, and nothing escapes it", async () => {
  const directory = await home();
  noRawFetch();
  const urls: string[] = [];
  const open: OutboundPolicy = { strict: false, provider: providerHosts("openai") };
  const outbound = new Outbound({ home: directory, policy: async () => open, fetch: async url => { urls.push(String(url)); return new Response("not json"); }, abandonedMs: 20 });
  const credentials = { openai: "fixture-openai-test", anthropic: "fixture-ant-test", morph: "fixture-morph-test", [`custom:${ENDPOINT.id}`]: "fixture-custom-test" };
  const cases: [Settings, string][] = [
    [settings({ provider: "openai" }), "https://api.openai.com/v1/responses"],
    [settings({ provider: "anthropic" }), "https://api.anthropic.com/v1/messages"],
    [settings({ provider: "morph" }), "https://api.morphllm.com/v1/chat/completions"],
    [settings({ provider: `custom:${ENDPOINT.id}`, customEndpoints: [{ ...ENDPOINT, api: "chat_completions" }] }), "https://llm.gateway.test/v1/chat/completions"],
    [settings({ provider: `custom:${ENDPOINT.id}`, customEndpoints: [{ ...ENDPOINT, api: "responses" }] }), "https://llm.gateway.test/v1/responses"],
  ];
  for (const [given, url] of cases) await expect(run(createClient(given, credentials, outbound))).rejects.toThrow("invalid response");
  expect(urls).toEqual(cases.map(([, url]) => url));
  await outbound.flush();
  const recorded = await lines(directory);
  expect(recorded.map(entry => entry.host)).toEqual(["api.openai.com", "api.anthropic.com", "api.morphllm.com", "llm.gateway.test", "llm.gateway.test"]);
  expect(new Set(recorded.map(entry => entry.reason))).toEqual(new Set(["model"]));
  expect(recorded.every(entry => entry.via === "app" && entry.outcome === "done" && entry.status === 200 && typeof entry.sent === "number")).toBe(true);
  // No key, no model prompt and no path went to the record.
  const text = await readFile(join(directory, OUTBOUND_FILE), "utf8");
  for (const secret of ["fixture-openai-test", "fixture-ant-test", "fixture-morph-test", "fixture-custom-test", "/v1/", "Wiring check"]) expect(text, secret).not.toContain(secret);
});

test("with strict offline mode on, a client for another provider is refused with the reason, not reported as a bad answer", async () => {
  const directory = await home();
  noRawFetch();
  let sent = 0;
  const strict: OutboundPolicy = { strict: true, provider: providerHosts("anthropic") };
  const outbound = new Outbound({ home: directory, policy: async () => strict, fetch: async () => { sent++; return new Response("{}"); } });
  const credentials = { openai: "fixture-openai-test", anthropic: "fixture-ant-test", morph: "fixture-morph-test" };
  for (const provider of ["openai", "morph"] as const) {
    const failure = await run(createClient(settings({ provider }), credentials, outbound)).then(() => undefined, error => error);
    expect(failure).toBeInstanceOf(OutboundRefusedError);
    expect(failure.message).toContain("Strict offline mode is on, so OmniWarrant cannot contact");
    expect(failure.message).toContain("It only connects to api.anthropic.com.");
  }
  expect(sent).toBe(0);
  // The chosen provider is still reached.
  await expect(run(createClient(settings({ provider: "anthropic" }), credentials, outbound))).rejects.toThrow("invalid response");
  expect(sent).toBe(1);
  await outbound.flush();
  expect((await lines(directory)).map(entry => `${entry.host} ${entry.outcome}`)).toEqual(["api.openai.com refused", "api.morphllm.com refused", "api.anthropic.com done"]);
});

/** A fetch that answers like the providers do, and remembers where it was asked. */
function providerEcho() {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (url === "https://api.openai.com/v1/models") return Response.json({ data: [{ id: "gpt-5-mini", created: 2 }, { id: "gpt-5", created: 1 }] });
    if (url.startsWith("https://api.anthropic.com/v1/models")) return Response.json({ data: [{ id: "claude-test", display_name: "Claude Test" }] });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return asked;
}

test("the workspace records model lists, and strict offline mode refuses every provider but the chosen one", async () => {
  const directory = await home();
  const asked = providerEcho();
  const workspace = workspaceAt(directory);
  await workspace.configureCredential("openai", "fixture-openai-test");
  await workspace.configureCredential("anthropic", "fixture-ant-test");
  // Off by default: nothing is switched on in a new workspace but the three the owner asked for (DECISIONS.md, 15 and 17).
  expect((await workspace.getSettings()).strictOffline).toBeUndefined();
  const first = await workspace.privacy();
  expect(first).toMatchObject({ strictOffline: false, totals: [], recent: [], trimmed: false, logPath: join(directory, OUTBOUND_FILE) });
  expect(first.channels.filter(channel => channel.state === "on").map(channel => channel.id)).toEqual(["vuln-lookups", "web-search", "callback"]);

  expect((await workspace.listModels("openai")).map(model => model.id)).toEqual(["gpt-5-mini", "gpt-5"]);
  expect((await workspace.listModels("anthropic")).map(model => model.label)).toEqual(["Claude Test"]);
  let view = await workspace.privacy();
  expect(view.totals.map(row => `${row.host}|${row.reason}|${row.calls}`).sort()).toEqual(["api.anthropic.com|model-list|1", "api.openai.com|model-list|1"]);
  expect(view.totals.every(row => row.received !== undefined && row.received > 0 && row.sent === 0 && row.refused === 0)).toBe(true);

  // The person turns strict offline mode on: only the chosen provider (OpenAI, the default) can be asked.
  const saved = await workspace.updateSettings({ strictOffline: true });
  expect(saved.strictOffline).toBe(true);
  const before = asked.length;
  await expect(workspace.listModels("anthropic", true)).rejects.toThrow("Strict offline mode is on, so OmniWarrant cannot contact api.anthropic.com. It only connects to api.openai.com.");
  expect(asked.length).toBe(before);
  expect((await workspace.listModels("openai", true)).length).toBe(2);
  expect(asked.length).toBe(before + 1);
  view = await workspace.privacy();
  expect(view.strictOffline).toBe(true);
  expect(view.provider).toEqual({ label: "OpenAI API", hosts: ["api.openai.com"] });
  expect(view.totals.find(row => row.host === "api.anthropic.com")).toMatchObject({ refused: 1, calls: 1 });
  expect(view.recent[0]).toMatchObject({ host: "api.openai.com", outcome: "done" });
  expect(view.recent.some(entry => entry.host === "api.anthropic.com" && entry.outcome === "refused")).toBe(true);

  // Saving a key for another provider is not blocked: the key is kept, only the check on it is refused.
  await workspace.verifyCredential("anthropic", "fixture-ant-other");
  expect(asked.length).toBe(before + 1);
  // Switching the mode off lets the provider be reached again at once, in a workspace of its own too (another process).
  await workspace.updateSettings({ strictOffline: false });
  expect((await workspaceAt(directory).listModels("anthropic", true)).length).toBe(1);
  expect(asked.length).toBe(before + 2);
});

test("with strict offline mode on, a scan with another provider is refused before it exists, and the default provider is not", async () => {
  const directory = await home();
  noRawFetch();
  const project = await home();
  await writeFile(join(project, "app.ts"), "export const x = 1;\n");
  const client: AgentClient = { run: async () => { throw new Error("The fake provider stops here."); } };
  const workspace = workspaceAt(directory, { clientFactory: () => client });
  await workspace.updateSettings({ provider: "openai", model: "gpt-5-mini", strictOffline: true });
  await expect(workspace.startScan({ path: project, provider: "anthropic", model: "claude-test" })).rejects.toThrow("cannot contact api.anthropic.com. It only connects to api.openai.com.");
  expect(await workspace.listScans()).toEqual([]);
  expect((await workspace.privacy()).totals.find(row => row.host === "api.anthropic.com")).toMatchObject({ reason: "model", refused: 1, calls: 0 });
  const started = await workspace.startScan({ path: project });
  expect(started.provider).toBe("openai");
  await workspace.waitForScan(started.id).catch(() => {});
});

test("Morph's public price list is asked for once in ten minutes however many scans start, and each request is on the record", async () => {
  const directory = await home();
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
  const client: AgentClient = { run: async () => { throw new Error("The fake provider stops here."); } };
  const workspace = workspaceAt(directory, { clientFactory: () => client });
  await workspace.updateSettings({ provider: "morph", model: "morph-test" });
  const started = [];
  for (const name of ["one", "two", "three"]) {
    const project = await home();
    await writeFile(join(project, `${name}.ts`), "export const x = 1;\n");
    started.push(await workspace.startScan({ path: project }));
  }
  expect(asked).toBe(1);
  expect((await workspace.privacy()).totals.map(row => `${row.host}|${row.reason}|${row.calls}`)).toEqual(["morphllm.com|model-list|1"]);
  for (const scan of started) await workspace.waitForScan(scan.id).catch(() => {});
});

test("strict offline mode refuses a command line that is not the chosen provider, and allows the one that is", async () => {
  const directory = await home();
  noRawFetch();
  const project = await home();
  await writeFile(join(project, "app.ts"), "export const x = 1;\n");
  const client: AgentClient = { run: async () => { throw new Error("The fake provider stops here."); } };
  const workspace = workspaceAt(directory, { clientFactory: () => client });
  await workspace.updateSettings({ provider: "codex", model: "gpt-test", strictOffline: true });
  await expect(workspace.startScan({ path: project, provider: "claude-code", model: "claude-test" })).rejects.toThrow("cannot run claude, which connects on its own. It only connects to Codex, which connects on its own.");
  const started = await workspace.startScan({ path: project });
  expect(started.provider).toBe("codex");
  await workspace.waitForScan(started.id).catch(() => {});
});

test("the dashboard serves the Privacy screen read-only, and the switch is a setting changed only by a request from the dashboard", async () => {
  const directory = await home();
  const asked = providerEcho();
  const workspace = workspaceAt(directory);
  await workspace.configureCredential("openai", "fixture-openai-test");
  await workspace.listModels("openai");
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}/api`;
  const call = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = { "X-OmniWarrant-Client": "dashboard" }) =>
    realFetch(url + path, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const privacy = await call("/privacy");
  expect(privacy.status).toBe(200);
  const text = await privacy.text();
  expect(text).not.toContain("fixture-openai-test");
  const view = (JSON.parse(text) as PrivacyResponse).privacy;
  expect(view.strictOffline).toBe(false);
  expect(view.channels.map(channel => channel.id)).toEqual(["model", "fallback", "accounts", "model-lists", "connection-test", "updates", "sandbox", "targets", "practice-check", "benchmarks", "labs", "github", "quota", "vuln-lookups", "web-search", "mcp", "mcp-access", "mailbox", "callback", "tunnel", "account"]);
  expect(view.totals).toMatchObject([{ host: "api.openai.com", reason: "model-list", via: "app", calls: 1 }]);
  // Read-only: the record cannot be written or cleared through the API, and a change needs the dashboard's own header.
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect((await call("/privacy", method, {})).status, method).toBe(405);
  expect((await call("/settings", "PATCH", { strictOffline: true }, {})).status).toBe(403);
  const patched = await call("/settings", "PATCH", { strictOffline: true });
  expect(((await patched.json()) as SettingsResponse).settings.strictOffline).toBe(true);
  expect(((await (await call("/privacy")).json()) as PrivacyResponse).privacy.strictOffline).toBe(true);
  expect((await call("/settings", "PATCH", { strictOffline: "yes" })).status).toBe(400);
  // A scan is not given the switch: it is not a setting of one scan.
  expect((await call("/scans", "POST", { path: directory, strictOffline: false })).status).toBe(400);
  expect(asked.length).toBe(1);
});

test("an update check and its downloads go through the gate; strict offline mode refuses them with the reason, and automatic checks do not even try", async () => {
  const directory = await home();
  const { publicKey } = generateKeyPairSync("ed25519");
  const keys = [publicKey.export({ type: "spki", format: "der" }).toString("base64")];
  const repository = "example-owner/example-repo";
  const asked: string[] = [];
  const base: Fetcher = async url => { asked.push(String(url)); return Response.json({ tag_name: "v9.9.9" }); };
  let policy: OutboundPolicy = { strict: false, provider: providerHosts("openai") };
  const outbound = new Outbound({ home: directory, policy: async () => policy, fetch: base, abandonedMs: 20 });
  const bin = join(directory, "bin");
  await mkdir(bin);
  const execPath = join(bin, "omniwarrant");
  await writeFile(execPath, "old");
  // Each updater has a folder of its own, so none of them starts with the answer another one saved.
  const updater = (name: string) => new Updater({ home: join(directory, name), version: "2.1.0", standalone: true, execPath, target: "test-x64", fetch: base, repository, keys, outbound, automatic: async () => true });

  // Allowed: an automatic check asks the release repository once, and it is on the record.
  expect(await updater("open").view()).toMatchObject({ latest: "9.9.9", available: true });
  expect(asked).toEqual(["https://api.github.com/repos/example-owner/example-repo/releases/latest"]);
  await outbound.flush();
  expect((await lines(directory)).map(entry => `${entry.host}|${entry.reason}|${entry.outcome}`)).toEqual(["api.github.com|update-check|done"]);

  // Strict: the automatic check stays quiet, a check the person asks for is refused with the reason, and an install says the same.
  policy = { strict: true, provider: providerHosts("openai") };
  asked.length = 0;
  const strict = updater("strict");
  const quiet = await strict.view();
  expect(asked).toEqual([]);
  expect(quiet.error).toBeUndefined();
  const asking = await strict.view({ check: true });
  expect(asked).toEqual([]);
  expect(asking.error).toBe("Strict offline mode is on, so OmniWarrant cannot contact api.github.com. It only connects to api.openai.com. Turn the mode off in Settings, under Privacy, to allow this.");
  await expect(strict.install()).rejects.toThrow("cannot contact api.github.com");
  expect((await strict.view()).error).toContain("Turn the mode off in Settings, under Privacy");
  await outbound.flush();
  const outcomes = (await lines(directory)).map(entry => entry.outcome);
  expect(outcomes.filter(outcome => outcome === "refused")).toHaveLength(2);
  expect(outcomes.filter(outcome => outcome === "done")).toHaveLength(1);
});

const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");

test("downloading or building the sandbox images is recorded as Docker's, and refused in strict offline mode before anything starts", async () => {
  const directory = await home();
  const root = await home();
  for (const spec of IMAGE_SPECS) for (const input of spec.inputs) await cp(join(ENGINE, input), join(root, input), { recursive: true });
  const registry = "registry.example.test/example-owner";
  let policy: OutboundPolicy = { strict: false, provider: providerHosts("openai") };
  const outbound = new Outbound({ home: directory, policy: async () => policy });
  const calls: string[][] = [];
  const docker = new Docker(async (_command, args) => { calls.push(args); return { code: args[0] === "image" ? 1 : 0, stdout: "", stderr: "" }; }, { exists: () => true });
  await prepareImages(docker, root, () => {}, { registry, outbound });
  await outbound.flush();
  const builds = (await lines(directory)).filter(entry => entry.reason === "image-build");
  expect(builds).toHaveLength(IMAGE_SPECS.length);
  expect(builds[0]).toMatchObject({ host: "Docker (base images and packages)", via: "docker", outcome: "started" });
  expect(builds[0]?.sent).toBeUndefined();

  policy = { strict: true, provider: providerHosts("openai") };
  calls.length = 0;
  await expect(prepareImages(docker, root, () => {}, { registry, outbound })).rejects.toThrow("cannot have Docker download or build the sandbox images");
  // Nothing was pulled or built: Docker was only asked whether the images are there.
  expect(calls.every(args => args[0] === "image")).toBe(true);
  await outbound.flush();
  expect((await lines(directory)).at(-1)).toMatchObject({ reason: "image-build", via: "docker", outcome: "refused" });
  // Images that are already there need nothing from the network, so strict mode has nothing to refuse.
  const present = new Docker(async () => ({ code: 0, stdout: "", stderr: "" }), { exists: () => true });
  await prepareImages(present, root, () => {}, { registry, outbound });
});

test("a pentest run hands its model requests to the engine on the record, and strict offline mode stops a model that is not the chosen provider", async () => {
  const directory = await home();
  const root = await home();
  let policy: OutboundPolicy = { strict: false, provider: providerHosts("openai") };
  const outbound = new Outbound({ home: directory, policy: async () => policy });
  let launched = 0;
  const model = (baseUrl?: string) => async () => ({
    ok: true as const, label: "Test provider", model: "gpt-test", api: "responses" as const, key: "fixture-test-key", ...(baseUrl ? { baseUrl } : {}), prices: { input: 1, cachedInput: 0.1, output: 4 },
  });
  const pentests = (pick: ReturnType<typeof model>) => new LocalPentests({
    home: directory, root, skipChecks: true, outbound, model: pick, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })),
    launcher: () => { launched++; return { done: Promise.resolve(0), stop() {} }; },
  });
  const engagement = { name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-1", confirmed: true as const } };
  const open = pentests(model());
  const saved = await open.create(engagement);
  const started = await open.startRun(saved.id);
  for (let attempt = 0; attempt < 100 && (await open.getRun(saved.id, started.id)).state === "running"; attempt++) await Bun.sleep(20);
  expect(launched).toBe(1);

  // Strict, with the chosen provider being Morph while this pentest runs on OpenAI: refused before a run is created.
  policy = { strict: true, provider: providerHosts("morph") };
  const refused = pentests(model());
  await expect(refused.startRun(saved.id)).rejects.toThrow("Strict offline mode is on, so OmniWarrant cannot contact api.openai.com. It only connects to api.morphllm.com, morphllm.com.");
  expect(launched).toBe(1);
  expect(await refused.runs(saved.id)).toHaveLength(1);
  // The chosen provider's own endpoint goes through.
  const chosen = pentests(model("https://api.morphllm.com/v1"));
  const again = await chosen.startRun(saved.id);
  for (let attempt = 0; attempt < 100 && (await chosen.getRun(saved.id, again.id)).state === "running"; attempt++) await Bun.sleep(20);
  expect(launched).toBe(2);
  await outbound.flush();
  expect((await lines(directory)).map(entry => `${entry.via}|${entry.host}|${entry.reason}|${entry.outcome}`)).toEqual([
    "engine|api.openai.com|pentest-model|started", "engine|api.openai.com|pentest-model|refused", "engine|api.morphllm.com|pentest-model|started",
  ]);
  // A model key never reaches the record.
  expect(await readFile(join(directory, OUTBOUND_FILE), "utf8")).not.toContain("fixture-test-key");
});
