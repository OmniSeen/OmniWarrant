import { spawn, type ChildProcess } from "node:child_process";
import { extname } from "node:path";
import { withoutHiddenCharacters } from "../../shared/hidden-text";

/*
 * A small client of the Model Context Protocol, for tools only: initialize, tools/list and tools/call, over a program's
 * standard input and output or over Streamable HTTP. Everything a server says is text someone else wrote: it is bounded,
 * stripped of invisible characters, and a request the server sends back (sampling, roots, elicitation) is refused.
 */

export const PROTOCOL_VERSION = "2025-06-18";
const CONNECT_MS = 30_000;
const CALL_MS = 120_000;
const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOOLS = 200;
const MAX_PAGES = 10;
export const MAX_RESULT_CHARS = 8_000;

export class McpError extends Error {}

export interface McpTool { name: string; description: string; inputSchema: unknown }
export interface McpResult { text: string; isError: boolean }

export interface McpConnection {
  listTools(signal?: AbortSignal): Promise<McpTool[]>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpResult>;
  close(): Promise<void>;
}

/** One way of carrying messages: a request is answered, a notification is only sent. */
interface Transport {
  request(message: { jsonrpc: "2.0"; id: number; method: string; params: unknown }, signal: AbortSignal): Promise<Record<string, unknown>>;
  notify(message: { jsonrpc: "2.0"; method: string }, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const clean = (value: unknown, max: number): string => typeof value === "string" ? withoutHiddenCharacters(value, " ", "\n\t").slice(0, max) : "";

function parsed(text: string): Record<string, unknown> | undefined {
  try { const value = record(JSON.parse(text)); return value.jsonrpc === "2.0" ? value : undefined; } catch { return undefined; }
}

/** The text of a tool's answer: its text blocks, its structured content, and a word for what is not text. */
function resultText(result: Record<string, unknown>): McpResult {
  const parts = (Array.isArray(result.content) ? result.content : []).map(item => {
    const block = record(item);
    if (block.type === "text") return clean(block.text, MAX_RESULT_CHARS);
    if (block.type === "resource") return clean(record(block.resource).text, MAX_RESULT_CHARS) || "[a file the server holds]";
    return `[${clean(block.type, 30) || "content"} left out]`;
  });
  if (!parts.some(Boolean) && result.structuredContent !== undefined) parts.push(clean(JSON.stringify(result.structuredContent), MAX_RESULT_CHARS));
  const text = parts.filter(Boolean).join("\n");
  const cut = text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[${text.length - MAX_RESULT_CHARS} more characters left out]` : text;
  return { text: cut || "(no output)", isError: result.isError === true };
}

async function open(transport: Transport, version: string): Promise<McpConnection> {
  let id = 0;
  const ask = async (method: string, params: unknown, ms: number, signal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(ms);
    const reply = await transport.request({ jsonrpc: "2.0", id: ++id, method, params }, signal ? AbortSignal.any([signal, timeout]) : timeout)
      .catch(error => { throw timeout.aborted ? new McpError("The server did not answer in time.") : error; });
    if (reply.error !== undefined) throw new McpError(`The server refused: ${clean(record(reply.error).message, 300) || "no reason given"}`);
    return record(reply.result);
  };
  try {
    await ask("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "OmniWarrant", version } }, CONNECT_MS);
    await transport.notify({ jsonrpc: "2.0", method: "notifications/initialized" }, AbortSignal.timeout(CONNECT_MS));
  } catch (error) {
    await transport.close();
    throw error;
  }
  return {
    async listTools(signal) {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES && tools.length < MAX_TOOLS; page++) {
        const result = await ask("tools/list", cursor ? { cursor } : {}, CONNECT_MS, signal);
        for (const item of Array.isArray(result.tools) ? result.tools : []) {
          const tool = record(item);
          // A name is what a call sends back, so one that is not plain is left out rather than changed.
          if (typeof tool.name === "string" && /^[A-Za-z0-9_./-]{1,128}$/.test(tool.name) && tools.length < MAX_TOOLS) {
            tools.push({ name: tool.name, description: clean(tool.description, 1_000), inputSchema: tool.inputSchema ?? {} });
          }
        }
        cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
        if (!cursor) break;
      }
      return tools;
    },
    async callTool(name, args, signal) {
      return resultText(await ask("tools/call", { name, arguments: args }, CALL_MS, signal));
    },
    close: () => transport.close(),
  };
}

/* ── A program on this computer ─────────────────────────────────────────── */

export interface StdioOptions {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  version: string;
  platform?: NodeJS.Platform;
}

/** What a server inherits: where programs and temporary files are. No API key, token or setting of OmniWarrant's goes with it. */
export function serverEnvironment(source: NodeJS.ProcessEnv, own: Record<string, string>): Record<string, string> {
  const keys = ["PATH", "PATHEXT", "HOME", "USERPROFILE", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "LC_CTYPE",
    "SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles"];
  const env: Record<string, string> = {};
  for (const key of keys) if (source[key] !== undefined) env[key] = source[key]!;
  return { ...env, ...own };
}

/** Characters cmd.exe reads as its own even inside quotes, or that would end the quoting. */
const CMD_UNSAFE = /["%!^&|<>\r\n]/;

/**
 * How a command is started. On Windows many servers are started through a script (npx.cmd), which only cmd.exe runs: the
 * command line is then built here, and a word that cmd would read as anything but text is refused.
 */
export function startCommand(command: string, args: string[], env: Record<string, string>, platform: NodeJS.Platform = process.platform): { file: string; args: string[]; verbatim: boolean } {
  if (platform !== "win32") return { file: command, args, verbatim: false };
  const file = Bun.which(command, { PATH: env.PATH ?? "" }) ?? command;
  if (![".cmd", ".bat"].includes(extname(file).toLowerCase())) return { file, args, verbatim: false };
  if ([file, ...args].some(word => CMD_UNSAFE.test(word))) {
    throw new McpError("On Windows this command is a script, so its path and arguments cannot hold \" % ! ^ & | < > characters.");
  }
  // A trailing backslash would escape the closing quote for the program the script starts.
  const quoted = [file, ...args].map(word => `"${word.replace(/(\\+)$/, "$1$1")}"`).join(" ");
  return { file: env.COMSPEC ?? env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${quoted}"`], verbatim: true };
}

/** Ends the program and what it started: a script's own children would otherwise stay behind. */
function end(child: ChildProcess, platform: NodeJS.Platform): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  try {
    if (platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    else process.kill(-child.pid, "SIGKILL");
  } catch { child.kill("SIGKILL"); }
}

export async function connectStdio(options: StdioOptions): Promise<McpConnection> {
  const platform = options.platform ?? process.platform;
  const env = serverEnvironment(process.env, options.env);
  const start = startCommand(options.command, options.args, env, platform);
  const cannot = () => new McpError("The command could not be run. Check that the program is installed and on the PATH.");
  let child: ChildProcess;
  try {
    child = spawn(start.file, start.args, {
      cwd: options.cwd, env, shell: false, detached: platform !== "win32", stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
      ...(start.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
  } catch { throw cannot(); }
  const waiting = new Map<number, { resolve: (reply: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  let failure: McpError | undefined;
  const fail = (error: McpError) => {
    failure ??= error;
    for (const pending of waiting.values()) pending.reject(failure);
    waiting.clear();
  };
  const write = (message: object) => { child.stdin?.write(`${JSON.stringify(message)}\n`); };
  let buffer = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const at = buffer.indexOf("\n");
      if (at < 0) break;
      // A line that is not a message is the server's own logging: it is skipped.
      const message = parsed(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (!message) continue;
      if (typeof message.method === "string") {
        if (message.id !== undefined) write({ jsonrpc: "2.0", id: message.id, ...(message.method === "ping" ? { result: {} } : { error: { code: -32601, message: "OmniWarrant offers no such method." } }) });
        continue;
      }
      const pending = typeof message.id === "number" ? waiting.get(message.id) : undefined;
      if (pending) { waiting.delete(message.id as number); pending.resolve(message); }
    }
    if (buffer.length > MAX_MESSAGE_BYTES) { fail(new McpError("The server sent a message that is too large.")); end(child, platform); }
  });
  child.stdin?.on("error", () => { /* The close event says what happened. */ });
  child.on("error", () => fail(cannot()));
  child.on("close", () => fail(new McpError("The server stopped before it answered.")));
  return open({
    request(message, signal) {
      return new Promise((resolve, reject) => {
        if (failure) { reject(failure); return; }
        if (signal.aborted) { reject(signal.reason); return; }
        const abort = () => { waiting.delete(message.id); reject(signal.reason); };
        signal.addEventListener("abort", abort, { once: true });
        const settled = () => signal.removeEventListener("abort", abort);
        waiting.set(message.id, { resolve: reply => { settled(); resolve(reply); }, reject: error => { settled(); reject(error); } });
        write(message);
      });
    },
    async notify(message) { write(message); },
    async close() {
      child.stdin?.end();
      end(child, platform);
    },
  }, options.version);
}

/* ── A web address ──────────────────────────────────────────────────────── */

export interface HttpOptions {
  url: string;
  headers: Record<string, string>;
  /** The gate's way out for "mcp" (src/core/outbound.ts). */
  send: (url: string, init: RequestInit) => Promise<Response>;
  version: string;
}

/** The reply to request `id` in a stream of server-sent events, or undefined when the stream ends without it. */
async function fromStream(response: Response, id: number): Promise<Record<string, unknown> | undefined> {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let buffer = "", data: string[] = [], size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return undefined;
      size += value.byteLength;
      if (size > MAX_MESSAGE_BYTES) throw new McpError("The server sent a message that is too large.");
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const at = buffer.indexOf("\n");
        if (at < 0) break;
        const line = buffer.slice(0, at).replace(/\r$/, "");
        buffer = buffer.slice(at + 1);
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        else if (!line && data.length) {
          const message = parsed(data.join("\n"));
          data = [];
          if (message && message.method === undefined && message.id === id) return message;
        }
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

async function bounded(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_MESSAGE_BYTES) { await reader.cancel().catch(() => {}); throw new McpError("The server sent a message that is too large."); }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function connectHttp(options: HttpOptions): Promise<McpConnection> {
  let session: string | undefined, initialized = false;
  const post = async (message: object, signal: AbortSignal) => {
    const response = await options.send(options.url, {
      // A redirect could carry the headers, and so a token, to another address.
      method: "POST", redirect: "error", signal, body: JSON.stringify(message),
      headers: {
        ...options.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        ...(session ? { "Mcp-Session-Id": session } : {}), ...(initialized ? { "MCP-Protocol-Version": PROTOCOL_VERSION } : {}),
      },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new McpError(`The server answered HTTP ${response.status}.`);
    }
    return response;
  };
  return open({
    async request(message, signal) {
      const response = await post(message, signal);
      if (message.method === "initialize") {
        const id = response.headers.get("mcp-session-id");
        session = id && /^[\x21-\x7e]{1,512}$/.test(id) ? id : undefined;
      }
      const reply = response.headers.get("content-type")?.includes("text/event-stream") ? await fromStream(response, message.id) : parsed(await bounded(response));
      if (!reply) throw new McpError("The server's answer could not be read.");
      return reply;
    },
    async notify(message, signal) {
      initialized = true;
      await (await post(message, signal)).body?.cancel().catch(() => {});
    },
    async close() {
      if (!session) return;
      await options.send(options.url, { method: "DELETE", redirect: "error", headers: { ...options.headers, "Mcp-Session-Id": session }, signal: AbortSignal.timeout(5_000) })
        .then(response => response.body?.cancel()).catch(() => {});
    },
  }, options.version);
}
