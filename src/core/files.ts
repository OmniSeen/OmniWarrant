import { constants } from "node:fs";
import { mkdir, lstat, link, open, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, relative, resolve, sep } from "node:path";

/**
 * The data folder: the one named (--home), else OMNIWARRANT_HOME, else ~/.omniwarrant. An empty or blank choice is no choice: a script
 * that sets OMNIWARRANT_HOME=$UNSET would otherwise put the settings, the keys and every scan in the folder it runs from.
 */
export function dataHome(home?: string): string {
  const named = [home, process.env.OMNIWARRANT_HOME].find(value => value !== undefined && value.trim() !== "");
  return resolve(named ?? `${homedir()}/.omniwarrant`);
}
export async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Storage must be a real directory: ${path}`);
  // Windows uses inherited ACLs, not POSIX directory modes; fchmod fails there.
  if (process.platform === "win32") return;
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.chmod(0o700); } finally { await directory.close(); }
}
export async function regularDirectory(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Storage must be a real directory: ${path}`);
}
const OVER_LIMIT = "Storage file exceeds its supported size limit.";
/** Whether `error` is `readRegular` saying that a file is larger than the caller allows. */
export function isOverLimit(error: unknown): boolean { return error instanceof Error && error.message === OVER_LIMIT; }
export async function readRegular(path: string, maxBytes = 128 * 1024 * 1024): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Storage must contain regular files only.");
    if (info.size > maxBytes) throw new Error(OVER_LIMIT);
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes - size + 1));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > maxBytes) throw new Error(OVER_LIMIT);
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, size).toString("utf8");
  } finally { await handle.close(); }
}
async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return;
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); }
  catch (error) { if (!hasCode(error, "EINVAL") && !hasCode(error, "ENOTSUP")) throw error; }
  finally { await directory.close(); }
}
/**
 * Moves a finished temporary file over the real one. Windows refuses (EPERM, EBUSY or EACCES) while any other handle has the
 * target open, as a dashboard polling the same file does for a few milliseconds, and an answer whose last save was refused stays
 * unfinished on disk. That handle closes almost at once, so retry for about a second before giving up. Elsewhere a rename over an
 * open file just works, and the first error is the answer.
 */
async function replaceFile(temp: string, path: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(temp, path); }
    catch (error) {
      const busy = hasCode(error, "EPERM") || hasCode(error, "EBUSY") || hasCode(error, "EACCES");
      if (process.platform !== "win32" || !busy || attempt >= 20) throw error;
      await new Promise(resolve => setTimeout(resolve, 5 * (attempt + 1)));
    }
  }
}
export async function atomicJson(path: string, value: unknown, options: { durable?: boolean } = {}): Promise<void> {
  return atomicText(path, `${JSON.stringify(value, null, 2)}\n`, options);
}
/** Replaces a file with this text in one step (a temporary file beside it, then a rename); what `atomicJson` does once the JSON is written. */
export async function atomicText(path: string, content: string | Uint8Array, options: { durable?: boolean } = {}): Promise<void> {
  const existing = await lstat(path).catch(error => { if (isMissing(error)) return null; throw error; });
  if (existing && !existing.isFile()) throw new Error("Storage must contain regular files only.");
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  try {
    try { await handle.writeFile(content); if (options.durable) await handle.sync(); }
    finally { await handle.close(); }
    await replaceFile(temp, path);
    if (options.durable) await syncDirectory(dirname(path));
  } finally { await unlink(temp).catch(() => {}); }
}
export function isMissing(error: unknown): boolean {
  return hasCode(error, "ENOENT");
}
const toldUnreadable = new Set<string>();
/**
 * Says, once for each file in this process and on the error stream, that a saved file could not be read and is left out of what is
 * shown, so that one damaged file does not take every list down with it. Only the file's path under the data folder is named: never
 * what it held, and never what a parser said of it (that can quote the content). The file itself is not touched.
 */
export function noteUnreadable(home: string, path: string): void {
  if (toldUnreadable.has(path)) return;
  toldUnreadable.add(path);
  console.error(`OmniWarrant could not read ${relative(home, path).split(sep).join("/")}, so it is left out of what is shown. The file was not changed.`);
}
function hasCode(error: unknown, code: string): boolean { return !!error && typeof error === "object" && "code" in error && error.code === code; }
export function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return !(error && typeof error === "object" && "code" in error && error.code === "ESRCH"); }
}
/** Atomic nonempty publication prevents a crash between creating a lock and writing its owner. */
export async function processLock(path: string): Promise<() => Promise<void>> {
  return acquireLock(path, 0);
}
/**
 * Whether `error` is `processLock` saying that a live process holds the lock (or that the gate that recovers a dead holder's lock is
 * busy for a moment): the one failure that is worth waiting out. An invalid lock, a folder that cannot be written and the rest are not.
 */
export function lockIsBusy(error: unknown): boolean {
  return error instanceof Error && /Another process owns|recovery is busy/.test(error.message);
}
/**
 * Runs `work` while holding the lock file at `path`, and waits for the lock when somebody holds it. `processLock` refuses at once, which
 * is right for a scan that must not run twice but wrong for a save: two saves of the same file that arrive together (two tabs, two
 * quick clicks) are the same process, which holds the lock for a few milliseconds, and the second one was refused with a message
 * about "another process". A lock that stays held past `waitMs` (a live holder that never lets go) fails with `processLock`'s own
 * message, and nothing is taken. The lock is let go when the work ends, however it ends.
 */
export async function whileLocked<T>(path: string, work: () => Promise<T>, options: { waitMs?: number } = {}): Promise<T> {
  const deadline = Date.now() + (options.waitMs ?? 5000);
  for (;;) {
    const release = await processLock(path).catch(error => {
      if (!lockIsBusy(error) || Date.now() >= deadline) throw error;
      return undefined;
    });
    if (release) {
      try { return await work(); } finally { await release(); }
    }
    // A short, uneven pause, so that callers that waited together do not wake together.
    await new Promise(resolve => setTimeout(resolve, 10 + Math.random() * 20));
  }
}
async function acquireLock(path: string, depth: number): Promise<() => Promise<void>> {
  if (depth > 8) throw new Error("Storage recovery is busy. Retry shortly.");
  const token = `${process.pid}:${crypto.randomUUID()}`;
  const claim = async () => {
    const temporary = `${path}.${crypto.randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      try { await handle.writeFile(token); } finally { await handle.close(); }
      await link(temporary, path);
    } finally { await unlink(temporary).catch(() => {}); }
  };
  try { await claim(); }
  catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
    // Recovery gates carry their own owner and can themselves recover after a crash.
    const releaseRecovery = await acquireLock(`${path}.recovery`, depth + 1);
    try {
      const existing = await readRegular(path, 512).catch(e => { if (isMissing(e)) return null; throw e; });
      if (existing !== null && !/^[1-9]\d*(?::[a-f0-9-]+)?$/.test(existing)) throw new Error(`Lock is incomplete or invalid: ${path}. Stop scan processes before removing it.`);
      if (existing && processAlive(Number(existing.split(":")[0]))) throw new Error("Another process owns this operation. Wait for it to finish.");
      if (existing) await unlink(path);
      // Somebody else may have taken the lock in the moment since it was seen free or removed: that is a holder, not a failure.
      try { await claim(); }
      catch (error) { throw hasCode(error, "EEXIST") ? new Error("Another process owns this operation. Wait for it to finish.") : error; }
    } finally { await releaseRecovery(); }
  }
  return async () => {
    const existing = await readRegular(path, 512).catch(e => { if (isMissing(e)) return ""; throw e; });
    if (existing === token) await unlink(path);
  };
}
