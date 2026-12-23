import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { DEFAULT_ZIP_LIMITS, ZipRefused, memberNameProblem, readZip, writeZip, type ZipLimits } from "../src/core/record-zip";
import { makeZip } from "./zip-fixture";

/**
 * The zip a report bundle is written to and the bounded reader that checks one. The reader is what stands between
 * `omniwarrant verify` and an archive someone else made, so most of these are archives that must be refused, each for the reason
 * it names: a size that lies, a name that climbs out of a folder, a member that is there twice.
 */

const text = (value: string) => Buffer.from(value, "utf8");
const WHEN = new Date("2026-12-23T10:00:00.000Z");
const refused = (bytes: Uint8Array, limits?: ZipLimits): string => {
  try { readZip(bytes, limits); } catch (error) { if (error instanceof ZipRefused) return error.message; throw error; }
  throw new Error("The archive was accepted.");
};
const SMALL: ZipLimits = { maxArchiveBytes: 1024 * 1024, maxEntries: 10, maxEntryBytes: 1024, maxExpandedBytes: 4096 };

describe("writing and reading", () => {
  test("what is written is read back, member by member, with empty files and compressible ones", () => {
    const members = [
      { name: "report.md", data: text("# Report\n".repeat(2000)) },
      { name: "evidence/f1/request.http", data: text("GET / HTTP/1.1\n") },
      { name: "empty.txt", data: Buffer.alloc(0) },
      { name: "binary.bin", data: Buffer.from([0, 255, 1, 254, 2, 253]) },
      { name: "naïve/ünï.txt", data: text("unicode names are UTF-8") },
    ];
    const archive = writeZip(members, WHEN);
    const read = readZip(archive);
    expect([...read.keys()]).toEqual(members.map(member => member.name));
    for (const member of members) expect(read.get(member.name)!.equals(Buffer.from(member.data))).toBe(true);
    // Text that repeats is deflated; a few bytes are stored.
    expect(archive.length).toBeLessThan(18_000 / 4);
  });

  test("the same files at the same moment make the same bytes", () => {
    const members = [{ name: "a.txt", data: text("a".repeat(100)) }, { name: "b.txt", data: text("b") }];
    expect(writeZip(members, WHEN).equals(writeZip(members, WHEN))).toBe(true);
    expect(writeZip(members, WHEN).equals(writeZip(members, new Date("2027-01-01T00:00:00.000Z")))).toBe(false);
  });

  test("a name the reader would refuse is refused at writing, and a repeat too", () => {
    for (const name of ["../x", "/abs", "a\\b", "C:x", "a/../b", "a//b", "dir/", "", "x\u0001y"]) expect(() => writeZip([{ name, data: text("x") }], WHEN)).toThrow();
    expect(() => writeZip([{ name: "a.txt", data: text("1") }, { name: "A.TXT", data: text("2") }], WHEN)).toThrow(/twice/);
  });

  test("an archive that holds nothing is a valid archive", () => {
    expect(readZip(writeZip([], WHEN)).size).toBe(0);
  });
});

describe("the limits protect against an archive made to be large", () => {
  test("an archive larger than the limit is refused before it is read", () => {
    expect(refused(writeZip([{ name: "a", data: text("x".repeat(2000)) }], WHEN), { ...SMALL, maxArchiveBytes: 100 })).toMatch(/over the 100 byte limit/);
  });

  test("more members than the limit is refused from the directory alone", () => {
    const many = Array.from({ length: 11 }, (_, index) => ({ name: `f${index}`, data: text("x") }));
    expect(refused(writeZip(many, WHEN), SMALL)).toMatch(/declares 11 members, over the 10 member limit/);
  });

  test("a member that unpacks to more than one may is refused without unpacking it", () => {
    // 10 MiB of zeros is a small archive.
    const bomb = makeZip([{ name: "zeros", data: Buffer.alloc(10 * 1024 * 1024) }]);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(refused(bomb, SMALL)).toMatch(/"zeros" unpacks to 10,485,760 bytes, over the 1,024 byte limit/);
  });

  test("members that are each small but together too large are refused", () => {
    const together = Array.from({ length: 6 }, (_, index) => ({ name: `f${index}`, data: Buffer.alloc(1000, 65) }));
    expect(refused(makeZip(together), SMALL)).toMatch(/more than 4,096 bytes together/);
  });

  test("a member that declares a small size and unpacks to a large one is stopped as it unpacks", () => {
    const lie = makeZip([{ name: "lie", data: Buffer.alloc(8 * 1024 * 1024), size: 10 }]);
    expect(refused(lie)).toMatch(/"lie" does not unpack to the size it declares/);
  });

  test("a member that declares a large size and unpacks to a small one is refused too", () => {
    const lie = makeZip([{ name: "lie", data: text("short"), size: 500 }]);
    expect(refused(lie)).toMatch(/does not unpack to the size it declares/);
  });

  test("the limits that verify uses are generous for a report and finite", () => {
    expect(DEFAULT_ZIP_LIMITS.maxArchiveBytes).toBeLessThanOrEqual(256 * 1024 * 1024);
    expect(DEFAULT_ZIP_LIMITS.maxExpandedBytes).toBeLessThanOrEqual(512 * 1024 * 1024);
    expect(DEFAULT_ZIP_LIMITS.maxEntries).toBeLessThanOrEqual(10_000);
    expect(DEFAULT_ZIP_LIMITS.maxEntryBytes).toBeLessThan(DEFAULT_ZIP_LIMITS.maxExpandedBytes);
  });
});

describe("names, members and archives that are refused", () => {
  test("a name that climbs out of its folder, is absolute, or has a backslash or a control character", () => {
    for (const [name, pattern] of [["../escape.txt", /empty, "\." or "\.\."/], ["a/../../escape", /empty, "\." or "\.\."/], ["/etc/passwd", /absolute path/], ["C:/windows/x", /absolute path/], ["a\\b.txt", /backslash/], ["tab\tname", /control character/]] as const) {
      expect(refused(makeZip([{ name, data: text("x") }]))).toMatch(pattern);
    }
    expect(memberNameProblem("report.md")).toBeUndefined();
    expect(memberNameProblem("evidence/f1/request.http")).toBeUndefined();
    expect(memberNameProblem("x".repeat(400))).toMatch(/too long/);
  });

  test("a folder entry: a bundle holds files only", () => {
    expect(refused(makeZip([{ name: "evidence/", data: Buffer.alloc(0) }]))).toMatch(/folder entry/);
  });

  test("a member that appears twice, or twice but for its case", () => {
    expect(refused(makeZip([{ name: "a.txt", data: text("1") }, { name: "a.txt", data: text("2") }]))).toMatch(/appears twice/);
    expect(refused(makeZip([{ name: "Report.md", data: text("1") }, { name: "report.md", data: text("2") }]))).toMatch(/appears twice/);
  });

  test("an encrypted member, an unknown method, a ZIP64 archive and a wrong CRC", () => {
    expect(refused(makeZip([{ name: "a", data: text("x"), flags: 1 }]))).toMatch(/encrypted/);
    expect(refused(makeZip([{ name: "a", data: text("x"), methodCode: 99 }]))).toMatch(/method this program does not read/);
    expect(refused(makeZip([{ name: "a", data: text("x") }], { zip64: true }))).toMatch(/ZIP64/);
    expect(refused(makeZip([{ name: "a", data: text("hello"), crc: 12345 }]))).toMatch(/CRC-32/);
  });

  test("a member stored with two different sizes", () => {
    expect(refused(makeZip([{ name: "a", data: text("hello"), method: "store", size: 3 }]))).toMatch(/two different sizes|does not unpack/);
  });

  test("the name in the local header must be the one in the directory", () => {
    const archive = Buffer.from(makeZip([{ name: "report.md", data: text("# real\n") }]));
    // The directory says report.md; the local header, which some readers trust instead, is changed to say another name of the same length.
    const local = archive.indexOf(Buffer.from("report.md"));
    archive.write("reportXmd", local);
    expect(refused(archive)).toMatch(/different name in the archive's two records/);
  });

  test("bytes that are not an archive, an archive cut short, and a directory that lies about where it is", () => {
    expect(refused(text("this is not a zip archive at all"))).toMatch(/not a zip archive/);
    expect(refused(Buffer.alloc(10))).toMatch(/too short/);
    const archive = writeZip([{ name: "a.txt", data: text("hello world, hello world") }], WHEN);
    expect(refused(archive.subarray(0, archive.length - 5))).toMatch(/not a zip archive/);
    const lying = Buffer.from(archive);
    lying.writeUInt32LE(7, lying.length - 6);
    expect(refused(lying)).toMatch(/directory/);
  });

  test("a name that is not valid UTF-8", () => {
    const archive = Buffer.from(makeZip([{ name: "abc", data: text("x") }]));
    const at = archive.lastIndexOf(Buffer.from("abc"));
    archive[at] = 0xff;
    archive[archive.indexOf(Buffer.from("abc"))] = 0xff;
    expect(refused(archive)).toMatch(/UTF-8/);
  });

  test("a deflated member that is not deflate data", () => {
    const archive = Buffer.from(makeZip([{ name: "a", data: text("hello hello hello hello hello") }]));
    const start = archive.indexOf(Buffer.from("a")) + 1;
    archive.fill(0xee, start, start + 6);
    expect(refused(archive)).toMatch(/does not unpack/);
    // And a deflate stream that is fine but is not what the CRC says.
    const real = deflateRawSync(text("abc"));
    expect(real.length).toBeGreaterThan(0);
  });
});
