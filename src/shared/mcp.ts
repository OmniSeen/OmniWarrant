import { z } from "zod";
import { hasHiddenCharacters } from "./hidden-text";
import { msg } from "./i18n-mark";

/*
 * MCP servers the person adds in Settings > Tools: programs on this computer (stdio) or web addresses (Streamable HTTP)
 * that offer tools. A server does nothing until it is switched on. The Assistant's every call waits for the person's Run
 * (src/core/mcp). A pentest calls only the servers ticked at its consent, from this computer, with arguments that name no
 * address, host or target (src/harnesses/pentest/mcp-bridge.ts): their traffic would skip the scope and the marker.
 */

export const MCP_MAX_SERVERS = 20;
export const mcpTransports = ["stdio", "http"] as const;
export type McpTransport = typeof mcpTransports[number];

/** Request headers OmniWarrant writes itself; a saved one may not replace them. */
const OWN_HEADERS = new Set(["host", "content-length", "content-type", "accept", "mcp-session-id", "mcp-protocol-version", "connection", "transfer-encoding"]);
const oneLine = (max: number) => z.string().max(max).refine(value => !/[\r\n\0]/.test(value), msg("Each value is one line."));
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether a web server's address may be saved: https anywhere, http only on this computer, and no name or password in it. */
export function mcpAddressProblem(text: string): string | undefined {
  let url: URL;
  try { url = new URL(text); } catch { return msg("Enter the server's full address, such as https://api.example.com/mcp."); }
  if (url.protocol !== "https:" && url.protocol !== "http:") return msg("Enter the server's full address, such as https://api.example.com/mcp.");
  if (url.username || url.password) return msg("Put secrets in the headers, not in the address.");
  if (url.protocol === "http:" && !loopback.has(url.hostname)) return msg("Use https: plain http is accepted only for a server on this computer.");
  return undefined;
}

export const mcpServerInputSchema = z.object({
  name: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/, msg("Give the server a short name: letters, digits, spaces, dots, hyphens and underscores.")),
  transport: z.enum(mcpTransports),
  command: z.string().trim().max(500).default(""),
  args: z.array(oneLine(2000)).max(64).default([]),
  url: z.string().trim().max(2000).default(""),
  /** Environment variables of a command server. Kept sealed, never shown again. */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/, msg("A variable name is letters, digits and underscores.")), oneLine(4000)).default({}),
  /** Request headers of a web server, such as a token. Kept sealed, never shown again. */
  headers: z.record(z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/, msg("A header name has no spaces or colons.")), oneLine(4000)).default({}),
}).strict().superRefine((server, context) => {
  const refuse = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  if (server.transport === "stdio") {
    if (!server.command || hasHiddenCharacters(server.command)) refuse("command", msg("Enter the program to run."));
    if (server.url || Object.keys(server.headers).length) refuse("url", msg("A command server takes no address or header."));
  } else {
    const problem = mcpAddressProblem(server.url);
    if (problem) refuse("url", problem);
    if (server.command || server.args.length || Object.keys(server.env).length) refuse("command", msg("A web server takes no command or variable."));
    if (Object.keys(server.headers).some(name => OWN_HEADERS.has(name.toLowerCase()))) refuse("headers", msg("OmniWarrant writes that header itself."));
  }
});
export type McpServerInput = z.input<typeof mcpServerInputSchema>;

/** A server as saved and as shown: the names of its secrets, never their values. */
export const mcpServerSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(40),
  transport: z.enum(mcpTransports),
  command: z.string().max(500).default(""),
  args: z.array(z.string().max(2000)).max(64).default([]),
  url: z.string().max(2000).default(""),
  /** Off until the person switches it on. */
  enabled: z.boolean().default(false),
  envNames: z.array(z.string().max(100)).default([]),
  headerNames: z.array(z.string().max(100)).default([]),
});
export type McpServer = z.infer<typeof mcpServerSchema>;

export interface McpToolView { name: string; description: string }
export interface McpServersResponse { servers: McpServer[] }
export interface McpTestResponse { tools: McpToolView[] }
