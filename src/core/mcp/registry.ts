import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MCP_MAX_SERVERS, mcpServerInputSchema, mcpServerSchema, type McpServer, type McpServerInput, type McpToolView } from "../../shared/mcp";
import { isLoopbackHost, isOutboundRefusal } from "../../shared/outbound";
import { readToolSecret, removeToolSecret, saveToolSecret } from "../credentials";
import { atomicJson, isMissing, privateDirectory, readRegular } from "../files";
import type { Outbound } from "../outbound";
import { connectHttp, connectStdio, McpError, type McpConnection, type McpResult, type McpTool } from "./client";

/*
 * The MCP servers of this data folder, in their own file (mcp.json). They are not settings: nothing the Assistant can do,
 * no PATCH of the settings and no restore of a backup adds a command to run here. A server is off until it is switched
 * on, its secrets are kept like the provider keys, and every connection goes on the outbound record.
 */

export const MCP_FILE = "mcp.json";

export interface McpOptions {
  home: string;
  outbound: Outbound;
  version: string;
  /** Whether strict offline mode is on. */
  strict: () => Promise<boolean>;
  /** What web servers are reached with, for tests; the runtime's own when absent. Still through the gate. */
  send?: (url: string | URL, init?: RequestInit) => Promise<Response>;
}

export interface McpListing { server: string; tools: McpTool[]; error?: string }

export class McpRegistry {
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: McpOptions) {}

  private get file(): string { return join(this.options.home, MCP_FILE); }

  async list(): Promise<McpServer[]> {
    let text: string;
    try { text = await readRegular(this.file, 1024 * 1024); }
    catch (error) { if (isMissing(error)) return []; throw error; }
    let kept: unknown;
    try { kept = (JSON.parse(text) as { servers?: unknown }).servers; }
    catch { throw new McpError(`${this.file} is not valid JSON, so no MCP server is used. Fix or remove that file.`); }
    return (Array.isArray(kept) ? kept : []).flatMap(item => { const parsed = mcpServerSchema.safeParse(item); return parsed.success ? [parsed.data] : []; });
  }

  async enabled(): Promise<McpServer[]> { return (await this.list()).filter(server => server.enabled); }

  /** One change at a time, each reading the file as it is when its turn comes. */
  private change(edit: (servers: McpServer[]) => Promise<McpServer[]>): Promise<McpServer[]> {
    const next = this.writing.then(async () => {
      const servers = await edit(await this.list());
      await privateDirectory(this.options.home);
      await atomicJson(this.file, { version: 1, servers });
      return servers;
    });
    this.writing = next.catch(() => {});
    return next;
  }

  /** Adds a server, switched off. */
  add(input: McpServerInput): Promise<McpServer[]> {
    const { env, headers, ...server } = mcpServerInputSchema.parse(input);
    return this.change(async servers => {
      if (servers.length >= MCP_MAX_SERVERS) throw new McpError(`At most ${MCP_MAX_SERVERS} servers can be saved.`);
      if (servers.some(other => other.name.toLowerCase() === server.name.toLowerCase())) throw new McpError("Another server already has that name.");
      const id = crypto.randomUUID();
      const secrets = server.transport === "stdio" ? env : headers;
      if (Object.keys(secrets).length) {
        const packed = Buffer.from(JSON.stringify(secrets), "utf8").toString("base64url");
        if (packed.length > 8192) throw new McpError("These variables or headers are too long to keep.");
        await saveToolSecret(this.options.home, `mcp:${id}`, packed);
      }
      return [...servers, { ...server, id, enabled: false, envNames: Object.keys(env), headerNames: Object.keys(headers) }];
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<McpServer[]> {
    return this.change(async servers => {
      if (!servers.some(server => server.id === id)) throw new McpError("That server is not saved.");
      return servers.map(server => server.id === id ? { ...server, enabled } : server);
    });
  }

  remove(id: string): Promise<McpServer[]> {
    return this.change(async servers => {
      const server = servers.find(item => item.id === id);
      if (!server) throw new McpError("That server is not saved.");
      if (server.envNames.length || server.headerNames.length) await removeToolSecret(this.options.home, `mcp:${server.id}`);
      return servers.filter(item => item.id !== id);
    });
  }

  private async secrets(server: McpServer): Promise<Record<string, string>> {
    if (!server.envNames.length && !server.headerNames.length) return {};
    const packed = await readToolSecret(this.options.home, `mcp:${server.id}`);
    if (!packed) throw new McpError("This server's saved variables or headers cannot be read. Remove it and add it again.");
    return JSON.parse(Buffer.from(packed, "base64url").toString("utf8")) as Record<string, string>;
  }

  private async connect(server: McpServer): Promise<{ connection: McpConnection; close: () => Promise<void> }> {
    const secrets = await this.secrets(server);
    if (server.transport === "http") {
      const host = new URL(server.url).hostname;
      // The gate lets the model provider's own address through in strict mode. A server is not the provider: only this computer is left.
      if (await this.options.strict() && !isLoopbackHost(host)) {
        this.options.outbound.record({ host, reason: "mcp", via: "app", outcome: "refused" });
        throw new McpError("Strict offline mode is on, so only an MCP server on this computer can be used.");
      }
      const connection = await connectHttp({ url: server.url, headers: secrets, send: this.options.outbound.fetch("mcp", this.options.send), version: this.options.version });
      return { connection, close: () => connection.close() };
    }
    // A program connects wherever it likes: strict offline mode refuses it here, and it is on the record when it runs.
    await this.options.outbound.handOver("mcp", { host: basename(server.command), via: "cli" });
    const cwd = await mkdtemp(join(tmpdir(), "omniwarrant-mcp-"));
    const remove = () => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    try {
      const connection = await connectStdio({ command: server.command, args: server.args, env: secrets, cwd, version: this.options.version });
      return { connection, close: async () => { await connection.close(); await remove(); } };
    } catch (error) {
      await remove();
      throw error;
    }
  }

  private async using<T>(server: McpServer, work: (connection: McpConnection) => Promise<T>): Promise<T> {
    try {
      const { connection, close } = await this.connect(server);
      try { return await work(connection); }
      finally { await close(); }
    } catch (error) {
      // OmniWarrant's own words are passed on; anything else could quote an address, a header or a variable.
      if (error instanceof McpError || isOutboundRefusal(error)) throw error;
      throw new McpError("The server could not be reached.");
    }
  }

  /** What one saved server offers, whether it is switched on or not: the person presses Test to see. */
  async test(id: string): Promise<McpToolView[]> {
    const server = (await this.list()).find(item => item.id === id);
    if (!server) throw new McpError("That server is not saved.");
    return this.using(server, async connection => (await connection.listTools()).map(tool => ({ name: tool.name, description: tool.description })));
  }

  /** The tools of every server that is switched on. One that fails is named with the reason; the others still answer. */
  async tools(signal?: AbortSignal): Promise<McpListing[]> {
    return this.listing(await this.enabled(), signal);
  }

  /** The same for these servers alone, so that no other is started or contacted: a pentest's ticked servers. */
  async toolsOf(ids: readonly string[], signal?: AbortSignal): Promise<McpListing[]> {
    return this.listing((await this.enabled()).filter(server => ids.includes(server.id)), signal);
  }

  private listing(servers: McpServer[], signal?: AbortSignal): Promise<McpListing[]> {
    return Promise.all(servers.map(async server => {
      try { return { server: server.name, tools: await this.using(server, connection => connection.listTools(signal)) }; }
      catch (error) { return { server: server.name, tools: [], error: error instanceof Error ? error.message : "The server could not be reached." }; }
    }));
  }

  /**
   * One call on a server that is switched on. Only an approved card reaches this (src/core/chat-approvals.ts), and a pentest
   * for the servers ticked at its consent (src/harnesses/pentest/mcp-bridge.ts).
   */
  async call(name: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpResult> {
    const server = (await this.enabled()).find(item => item.name === name);
    if (!server) throw new McpError("That MCP server is not switched on.");
    return this.using(server, connection => connection.callTool(tool, args, signal));
  }
}
