import { constants } from "node:fs";
import { chmod, copyFile, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import { version as programVersion } from "../../package.json";
import { SETTINGS_FILE_MAX_BYTES } from "../shared/contracts";
import type { DataVersionView } from "../shared/data";
import { atomicJson, atomicText, isMissing, processLock, readRegular, regularDirectory } from "./files";

/**
 * Versioned data files.
 *
 * Settings, chats, scan reports, pentest engagements, pentest run records and the library's saved clients and scopes carry a `schemaVersion`. A file without
 * one was written before versions existed (OmniWarrant's first builds and the 2.1.1 release it comes from): it is
 * version 0. When OmniWarrant starts, `migrateData` brings every such file up to `DATA_VERSION` by applying the steps
 * below in order, keeps a copy of each file it rewrites beside it (`name.json.v0.bak`, named after the version the
 * copy holds), and refuses to start at all when the data was written by a newer OmniWarrant than this one.
 *
 * To change a stored format, append a step to `MIGRATIONS` that converts the documents of the kinds it changes, and
 * add a fixture of the old format to tests/migrations.test.ts. Never edit or reorder a step that has shipped.
 * Write every file of a versioned kind through `stamp`, and read it back through `unstamped` where it is not parsed by
 * a schema that drops unknown keys. A new kind of versioned file is added to `DataKind`, to `LIMIT` and to `locate`.
 * Everything else in the data folder (credentials, triage, project markers, the engine's own reports, logs) is not
 * versioned and is never rewritten here.
 */

export type DataKind = "settings" | "chat" | "scan" | "engagement" | "run" | "client" | "scope";
export type DataDocument = Record<string, unknown>;

export interface MigrationStep {
  /** The version a file has once this step is applied. Steps are numbered 1, 2, 3, in order. */
  to: number;
  /** What the step changes, in one sentence. */
  summary: string;
  /** How each kind of file changes. A kind that is not listed only gets its new version number. Must not mutate its input. */
  convert: Partial<Record<DataKind, (document: DataDocument) => DataDocument>>;
}

/** Settings an earlier build saved and this one no longer has. They are dropped without a warning: nothing is wrong with the file. */
export const RETIRED_SETTINGS: ReadonlySet<string> = new Set(["telemetry"]);

/** What a pentest saved before these fields existed gets, the same defaults the engagement reader has always applied. */
const fillEngagement = (document: DataDocument): DataDocument => ({
  ...document,
  reconMinutes: document.reconMinutes ?? 5,
  headers: document.headers ?? [],
  sourcePath: document.sourcePath ?? "",
  model: document.model ?? null,
});
const dropRetiredSettings = (document: DataDocument): DataDocument =>
  Object.fromEntries(Object.entries(document).filter(([key]) => !RETIRED_SETTINGS.has(key)));

export const MIGRATIONS: readonly MigrationStep[] = [
  {
    to: 1,
    summary: "Number every data file, drop the retired telemetry setting, and fill in the pentest fields older builds left out.",
    // The early single `custom` endpoint is still converted when settings are read: its key lives in credentials.json, which no step touches.
    convert: { settings: dropRetiredSettings, engagement: fillEngagement },
  },
];

/** Steps must be numbered 1, 2, 3 with no gap and no repeat, so a typo cannot silently skip a conversion. */
export function validateSteps(steps: readonly MigrationStep[]): void {
  steps.forEach((step, index) => {
    if (step.to !== index + 1) throw new Error(`Migration step ${index + 1} is numbered ${step.to}. Steps are numbered 1, 2, 3 in order, with no gap and no repeat.`);
  });
}
validateSteps(MIGRATIONS);

/** The data version this build reads and writes: the number of its last step. */
export const DATA_VERSION = MIGRATIONS.length;

/* ── One document ── */

const isDocument = (value: unknown): value is DataDocument => !!value && typeof value === "object" && !Array.isArray(value);

/** A document's version: 0 when it has none (written before versions existed), undefined when the field is not a version. */
export function readVersion(document: DataDocument): number | undefined {
  if (!Object.hasOwn(document, "schemaVersion")) return 0;
  const value = document.schemaVersion;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/** The value with the current version written first. Every writer of a versioned file goes through this. */
export function stamp<T extends object>(value: T): Omit<T, "schemaVersion"> & { schemaVersion: number } {
  const { schemaVersion: _previous, ...rest } = value as T & { schemaVersion?: unknown };
  return { schemaVersion: DATA_VERSION, ...rest } as Omit<T, "schemaVersion"> & { schemaVersion: number };
}

/** The value as the program uses it: the version number is about the file, not about the data, so it is left behind. */
export function unstamped<T>(value: T): T {
  if (!isDocument(value) || !Object.hasOwn(value, "schemaVersion")) return value;
  const { schemaVersion: _version, ...rest } = value;
  return rest as T;
}

export class DataTooNewError extends Error {
  constructor(readonly found: number, readonly supported: number, message: string) { super(message); this.name = "DataTooNewError"; }
}
export class DataMigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) { super(message, options); this.name = "DataMigrationError"; }
}

function newerMessage(home: string, found: number, supported: number, program?: string, file?: string): string {
  return `The data in ${home} was written by a newer OmniWarrant${program ? ` (${program})` : ""}: it is at data version ${found}, and this copy reads up to version ${supported}${file ? ` (see ${file})` : ""}. `
    + "Nothing was changed. Use the OmniWarrant that wrote it, or a newer one, or choose another data folder with --home.";
}

export interface DocumentMigration { document: DataDocument; from: number; to: number; changed: boolean }

/**
 * Applies, in order, every step above the document's version. Pure: the input is not modified. A document that is
 * already current comes back as it is (`changed` false); one from a newer program, or with a version that is not a
 * number, is refused.
 */
export function migrateDocument(kind: DataKind, document: DataDocument, steps: readonly MigrationStep[] = MIGRATIONS): DocumentMigration {
  const from = readVersion(document);
  if (from === undefined) throw new DataMigrationError("its schemaVersion is not a whole number");
  const latest = steps.length;
  if (from > latest) throw new DataTooNewError(from, latest, `A ${kind} file is at data version ${from}, and this copy reads up to version ${latest}.`);
  if (from === latest) return { document, from, to: latest, changed: false };
  let current = document;
  for (const step of steps) {
    if (step.to <= from) continue;
    const converted = step.convert[kind]?.(current) ?? current;
    const { schemaVersion: _old, ...rest } = converted;
    current = { schemaVersion: step.to, ...rest };
  }
  return { document: current, from, to: latest, changed: true };
}

/* ── The data folder ── */

const MARKER = "data-version.json";
const LOCK = "data-migration.lock";
/** The same size limits the readers of each kind apply, so a file is converted only if it can be read back. */
const LIMIT: Record<DataKind, number> = { settings: SETTINGS_FILE_MAX_BYTES, chat: 16 * 1024 * 1024, scan: 128 * 1024 * 1024, engagement: 64 * 1024 * 1024, run: 64 * 1024 * 1024, client: 256 * 1024, scope: 256 * 1024 };

/** What the folder is known to be at: written last, after every file is current, so a crash leaves it behind and the next start checks again. */
const markerSchema = z.object({
  schemaVersion: z.number().int().min(1),
  program: z.string().max(64).optional(),
  updatedAt: z.string().max(40).optional(),
  converted: z.number().int().min(0).optional(),
  convertedAt: z.string().max(40).optional(),
});
type Marker = z.infer<typeof markerSchema>;

async function readMarker(home: string): Promise<Marker | undefined> {
  try { return markerSchema.parse(JSON.parse(await readRegular(join(home, MARKER), 4096))); }
  // No marker, or one that cannot be read: the files themselves decide.
  catch { return undefined; }
}

export interface SkippedFile {
  /** Relative to the data folder, with forward slashes. */
  path: string;
  /** "unreadable": not JSON, not an object, too large, not a regular file, or a version that is not a number; left as it is.
   * "changed": it changed while it was being converted, so it was not overwritten; the next start tries again. */
  reason: "unreadable" | "changed";
}
export interface MigrationReport {
  /** "empty": no data folder yet. "current": nothing needed converting. "converted": at least one file was rewritten. */
  state: "empty" | "current" | "converted";
  /** The data version the folder is at now. */
  version: number;
  /** How many files were rewritten, each with a .bak copy beside it. */
  converted: number;
  skipped: SkippedFile[];
}
export interface MigrateOptions {
  /** The steps to apply; the real ones by default. Tests pass their own. */
  steps?: readonly MigrationStep[];
  /** How long to wait for another OmniWarrant that is converting the same folder. */
  lockWaitMs?: number;
  /** Called with a file's path just before it is rewritten; tests use it to change a file at the worst moment. */
  beforeRewrite?: (path: string) => Promise<void> | void;
}

interface DataFile { kind: DataKind; path: string }

async function names(directory: string, pattern: RegExp, problems: string[]): Promise<string[]> {
  try { await regularDirectory(directory); return (await readdir(directory)).filter(name => pattern.test(name)).sort(); }
  catch (error) { if (!isMissing(error)) problems.push(directory); return []; }
}

/** Every versioned file in the folder. A folder that cannot be listed is reported in `problems` and left alone. */
async function locate(home: string): Promise<{ files: DataFile[]; problems: string[] }> {
  const problems: string[] = [], files: DataFile[] = [{ kind: "settings", path: join(home, "settings.json") }];
  const json = /^[a-zA-Z0-9-]+\.json$/;
  for (const name of await names(join(home, "chats"), json, problems)) files.push({ kind: "chat", path: join(home, "chats", name) });
  for (const project of await names(join(home, "projects"), /^[a-f0-9]{32}$/, problems)) {
    for (const name of await names(join(home, "projects", project, "scans"), json, problems)) files.push({ kind: "scan", path: join(home, "projects", project, "scans", name) });
  }
  for (const pentest of await names(join(home, "pentests"), /^[a-f0-9-]{36}$/, problems)) {
    files.push({ kind: "engagement", path: join(home, "pentests", pentest, "engagement.json") });
    for (const name of await names(join(home, "pentests", pentest, "runs"), /^[a-f0-9-]{36}\.json$/, problems)) files.push({ kind: "run", path: join(home, "pentests", pentest, "runs", name) });
  }
  // The library of saved clients and scopes (src/core/scope-library.ts).
  for (const name of await names(join(home, "library", "clients"), /^[a-f0-9-]{36}\.json$/, problems)) files.push({ kind: "client", path: join(home, "library", "clients", name) });
  for (const name of await names(join(home, "library", "scopes"), /^[a-f0-9-]{36}\.json$/, problems)) files.push({ kind: "scope", path: join(home, "library", "scopes", name) });
  return { files, problems };
}

const shown = (home: string, path: string) => relative(home, path).split(sep).join("/");

/** A file's text and its JSON object, "missing" when it is not there, "unreadable" when it cannot be used. Nothing about its content is ever reported. */
async function load(file: DataFile): Promise<{ text: string; document: DataDocument } | "missing" | "unreadable"> {
  let text: string;
  try { text = await readRegular(file.path, LIMIT[file.kind]); }
  catch (error) { return isMissing(error) ? "missing" : "unreadable"; }
  let document: unknown;
  try { document = JSON.parse(text); } catch { return "unreadable"; }
  return isDocument(document) ? { text, document } : "unreadable";
}

/** Copies a file beside itself, byte for byte and readable by its owner only, and proves the copy matches what was read. */
async function keepCopy(path: string, copy: string, text: string, kind: DataKind): Promise<boolean> {
  const temporary = `${copy}.${crypto.randomUUID()}.tmp`;
  try {
    await copyFile(path, temporary, constants.COPYFILE_EXCL);
    if (process.platform !== "win32") await chmod(temporary, 0o600);
    await rename(temporary, copy);
  } finally { await unlink(temporary).catch(() => {}); }
  if ((await readRegular(copy, LIMIT[kind])) === text) return true;
  // The file changed between being read and being copied: this copy is of something else, and the file is not touched.
  await unlink(copy).catch(() => {});
  return false;
}

/** Where the copy of a file kept before it was converted from `version` is: `chat-1.json` becomes `chat-1.json.v0.bak`. */
export const backupPath = (path: string, version: number): string => `${path}.v${version}.bak`;

/** Deletes the copies kept beside a file. A file the person deletes must not live on in them. */
export async function removeBackups(path: string): Promise<void> {
  const prefix = `${basename(path)}.v`;
  let found: string[];
  try { found = await readdir(dirname(path)); } catch (error) { if (isMissing(error)) return; throw error; }
  await Promise.all(found
    .filter(name => name.startsWith(prefix) && /^\d+\.bak$/.test(name.slice(prefix.length)))
    .map(name => unlink(join(dirname(path), name)).catch(error => { if (!isMissing(error)) throw error; })));
}

/** Waits for another OmniWarrant converting the same folder, for at most `waitMs`. */
async function converting(home: string, waitMs: number): Promise<() => Promise<void>> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { return await processLock(join(home, LOCK)); }
    catch (error) {
      const busy = error instanceof Error && /Another process owns|Storage recovery is busy/.test(error.message);
      if (!busy) throw new DataMigrationError(`OmniWarrant cannot update the data folder ${home} (${error instanceof Error ? error.message : "it could not be locked"}). Check that you may write there.`, { cause: error });
      if (Date.now() >= deadline) throw new DataMigrationError("Another OmniWarrant is converting this data folder right now. Wait for it to finish, then try again.");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
}

/**
 * Brings the data folder up to `DATA_VERSION`, or refuses it.
 *
 * It does nothing when the folder has no data yet, and nothing but a read of one small file when the folder is already
 * current. Otherwise, under a lock so that two OmniWarrant processes never convert at once, it first looks at every
 * versioned file and throws DataTooNewError, before changing anything, if any of them (or the folder's marker) comes
 * from a newer program. Then, one file at a time, it converts the older ones: the original is copied beside it and the
 * copy is checked, then the converted file replaces it in one step. A file that cannot be read is left as it is and
 * reported. If a conversion or a write fails, it stops with a DataMigrationError naming the file; that file is
 * unchanged, files converted before it keep their copies, and the next start carries on from there. Only when no file
 * is left to convert is the marker written, so a folder is never declared current while one is not.
 */
export async function migrateData(home: string, options: MigrateOptions = {}): Promise<MigrationReport> {
  const steps = options.steps ?? MIGRATIONS;
  validateSteps(steps);
  const latest = steps.length;
  try { await regularDirectory(home); }
  catch (error) { if (isMissing(error)) return { state: "empty", version: latest, converted: 0, skipped: [] }; throw error; }

  /** The folder's marker settles it when it is current (done) or newer (refused); otherwise the files decide. */
  const markerSays = async (): Promise<{ marker?: Marker; current: boolean }> => {
    const marker = await readMarker(home);
    if (marker && marker.schemaVersion > latest) throw new DataTooNewError(marker.schemaVersion, latest, newerMessage(home, marker.schemaVersion, latest, marker.program));
    return { marker, current: marker?.schemaVersion === latest };
  };
  if ((await markerSays()).current) return { state: "current", version: latest, converted: 0, skipped: [] };

  const release = await converting(home, options.lockWaitMs ?? 10_000);
  try {
    // Another process may have finished while this one waited for the lock.
    const { marker: earlier, current } = await markerSays();
    if (current) return { state: "current", version: latest, converted: 0, skipped: [] };

    const { files, problems } = await locate(home);
    const skipped: SkippedFile[] = problems.map(directory => ({ path: shown(home, directory), reason: "unreadable" as const }));

    // Look at everything first, so that data from a newer program is refused before a single file is changed.
    const pending: DataFile[] = [];
    let newest: { version: number; file: DataFile } | undefined;
    for (const file of files) {
      const loaded = await load(file);
      if (loaded === "missing") continue;
      const version = loaded === "unreadable" ? undefined : readVersion(loaded.document);
      if (version === undefined) skipped.push({ path: shown(home, file.path), reason: "unreadable" });
      else if (version > latest) { if (!newest || version > newest.version) newest = { version, file }; }
      else if (version < latest) pending.push(file);
    }
    if (newest) throw new DataTooNewError(newest.version, latest, newerMessage(home, newest.version, latest, undefined, shown(home, newest.file.path)));

    let converted = 0;
    for (const file of pending) {
      const where = shown(home, file.path);
      try {
        const outcome = await convertFile(file, steps, options);
        if (outcome === "converted") converted += 1;
        else if (outcome !== "nothing") skipped.push({ path: where, reason: outcome });
      } catch (error) {
        if (error instanceof DataTooNewError) throw error;
        const why = error instanceof Error ? error.message : "an unknown error";
        throw new DataMigrationError(`OmniWarrant could not update ${where} to data version ${latest} (${why}). That file is as it was; files updated before it keep a copy beside them ending in .bak. Fix the cause and start OmniWarrant again.`, { cause: error });
      }
    }

    // A file that changed while it was being converted is tried again at the next start, so the folder is not current yet.
    if (skipped.some(item => item.reason === "changed")) return { state: converted ? "converted" : "current", version: earlier?.schemaVersion ?? 0, converted, skipped };
    const at = new Date().toISOString();
    const last = converted ? { converted, convertedAt: at } : earlier?.converted ? { converted: earlier.converted, ...(earlier.convertedAt ? { convertedAt: earlier.convertedAt } : {}) } : {};
    await atomicJson(join(home, MARKER), { schemaVersion: latest, program: programVersion, updatedAt: at, ...last }, { durable: true });
    return { state: converted ? "converted" : "current", version: latest, converted, skipped };
  } finally { await release(); }
}

/** One file: converted in memory, copied aside and the copy checked, then replaced in one step. */
async function convertFile(file: DataFile, steps: readonly MigrationStep[], options: MigrateOptions): Promise<"converted" | "changed" | "unreadable" | "nothing"> {
  const loaded = await load(file);
  if (loaded === "missing") return "nothing";
  if (loaded === "unreadable") return "unreadable";
  const result = migrateDocument(file.kind, loaded.document, steps);
  // Another process converted it since it was looked at.
  if (!result.changed) return "nothing";
  const content = `${JSON.stringify(result.document, null, 2)}\n`;
  if (Buffer.byteLength(content) > LIMIT[file.kind]) throw new DataMigrationError("the converted file would be too large to read back");
  await options.beforeRewrite?.(file.path);
  try { if (!(await keepCopy(file.path, backupPath(file.path, result.from), loaded.text, file.kind))) return "changed"; }
  catch (error) { if (isMissing(error)) return "nothing"; throw error; }
  await atomicText(file.path, content, { durable: true });
  return "converted";
}

/** What Settings shows about the folder's data version. Never fails: a folder without a marker is shown at this build's version. */
export async function dataVersionView(home: string): Promise<DataVersionView> {
  const marker = await readMarker(home);
  return {
    version: marker?.schemaVersion ?? DATA_VERSION, supported: DATA_VERSION,
    ...(marker?.converted ? { converted: marker.converted, ...(marker.convertedAt ? { convertedAt: marker.convertedAt } : {}) } : {}),
  };
}
