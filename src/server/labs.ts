import { LabError, type LabService } from "../core/labs";
import { labRequestSchema } from "../shared/labs";

/** What the dashboard asks of the practice labs (src/core/labs.ts). */
export type DashboardLabs = Pick<LabService, "list" | "start" | "stop">;

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  labs?: DashboardLabs;
  /** Reads the request's JSON body, after the local mutation guard. */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
}

/** `GET /api/labs` reads what each lab is doing; `start` and `stop` take a lab's id and nothing else. */
export async function labRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, labs, json } = context;
  if (path !== "/api/labs" && !path.startsWith("/api/labs/")) return undefined;
  const refuse = (status: number, message: string) => json({ error: message }, status);
  if (!labs) return refuse(404, "Practice labs are not available in this install.");
  if (path === "/api/labs") return method === "GET" ? json({ labs: await labs.list() }) : refuse(405, "Method not allowed.");
  if (path !== "/api/labs/start" && path !== "/api/labs/stop") return refuse(404, "API route not found.");
  if (method !== "POST") return refuse(405, "Method not allowed.");
  const input = labRequestSchema.safeParse(await context.body(request));
  if (!input.success) return refuse(400, "This expects a lab, and nothing else.");
  try {
    await (path === "/api/labs/start" ? labs.start(input.data.id) : labs.stop(input.data.id));
    return json({ labs: await labs.list() }, 202);
  } catch (error) {
    if (error instanceof LabError) return refuse(error.status, error.message);
    throw error;
  }
}
