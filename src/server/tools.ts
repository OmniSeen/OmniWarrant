import { codeTools } from "../shared/code-tools";
import { z } from "zod";
import { McpError } from "../core/mcp/client";
import type { McpRegistry } from "../core/mcp/registry";
import { SecretsLockedError } from "../core/secrets";
import type { LocalWorkspace } from "../core/workspace";
import { mcpServerInputSchema } from "../shared/mcp";
import { isOutboundRefusal } from "../shared/outbound";
import { callbackPatchSchema, mailboxPatchSchema } from "../shared/receivers";

/** What Settings > Tools asks of the workspace. */
export type DashboardTools = Pick<LocalWorkspace, "toolsView" | "saveNvdKey" | "removeNvdKey" | "analysers" | "buildAnalyser" | "receiversView" | "saveReceiver" | "tunnelProgram" | "enableTunnel">;
export type DashboardMcp = Pick<McpRegistry, "list" | "add" | "setEnabled" | "remove" | "test">;

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  tools?: DashboardTools;
  mcp?: DashboardMcp;
  /** Reads the request's JSON body, after the local mutation guard. */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
}

const keySchema = z.object({ key: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9-]+$/) }).strict();
const buildSchema = z.object({ tool: z.enum(codeTools) }).strict();
const tunnelSchema = z.object({ file: z.string().min(1).max(100) }).strict();
const enabledSchema = z.object({ enabled: z.boolean() }).strict();
const emptySchema = z.object({}).strict();
const SERVER_PATH = /^\/api\/mcp\/([a-f0-9-]{36})(\/test)?$/;

/**
 * `GET /api/tools` reads what Settings > Tools shows; the NVD key is saved and removed, never sent back. `/api/mcp` lists,
 * adds, switches, tests and removes MCP servers. Only the dashboard's own requests change anything here: the Assistant has
 * no tool for it, and the settings route knows nothing of servers.
 */
export async function toolsRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, tools, mcp, json } = context;
  const own = path === "/api/tools" || path.startsWith("/api/tools/");
  if (!own && path !== "/api/mcp" && !path.startsWith("/api/mcp/")) return undefined;
  const refuse = (status: number, message: string) => json({ error: message }, status);
  try {
    if (own) {
      if (!tools) return refuse(404, "These settings are not available in this install.");
      if (path === "/api/tools") return method === "GET" ? json({ tools: await tools.toolsView() }) : refuse(405, "Method not allowed.");
      // Asked apart from the rest: it is what asks Docker.
      if (path === "/api/tools/analysers") {
        if (method === "GET") return json(await tools.analysers());
        if (method !== "POST") return refuse(405, "Method not allowed.");
        const asked = buildSchema.safeParse(await context.body(request));
        if (!asked.success) return refuse(400, "Name the tool whose image is to be built.");
        return json(await tools.buildAnalyser(asked.data.tool), 202);
      }
      // The temporary address: what its program is, and switching it on for the file the person confirmed.
      if (path === "/api/tools/receivers/tunnel") {
        if (method === "GET") return json(await tools.tunnelProgram());
        if (method !== "POST") return refuse(405, "Method not allowed.");
        const parsed = tunnelSchema.safeParse(await context.body(request));
        if (!parsed.success) return refuse(400, "Name the file whose download you confirm.");
        return json({ receivers: await tools.enableTunnel(parsed.data.file) });
      }
      // The password and the token go in and never come back: only the view is answered.
      const [, kind] = /^\/api\/tools\/receivers(?:\/(mailbox|callback))?$/.exec(path) ?? [];
      if (path === "/api/tools/receivers") return method === "GET" ? json({ receivers: await tools.receiversView() }) : refuse(405, "Method not allowed.");
      if (kind === "mailbox" || kind === "callback") {
        if (method !== "POST") return refuse(405, "Method not allowed.");
        const parsed = (kind === "mailbox" ? mailboxPatchSchema : callbackPatchSchema).safeParse(await context.body(request));
        if (!parsed.success) return refuse(400, parsed.error.issues[0]?.message ?? "These settings cannot be saved.");
        return json({ receivers: await tools.saveReceiver(kind, parsed.data) });
      }
      if (path !== "/api/tools/nvd-key") return refuse(404, "API route not found.");
      if (method !== "POST" && method !== "DELETE") return refuse(405, "Method not allowed.");
      const input = await context.body(request);
      if (method === "DELETE") {
        if (!emptySchema.safeParse(input).success) return refuse(400, "Removing the NVD key expects an empty JSON object.");
        return json({ tools: await tools.removeNvdKey() });
      }
      const parsed = keySchema.safeParse(input);
      if (!parsed.success) return refuse(400, "An NVD API key is letters, digits and hyphens.");
      return json({ tools: await tools.saveNvdKey(parsed.data.key) });
    }
    if (!mcp) return refuse(404, "MCP servers are not available in this install.");
    if (path === "/api/mcp") {
      if (method === "GET") return json({ servers: await mcp.list() });
      if (method !== "POST") return refuse(405, "Method not allowed.");
      const parsed = mcpServerInputSchema.safeParse(await context.body(request));
      if (!parsed.success) return refuse(400, parsed.error.issues[0]?.message ?? "This server cannot be saved.");
      return json({ servers: await mcp.add(parsed.data) }, 201);
    }
    const [, id, test] = SERVER_PATH.exec(path) ?? [];
    if (!id) return refuse(404, "API route not found.");
    if (test) {
      if (method !== "POST") return refuse(405, "Method not allowed.");
      if (!emptySchema.safeParse(await context.body(request)).success) return refuse(400, "A test expects an empty JSON object.");
      return json({ tools: await mcp.test(id) });
    }
    if (method !== "PATCH" && method !== "DELETE") return refuse(405, "Method not allowed.");
    const input = await context.body(request);
    if (method === "DELETE") {
      if (!emptySchema.safeParse(input).success) return refuse(400, "Removing a server expects an empty JSON object.");
      return json({ servers: await mcp.remove(id) });
    }
    const parsed = enabledSchema.safeParse(input);
    if (!parsed.success) return refuse(400, "This expects whether the server is switched on, and nothing else.");
    return json({ servers: await mcp.setEnabled(id, parsed.data.enabled) });
  } catch (error) {
    if (error instanceof SecretsLockedError || isOutboundRefusal(error)) return refuse(409, error.message);
    if (error instanceof McpError) return refuse(400, error.message);
    throw error;
  }
}
