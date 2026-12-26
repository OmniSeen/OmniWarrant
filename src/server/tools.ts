import { z } from "zod";
import { SecretsLockedError } from "../core/secrets";
import type { LocalWorkspace } from "../core/workspace";

/** What Settings > Tools asks of the workspace. */
export type DashboardTools = Pick<LocalWorkspace, "toolsView" | "saveNvdKey" | "removeNvdKey">;

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  tools?: DashboardTools;
  /** Reads the request's JSON body, after the local mutation guard. */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
}

const keySchema = z.object({ key: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9-]+$/) }).strict();
const emptySchema = z.object({}).strict();

/** `GET /api/tools` reads what Settings > Tools shows; the NVD key is saved and removed, never sent back. */
export async function toolsRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, tools, json } = context;
  if (path !== "/api/tools" && !path.startsWith("/api/tools/")) return undefined;
  const refuse = (status: number, message: string) => json({ error: message }, status);
  if (!tools) return refuse(404, "These settings are not available in this install.");
  if (path === "/api/tools") return method === "GET" ? json({ tools: await tools.toolsView() }) : refuse(405, "Method not allowed.");
  if (path === "/api/tools/nvd-key") {
    if (method !== "POST" && method !== "DELETE") return refuse(405, "Method not allowed.");
    const input = await context.body(request);
    try {
      if (method === "DELETE") {
        if (!emptySchema.safeParse(input).success) return refuse(400, "Removing the NVD key expects an empty JSON object.");
        return json({ tools: await tools.removeNvdKey() });
      }
      const parsed = keySchema.safeParse(input);
      if (!parsed.success) return refuse(400, "An NVD API key is letters, digits and hyphens.");
      return json({ tools: await tools.saveNvdKey(parsed.data.key) });
    } catch (error) {
      if (error instanceof SecretsLockedError) return refuse(409, error.message);
      throw error;
    }
  }
  return refuse(404, "API route not found.");
}
