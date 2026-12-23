import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProviderHealthFile, recordProviderHealth } from "../src/core/provider-health";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import type { ProviderHealth } from "../src/shared/fallback";
import { customRef, type CustomEndpoint } from "../src/shared/providers";

/**
 * What the engine's circuit breaker said of each provider in the last run that used it, kept on this machine for the badges in Settings.
 * The file holds a state, a date, a run's id and two counts per provider and one of the engine's own phrases, and nothing else.
 */

const directories: string[] = [];
const servers: ReturnType<typeof startDashboard>[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});
async function home() {
  const directory = await mkdtemp(join(tmpdir(), "omniwarrant-health-"));
  directories.push(directory);
  return directory;
}

const health = (extra: Partial<ProviderHealth> = {}): ProviderHealth => ({ state: "healthy", at: "2026-12-23T10:00:00.000Z", runId: "run-1", served: 12, failures: 0, ...extra });

describe("the health file", () => {
  test("is empty before any run, and reads as empty from a file that is damaged or not ours", async () => {
    const directory = await home();
    expect(await readProviderHealthFile(directory)).toEqual({});
    await writeFile(join(directory, "provider-health.json"), "{ not json");
    expect(await readProviderHealthFile(directory)).toEqual({});
    await writeFile(join(directory, "provider-health.json"), JSON.stringify(["openai"]));
    expect(await readProviderHealthFile(directory)).toEqual({});
  });

  test("keeps the newest word on each provider named, and every other provider as it was", async () => {
    const directory = await home();
    await recordProviderHealth(directory, { openai: health(), morph: health({ state: "degraded", failures: 2, lastFailure: "rate limited (429)" }) });
    await recordProviderHealth(directory, { openai: health({ state: "tripped", runId: "run-2", served: 0, failures: 5, lastFailure: "no credit left" }) });
    expect(await readProviderHealthFile(directory)).toEqual({
      openai: health({ state: "tripped", runId: "run-2", served: 0, failures: 5, lastFailure: "no credit left" }),
      morph: health({ state: "degraded", failures: 2, lastFailure: "rate limited (429)" }),
    });
    await recordProviderHealth(directory, {});
    expect(Object.keys(await readProviderHealthFile(directory)).sort()).toEqual(["morph", "openai"]);
  });

  test("two runs that end together both leave their word", async () => {
    const directory = await home();
    await Promise.all([
      recordProviderHealth(directory, { openai: health({ runId: "a" }) }),
      recordProviderHealth(directory, { morph: health({ runId: "b" }) }),
      recordProviderHealth(directory, { [customRef("0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b")]: health({ runId: "c" }) }),
    ]);
    expect(Object.keys(await readProviderHealthFile(directory)).sort()).toEqual(["custom:0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b", "morph", "openai"]);
  });

  test("holds only the fields of a health, and nothing a provider wrote beyond the engine's phrase", async () => {
    const directory = await home();
    await writeFile(join(directory, "provider-health.json"), JSON.stringify({
      openai: { ...health(), apiKey: "sk-should-not-be-here", body: "a provider's sentence", lastFailure: "no credit left\nand more".repeat(40) },
    }));
    const read = await readProviderHealthFile(directory);
    expect(Object.keys(read.openai!).sort()).toEqual(["at", "failures", "lastFailure", "runId", "served", "state"]);
    expect(read.openai!.lastFailure!.length).toBeLessThanOrEqual(200);
    await recordProviderHealth(directory, { morph: health() });
    const written = await readFile(join(directory, "provider-health.json"), "utf8");
    expect(written).not.toContain("sk-should-not-be-here");
    expect(written).not.toContain("a provider's sentence");
  });
});

describe("what Settings reads", () => {
  async function app() {
    const directory = await home();
    const workspace = new LocalWorkspace({ home: directory });
    workspaces.push(workspace);
    const server = startDashboard({ workspace, port: 0 });
    servers.push(server);
    const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
    return { directory, workspace, get: (path: string, method = "GET") => fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers }) };
  }

  test("the health of each provider is read from the dashboard's own API, and is empty until a run leaves some", async () => {
    const { directory, get } = await app();
    expect(await (await get("/api/providers/health")).json()).toEqual({ health: {} });
    await recordProviderHealth(directory, { openai: health({ state: "tripped", failures: 3, lastFailure: "no credit left" }) });
    expect(await (await get("/api/providers/health")).json()).toEqual({ health: { openai: health({ state: "tripped", failures: 3, lastFailure: "no credit left" }) } });
    expect((await get("/api/providers/health", "POST")).status).toBe(405);
  });
});

describe("the fallback chosen in Settings", () => {
  const ID = "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b";
  const endpoint: CustomEndpoint = { id: ID, name: "Gateway", baseUrl: "https://llm.example.com/v1", api: "chat_completions", auth: "bearer", header: "" };

  test("is none until the person chooses one, and saves a provider as the one new pentests start with", async () => {
    const directory = await home();
    const workspace = new LocalWorkspace({ home: directory });
    workspaces.push(workspace);
    expect((await workspace.getSettings()).pentestFallback).toBeUndefined();
    await workspace.updateSettings({ customEndpoints: [endpoint], models: { [customRef(ID)]: "model-x" } });
    const saved = await workspace.updateSettings({ pentestFallback: { provider: customRef(ID) } });
    expect(saved.pentestFallback).toEqual({ provider: customRef(ID) });
    expect((await new LocalWorkspace({ home: directory }).getSettings()).pentestFallback).toEqual({ provider: customRef(ID) });
    // Back to none.
    expect((await workspace.updateSettings({ pentestFallback: null })).pentestFallback).toBeNull();
  });

  test("goes with the custom endpoint it names when that endpoint is removed", async () => {
    const directory = await home();
    const workspace = new LocalWorkspace({ home: directory });
    workspaces.push(workspace);
    await workspace.updateSettings({ customEndpoints: [endpoint], models: { [customRef(ID)]: "model-x" }, pentestFallback: { provider: customRef(ID) } });
    expect((await workspace.getSettings()).pentestFallback).toEqual({ provider: customRef(ID) });
    expect((await workspace.updateSettings({ customEndpoints: [] })).pentestFallback).toBeNull();
    // A fallback on a built-in provider stays when an endpoint goes.
    await workspace.updateSettings({ pentestFallback: { provider: "morph" } });
    expect((await workspace.updateSettings({ customEndpoints: [endpoint] })).pentestFallback).toEqual({ provider: "morph" });
  });

  test("refuses what is not a provider, and is not a setting of a scan", async () => {
    const directory = await home();
    const workspace = new LocalWorkspace({ home: directory });
    workspaces.push(workspace);
    for (const bad of [{ provider: "nowhere" }, { provider: "openai", extra: 1 }, "openai", 5]) {
      await expect(workspace.updateSettings({ pentestFallback: bad as never })).rejects.toThrow();
    }
    const { startScanSchema } = await import("../src/shared/contracts");
    expect(startScanSchema.safeParse({ path: "/x", pentestFallback: { provider: "openai" } }).success).toBe(false);
  });
});
