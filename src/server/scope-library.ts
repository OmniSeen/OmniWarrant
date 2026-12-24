import { z } from "zod";
import { LibraryError, type LibraryProblem, type ScopeLibrary } from "../core/scope-library";

/** What the dashboard asks of the library of saved clients and scopes: the object the workspace holds (src/core/scope-library.ts). */
export type DashboardLibrary = Pick<ScopeLibrary, "list" | "clients" | "createClient" | "updateClient" | "removeClient" | "createScope" | "updateScope" | "removeScope">;

const emptySchema = z.object({}).strict();

/** The status each kind of refusal is answered with. A message of a LibraryError is a sentence for the person and holds no file content. */
const STATUS: Record<LibraryProblem, number> = { invalid: 400, missing: 404, conflict: 409, limit: 409 };

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  library: DashboardLibrary;
  /** Reads the request's JSON body, after the local mutation guard (X-OmniWarrant-Client and application/json). */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
}

/**
 * The library of saved clients and scopes (src/shared/scope-library.ts). `GET /api/scopes` lists both; `POST /api/scopes` and
 * `POST /api/clients` save one; `PATCH` and `DELETE` on `/api/scopes/<id>` and `/api/clients/<id>` change and remove one. It reads and
 * writes files on this machine and nothing else: no route here starts a run, ticks a consent or reaches the engine. A saved scope is
 * a record, never an approval.
 * Returns undefined when the path is not one of these routes.
 */
export async function libraryRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, library, json } = context;
  const match = path.match(/^\/api\/(scopes|clients)(?:\/([^/]+))?$/);
  if (!match) return undefined;
  const kind = match[1] as "scopes" | "clients", id = match[2];
  const refuse = (status: number, message: string) => json({ error: message }, status);
  try {
    if (!id) {
      if (method === "GET") return json(kind === "scopes" ? await library.list() : { clients: await library.clients() });
      if (method !== "POST") return refuse(405, "Method not allowed.");
      const input = await context.body(request);
      return kind === "scopes" ? json({ scope: await library.createScope(input) }, 201) : json({ client: await library.createClient(input) }, 201);
    }
    if (method === "PATCH") {
      const input = await context.body(request);
      return kind === "scopes" ? json({ scope: await library.updateScope(id, input) }) : json({ client: await library.updateClient(id, input) });
    }
    if (method === "DELETE") {
      if (!emptySchema.safeParse(await context.body(request)).success) return refuse(400, "Deleting expects an empty JSON object.");
      if (kind === "scopes") await library.removeScope(id); else await library.removeClient(id);
      return json({ deleted: true });
    }
    return refuse(405, "Method not allowed.");
  } catch (error) {
    if (error instanceof LibraryError) return refuse(STATUS[error.problem], error.message);
    throw error;
  }
}
