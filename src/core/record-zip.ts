import { deflateRawSync, inflateRawSync } from "node:zlib";
import { crc32 } from "./zip";

/**
 * The .zip a run's report bundle is written to, and the bounded reader that checks one. Both are written here so that no
 * unzip program is needed on any system, and so that the reader can be as strict as a verifier should be: it reads the whole
 * archive in memory, only after the limits below have been applied to what the archive DECLARES, and it never writes a file
 * by a name the archive gives. It accepts what the writer produces (stored or deflated members, no encryption, no ZIP64, one
 * volume, nothing before or after the archive) and refuses everything else, naming the reason.
 *
 * The limits are the protection against a zip bomb: the archive's size, how many members it has, how large one member and
 * all of them together may be once unpacked. A member that unpacks to more than it declares is stopped as it is inflated
 * (`maxOutputLength`), not after, so a lie about a size costs nothing.
 */

export interface ZipLimits {
  /** The archive file itself. */
  maxArchiveBytes: number;
  /** Members in the archive. */
  maxEntries: number;
  /** One member, once unpacked. */
  maxEntryBytes: number;
  /** All members together, once unpacked. */
  maxExpandedBytes: number;
}

/** What `omniwarrant verify` applies: a report bundle is a few text files, so these are generous for one and hopeless for a bomb. */
export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxArchiveBytes: 128 * 1024 * 1024, maxEntries: 2000, maxEntryBytes: 64 * 1024 * 1024, maxExpandedBytes: 256 * 1024 * 1024 };

/** The archive cannot be read, or is over a limit. The message says why; it never carries a member's content. */
export class ZipRefused extends Error {
  constructor(message: string) { super(message); this.name = "ZipRefused"; }
}

const END_OF_DIRECTORY = 0x06054b50, DIRECTORY_ENTRY = 0x02014b50, LOCAL_HEADER = 0x04034b50, ZIP64_LOCATOR = 0x07064b50;
const MAX_TAIL = 22 + 0xffff;
const MAX_NAME_BYTES = 300;
/** The central directory's budget for one member: 46 fixed bytes, a name, and a little room. */
const DIRECTORY_BYTES_PER_ENTRY = 512;
const refuse = (message: string): never => { throw new ZipRefused(message); };

/** Why a member's name cannot be used, or undefined. Names are relative paths with forward slashes: no `..`, no drive, no control character. */
export function memberNameProblem(name: string): string | undefined {
  if (!name) return "a member has no name";
  if (Buffer.byteLength(name) > MAX_NAME_BYTES) return "a member's name is too long";
  if (name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name)) return `${JSON.stringify(name.slice(0, 80))} is an absolute path or uses a backslash`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "a member's name has a control character";
  if (name.endsWith("/")) return `${JSON.stringify(name.slice(0, 80))} is a folder entry; a bundle holds files only`;
  for (const part of name.split("/")) if (part === "" || part === "." || part === "..") return `${JSON.stringify(name.slice(0, 80))} has an empty, "." or ".." part`;
  return undefined;
}

/**
 * Every member of the archive, by name. Refuses an archive over a limit, one that is not a classic single-volume zip, a name
 * that is unsafe or repeated (a name that differs only in case counts: Windows and macOS would write both to one file), a
 * member that is encrypted, uses another method than stored or deflated, or whose size or CRC-32 differs from what it declares.
 */
export function readZip(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Map<string, Buffer> {
  const archive = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (archive.length > limits.maxArchiveBytes) refuse(`The archive is ${archive.length.toLocaleString("en-US")} bytes, over the ${limits.maxArchiveBytes.toLocaleString("en-US")} byte limit.`);
  if (archive.length < 22) return refuse("It is not a zip archive: it is too short.");
  const tail = archive.subarray(Math.max(0, archive.length - MAX_TAIL));
  let end = -1;
  for (let at = tail.length - 22; at >= 0; at--) {
    if (tail.readUInt32LE(at) === END_OF_DIRECTORY && at + 22 + tail.readUInt16LE(at + 20) === tail.length) { end = at; break; }
  }
  if (end < 0) return refuse("It is not a zip archive: no end-of-directory record.");
  if (end >= 20 && tail.readUInt32LE(end - 20) === ZIP64_LOCATOR) refuse("ZIP64 archives are not supported.");
  const disk = tail.readUInt16LE(end + 4), directoryDisk = tail.readUInt16LE(end + 6);
  const onDisk = tail.readUInt16LE(end + 8), total = tail.readUInt16LE(end + 10);
  const length = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
  if (total === 0xffff || length === 0xffffffff || offset === 0xffffffff) refuse("ZIP64 archives are not supported.");
  if (disk !== 0 || directoryDisk !== 0 || onDisk !== total) refuse("Archives in several parts are not supported.");
  if (total > limits.maxEntries) refuse(`The archive declares ${total.toLocaleString("en-US")} members, over the ${limits.maxEntries.toLocaleString("en-US")} member limit.`);
  const endOffset = archive.length - (tail.length - end);
  if (offset + length !== endOffset) refuse("The archive's directory does not end where the archive does.");
  if (length > total * DIRECTORY_BYTES_PER_ENTRY) refuse("The archive's directory is larger than its members can account for.");

  interface Entry { name: string; method: number; crc: number; compressed: number; size: number; local: number }
  const entries: Entry[] = [];
  const names = new Set<string>();
  let at = offset, declared = 0;
  for (let index = 0; index < total; index++) {
    if (at + 46 > endOffset || archive.readUInt32LE(at) !== DIRECTORY_ENTRY) refuse("The archive's directory is damaged.");
    const flags = archive.readUInt16LE(at + 8), method = archive.readUInt16LE(at + 10);
    const nameLength = archive.readUInt16LE(at + 28), extraLength = archive.readUInt16LE(at + 30), commentLength = archive.readUInt16LE(at + 32);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > endOffset) refuse("The archive's directory is damaged.");
    if (flags & 0x41) refuse("An encrypted member cannot be checked.");
    const compressed = archive.readUInt32LE(at + 20), size = archive.readUInt32LE(at + 24), local = archive.readUInt32LE(at + 42);
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) refuse("ZIP64 archives are not supported.");
    const nameBytes = archive.subarray(at + 46, at + 46 + nameLength);
    let name: string;
    try { name = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes); } catch { return refuse("A member's name is not valid UTF-8."); }
    const problem = memberNameProblem(name);
    if (problem) refuse(`${problem[0]!.toUpperCase()}${problem.slice(1)}.`);
    if (names.has(name.toLowerCase())) refuse(`${JSON.stringify(name.slice(0, 80))} appears twice (or twice but for its case): readers disagree on which copy counts.`);
    names.add(name.toLowerCase());
    if (method !== 0 && method !== 8) refuse(`${JSON.stringify(name.slice(0, 80))} uses a compression method this program does not read.`);
    if (size > limits.maxEntryBytes) refuse(`${JSON.stringify(name.slice(0, 80))} unpacks to ${size.toLocaleString("en-US")} bytes, over the ${limits.maxEntryBytes.toLocaleString("en-US")} byte limit for one member.`);
    declared += size;
    if (declared > limits.maxExpandedBytes) refuse(`The members unpack to more than ${limits.maxExpandedBytes.toLocaleString("en-US")} bytes together.`);
    entries.push({ name, method, crc: archive.readUInt32LE(at + 16), compressed, size, local });
    at = next;
  }
  if (at !== endOffset) refuse("The archive's directory has bytes the members do not account for.");

  const members = new Map<string, Buffer>();
  for (const entry of entries) {
    const shown = JSON.stringify(entry.name.slice(0, 80));
    if (entry.local + 30 > offset || archive.readUInt32LE(entry.local) !== LOCAL_HEADER) refuse(`${shown} cannot be found in the archive.`);
    const nameLength = archive.readUInt16LE(entry.local + 26), extraLength = archive.readUInt16LE(entry.local + 28);
    // The local header's name must be the directory's: a reader that trusts one and a reader that trusts the other must see the same file.
    if (archive.subarray(entry.local + 30, entry.local + 30 + nameLength).toString("utf8") !== entry.name) refuse(`${shown} has a different name in the archive's two records of it.`);
    const start = entry.local + 30 + nameLength + extraLength;
    if (start + entry.compressed > offset) refuse(`${shown} runs past the end of the archive's members.`);
    const packed = archive.subarray(start, start + entry.compressed);
    let data: Buffer;
    if (entry.method === 0) {
      if (entry.compressed !== entry.size) refuse(`${shown} is stored with two different sizes.`);
      data = Buffer.from(packed);
    } else {
      try { data = inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) }); }
      catch { return refuse(`${shown} does not unpack to the size it declares.`); }
    }
    if (data.length !== entry.size) refuse(`${shown} does not unpack to the size it declares.`);
    if (crc32(data) !== entry.crc) refuse(`${shown} does not match its CRC-32.`);
    members.set(entry.name, data);
  }
  return members;
}

/** The DOS date and time a zip member carries, from a moment in UTC (the format cannot hold a year before 1980). */
function dosTime(when: Date): { time: number; date: number } {
  const year = Math.max(1980, when.getUTCFullYear());
  return {
    time: (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate(),
  };
}

export interface ZipMember { name: string; data: Uint8Array }

/**
 * A zip of these files, in this order, each deflated when that makes it smaller. The same files and moment give the same
 * bytes. A name that `readZip` would refuse is refused here, so a bundle this writes is one this reads.
 */
export function writeZip(members: readonly ZipMember[], when: Date): Buffer {
  if (members.length > 0xfffe) throw new Error("Too many files for one archive.");
  const { time, date } = dosTime(when);
  const parts: Buffer[] = [], directory: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (const member of members) {
    const problem = memberNameProblem(member.name);
    if (problem) throw new Error(`Cannot archive ${problem}.`);
    if (seen.has(member.name.toLowerCase())) throw new Error(`Cannot archive ${JSON.stringify(member.name)} twice.`);
    seen.add(member.name.toLowerCase());
    const name = Buffer.from(member.name, "utf8");
    const data = Buffer.from(member.data.buffer, member.data.byteOffset, member.data.byteLength);
    if (data.length > 0xfffffffe) throw new Error("A file is too large for a classic zip archive.");
    const deflated = data.length ? deflateRawSync(data, { level: 9 }) : Buffer.alloc(0);
    const stored = deflated.length >= data.length;
    const packed = stored ? data : deflated;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(DIRECTORY_ENTRY, 0); central.writeUInt16LE((3 << 8) | 20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10); central.writeUInt16LE(time, 12); central.writeUInt16LE(date, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((0o100644 << 16) >>> 0), 38); central.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    directory.push(central, name);
    offset += local.length + name.length + packed.length;
    if (offset > 0xfffffffe) throw new Error("The files are too large for a classic zip archive.");
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_DIRECTORY, 0); end.writeUInt16LE(members.length, 8); end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, central, end]);
}
