import { z } from "zod";
import { BackupError, type DataBackups } from "../core/backup";

/** What the dashboard asks of the backups: the same object the command line uses (src/core/backup.ts). */
export type DashboardBackups = Pick<DataBackups, "list" | "create" | "inspect" | "restore" | "named" | "directory">;

const emptySchema = z.object({}).strict();
const nameSchema = z.object({ name: z.string().max(200) }).strict();
const restoreSchema = z.object({ name: z.string().max(200), confirm: z.literal(true) }).strict();

/** The status each kind of refusal is answered with. A message of a BackupError is written for the person and holds no file content or key. */
const STATUS: Record<BackupError["problem"], number> = { busy: 409, nothing: 409, missing: 404, invalid: 400, "too-new": 409, space: 507, failed: 500 };
/** The same answer wherever a BackupError comes from: a scan, a pentest run or an Assistant chat refused while a backup or a restore works is a conflict too. */
export const backupStatus = (error: BackupError): number => STATUS[error.problem];

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  backups: DashboardBackups;
  /** Reads the request's JSON body, after the local mutation guard (X-OmniWarrant-Client and application/json). */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
  /** Lifts the connection's idle limit: reading and writing a large data folder takes longer than it. */
  longRunning: () => void;
}

/**
 * `GET /api/backups` lists the backups in the backup folder; `POST /api/backups` makes one; `POST /api/backups/inspect {name}` reads one
 * through and says what is in it; `POST /api/backups/restore {name, confirm: true}` restores it. A backup is only ever named, never
 * located: the name must be one of this program's archive names and the file must be in the backup folder. An archive from elsewhere is
 * restored from a terminal (`omniwarrant restore <file>`), where a path can be given with the person's own hands.
 * Returns undefined when the path is not one of these routes.
 */
export async function backupRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, backups, json } = context;
  if (path !== "/api/backups" && path !== "/api/backups/inspect" && path !== "/api/backups/restore") return undefined;
  const refuse = (status: number, message: string) => json({ error: message }, status);
  try {
    if (path === "/api/backups") {
      if (method === "GET") return json({ listing: await backups.list() });
      if (method !== "POST") return refuse(405, "Method not allowed.");
      if (!emptySchema.safeParse(await context.body(request)).success) return refuse(400, "Making a backup expects an empty JSON object.");
      context.longRunning();
      return json({ backup: await backups.create() }, 201);
    }
    if (method !== "POST") return refuse(405, "Method not allowed.");
    if (path === "/api/backups/inspect") {
      const parsed = nameSchema.safeParse(await context.body(request));
      if (!parsed.success) return refuse(400, "Name the backup to look at.");
      context.longRunning();
      return json({ info: await backups.inspect(await backups.named(parsed.data.name)) });
    }
    const parsed = restoreSchema.safeParse(await context.body(request));
    if (!parsed.success) return refuse(400, "Name the backup to restore and confirm: restoring replaces the data on this machine.");
    context.longRunning();
    return json({ restore: await backups.restore(await backups.named(parsed.data.name)) });
  } catch (error) {
    if (error instanceof BackupError) return refuse(STATUS[error.problem], error.message);
    throw error;
  }
}
