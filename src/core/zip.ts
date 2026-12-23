import { createReadStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as zlib from "node:zlib";

/**
 * A small reader for the .zip archives of the Windows releases, so that the updater needs no unzip program. It reads one named
 * member at a time and never extracts anything by the path the archive gives it: the caller names the member and the file it
 * goes to. It supports what PowerShell's Compress-Archive and Info-ZIP's zip write (stored and deflated members, no encryption,
 * no ZIP64) and refuses everything else.
 *
 * The archive has been checked against its published SHA-256 and OmniWarrant's signature before it is opened, so this is not what
 * keeps a forged archive out. It still treats the file as untrusted: a member is never written past the size the archive
 * declares or past a limit, and its checksum must match.
 */

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
/** The end-of-directory record is 22 bytes and may be followed by a comment of up to 65535 bytes. */
const MAX_TAIL = 22 + 0xffff;
/** A directory this large would be an archive with thousands of members, which no release is. */
const MAX_DIRECTORY_BYTES = 4 * 1024 * 1024;
const NOT_READABLE = "The release download is not a readable zip archive.";
const MISSING = "The release download is missing a file.";

export interface ZipMember {
  /** The member's name as the archive stores it, with any backslash written as a slash. */
  name: string;
  /** The size of the member's content once it is unpacked. */
  size: number;
}

interface Entry extends ZipMember {
  method: number;
  crc: number;
  compressed: number;
  offset: number;
}

const crcTable = new Int32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});
/** CRC-32 of a chunk, continuing from the CRC of what came before (0 to begin), worked out one byte at a time. */
export function tableCrc32(chunk: Uint8Array, previous = 0): number {
  let value = ~previous;
  for (let index = 0; index < chunk.length; index++) value = crcTable[(value ^ chunk[index]!) & 0xff]! ^ (value >>> 8);
  return ~value >>> 0;
}
const native = (zlib as { crc32?: (data: Uint8Array, value?: number) => number }).crc32;
/**
 * CRC-32 of a chunk, continuing from the CRC of what came before (0 to begin). The runtime's own is used when it has one, because
 * the program of a release is about 100 MB; the table above is the same function, for a runtime that does not.
 */
export const crc32 = (chunk: Uint8Array, previous = 0): number => native ? native(chunk, previous) >>> 0 : tableCrc32(chunk, previous);

/** The members of an archive, in the order it lists them. */
export async function zipMembers(archive: string): Promise<ZipMember[]> {
  const handle = await open(archive, "r");
  try { return (await readDirectory(handle)).map(({ name, size }) => ({ name, size })); }
  finally { await handle.close(); }
}

/**
 * Writes the member called `member` to `destination`, a file that must not exist yet. The member must be in the archive once, and
 * what is written is checked against the size and CRC-32 the archive declares. At most `maxBytes` are ever written. On any failure
 * the partly written file is removed.
 */
export async function extractZipMember(archive: string, member: string, destination: string, options: { maxBytes: number; mode?: number }): Promise<void> {
  const source = await open(archive, "r");
  try {
    const entries = (await readDirectory(source)).filter(entry => entry.name === member);
    if (entries.length === 0) throw new Error(MISSING);
    if (entries.length > 1) throw new Error(NOT_READABLE);
    const entry = entries[0]!;
    if (entry.size > options.maxBytes) throw new Error("The release download is larger than expected.");
    const start = await dataStart(source, entry);
    const output = await open(destination, "wx", options.mode ?? 0o600);
    let finished = false;
    try {
      let crc = 0, written = 0;
      const check = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          written += chunk.length;
          if (written > entry.size) return done(new Error(NOT_READABLE));
          crc = crc32(chunk, crc);
          done(null, chunk);
        },
        flush(done) { done(written === entry.size && crc === entry.crc ? null : new Error(NOT_READABLE)); },
      });
      if (entry.compressed > 0) {
        const packed = createReadStream(archive, { start, end: start + entry.compressed - 1, highWaterMark: 1024 * 1024 });
        const target = output.createWriteStream();
        // Inflating in pieces of 4 MiB instead of the default 16 KiB is several times faster for a program of 100 MB.
        if (entry.method === 8) await pipeline(packed, zlib.createInflateRaw({ chunkSize: 4 * 1024 * 1024 }), check, target);
        else await pipeline(packed, check, target);
      } else if (entry.size !== 0 || entry.crc !== 0) throw new Error(NOT_READABLE);
      finished = true;
    } finally {
      // The stream closes the file when it ends; closing it twice is harmless.
      await output.close().catch(() => {});
      if (!finished) await rm(destination, { force: true }).catch(() => {});
    }
  } finally { await source.close(); }
}

type Handle = Awaited<ReturnType<typeof open>>;

async function readAt(handle: Handle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (!bytesRead) throw new Error(NOT_READABLE);
    filled += bytesRead;
  }
  return buffer;
}

async function readDirectory(handle: Handle): Promise<Entry[]> {
  const size = (await handle.stat()).size;
  if (size < 22) throw new Error(NOT_READABLE);
  const tail = await readAt(handle, Math.min(size, MAX_TAIL), Math.max(0, size - MAX_TAIL));
  let end = -1;
  for (let at = tail.length - 22; at >= 0; at--) {
    // The record counts its comment's length: it is the one that ends exactly at the end of the file.
    if (tail.readUInt32LE(at) === END_OF_DIRECTORY && at + 22 + tail.readUInt16LE(at + 20) === tail.length) { end = at; break; }
  }
  if (end < 0) throw new Error(NOT_READABLE);
  const disk = tail.readUInt16LE(end + 4), directoryDisk = tail.readUInt16LE(end + 6);
  const onDisk = tail.readUInt16LE(end + 8), total = tail.readUInt16LE(end + 10);
  const length = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
  // One volume, and no ZIP64 (whose values are written as all ones): a release archive is neither.
  if (disk !== 0 || directoryDisk !== 0 || onDisk !== total || total === 0xffff || length === 0xffffffff || offset === 0xffffffff) throw new Error(NOT_READABLE);
  if (length > MAX_DIRECTORY_BYTES || offset + length > size) throw new Error(NOT_READABLE);
  const directory = await readAt(handle, length, offset);
  const entries: Entry[] = [];
  let at = 0;
  for (let index = 0; index < total; index++) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== DIRECTORY_ENTRY) throw new Error(NOT_READABLE);
    const flags = directory.readUInt16LE(at + 8), method = directory.readUInt16LE(at + 10);
    const nameLength = directory.readUInt16LE(at + 28), extraLength = directory.readUInt16LE(at + 30), commentLength = directory.readUInt16LE(at + 32);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > directory.length) throw new Error(NOT_READABLE);
    // Bit 0 is encryption and bit 6 strong encryption; neither is ever used for a release.
    if (flags & 0x41) throw new Error(NOT_READABLE);
    const compressed = directory.readUInt32LE(at + 20), uncompressed = directory.readUInt32LE(at + 24), localOffset = directory.readUInt32LE(at + 42);
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) throw new Error(NOT_READABLE);
    // Some writers (older PowerShell) use a backslash as the separator; both mean the same here.
    const name = directory.subarray(at + 46, at + 46 + nameLength).toString("utf8").replaceAll("\\", "/");
    entries.push({ name, size: uncompressed, method, crc: directory.readUInt32LE(at + 16), compressed, offset: localOffset });
    at = next;
  }
  return entries;
}

/** Where a member's data starts: after its local header, whose name and extra field can differ from the directory's. */
async function dataStart(handle: Handle, entry: Entry): Promise<number> {
  if (entry.method !== 0 && entry.method !== 8) throw new Error(NOT_READABLE);
  if (entry.method === 0 && entry.compressed !== entry.size) throw new Error(NOT_READABLE);
  const header = await readAt(handle, 30, entry.offset);
  if (header.readUInt32LE(0) !== LOCAL_HEADER) throw new Error(NOT_READABLE);
  const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (start + entry.compressed > (await handle.stat()).size) throw new Error(NOT_READABLE);
  return start;
}
