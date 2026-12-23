import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, extractZipMember, tableCrc32, zipMembers } from "../src/core/zip";
import { makeZip, type FixtureEntry, type FixtureOptions } from "./zip-fixture";
import { needsWindows } from "./windows";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** A folder holding this archive, and the path a member would be written to. */
async function archive(entries: readonly FixtureEntry[], options?: FixtureOptions, bytes?: Buffer) {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-zip-"));
  roots.push(root);
  const path = join(root, "archive.zip");
  await writeFile(path, bytes ?? makeZip(entries, options));
  return { root, path, out: join(root, "out.bin") };
}
const text = (value: string) => Buffer.from(value);
const LIMIT = { maxBytes: 64 * 1024 * 1024 };

test("the CRC-32 worked out by hand is the one the runtime works out, in one piece or in chunks, so a runtime without one can be used", () => {
  const data = randomBytes(100_000);
  expect(tableCrc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  expect(tableCrc32(Buffer.alloc(0))).toBe(0);
  expect(tableCrc32(data)).toBe(crc32(data));
  const chunked = [data.subarray(0, 1), data.subarray(1, 4097), data.subarray(4097)].reduce((crc, chunk) => tableCrc32(chunk, crc), 0);
  expect(chunked).toBe(crc32(data));
});

test("a stored member and a deflated one come out byte for byte", async () => {
  const big = Buffer.concat([randomBytes(300_000), Buffer.alloc(2_000_000, 7), randomBytes(1000)]);
  const a = await archive([
    { name: "release/small.txt", data: text("hello\n"), method: "store" },
    { name: "release/big.bin", data: big },
    { name: "release/empty", data: Buffer.alloc(0) },
  ]);
  await extractZipMember(a.path, "release/small.txt", a.out, LIMIT);
  expect(await readFile(a.out, "utf8")).toBe("hello\n");
  const bigOut = join(a.root, "big.out");
  await extractZipMember(a.path, "release/big.bin", bigOut, LIMIT);
  expect((await readFile(bigOut)).equals(big)).toBe(true);
  const emptyOut = join(a.root, "empty.out");
  await extractZipMember(a.path, "release/empty", emptyOut, LIMIT);
  expect((await readFile(emptyOut)).length).toBe(0);
});

test("the members are listed with their sizes, and a backslash in a name reads as a slash", async () => {
  const a = await archive([{ name: "omniwarrant-1.0.0-windows-x64/omniwarrant.exe", data: text("MZ") }, { name: "omniwarrant-1.0.0-windows-x64/LICENSE", data: text("licence text") }], { backslash: true });
  expect(await zipMembers(a.path)).toEqual([
    { name: "omniwarrant-1.0.0-windows-x64/omniwarrant.exe", size: 2 },
    { name: "omniwarrant-1.0.0-windows-x64/LICENSE", size: 12 },
  ]);
  // Asked for with either separator, it is found: Windows PowerShell once wrote backslashes.
  await extractZipMember(a.path, "omniwarrant-1.0.0-windows-x64/omniwarrant.exe", a.out, LIMIT);
  expect(await readFile(a.out, "utf8")).toBe("MZ");
});

test("a writer that streams (zeroes in the local header, sizes after the data) and an archive comment are read from the directory at the end", async () => {
  const a = await archive([{ name: "x/a.txt", data: text("first member"), descriptor: true, localExtra: 11 }, { name: "x/b.txt", data: text("second member"), descriptor: true }],
    { comment: "PK\x05\x06 a comment that looks like the end of the archive" });
  await extractZipMember(a.path, "x/b.txt", a.out, LIMIT);
  expect(await readFile(a.out, "utf8")).toBe("second member");
  const first = join(a.root, "first");
  await extractZipMember(a.path, "x/a.txt", first, LIMIT);
  expect(await readFile(first, "utf8")).toBe("first member");
});

test("only the member that is named is found, and nothing is written anywhere else", async () => {
  const a = await archive([{ name: "release/omniwarrant.exe", data: text("program") }, { name: "../escape.txt", data: text("outside") }, { name: "release/", data: Buffer.alloc(0) }]);
  for (const wrong of ["omniwarrant.exe", "release/OMNIWARRANT.EXE", "release/omniwarrant.ex", "release", "escape.txt", "", "release/omniwarrant.exe/"]) {
    await expect(extractZipMember(a.path, wrong, a.out, LIMIT), wrong).rejects.toThrow("missing a file");
  }
  expect(await readdir(a.root)).toEqual(["archive.zip"]);
  // A name that climbs out of the folder is just a name: the member goes where the caller says, and only there.
  await extractZipMember(a.path, "../escape.txt", a.out, LIMIT);
  expect(await readFile(a.out, "utf8")).toBe("outside");
  expect((await readdir(a.root)).sort()).toEqual(["archive.zip", "out.bin"]);
});

test("an archive that lists a name twice is refused, so the one that is read cannot be the other one", async () => {
  const a = await archive([{ name: "x/omniwarrant.exe", data: text("one") }, { name: "x/omniwarrant.exe", data: text("two") }]);
  await expect(extractZipMember(a.path, "x/omniwarrant.exe", a.out, LIMIT)).rejects.toThrow("not a readable zip archive");
  expect(await readdir(a.root)).toEqual(["archive.zip"]);
});

test("a member that does not match its CRC or its declared size is refused, and what was written is removed", async () => {
  const data = text("the real contents of the member");
  const refused: [string, FixtureEntry][] = [
    ["a wrong CRC", { name: "m", data, crc: 0x12345678 }],
    ["a size that is too small", { name: "m", data, size: data.length - 1 }],
    ["a size that is too large", { name: "m", data, size: data.length + 1 }],
    ["a wrong CRC in a stored member", { name: "m", data, method: "store", crc: 1 }],
    ["a stored member whose sizes differ", { name: "m", data, method: "store", size: data.length + 5 }],
  ];
  for (const [what, entry] of refused) {
    const a = await archive([entry]);
    await expect(extractZipMember(a.path, "m", a.out, LIMIT), what).rejects.toThrow("not a readable zip archive");
    expect(await readdir(a.root), what).toEqual(["archive.zip"]);
  }
});

test("a member is never written past the limit, whatever the archive says, and a small archive of zeroes cannot fill the disk", async () => {
  const zeroes = Buffer.alloc(40 * 1024 * 1024);
  const honest = await archive([{ name: "m", data: zeroes }]);
  // The 40 MiB inflate from a few kilobytes: refused up front when the limit is lower than what the archive declares.
  await expect(extractZipMember(honest.path, "m", honest.out, { maxBytes: 1024 * 1024 })).rejects.toThrow("larger than expected");
  // An archive that declares a small size but holds more is stopped as soon as it writes past it.
  const lying = await archive([{ name: "m", data: zeroes, size: 1000, crc: 0 }]);
  await expect(extractZipMember(lying.path, "m", lying.out, LIMIT)).rejects.toThrow("not a readable zip archive");
  expect(await readdir(lying.root)).toEqual(["archive.zip"]);
});

test("an archive that is encrypted, uses another method, uses ZIP64 or is not a zip is refused", async () => {
  const data = text("contents");
  const archives: [string, Awaited<ReturnType<typeof archive>>][] = [
    ["encrypted", await archive([{ name: "m", data, flags: 0x01 }])],
    ["strongly encrypted", await archive([{ name: "m", data, flags: 0x40 }])],
    ["zip64", await archive([{ name: "m", data }], { zip64: true })],
    ["not a zip", await archive([], undefined, text("this is not a zip archive, not even close, but long enough to be read"))],
    ["too short", await archive([], undefined, text("PK"))],
    ["empty", await archive([], undefined, Buffer.alloc(0))],
    ["cut short", await archive([], undefined, makeZip([{ name: "m", data }]).subarray(0, 60))],
  ];
  for (const [what, a] of archives) {
    await expect(extractZipMember(a.path, "m", a.out, LIMIT), what).rejects.toThrow("not a readable zip archive");
    await expect(zipMembers(a.path), what).rejects.toThrow("not a readable zip archive");
    expect(await readdir(a.root), what).toEqual(["archive.zip"]);
  }
  // A method other than stored and deflated can be listed but not unpacked.
  const other = await archive([{ name: "m", data, methodCode: 12 }]);
  expect(await zipMembers(other.path)).toEqual([{ name: "m", size: data.length }]);
  await expect(extractZipMember(other.path, "m", other.out, LIMIT)).rejects.toThrow("not a readable zip archive");
  expect(await readdir(other.root)).toEqual(["archive.zip"]);
});

test("an existing file is never overwritten", async () => {
  const a = await archive([{ name: "m", data: text("new") }]);
  await writeFile(a.out, "existing");
  await expect(extractZipMember(a.path, "m", a.out, LIMIT)).rejects.toThrow();
  expect(await readFile(a.out, "utf8")).toBe("existing");
  // And a folder that is missing is not made.
  await expect(extractZipMember(a.path, "m", join(a.root, "no-such-folder", "out"), LIMIT)).rejects.toThrow();
  await mkdir(join(a.root, "made"));
  await extractZipMember(a.path, "m", join(a.root, "made", "out"), LIMIT);
  expect(await readFile(join(a.root, "made", "out"), "utf8")).toBe("new");
});

// What the release workflow does on a Windows machine (scripts/package-standalone.ts): PowerShell's own Compress-Archive packs the
// folder. The updater has to read what it writes, and this is the one test that does not use a stand-in for it.
needsWindows("an archive written by Compress-Archive, which is how the Windows release is packed, is read", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-zip-ps-"));
  roots.push(root);
  const folder = join(root, "omniwarrant-1.0.0-windows-x64");
  await mkdir(folder);
  const program = randomBytes(200_000);
  await writeFile(join(folder, "omniwarrant.exe"), program);
  await writeFile(join(folder, "LICENSE"), "licence text\n");
  const archivePath = join(root, "omniwarrant-1.0.0-windows-x64.zip");
  const packed = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "Compress-Archive -LiteralPath $env:SOURCE -DestinationPath $env:DESTINATION"],
    { env: { ...process.env, SOURCE: folder, DESTINATION: archivePath }, stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  expect(packed.exitCode, new TextDecoder().decode(packed.stderr)).toBe(0);
  expect((await zipMembers(archivePath)).map(member => member.name).sort()).toEqual(["omniwarrant-1.0.0-windows-x64/LICENSE", "omniwarrant-1.0.0-windows-x64/omniwarrant.exe"]);
  const out = join(root, "extracted.exe");
  await extractZipMember(archivePath, "omniwarrant-1.0.0-windows-x64/omniwarrant.exe", out, LIMIT);
  expect((await readFile(out)).equals(program)).toBe(true);
});
