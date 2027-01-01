import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mcpSession, serveMcp } from "../src/cli/mcp";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of closing.splice(0).reverse()) await close(); });

const TOKEN = "t".repeat(43);

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-mcp-"));
  closing.push(() => rm(home, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ home });
  const server = startDashboard({ workspace, port: 0, lifecycle: { home, instanceId: crypto.randomUUID(), token: TOKEN, activeScans: () => 0, shutdown: async () => {} } });
  closing.push(async () => { await server.stop(true); });
  const url = `http://127.0.0.1:${server.port}`;
  const session = mcpSession({ dashboard: async () => ({ url, token: TOKEN }) });
  let next = 0;
  const ask = async (method: string, params: Record<string, unknown> = {}) => (await session({ jsonrpc: "2.0", id: ++next, method, params })) as { result?: any; error?: any };
  const call = async (name: string, args: Record<string, unknown> = {}) => (await ask("tools/call", { name, arguments: args })).result as { content: { text: string }[]; isError: boolean };
  return { workspace, url, ask, call, session };
}

describe("omniwarrant mcp", () => {
  test("is refused until the person switches it on, and answers the protocol", async () => {
    const app = await fixture();
    const hello = await app.ask("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "Claude Code" }, capabilities: {} });
    expect(hello.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "omniwarrant" } });
    expect(await app.session({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    const names = (await app.ask("tools/list")).result.tools.map((tool: { name: string }) => tool.name);
    for (const name of ["get_overview", "start_scan", "create_pentest", "start_pentest_run", "get_report", "get_request"]) expect(names).toContain(name);
    const refused = await app.call("get_overview");
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/Settings/);
    expect((await app.ask("resources/list")).error.code).toBe(-32601);
  });

  test("once on, reads at once, and what changes something waits for the person's card", async () => {
    const app = await fixture();
    await app.workspace.updateSettings({ mcpAccess: true });
    expect((await app.call("get_overview")).isError).toBe(false);
    const tool = (await app.ask("tools/list")).result.tools.find((item: { name: string }) => item.name === "set_options");
    const blank = Object.fromEntries(Object.entries(tool.inputSchema.properties as Record<string, { type?: string; enum?: string[] }>).map(([name, schema]) => [name, schema.enum ? schema.enum[0] : schema.type === "string" ? "" : 0]));
    const asked = await app.call("set_options", { ...blank, static_analysis: "on" });
    const waiting = JSON.parse(asked.content[0]!.text);
    expect(waiting.status).toBe("waiting_for_the_person");
    expect(waiting.link.startsWith(`${app.url}/#/chat/`)).toBe(true);
    expect((await app.workspace.getSettings()).staticAnalysis ?? false).toBe(false);
    const again = await app.call("get_request", { request_id: waiting.request_id });
    expect(JSON.parse(again.content[0]!.text).state).toBe("pending");
    // The app cannot answer the card or switch its own access: no tool does either.
    expect((await app.call("update_settings", { mcp_access: true })).isError).toBe(true);
  });

  test("the door answers only this computer's token", async () => {
    const app = await fixture();
    expect((await fetch(`${app.url}/api/connect/tools`)).status).toBeGreaterThanOrEqual(401);
    expect((await fetch(`${app.url}/api/connect/tools`, { headers: { "X-OmniWarrant-Token": "x".repeat(43) } })).status).toBeGreaterThanOrEqual(401);
  });

  test("one message per line on standard output, and a broken line is answered as such", async () => {
    const written: string[] = [];
    async function* input() { yield "not json\n{\"jsonrpc\":\"2.0\",\"id\":1,"; yield "\"method\":\"ping\"}\n"; }
    await serveMcp(input(), line => written.push(line), { dashboard: async () => { throw new Error("no dashboard needed"); } });
    expect(written.map(line => JSON.parse(line))).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { jsonrpc: "2.0", id: 1, result: {} }]);
    expect(written.every(line => line.endsWith("\n") && line.indexOf("\n") === line.length - 1)).toBe(true);
  });
});
