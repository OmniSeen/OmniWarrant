import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { z } from "zod";
import { isMissing } from "./files";

/**
 * The archive a backup is written to: a gzip-compressed tar, written and read by this file alone (no tar program is
 * needed, which matters on Windows), so that any tar tool can still open it by hand.
 *
 * It holds, in this order:
 *   1. `omniwarrant-backup.json`, which says what the archive is (format, version, date, counts);
 *   2. `data/<path>` for each file of the data folder, as a regular file and nothing else (no link, no folder entry);
 *   3. `omniwarrant-checksums.json`, the size and SHA-256 of every file above and of the description.
 *
 * Reading checks all of it before anything is kept: gzip's own check against damage and truncation, each header's
 * checksum, that every file is exactly the size and hash the last member says, that no file is missing or extra, and that
 * every name is a plain relative path that is safe to create on any system. A name like `../x`, `C:\x` or `con` is refused,
 * never created. Nothing about a file's content is ever put in an error.
 */

export const FORMAT = "omniwarrant-backup";
/** The version of this layout. An archive of a higher one was made by a newer OmniWarrant. */
export const FORMAT_VERSION = 1;
const DESCRIPTION = "omniwarrant-backup.json";
const CHECKSUMS = "omniwarrant-checksums.json";
const DATA = "data/";
const BLOCK = 512;
/** A description or checksum list larger than this is not one this program wrote. */
const MAX_DOCUMENT = 64 * 1024 * 1024;
export const MAX_FILES = 500_000;
/** What the tar header can say for one file: 11 octal digits. */
const MAX_FILE_BYTES = 8 * 1024 ** 3 - 1;
/** The longest path inside the data folder; with `data/` it still fits the header's name and prefix fields. */
const MAX_PATH_BYTES = 230;
const MAX_SEGMENT_BYTES = 200;

export class ArchiveError extends Error {
  constructor(message: string, options?: { cause?: unknown }) { super(message, options); this.name = "ArchiveError"; }
}

/* ── Names ── */

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Why a path inside the data folder cannot be put in an archive, or taken out of one, on every system; undefined when it can.
 * It is the one rule both the writer and the reader apply: relative, forward slashes, no `.` or `..`, no character Windows
 * refuses, no control character, no trailing dot or space, no device name.
 */
export function pathProblem(path: string): string | undefined {
  if (!path) return "its name is empty";
  if (Buffer.byteLength(path) > MAX_PATH_BYTES) return "its path is too long";
  for (const segment of path.split("/")) {
    if (!segment) return "its path has an empty part";
    if (segment === "." || segment === "..") return "its path climbs out of the folder";
    if (Buffer.byteLength(segment) > MAX_SEGMENT_BYTES) return "a part of its name is too long";
    if (/[\u0000-\u001f\u007f\\:*?"<>|]/.test(segment)) return "its name has a character that is not allowed on every system";
    if (/[ .]$/.test(segment)) return "its name ends with a space or a dot";
    if (RESERVED.test(segment)) return "its name is reserved on Windows";
  }
  return undefined;
}

/* ── Tar blocks ── */

function octal(value: number, width: number): string {
  const text = value.toString(8);
  if (value < 0 || text.length > width - 1) throw new ArchiveError("A value does not fit in an archive header.");
  return `${text.padStart(width - 1, "0")}\0`;
}

/** The name and prefix fields for a path: the longest split at a "/" that fits both. */
function splitName(name: string): { base: string; prefix: string } {
  if (Buffer.byteLength(name) <= 100) return { base: name, prefix: "" };
  for (let at = name.indexOf("/"); at !== -1; at = name.indexOf("/", at + 1)) {
    const prefix = name.slice(0, at), base = name.slice(at + 1);
    if (base && Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(base) <= 100) return { base, prefix };
  }
  throw new ArchiveError("A path is too long for an archive.");
}

function header(name: string, size: number, mtime: number): Buffer {
  const { base, prefix } = splitName(name);
  const block = Buffer.alloc(BLOCK);
  block.write(base, 0, 100, "utf8");
  block.write("0000600\0", 100, "latin1");
  block.write("0000000\0", 108, "latin1");
  block.write("0000000\0", 116, "latin1");
  block.write(octal(size, 12), 124, "latin1");
  block.write(octal(mtime, 12), 136, "latin1");
  block.write("        ", 148, "latin1");
  block.write("0", 156, "latin1");
  block.write("ustar\0", 257, "latin1");
  block.write("00", 263, "latin1");
  block.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}

const padding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

function field(bytes: Buffer): string {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8");
}
function number(bytes: Buffer): number {
  if ((bytes[0] ?? 0) & 0x80) throw new ArchiveError("The archive uses a header form this program does not write.");
  const text = field(bytes).trim();
  if (!/^[0-7]{1,11}$/.test(text)) throw new ArchiveError("The archive has a damaged header.");
  return Number.parseInt(text, 8);
}

interface Header { name: string; size: number }

function parseHeader(block: Buffer): Header {
  let sum = 0;
  for (let at = 0; at < BLOCK; at++) sum += at >= 148 && at < 156 ? 32 : block[at]!;
  if (number(block.subarray(148, 156)) !== sum) throw new ArchiveError("The archive has a damaged header.");
  if (block.subarray(257, 263).toString("latin1") !== "ustar\0") throw new ArchiveError("This is not an archive OmniWarrant wrote.");
  const type = block[156]!;
  // Only plain files. A link, a device, a folder or an extension record is not something a backup holds.
  if (type !== 0x30 && type !== 0) throw new ArchiveError("The archive holds something other than plain files.");
  const base = field(block.subarray(0, 100)), prefix = field(block.subarray(345, 500));
  return { name: prefix ? `${prefix}/${base}` : base, size: number(block.subarray(124, 136)) };
}

/* ── Writing ── */

/** One file to put in an archive, by its path in the data folder. */
export interface ArchiveFile {
  path: string;
  /** Read from this file: exactly `size` bytes of it, and it must still be the file that was planned (same size, same modification time). Or the bytes themselves. */
  source: { file: string; size: number; mtimeMs: number } | { bytes: Uint8Array };
}
export interface ArchivedFile { path: string; size: number; sha256: string }
export interface ArchiveWritten { files: ArchivedFile[]; bytes: number }

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

async function* streamFile(source: Extract<ArchiveFile["source"], { file: string }>, hash: ReturnType<typeof createHash>, path: string): AsyncGenerator<Buffer> {
  const changed = () => new ArchiveError(`${path} changed while it was being backed up. Nothing was kept. Try again when nothing is working in OmniWarrant.`);
  let handle;
  try { handle = await open(source.file, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) { if (isMissing(error)) throw changed(); throw error; }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== source.size || info.mtimeMs !== source.mtimeMs) throw changed();
    let left = source.size;
    while (left > 0) {
      const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, left));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) throw changed();
      const read = chunk.subarray(0, bytesRead);
      hash.update(read);
      left -= bytesRead;
      yield read;
    }
  } finally { await handle.close(); }
}

/**
 * Writes `files` and a description to a new file (it must not exist, and is made readable by its owner only). The caller
 * puts it in place once it has been read back; an error here leaves a partial file for the caller to remove.
 */
export async function writeArchive(destination: string, description: object, files: Iterable<ArchiveFile>, when: Date): Promise<ArchiveWritten> {
  const written: ArchivedFile[] = [];
  const seconds = Math.floor(when.getTime() / 1000);
  const descriptionBytes = Buffer.from(`${JSON.stringify({ format: FORMAT, formatVersion: FORMAT_VERSION, ...description }, null, 2)}\n`);
  async function* member(name: string, bytes: Uint8Array): AsyncGenerator<Buffer> {
    yield header(name, bytes.length, seconds);
    if (bytes.length) yield Buffer.from(bytes);
    const pad = padding(bytes.length);
    if (pad.length) yield pad;
  }
  async function* blocks(): AsyncGenerator<Buffer> {
    yield* member(DESCRIPTION, descriptionBytes);
    for (const file of files) {
      const problem = pathProblem(file.path);
      if (problem) throw new ArchiveError(`${file.path} cannot be archived: ${problem}.`);
      const hash = createHash("sha256");
      if ("bytes" in file.source) {
        hash.update(file.source.bytes);
        yield* member(DATA + file.path, file.source.bytes);
        written.push({ path: file.path, size: file.source.bytes.length, sha256: hash.digest("hex") });
        continue;
      }
      const size = file.source.size;
      if (size > MAX_FILE_BYTES) throw new ArchiveError(`${file.path} is too large for an archive.`);
      yield header(DATA + file.path, size, seconds);
      yield* streamFile(file.source, hash, file.path);
      const pad = padding(size);
      if (pad.length) yield pad;
      written.push({ path: file.path, size, sha256: hash.digest("hex") });
    }
    if (written.length > MAX_FILES) throw new ArchiveError("There are too many files for one archive.");
    const checksums = Buffer.from(`${JSON.stringify({ format: FORMAT, description: sha256(descriptionBytes), files: written })}\n`);
    yield* member(CHECKSUMS, checksums);
    yield Buffer.alloc(BLOCK * 2);
  }
  await pipeline(blocks(), createGzip({ level: 6 }), createWriteStream(destination, { flags: "wx", mode: 0o600 }));
  return { files: written, bytes: written.reduce((total, file) => total + file.size, 0) };
}

/* ── Reading ── */

/** Takes the bytes of one file as they are read. A sink that keeps them (a restore) writes them out; a check keeps nothing. */
export interface ArchiveSink {
  write(chunk: Buffer): Promise<void>;
  /** The whole file has been read and is what the archive says it is so far (its size). */
  finish(): Promise<void>;
  /** The archive turned out to be bad, or the read stopped: let go of what was started. */
  abort(): Promise<void>;
}
export interface ReadOptions {
  /** Called once with the description, before any file is read. Throw to refuse the archive (a newer format, a size that does not fit). Returns the most bytes of files it may hold. */
  describe?: (description: Record<string, unknown>) => Promise<{ maxBytes: number } | undefined> | { maxBytes: number } | undefined;
  /** Called with each file before its bytes are read. Return a sink to keep them, or nothing to only check them. Throw to refuse. */
  accept?: (path: string, size: number) => Promise<ArchiveSink | undefined> | ArchiveSink | undefined;
}
export interface ArchiveRead { description: Record<string, unknown>; files: ArchivedFile[]; bytes: number }

const checksumsSchema = z.object({
  format: z.literal(FORMAT),
  description: z.string().regex(/^[a-f0-9]{64}$/),
  files: z.array(z.object({ path: z.string(), size: z.number().int().min(0), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(MAX_FILES),
}).strict();

/** The bytes of a stream, taken as asked. */
class Bytes {
  private queue: Buffer[] = [];
  private held = 0;
  private done = false;
  constructor(private readonly source: AsyncIterator<unknown>) {}
  private async more(): Promise<boolean> {
    if (this.done) return false;
    const next = await this.source.next();
    if (next.done) { this.done = true; return false; }
    const chunk = Buffer.from(next.value as Uint8Array);
    if (chunk.length) { this.queue.push(chunk); this.held += chunk.length; }
    return true;
  }
  /** Up to `most` bytes, at least one unless the stream has ended. */
  async some(most: number): Promise<Buffer> {
    while (!this.held && (await this.more())) { /* wait for bytes */ }
    if (!this.held) return Buffer.alloc(0);
    const first = this.queue[0]!;
    const out = first.length <= most ? this.queue.shift()! : first.subarray(0, most);
    if (out !== first) this.queue[0] = first.subarray(most);
    this.held -= out.length;
    return out;
  }
  async exactly(count: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let left = count;
    while (left > 0) {
      const part = await this.some(left);
      if (!part.length) throw new ArchiveError("The archive ends too early: it is incomplete.");
      parts.push(part);
      left -= part.length;
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts, count);
  }
  async skip(count: number): Promise<void> {
    for (let left = count; left > 0;) {
      const part = await this.some(Math.min(left, 1024 * 1024));
      if (!part.length) throw new ArchiveError("The archive ends too early: it is incomplete.");
      left -= part.length;
    }
  }
  /** Reads what is left, so that gzip checks its own end. A backup ends with its end blocks; a long tail is not one. */
  async drain(limit: number): Promise<void> {
    for (let seen = 0;;) {
      const part = await this.some(64 * 1024);
      if (!part.length) return;
      seen += part.length;
      if (seen > limit) throw new ArchiveError("The archive has more data after its end than a backup has.");
    }
  }
}

function json(bytes: Buffer, what: string): unknown {
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { throw new ArchiveError(`The archive's ${what} cannot be read.`); }
}

async function document(bytes: Bytes, header: Header, what: string): Promise<Buffer> {
  if (header.size > MAX_DOCUMENT) throw new ArchiveError(`The archive's ${what} is too large.`);
  const content = await bytes.exactly(header.size);
  await bytes.skip(padding(header.size).length);
  return content;
}

async function parse(source: AsyncIterable<unknown>, options: ReadOptions): Promise<ArchiveRead> {
  const bytes = new Bytes(source[Symbol.asyncIterator]());
  const first = await bytes.exactly(BLOCK);
  let opening: Header | undefined;
  try { opening = parseHeader(first); } catch (error) { if (!(error instanceof ArchiveError)) throw error; }
  if (opening?.name !== DESCRIPTION) throw new ArchiveError("This is not an OmniWarrant backup.");
  const descriptionBytes = await document(bytes, opening, "description");
  const description = json(descriptionBytes, "description");
  if (!description || typeof description !== "object" || Array.isArray(description) || (description as Record<string, unknown>).format !== FORMAT) throw new ArchiveError("This is not an OmniWarrant backup.");
  const described = description as Record<string, unknown>;
  const limit = await options.describe?.(described);
  const maxBytes = limit?.maxBytes ?? Number.POSITIVE_INFINITY;

  const seen = new Map<string, ArchivedFile>();
  let total = 0;
  let trailer: z.infer<typeof checksumsSchema> | undefined;
  for (;;) {
    const block = await bytes.exactly(BLOCK);
    if (block.every(byte => byte === 0)) break;
    const entry = parseHeader(block);
    if (entry.name === CHECKSUMS) {
      if (trailer) throw new ArchiveError("The archive has its checksums twice.");
      const parsed = checksumsSchema.safeParse(json(await document(bytes, entry, "checksums"), "checksums"));
      if (!parsed.success) throw new ArchiveError("The archive's checksums cannot be read.");
      trailer = parsed.data;
      continue;
    }
    if (trailer) throw new ArchiveError("The archive has files after its checksums.");
    if (!entry.name.startsWith(DATA)) throw new ArchiveError("The archive holds a file that is not part of a backup.");
    const path = entry.name.slice(DATA.length);
    const problem = pathProblem(path);
    if (problem) throw new ArchiveError(`The archive holds a file that cannot be restored safely (${problem}).`);
    if (seen.has(path)) throw new ArchiveError("The archive lists the same file twice.");
    if (seen.size >= MAX_FILES) throw new ArchiveError("The archive holds too many files.");
    if (entry.size > MAX_FILE_BYTES || total + entry.size > maxBytes) throw new ArchiveError("The archive holds more than it says it does.");
    total += entry.size;
    const sink = await options.accept?.(path, entry.size);
    const hash = createHash("sha256");
    try {
      for (let left = entry.size; left > 0;) {
        const chunk = await bytes.some(Math.min(left, 1024 * 1024));
        if (!chunk.length) throw new ArchiveError("The archive ends too early: it is incomplete.");
        hash.update(chunk);
        await sink?.write(chunk);
        left -= chunk.length;
      }
      await bytes.skip(padding(entry.size).length);
      await sink?.finish();
    } catch (error) { await sink?.abort().catch(() => {}); throw error; }
    seen.set(path, { path, size: entry.size, sha256: hash.digest("hex") });
  }
  if (!trailer) throw new ArchiveError("The archive has no checksums: it is incomplete.");
  if (trailer.description !== sha256(descriptionBytes)) throw new ArchiveError("The archive's description does not match its checksums.");
  if (trailer.files.length !== seen.size) throw new ArchiveError("The files in the archive are not the ones its checksums list.");
  for (const expected of trailer.files) {
    const actual = seen.get(expected.path);
    if (!actual) throw new ArchiveError("The files in the archive are not the ones its checksums list.");
    if (actual.size !== expected.size || actual.sha256 !== expected.sha256) throw new ArchiveError("A file in the archive does not match its checksum: the archive is damaged.");
  }
  // After the end blocks only padding is left; reading it to the end makes gzip check its own checksum and length.
  await bytes.drain(64 * 1024);
  return { description: described, files: [...seen.values()], bytes: total };
}

/** What a failure of the compressed stream means for the person. Anything else is left as it is. */
function translate(error: unknown): unknown {
  if (error instanceof ArchiveError) return error;
  const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  const message = error instanceof Error ? error.message : "";
  if (/incorrect header check|unknown compression/i.test(message)) return new ArchiveError("This is not an OmniWarrant backup: it is not a compressed archive.", { cause: error });
  if (code.startsWith("Z_") || /unexpected end of file|invalid (stored|distance|code|block|literal)/i.test(message)) {
    return new ArchiveError("The archive is damaged or incomplete (it does not decompress cleanly).", { cause: error });
  }
  return error;
}

/**
 * Reads an archive to its end, verifying all of it, and hands each file to `accept` on the way. It throws an ArchiveError
 * for anything wrong with the archive itself, and the system's own error for a file that cannot be read.
 */
export async function readArchive(path: string, options: ReadOptions = {}): Promise<ArchiveRead> {
  let result: ArchiveRead | undefined;
  try {
    await pipeline(createReadStream(path), createGunzip(), async (source: AsyncIterable<unknown>) => { result = await parse(source, options); });
  } catch (error) { throw translate(error); }
  if (!result) throw new ArchiveError("The archive could not be read.");
  return result;
}
