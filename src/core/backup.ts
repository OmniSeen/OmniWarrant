import { link, lstat, mkdir, open, readdir, rename, rm, statfs, stat, unlink, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { version as programVersion } from "../../package.json";
import {
  ARCHIVE_SUFFIX, BACKUP_FOLDER, DEFAULT_KEEP, MAX_KEEP, backupFileName, formatSize, parseBackupName, plural,
  type BackupContents, type BackupEntry, type BackupInfo, type BackupKind, type BackupListing, type BackupReport, type BackupSkip, type RestoreReport,
} from "../shared/backup";
import { ArchiveError, FORMAT, FORMAT_VERSION, pathProblem, readArchive, writeArchive, type ArchiveFile, type ArchiveSink } from "./backup-archive";
import { isMissing, privateDirectory, processAlive, processLock, readRegular } from "./files";
import { DATA_VERSION, DataMigrationError, DataTooNewError, migrateData } from "./migrations";

/**
 * Backing up and restoring the data folder.
 *
 * A backup is one archive (src/core/backup-archive.ts) of what the folder holds that is yours: the settings, the scans and
 * their triage, the pentests with their engagements and every run, the library of saved clients and scopes, and the Assistant's chats. What
 * goes in is chosen by name, never by "everything but": `credentials.json`, a key file, an account token, the dashboard's
 * state, locks, logs and the record of outbound connections (which a restore must never rewind) are not in the list, so a file this program does not know about is left out too, and an archive that
 * names one of them is refused when it is restored. In a pentest's engagement the test accounts and the request headers, whose
 * passwords and values are secrets, are emptied in the archive. There is no option that puts any of it back.
 *
 * Nothing is written while something is writing: a backup or a restore is refused while a scan or a pentest runs, and the other
 * way round, nothing that writes may start while one of them works (`refuseNewWork`: a scan, a pentest run and the Assistant ask
 * it before they start). The two hold one lock, `backup.lock`, from before they ask what is running until they are done, so that
 * whatever starts meanwhile either sees the lock or is seen by the question. An archive is written beside its final name, read
 * back and checked, and only then named; older backups past `keep` are removed after.
 *
 * A restore reads and checks the whole archive into a hidden folder in the data folder first, brings those files up to this
 * version's formats (src/core/migrations.ts, so a newer archive is refused before anything changes), keeps a verified copy of
 * what is here, and only then swaps the folders in, putting them all back if one swap fails. Saved keys are not touched.
 * Those steps take time, so it asks what is running again before the copy is kept and once more right before the swap: what
 * began meanwhile stops it with nothing changed (and the copy made for it removed).
 */

export type BackupProblem = "busy" | "nothing" | "missing" | "invalid" | "too-new" | "space" | "failed";
/** A backup or restore that did not happen, and why. The message is for the person and holds no file content. */
export class BackupError extends Error {
  constructor(readonly problem: BackupProblem, message: string, options?: { cause?: unknown }) { super(message, options); this.name = "BackupError"; }
}

/** What an archive holds: these files and folders of the data folder, and nothing else. */
const FILES = ["settings.json"] as const;
const FOLDERS = ["chats", "projects", "pentests", "library", "pentest-memory"] as const;
const MARKER = "data-version.json";
/** What a restore replaces: the above, and the marker that says every file is current, which is rewritten rather than saved. */
const REPLACED = [...FILES, MARKER, ...FOLDERS] as const;
const LOCK = "backup.lock";
const MAX_DEPTH = 12;
const SLACK_BYTES = 64 * 1024 * 1024;
/** Locks, temporary files and the copies a data update keeps: not data. The engine's run folders are exempt, they are evidence. */
const NOT_DATA = /\.(lock|lock\.recovery|tmp)$|\.v\d+\.bak$/i;

const whole = z.number().int().min(0);
const descriptionSchema = z.object({
  format: z.literal(FORMAT),
  formatVersion: z.number().int().min(1),
  createdAt: z.string().max(40),
  program: z.string().max(64),
  dataVersion: whole.max(1_000_000),
  keepsTestAccounts: z.boolean(),
  testAccountsLeftOut: whole,
  contents: z.object({ scans: whole, pentests: whole, runs: whole, chats: whole, files: whole, bytes: whole }),
  skipped: z.array(z.object({ path: z.string().max(300), reason: z.string().max(100) })).max(500),
});

/* ── Planning: which files, by name ── */

interface Planned { path: string; file: string; size: number; mtimeMs: number }
interface Plan { files: Planned[]; skipped: BackupSkip[] }

const isRunFile = (path: string) => /^pentests\/[a-f0-9-]{36}\/runs\/[a-f0-9-]{36}\/./.test(path);
/**
 * What a pentest's runs folder holds is its runs: `<run id>.json`, `<run id>/` (the engine's files) and `<run id>.authorization/`.
 * Anything else in it is not a run: the folders a launcher makes for the engine (the engagement with its test accounts, the model
 * key, a copy of the source), which a program killed while it started a run leaves behind. They hold exactly what a backup must never
 * hold, so a name in that folder is taken only if it begins with a run's id.
 */
const NOT_A_RUN = /^pentests\/[a-f0-9-]{36}\/runs\/(?![a-f0-9-]{36}(?:[./]|$))./;
const LEFT_BY_A_LAUNCHER = "left by a run that stopped while it started";
const isEngagement = (path: string) => /^pentests\/[a-f0-9-]{36}\/engagement\.json$/.test(path);

async function plan(home: string): Promise<Plan> {
  const files: Planned[] = [], skipped: BackupSkip[] = [], taken = new Set<string>();
  const skip = (path: string, reason: string) => { skipped.push({ path, reason }); };
  async function consider(path: string, file: string): Promise<void> {
    if (NOT_A_RUN.test(path)) return skip(path, LEFT_BY_A_LAUNCHER);
    if (!isRunFile(path) && NOT_DATA.test(path)) return;
    if (pathProblem(path)) return skip(path, "name not allowed on every system");
    let info;
    try { info = await lstat(file); }
    catch (error) { if (!isMissing(error)) skip(path, "could not be read"); return; }
    if (info.isSymbolicLink()) return skip(path, "links are not followed");
    if (!info.isFile()) return skip(path, "not a regular file");
    if (taken.has(path.toLowerCase())) return skip(path, "name differs from another only by capitals");
    taken.add(path.toLowerCase());
    files.push({ path, file, size: info.size, mtimeMs: info.mtimeMs });
  }
  async function walk(path: string, folder: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) return skip(path, "folders nested too deeply");
    let entries;
    try { entries = await readdir(folder, { withFileTypes: true }); }
    catch (error) { if (!isMissing(error)) skip(path, "could not be read"); return; }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const child = `${path}/${entry.name}`, location = join(folder, entry.name);
      // A folder that is not a run is named once, not file by file.
      if (entry.isDirectory() && NOT_A_RUN.test(`${child}/`)) skip(child, LEFT_BY_A_LAUNCHER);
      else if (entry.isDirectory()) await walk(child, location, depth + 1);
      else await consider(child, location);
    }
  }
  for (const name of FILES) await consider(name, join(home, name));
  for (const name of FOLDERS) {
    const info = await lstat(join(home, name)).catch(error => { if (isMissing(error)) return undefined; throw error; });
    if (!info) continue;
    if (info.isDirectory()) await walk(name, join(home, name), 1);
    else skip(name, info.isSymbolicLink() ? "links are not followed" : "not a folder");
  }
  return { files, skipped };
}

function count(files: readonly { path: string; size: number }[]): BackupContents {
  const pentests = new Set<string>();
  let scans = 0, runs = 0, chats = 0, bytes = 0;
  for (const { path, size } of files) {
    bytes += size;
    if (/^projects\/[a-f0-9]{32}\/scans\/[A-Za-z0-9-]+\.json$/.test(path)) scans++;
    else if (/^chats\/[A-Za-z0-9-]+\.json$/.test(path)) chats++;
    else if (isEngagement(path)) pentests.add(path);
    else if (/^pentests\/[a-f0-9-]{36}\/runs\/[a-f0-9-]{36}\.json$/.test(path)) runs++;
  }
  return { scans, pentests: pentests.size, runs, chats, files: files.length, bytes };
}

/** An engagement without its test accounts and request headers. Undefined when it is not JSON that can be treated this way. */
function withoutSecrets(text: string): { bytes: Buffer; hadSecrets: boolean } | undefined {
  let document: unknown;
  try { document = JSON.parse(text); } catch { return undefined; }
  if (!document || typeof document !== "object" || Array.isArray(document)) return undefined;
  const engagement = document as Record<string, unknown>;
  const hadSecrets = (Array.isArray(engagement.credentials) && engagement.credentials.length > 0) || (Array.isArray(engagement.headers) && engagement.headers.length > 0);
  return { bytes: Buffer.from(`${JSON.stringify({ ...engagement, credentials: [], headers: [] }, null, 2)}\n`), hadSecrets };
}

/* ── What is working in the folder ── */

async function lockHeld(path: string): Promise<boolean> {
  try { return processAlive(Number((await readRegular(path, 512)).split(":")[0])); }
  catch { return false; }
}

/** How many scans are running, in this process or any other: each one holds a lock file named for it, with its process's number. */
export async function runningScans(home: string): Promise<number> {
  let running = 0;
  const projects = await readdir(join(home, "projects")).catch(() => [] as string[]);
  for (const project of projects.filter(name => /^[a-f0-9]{32}$/.test(name))) {
    const folder = join(home, "projects", project);
    if (await lockHeld(join(folder, "scan.lock"))) running++;
    for (const name of await readdir(join(folder, "scans")).catch(() => [] as string[])) {
      if (name.endsWith(".lock") && await lockHeld(join(folder, "scans", name))) running++;
    }
  }
  return running;
}

/* ── Moving things ── */

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
const hasCode = (error: unknown, code: string) => !!error && typeof error === "object" && "code" in error && error.code === code;

/** Windows refuses to move a folder while a program (an antivirus, a poll of the dashboard) has a file in it open; that ends within moments. */
async function move(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      const busy = hasCode(error, "EPERM") || hasCode(error, "EBUSY") || hasCode(error, "EACCES");
      if (process.platform !== "win32" || !busy || attempt >= 20) throw error;
      await sleep(50 * (attempt + 1));
    }
  }
}
/** Whether `path` is `parent` or inside it. */
function within(parent: string, path: string): boolean {
  const between = relative(parent, path);
  return between === "" || (!between.startsWith("..") && !isAbsolute(between));
}
const present = (path: string) => lstat(path).then(() => true, error => { if (isMissing(error)) return false; throw error; });

/** Where a restored file goes while it is being checked: a new file in a folder made for it, never over anything. */
function stagingSink(root: string, path: string): ArchiveSink {
  const target = join(root, ...path.split("/"));
  let handle: FileHandle | undefined;
  const opened = async (): Promise<FileHandle> => {
    if (handle) return handle;
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    try { handle = await open(target, "wx", 0o600); }
    catch (error) {
      if (hasCode(error, "EEXIST")) throw new ArchiveError("The archive holds two files whose names differ only by capitals, which this system cannot keep apart.");
      throw error;
    }
    return handle;
  };
  return {
    async write(chunk) {
      const file = await opened();
      for (let at = 0; at < chunk.length;) at += (await file.write(chunk, at, chunk.length - at)).bytesWritten;
    },
    async finish() { await (await opened()).close(); handle = undefined; },
    async abort() { await handle?.close().catch(() => {}); handle = undefined; },
  };
}

const checkKeep = (keep: number): number => {
  if (!Number.isInteger(keep) || keep < 1 || keep > MAX_KEEP) throw new BackupError("invalid", `--keep takes a whole number from 1 to ${MAX_KEEP}.`);
  return keep;
};

export interface BackupOptions {
  home: string;
  /** What else is working in the folder (this process's pentests and chats, the dashboard's): a sentence naming it, or nothing. */
  busy?: (operation: "backup" | "restore") => Promise<string | undefined> | string | undefined;
  /** The clock; tests set it. */
  now?: () => Date;
  /** Called before each move of a restore's swap; a test throws from it to see the swap put everything back. */
  beforeSwap?: (from: string) => Promise<void> | void;
}
export interface BackupCall {
  /** Checked as well as the options' `busy`, for work that only the caller can see. */
  alsoBusy?: () => Promise<string | undefined> | string | undefined;
}

export class DataBackups {
  readonly home: string;
  /** Where backups are kept unless the person names another folder. */
  readonly directory: string;
  /** What this copy of the program is doing while it holds the lock. Read at once, where the lock file is read in another process. */
  private operation?: "backup" | "restore";
  constructor(private readonly options: BackupOptions) {
    this.home = resolve(options.home);
    this.directory = join(this.home, BACKUP_FOLDER);
  }
  private now = () => (this.options.now ?? (() => new Date()))();

  /* ── Refusing ── */

  private async refuseWhenBusy(operation: "backup" | "restore", call: BackupCall): Promise<void> {
    const scans = await runningScans(this.home);
    const reason = scans ? `${plural(scans, "scan is", "scans are")} running.` : await this.options.busy?.(operation) ?? await call.alsoBusy?.();
    if (!reason) return;
    throw new BackupError("busy", `${reason} ${operation === "backup"
      ? "Wait for it to finish, or stop it, then back up again: a backup taken while data is being written would not hold a consistent state."
      : "Wait for it to finish, or stop it, then restore again: a restore replaces the data it is writing."}`);
  }

  /** One backup or restore at a time in a data folder, in any process. */
  private async exclusive<T>(operation: "backup" | "restore", work: () => Promise<T>): Promise<T> {
    let release: () => Promise<void>;
    try { release = await processLock(join(this.home, LOCK)); }
    catch (error) {
      if (error instanceof Error && /Another process owns|Storage recovery is busy/.test(error.message)) throw new BackupError("busy", "Another backup or restore is running. Wait for it to finish.");
      throw error;
    }
    this.operation = operation;
    try { return await work(); } finally { this.operation = undefined; await release().catch(() => {}); }
  }

  /**
   * What would start work in this data folder (a scan, a pentest run, an Assistant answer) asks this first, and does not start if it
   * throws. A restore replaces the folders under whatever is writing to them, so that work is lost, or lands in the copy set aside; a
   * backup would read files that are changing. This copy's own operation is seen at once; another process's by the lock it holds.
   */
  async refuseNewWork(): Promise<void> {
    const here = this.operation;
    const lock = join(this.home, LOCK);
    if (!here && !(await lockHeld(lock))) return;
    if (here === "backup") throw new BackupError("busy", "A backup of your data is running. Wait for it to finish, then try again: what starts now would change the files the backup is reading.");
    if (here === "restore") throw new BackupError("busy", "A restore of your data is running. Wait for it to finish, then try again: what starts now would be written to the data the restore is replacing.");
    throw new BackupError("busy", `A backup or a restore of your data is running in another OmniWarrant process. Wait for it to finish, then try again. If none is running, delete ${lock}.`);
  }

  /* ── The archives in a folder ── */

  /** Backups and safety copies in a folder, newest first. Nothing in them is read: names and sizes only. */
  async list(directory = this.directory): Promise<BackupListing> {
    const found: (BackupEntry & { sequence: number })[] = [];
    for (const name of await readdir(directory).catch(error => { if (isMissing(error)) return [] as string[]; throw error; })) {
      const parsed = parseBackupName(name);
      if (!parsed) continue;
      const info = await lstat(join(directory, name)).catch(() => undefined);
      if (info?.isFile()) found.push({ name, kind: parsed.kind, createdAt: parsed.createdAt, bytes: info.size, sequence: parsed.sequence });
    }
    found.sort((a, b) => (a.createdAt === b.createdAt ? b.sequence - a.sequence : a.createdAt < b.createdAt ? 1 : -1));
    return { directory, keep: DEFAULT_KEEP, backups: found.map(({ sequence: _sequence, ...entry }) => entry) };
  }

  /** The file a name from the dashboard means: one of this program's archive names, in the backup folder, nothing else. */
  async named(name: string): Promise<string> {
    if (!parseBackupName(name)) throw new BackupError("invalid", "That is not the name of a backup OmniWarrant made.");
    const path = join(this.directory, name);
    const info = await lstat(path).catch(error => { if (isMissing(error)) return undefined; throw error; });
    if (!info?.isFile()) throw new BackupError("missing", `There is no backup named ${name} in ${this.directory}.`);
    return path;
  }

  /* ── Backing up ── */

  async create(options: { keep?: number; to?: string } & BackupCall = {}): Promise<BackupReport> {
    const keep = checkKeep(options.keep ?? DEFAULT_KEEP);
    const directory = options.to === undefined ? this.directory : resolve(options.to);
    if (!(await stat(this.home).then(info => info.isDirectory(), () => false))) throw new BackupError("nothing", `There is nothing to back up yet: ${this.home} does not exist.`);
    // The lock is taken before the question is asked: what starts from now on either sees the lock, or is seen by the question.
    return this.exclusive("backup", async () => {
      await this.refuseWhenBusy("backup", options);
      return this.write({ kind: "backup", directory, keep });
    });
  }

  /** Writes one archive. The lock is held by the caller. */
  private async write(options: { kind: BackupKind; directory: string; keep?: number }): Promise<BackupReport> {
    const { kind, directory } = options;
    if (FOLDERS.some(name => within(join(this.home, name), directory))) throw new BackupError("invalid", "A backup cannot be kept inside the folders it saves. Choose another folder.");
    const planned = await plan(this.home);
    const skipped = [...planned.skipped];
    const keepAccounts = kind === "before-restore";
    // The pentests' engagements are read now, so that what goes into the archive is what was checked.
    const files: ArchiveFile[] = [], measured: { path: string; size: number }[] = [];
    let leftOut = 0;
    for (const item of planned.files) {
      if (keepAccounts || !isEngagement(item.path)) {
        files.push({ path: item.path, source: { file: item.file, size: item.size, mtimeMs: item.mtimeMs } });
        measured.push(item);
        continue;
      }
      let clean: ReturnType<typeof withoutSecrets>;
      try { clean = withoutSecrets(await readRegular(item.file, 64 * 1024 * 1024)); }
      catch { clean = undefined; }
      if (!clean) { skipped.push({ path: item.path, reason: "could not be read to leave its test accounts out" }); continue; }
      if (clean.hadSecrets) leftOut++;
      files.push({ path: item.path, source: { bytes: clean.bytes } });
      measured.push({ path: item.path, size: clean.bytes.length });
    }
    if (!files.length) throw new BackupError("nothing", `There is nothing to back up yet: ${this.home} holds no scans, pentests, chats or settings.`);

    const when = this.now();
    if (options.directory === this.directory) await privateDirectory(directory);
    else await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await stat(directory).then(info => info.isDirectory(), () => false))) throw new BackupError("invalid", `${directory} is not a folder.`);
    await this.removeStalePartials(directory);
    let name = backupFileName(kind, when), sequence = 1;
    while (await present(join(directory, name)) || await present(join(directory, `${name}.partial`))) {
      if (++sequence > 999) throw new BackupError("failed", "There are too many backups with the same time in that folder.");
      name = backupFileName(kind, when, sequence);
    }
    const contents = count(measured);
    const info: BackupInfo = { name, createdAt: when.toISOString(), program: programVersion, dataVersion: DATA_VERSION, contents, testAccountsLeftOut: leftOut, keepsTestAccounts: keepAccounts, skipped: skipped.slice(0, 500) };
    const final = join(directory, name), partial = `${final}.partial`;
    try {
      const { name: _name, ...description } = info;
      await writeArchive(partial, description, files, when);
      // The archive is read back, whole, before it gets its name: what was just written is the proof that it can be restored.
      const back = await readArchive(partial);
      if (back.files.length !== contents.files || back.bytes !== contents.bytes) throw new BackupError("failed", "The archive that was written does not hold what was planned. Nothing was kept.");
      const handle = await open(partial, "r+");
      try { await handle.sync(); } catch { /* a file system that cannot sync still holds the file */ } finally { await handle.close(); }
      // Named without ever replacing a backup that is there: a second name for the file first, and the partial name removed after. A file system with no second names just renames.
      let linked = false;
      try { await link(partial, final); linked = true; }
      catch (error) { if (hasCode(error, "EEXIST")) throw error; await move(partial, final); }
      if (linked) await unlink(partial).catch(() => {});
    } catch (error) {
      await unlink(partial).catch(() => {});
      throw this.explain(error, directory);
    }
    const archiveBytes = (await stat(final)).size;
    const pruned = kind === "backup" && options.keep !== undefined ? await this.prune(directory, options.keep, name) : [];
    return { info, path: final, archiveBytes, pruned };
  }

  /** What went wrong, in words: a full disk or a folder that cannot be written is said so; the rest is left as it is. */
  private explain(error: unknown, directory: string): unknown {
    if (error instanceof BackupError) return error;
    if (error instanceof ArchiveError) return new BackupError("failed", `${error.message.replace(/\.$/, "")}. Nothing was kept.`, { cause: error });
    if (hasCode(error, "ENOSPC")) return new BackupError("space", `There is not enough free disk space in ${directory}. Nothing was kept.`, { cause: error });
    if (hasCode(error, "EACCES") || hasCode(error, "EPERM") || hasCode(error, "EROFS")) return new BackupError("failed", `OmniWarrant cannot write in ${directory}. Choose another folder.`, { cause: error });
    return error;
  }

  /** Removes the oldest backups beyond `keep`, only files with this program's names for backups. The one just made is always among the kept, whatever the clock says. */
  private async prune(directory: string, keep: number, current: string): Promise<string[]> {
    const { backups } = await this.list(directory);
    const old = backups.filter(entry => entry.kind === "backup" && entry.name !== current).slice(keep - 1);
    const removed: string[] = [];
    for (const entry of old) { await unlink(join(directory, entry.name)).then(() => removed.push(entry.name), () => {}); }
    return removed;
  }

  /** An archive that was being written when a program stopped is not a backup, and is in nobody's way after an hour. */
  private async removeStalePartials(directory: string): Promise<void> {
    for (const name of await readdir(directory).catch(() => [] as string[])) {
      if (!name.endsWith(`${ARCHIVE_SUFFIX}.partial`) || !parseBackupName(name.slice(0, -".partial".length))) continue;
      const path = join(directory, name);
      const info = await lstat(path).catch(() => undefined);
      if (info?.isFile() && Date.now() - info.mtimeMs > 60 * 60 * 1000) await unlink(path).catch(() => {});
    }
  }

  /* ── Looking inside ── */

  /** Reads an archive all the way through, checks it, and says what is in it. Nothing is changed. */
  async inspect(archive: string): Promise<BackupInfo> {
    const path = resolve(archive);
    const info = await lstat(path).catch(error => { if (isMissing(error)) return undefined; throw error; });
    if (!info?.isFile()) throw new BackupError("missing", `There is no backup at ${path}.`);
    return this.check(path, undefined, undefined);
  }

  /** The archive, verified; when `staged` is given its files are written there. */
  private async check(path: string, staged: string | undefined, room: string | undefined): Promise<BackupInfo> {
    const allowed = new Set<string>([...FILES, ...FOLDERS]);
    let described = undefined as z.infer<typeof descriptionSchema> | undefined;
    try {
      const read = await readArchive(path, {
        describe: async description => {
          const parsed = descriptionSchema.safeParse(description);
          if (!parsed.success) throw new ArchiveError("This is not an OmniWarrant backup: its description cannot be read.");
          described = parsed.data;
          if (described.formatVersion > FORMAT_VERSION || described.dataVersion > DATA_VERSION) {
            throw new BackupError("too-new", `This backup was made by a newer OmniWarrant${described.program ? ` (${described.program})` : ""}, at data version ${described.dataVersion}; this copy reads up to ${DATA_VERSION}. Nothing was changed. Use the newer OmniWarrant, or a backup made by this one.`);
          }
          const maxBytes = described.contents.bytes + 1024 * 1024;
          if (staged && room) {
            const free = await statfs(room).then(space => Number(space.bavail) * Number(space.bsize), () => undefined);
            if (free !== undefined && free < maxBytes + SLACK_BYTES) throw new BackupError("space", `There is not enough free disk space to restore this backup: it needs about ${formatSize(maxBytes + SLACK_BYTES)} and ${formatSize(free)} is free. Nothing was changed.`);
          }
          return { maxBytes };
        },
        accept: (filePath, _size) => {
          const top = filePath.split("/")[0]!;
          // A backup holds these names and no other: an archive cannot plant a key, a lock or the dashboard's state in the folder.
          if (!allowed.has(top) || ((FILES as readonly string[]).includes(top) && filePath !== top)) throw new ArchiveError("The archive holds a file that is not part of a backup, so it is not restored.");
          // A backup made before launcher leftovers were left out may hold them. They are read and checked with the rest, never written back.
          if (NOT_A_RUN.test(filePath)) return undefined;
          return staged ? stagingSink(staged, filePath) : undefined;
        },
      });
      if (!described) throw new ArchiveError("This is not an OmniWarrant backup.");
      const contents = count(read.files);
      return {
        name: path.split(/[\\/]/).pop() ?? path, createdAt: described.createdAt, program: described.program, dataVersion: described.dataVersion,
        contents, testAccountsLeftOut: described.testAccountsLeftOut, keepsTestAccounts: described.keepsTestAccounts, skipped: described.skipped,
      };
    } catch (error) {
      if (error instanceof ArchiveError) throw new BackupError("invalid", `${error.message.replace(/\.$/, "")}. Nothing was changed.`, { cause: error });
      throw error;
    }
  }

  /* ── Restoring ── */

  /**
   * Puts an archive's data in place of this folder's. Checked and staged first, so a bad archive changes nothing; a copy of
   * what is replaced is kept; saved keys are never touched. Work that began while that took time (a scan, a pentest run, an
   * answer, a dashboard) is looked for again before the copy and right before the swap, and stops the restore with nothing
   * changed. Nothing is started: a pentest's run still waits for its consent.
   */
  async restore(archive: string, options: BackupCall = {}): Promise<RestoreReport> {
    const path = resolve(archive);
    const found = await lstat(path).catch(error => { if (isMissing(error)) return undefined; throw error; });
    if (!found?.isFile()) throw new BackupError("missing", `There is no backup at ${path}.`);
    await privateDirectory(this.home);
    return this.exclusive("restore", async () => {
      await this.refuseWhenBusy("restore", options);
      await this.sweepLeftovers();
      const work = join(this.home, `.restore-${crypto.randomUUID()}`), staged = join(work, "new"), old = join(work, "old");
      let keepWork = false;
      try {
        await mkdir(staged, { recursive: true, mode: 0o700 });
        await mkdir(old, { recursive: true, mode: 0o700 });
        const restored = await this.check(path, staged, this.home);
        // The restored files are brought up to this version's formats where they sit, so that the folder is never left in a state the program refuses.
        let converted = 0;
        try { converted = (await migrateData(staged)).converted; }
        catch (error) {
          if (error instanceof DataTooNewError) throw new BackupError("too-new", `This backup holds data written by a newer OmniWarrant (data version ${error.found}); this copy reads up to ${error.supported}. Nothing was changed.`, { cause: error });
          if (error instanceof DataMigrationError) throw new BackupError("invalid", "The data in this backup could not be brought up to date, so it was not restored. Nothing was changed.", { cause: error });
          throw error;
        }
        // Reading the archive took a while: what began meanwhile is found out before a copy of what is here is made.
        await this.refuseWhenBusy("restore", options);
        let safety: RestoreReport["safetyCopy"];
        try {
          const copy = await this.write({ kind: "before-restore", directory: this.directory });
          safety = { name: copy.info.name, path: copy.path };
        } catch (error) {
          // Nothing here yet is nothing to keep. Anything else means there would be no way back, so nothing is replaced.
          if (!(error instanceof BackupError && error.problem === "nothing")) throw new BackupError(error instanceof BackupError ? error.problem : "failed", `A copy of what is here could not be kept first (${error instanceof Error ? error.message : "an error"}), so nothing was restored.`, { cause: error });
        }
        // Keeping that copy took longer still: the swap takes the last look, right before its first move.
        try { await this.swap(staged, old, () => this.refuseWhenBusy("restore", options)); }
        catch (error) {
          // Refused by that look: nothing has moved, so nothing was replaced, and the copy made for this restore is no way back to anything. It does not stay behind as if one had happened.
          if (error instanceof BackupError) { if (safety) await unlink(safety.path).catch(() => {}); throw error; }
          if (error instanceof SwapStuck) { keepWork = true; throw new BackupError("failed", `The restore stopped half way and could not put everything back. What was here is in ${old}; ${error.detail}`, { cause: error }); }
          throw new BackupError("failed", "The data could not be replaced (a file may be open in another program). Everything was put back as it was.", { cause: error });
        }
        return { restored, ...(safety ? { safetyCopy: safety } : {}), converted };
      } finally { if (!keepWork) await rm(work, { recursive: true, force: true }).catch(() => {}); }
    });
  }

  /** A restore that was cut short may have left its hidden folder. One that holds none of the data it set aside is only a copy of the archive, and goes; one that does hold some stays, for the person to look at. */
  private async sweepLeftovers(): Promise<void> {
    for (const name of await readdir(this.home).catch(() => [] as string[])) {
      if (!/^\.restore-[a-f0-9-]{36}$/.test(name)) continue;
      const aside = await readdir(join(this.home, name, "old")).catch(() => [] as string[]);
      if (!aside.length) await rm(join(this.home, name), { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Moves what is here aside and the staged data in, a name at a time; if one move fails, the ones before it are undone.
   * `lastLook` is asked once, right before the first move, when nothing has changed yet: it throws to stop the swap there.
   */
  private async swap(staged: string, old: string, lastLook: () => Promise<void>): Promise<void> {
    const done: { from: string; to: string }[] = [];
    let looked = false;
    const step = async (from: string, to: string) => {
      await this.options.beforeSwap?.(from);
      if (!looked) { looked = true; await lastLook(); }
      await move(from, to);
      done.push({ from, to });
    };
    // The copies that converting the staged settings left beside them go with them, and the ones beside the settings being replaced go aside.
    const copies = new Set<string>();
    for (const folder of [this.home, staged]) for (const name of await readdir(folder).catch(() => [] as string[])) if (/^settings\.json\.v\d+\.bak$/.test(name)) copies.add(name);
    try {
      for (const name of [...REPLACED, ...copies]) {
        const current = join(this.home, name);
        if (await present(current)) await step(current, join(old, name));
        if (await present(join(staged, name))) await step(join(staged, name), current);
      }
    } catch (error) {
      for (const undo of done.reverse()) {
        try { await move(undo.to, undo.from); }
        catch (stuck) { throw new SwapStuck(`${undo.to} should be moved back to ${undo.from}.`, { cause: stuck }); }
      }
      throw error;
    }
  }
}

class SwapStuck extends Error {
  constructor(readonly detail: string, options?: { cause?: unknown }) { super(detail, options); }
}
