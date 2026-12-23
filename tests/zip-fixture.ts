import { crc32 as zlibCrc32, deflateRawSync } from "node:zlib";

/**
 * A .zip writer for tests, small enough to read in one go and able to write the odd archives a reader must cope with or refuse:
 * backslash separators, data descriptors, comments, a wrong CRC or size, encryption flags and unknown methods. The release
 * archives themselves come from PowerShell's Compress-Archive or Info-ZIP's zip; this only has to be a faithful stand-in.
 */
export interface FixtureEntry {
  name: string;
  data: Uint8Array;
  /** How the data is stored. Deflated by default. */
  method?: "store" | "deflate";
  /** Written in the headers instead of what is true. */
  crc?: number;
  size?: number;
  methodCode?: number;
  flags?: number;
  /** Zeroes in the local header and the sizes after the data, as a writer that streams does. */
  descriptor?: boolean;
  /** Bytes of extra field, written in the local header only. */
  localExtra?: number;
}
export interface FixtureOptions { comment?: string; backslash?: boolean; zip64?: boolean }

/** The CRC-32 zip uses. */
export const crc32 = (data: Uint8Array): number => zlibCrc32(data) >>> 0;

export function makeZip(entries: readonly FixtureEntry[], options: FixtureOptions = {}): Buffer<ArrayBuffer> {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(options.backslash ? entry.name.replaceAll("/", "\\") : entry.name);
    const stored = entry.method === "store";
    const packed = stored ? Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength) : deflateRawSync(entry.data, { level: 1 });
    const method = entry.methodCode ?? (stored ? 0 : 8);
    const crc = entry.crc ?? crc32(entry.data);
    const size = entry.size ?? entry.data.length;
    const flags = (entry.flags ?? 0) | (entry.descriptor ? 0x08 : 0);
    const extra = Buffer.alloc(entry.localExtra ?? 0, 0x41);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    if (!entry.descriptor) { local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(size, 22); }
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const trailer = Buffer.alloc(entry.descriptor ? 16 : 0);
    if (entry.descriptor) { trailer.writeUInt32LE(0x08074b50, 0); trailer.writeUInt32LE(crc, 4); trailer.writeUInt32LE(packed.length, 8); trailer.writeUInt32LE(size, 12); }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(options.zip64 ? 0xffffffff : packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    parts.push(local, name, extra, packed, trailer);
    offset += local.length + name.length + extra.length + packed.length + trailer.length;
  }
  const central = Buffer.concat(directory);
  const comment = Buffer.from(options.comment ?? "");
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...parts, central, end, comment]);
}
