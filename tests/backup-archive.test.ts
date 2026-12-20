import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { ArchiveError, FORMAT, pathProblem, readArchive, writeArchive, type ArchiveFile, type ArchiveSink } from "../src/core/backup-archive";

/**
 * The archive a backup is written to. These tests write real archives to a temporary folder and read them back, and for
 * what a program of this kind must refuse, they forge archives byte by byte, with correct checksums, so that the only
 * thing wrong with each one is the thing under test.
 */

// Writing, reading back and swapping real folders takes a while on a busy machine or a slow disk.
setDefaultTimeout(120_000);

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-archive-"));
  roots.push(root);
  return root;
}
const bytes = (text: string) => ({ bytes: Buffer.from(text) });

/** Reads an archive and keeps what each file held. */
async function readAll(path: string, options: Parameters<typeof readArchive>[1] = {}) {
  const kept = new Map<string, Buffer>();
  const aborted: string[] = [];
  const result = await readArchive(path, {
    ...options,
    accept: async (name, size) => {
      await options.accept?.(name, size);
      const chunks: Buffer[] = [];
      const sink: ArchiveSink = {
        write: async chunk => { chunks.push(Buffer.from(chunk)); },
        finish: async () => { kept.set(name, Buffer.concat(chunks)); },
        abort: async () => { aborted.push(name); },
      };
      return sink;
    },
  });
  return { ...result, kept, aborted };
}

/* ── Forging archives ── */

function tarHeader(name: string, size: number, type = "0", magic = "ustar\0"): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, "utf8");
  block.write("0000600\0", 100, "latin1");
  block.write("0000000\0", 108, "latin1");
  block.write("0000000\0", 116, "latin1");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "latin1");
  block.write("00000000000\0", 136, "latin1");
  block.write("        ", 148, "latin1");
  block.write(type, 156, "latin1");
  block.write(magic, 257, "latin1");
  block.write("00", 263, "latin1");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}
const padded = (data: Buffer) => (data.length % 512 ? Buffer.concat([data, Buffer.alloc(512 - (data.length % 512))]) : data);
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

interface Forged { name: string; data?: string; type?: string; declared?: number }
interface Forge {
  /** What the checksum list says about each file, when it should say something other than the truth. */
  listed?: { path: string; size: number; sha256: string }[];
  description?: object;
  skipChecksums?: boolean;
  checksumsTwice?: boolean;
  after?: Forged[];
}
/** An archive in this program's layout, with the members it is given under `data/`, exactly as named. */
function forge(members: Forged[], options: Forge = {}): Buffer {
  const description = Buffer.from(JSON.stringify(options.description ?? { format: FORMAT, formatVersion: 1, createdAt: "2026-12-20T10:00:00.000Z" }));
  const parts: Buffer[] = [tarHeader("omniwarrant-backup.json", description.length), padded(description)];
  const truth: { path: string; size: number; sha256: string }[] = [];
  const add = (member: Forged) => {
    const data = Buffer.from(member.data ?? "");
    parts.push(tarHeader(`data/${member.name}`, member.declared ?? data.length, member.type ?? "0"), padded(data));
  };
  for (const member of members) {
    add(member);
    truth.push({ path: member.name, size: Buffer.byteLength(member.data ?? ""), sha256: sha(Buffer.from(member.data ?? "")) });
  }
  if (!options.skipChecksums) {
    const checksums = Buffer.from(JSON.stringify({ format: FORMAT, description: sha(description), files: options.listed ?? truth }));
    for (let again = 0; again < (options.checksumsTwice ? 2 : 1); again++) parts.push(tarHeader("omniwarrant-checksums.json", checksums.length), padded(checksums));
  }
  for (const member of options.after ?? []) add(member);
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}
async function forged(root: string, archive: Buffer, name = "forged.tar.gz"): Promise<string> {
  const path = join(root, name);
  await writeFile(path, archive);
  return path;
}

/* ── Writing and reading ── */

describe("an archive written and read back", () => {
  test("holds every file byte for byte: empty ones, long and non-ASCII names, and one larger than a single read", async () => {
    const root = await folder();
    const big = Buffer.alloc(3 * 1024 * 1024 + 17);
    for (let at = 0; at < big.length; at++) big[at] = (at * 31 + (at >> 9)) & 0xff;
    await writeFile(join(root, "big.bin"), big);
    const info = await stat(join(root, "big.bin"));
    const long = `pentests/${"a".repeat(36)}/runs/${"b".repeat(36)}/part-1/${"c".repeat(60)}.jsonl`;
    const files: ArchiveFile[] = [
      { path: "settings.json", source: bytes('{"a":1}\n') },
      { path: "empty.txt", source: bytes("") },
      { path: "big.bin", source: { file: join(root, "big.bin"), size: info.size, mtimeMs: info.mtimeMs, } },
      { path: long, source: bytes("long name") },
      { path: "chats/ünïcode-файл.json", source: bytes("unicode") },
      { path: "exact-block.bin", source: { bytes: Buffer.alloc(1024, 7) } },
    ];
    const destination = join(root, "a.tar.gz");
    const written = await writeArchive(destination, { note: "x" }, files, new Date("2026-12-20T10:00:00Z"));
    expect(written.files.map(file => file.path)).toEqual(files.map(file => file.path));
    expect(written.bytes).toBe(8 + 0 + info.size + 9 + 7 + 1024);
    const read = await readAll(destination);
    expect(read.files).toEqual(written.files);
    expect(read.bytes).toBe(written.bytes);
    expect(read.description).toMatchObject({ format: FORMAT, formatVersion: 1, note: "x" });
    expect(read.kept.get("big.bin")!.equals(big)).toBe(true);
    expect(read.kept.get(long)!.toString()).toBe("long name");
    expect(read.kept.get("chats/ünïcode-файл.json")!.toString()).toBe("unicode");
    expect(read.kept.get("empty.txt")!.length).toBe(0);
    expect(read.aborted).toEqual([]);
    // Nothing but the name of the file says where it was; a checksum of each file is the archive's own record.
    expect(read.files.find(file => file.path === "settings.json")!.sha256).toBe(sha(Buffer.from('{"a":1}\n')));
  });

  test("checks without keeping anything when no sink is asked for, and the file can be read by an ordinary tar tool's rules", async () => {
    const root = await folder();
    const destination = join(root, "a.tar.gz");
    await writeArchive(destination, {}, [{ path: "a.txt", source: bytes("one") }], new Date());
    const read = await readArchive(destination);
    expect(read.files).toEqual([{ path: "a.txt", size: 3, sha256: sha(Buffer.from("one")) }]);
    // A tar is blocks of 512 bytes: a header, the data padded to a block, and two empty blocks at the end.
    const tar = gunzipSync(await readFile(destination));
    expect(tar.length % 512).toBe(0);
    expect(tar.subarray(257, 263).toString("latin1")).toBe("ustar\0");
    expect(tar.subarray(tar.length - 1024).every(byte => byte === 0)).toBe(true);
  });

  test("writing refuses to replace a file that is there and a path that cannot be restored", async () => {
    const root = await folder();
    const destination = join(root, "a.tar.gz");
    await writeFile(destination, "already here");
    await expect(writeArchive(destination, {}, [{ path: "a.txt", source: bytes("x") }], new Date())).rejects.toThrow();
    expect(await readFile(destination, "utf8")).toBe("already here");
    await expect(writeArchive(join(root, "b.tar.gz"), {}, [{ path: "../escape.txt", source: bytes("x") }], new Date())).rejects.toThrow("cannot be archived");
  });

  test("a file that changed after it was planned is refused", async () => {
    const root = await folder();
    const file = join(root, "doc.json");
    const then = new Date("2026-12-01T00:00:00Z");
    await writeFile(file, "12345");
    await utimes(file, then, then);
    const planned = await stat(file);
    const source = { file, size: planned.size, mtimeMs: planned.mtimeMs };
    const archive = (name: string) => writeArchive(join(root, name), {}, [{ path: "doc.json", source }], new Date());
    // Same size, written again later: it is not the file that was planned.
    await writeFile(file, "abcde");
    await utimes(file, new Date(then.getTime() + 5000), new Date(then.getTime() + 5000));
    await expect(archive("a.tar.gz")).rejects.toThrow("changed while it was being backed up");
    // A different size, too.
    await writeFile(file, "abcdefgh");
    await expect(archive("b.tar.gz")).rejects.toThrow("changed while it was being backed up");
    await writeFile(file, "abc");
    await expect(archive("c.tar.gz")).rejects.toThrow("changed while it was being backed up");
    // A file that is gone is the same kind of change.
    await rm(file);
    await expect(archive("d.tar.gz")).rejects.toThrow("changed while it was being backed up");
    // And the file as it was planned is archived.
    await writeFile(file, "12345");
    await utimes(file, then, then);
    expect((await archive("e.tar.gz")).files[0]!.size).toBe(5);
  });
});

/* ── Damage ── */

describe("an archive that is damaged or incomplete is refused", () => {
  async function sample() {
    const root = await folder();
    const body = Buffer.alloc(200_000);
    for (let at = 0; at < body.length; at++) body[at] = (at * 7 + (at >> 6)) & 0xff;
    const destination = join(root, "a.tar.gz");
    await writeArchive(destination, {}, [{ path: "a.bin", source: { bytes: body } }, { path: "b.txt", source: bytes("second") }], new Date());
    return { root, destination, original: await readFile(destination) };
  }

  test("a flipped byte anywhere in the compressed data", async () => {
    const { root, original } = await sample();
    for (const at of [12, Math.floor(original.length / 2), original.length - 12]) {
      const damaged = Buffer.from(original);
      damaged[at] = damaged[at]! ^ 0x55;
      const path = await forged(root, damaged, `flipped-${at}.tar.gz`);
      const failure = await readAll(path).then(() => undefined, error => error);
      expect(failure, `byte ${at}`).toBeInstanceOf(ArchiveError);
    }
  });

  test("a truncated archive, at any length", async () => {
    const { root, original } = await sample();
    for (const length of [0, 10, 100, Math.floor(original.length / 2), original.length - 30, original.length - 1]) {
      const path = await forged(root, original.subarray(0, length), `cut-${length}.tar.gz`);
      await expect(readAll(path), `length ${length}`).rejects.toBeInstanceOf(ArchiveError);
    }
  });

  test("a file changed inside the archive, even if the archive is compressed again and so is sound", async () => {
    const { root, destination } = await sample();
    const tar = Buffer.from(gunzipSync(await readFile(destination)));
    const at = tar.indexOf(Buffer.from("second"));
    expect(at).toBeGreaterThan(0);
    tar[at] = "S".charCodeAt(0);
    const path = await forged(root, gzipSync(tar), "edited.tar.gz");
    await expect(readAll(path)).rejects.toThrow("does not match its checksum");
  });

  test("a long tail after the end of the archive, which would only make the reader work", async () => {
    const root = await folder();
    const archive = Buffer.from(gunzipSync(forge([{ name: "a.txt", data: "one" }])));
    const sound = await forged(root, gzipSync(Buffer.concat([archive, Buffer.alloc(32 * 1024)])), "short-tail.tar.gz");
    expect((await readAll(sound)).files).toHaveLength(1);
    const tail = await forged(root, gzipSync(Buffer.concat([archive, Buffer.alloc(8 * 1024 * 1024)])), "long-tail.tar.gz");
    await expect(readAll(tail)).rejects.toThrow("more data after its end");
  });

  test("something that is not an archive at all", async () => {
    const root = await folder();
    for (const [name, content] of [["text.tar.gz", Buffer.from("just some text, not compressed")], ["empty.tar.gz", Buffer.alloc(0)], ["gz-text.tar.gz", gzipSync(Buffer.from("compressed text that is not a tar".repeat(40)))], ["zeros.tar.gz", gzipSync(Buffer.alloc(2048))]] as const) {
      const failure = await readAll(await forged(root, content, name)).then(() => undefined, error => error);
      expect(failure, name).toBeInstanceOf(ArchiveError);
      expect((failure as Error).message, name).not.toContain("just some text");
    }
    await expect(readAll(join(root, "missing.tar.gz"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("a file the archive does not list, a file it lists and does not hold, and a size or hash that is wrong", async () => {
    const root = await folder();
    const one = { name: "a.txt", data: "one" }, two = { name: "b.txt", data: "two" };
    await expect(readAll(await forged(root, forge([one, two], { listed: [{ path: "a.txt", size: 3, sha256: sha(Buffer.from("one")) }] })))).rejects.toThrow("not the ones its checksums list");
    await expect(readAll(await forged(root, forge([one], { listed: [{ path: "a.txt", size: 3, sha256: sha(Buffer.from("one")) }, { path: "b.txt", size: 3, sha256: sha(Buffer.from("two")) }] })))).rejects.toThrow("not the ones its checksums list");
    await expect(readAll(await forged(root, forge([one], { listed: [{ path: "a.txt", size: 4, sha256: sha(Buffer.from("one")) }] })))).rejects.toThrow("does not match its checksum");
    await expect(readAll(await forged(root, forge([one], { listed: [{ path: "a.txt", size: 3, sha256: sha(Buffer.from("uno")) }] })))).rejects.toThrow("does not match its checksum");
    await expect(readAll(await forged(root, forge([one], { listed: [{ path: "c.txt", size: 3, sha256: sha(Buffer.from("one")) }] })))).rejects.toThrow("not the ones its checksums list");
    await expect(readAll(await forged(root, forge([one], { skipChecksums: true })))).rejects.toThrow("no checksums");
    await expect(readAll(await forged(root, forge([one], { checksumsTwice: true })))).rejects.toThrow("checksums twice");
    await expect(readAll(await forged(root, forge([one], { after: [two] })))).rejects.toThrow("after its checksums");
    await expect(readAll(await forged(root, forge([one, one])))).rejects.toThrow("same file twice");
    // And the archive that is exactly right is accepted, which is what makes the refusals above mean something.
    expect((await readAll(await forged(root, forge([one, two])))).files.map(file => file.path)).toEqual(["a.txt", "b.txt"]);
  });

  test("a description that does not match the checksums", async () => {
    const root = await folder();
    const archive = Buffer.from(gunzipSync(forge([{ name: "a.txt", data: "one" }])));
    const at = archive.indexOf(Buffer.from("2026-12-20"));
    archive[at + 3] = "7".charCodeAt(0);
    await expect(readAll(await forged(root, gzipSync(archive)))).rejects.toThrow("description does not match");
  });

  test("a failure while a file is being read lets go of what was started", async () => {
    const root = await folder();
    const aborted: string[] = [];
    const path = await forged(root, forge([{ name: "a.txt", data: "one" }], { listed: [{ path: "a.txt", size: 3, sha256: sha(Buffer.from("uno")) }] }));
    await expect(readArchive(path, { accept: () => ({ write: async () => {}, finish: async () => {}, abort: async () => { aborted.push("a.txt"); } }) })).rejects.toBeInstanceOf(ArchiveError);
    // The sink had been finished when the checksums were compared; the abort is for a failure inside the file.
    const early = await forged(root, forge([{ name: "a.txt", data: "one", declared: 5000 }]), "early.tar.gz");
    await expect(readArchive(early, { accept: () => ({ write: async () => {}, finish: async () => {}, abort: async () => { aborted.push("early"); } }) })).rejects.toThrow("ends too early");
    expect(aborted).toContain("early");
  });
});

/* ── What an archive may not hold ── */

describe("a file in an archive that could do harm is refused before anything is created", () => {
  const harmful = [
    "../evil.txt", "a/../../evil.txt", "..", "/absolute.txt", "C:/Windows/evil.txt", "C:evil.txt", "a\\b.txt", "a//b.txt", "a/./b.txt", "trailing-dot.", "trailing-space ",
    "stream:name", "con", "aux.txt", "dir/NUL", "com1.log", "lpt9", "pipe|name", "question?.txt", "star*.txt", 'quote".txt', "less<than.txt", "bell\u0007.txt", "new\nline.txt", "tab\t.txt", "delete\u007f.txt",
  ];
  for (const name of harmful) {
    test(`${JSON.stringify(name)}`, async () => {
      const root = await folder();
      const seen: string[] = [];
      const path = await forged(root, forge([{ name, data: "x" }]));
      await expect(readArchive(path, { accept: file => { seen.push(file); return undefined; } })).rejects.toThrow("cannot be restored safely");
      expect(seen).toEqual([]);
    });
  }

  test("a link, a folder and any other kind of entry", async () => {
    const root = await folder();
    for (const [label, type] of [["symbolic link", "2"], ["hard link", "1"], ["folder", "5"], ["device", "3"], ["pipe", "6"], ["extended header", "x"], ["GNU long name", "L"]] as const) {
      const path = await forged(root, forge([{ name: "a.txt", data: "x", type }]), `${label}.tar.gz`);
      await expect(readAll(path), label).rejects.toThrow("something other than plain files");
    }
  });

  test("a tar from another tool, and a file outside the data folder's layout", async () => {
    const root = await folder();
    const gnu = Buffer.from(gunzipSync(forge([{ name: "a.txt", data: "x" }])));
    gnu.write("ustar  \0", 257, "latin1");
    await expect(readAll(await forged(root, gzipSync(gnu), "gnu.tar.gz"))).rejects.toBeInstanceOf(ArchiveError);
    const outside = Buffer.from(gunzipSync(forge([{ name: "a.txt", data: "x" }])));
    // The first block is the description; rename the second member's `data/` to something else.
    const at = outside.indexOf(Buffer.from("data/a.txt"));
    outside.write("evil/a.txt", at, "utf8");
    // The header checksum is no longer right, which is also a refusal.
    await expect(readAll(await forged(root, gzipSync(outside), "outside.tar.gz"))).rejects.toBeInstanceOf(ArchiveError);
  });

  test("more than the description says, and more than the format can name", async () => {
    const root = await folder();
    const path = await forged(root, forge([{ name: "a.txt", data: "0123456789" }]));
    await expect(readArchive(path, { describe: () => ({ maxBytes: 5 }) })).rejects.toThrow("more than it says");
    expect((await readArchive(path, { describe: () => ({ maxBytes: 10 }) })).bytes).toBe(10);
    // A header that claims a file far larger than the archive is a truncated archive, not an allocation.
    await expect(readArchive(await forged(root, forge([{ name: "a.txt", data: "x", declared: 8 * 1024 ** 3 - 1 }]), "huge.tar.gz"))).rejects.toThrow("ends too early");
  });

  test("describe can refuse the archive before a file is read", async () => {
    const root = await folder();
    const path = await forged(root, forge([{ name: "a.txt", data: "x" }], { description: { format: FORMAT, formatVersion: 99 } }));
    const asked: string[] = [];
    await expect(readArchive(path, { describe: description => { if ((description.formatVersion as number) > 1) throw new Error("newer"); }, accept: file => { asked.push(file); return undefined; } })).rejects.toThrow("newer");
    expect(asked).toEqual([]);
  });
});

describe("pathProblem", () => {
  test("accepts the names of the data folder", () => {
    for (const name of [
      "settings.json", "chats/1700000000000-ab12.json", `projects/${"a".repeat(32)}/scans/abc-123.json`,
      `pentests/${"a".repeat(36)}/runs/${"b".repeat(36)}/report.json`, "pentests/x/runs/y/part-1/events.jsonl", "evidence/screenshot 1 (final).png", "ünïcode/файл.txt",
    ]) expect(pathProblem(name), name).toBeUndefined();
  });
  test("says why a name is refused", () => {
    expect(pathProblem("")).toContain("empty");
    expect(pathProblem("../x")).toContain("climbs out");
    expect(pathProblem("a/b/")).toContain("empty part");
    expect(pathProblem("a/con.txt")).toContain("reserved");
    expect(pathProblem("a/b.")).toContain("space or a dot");
    expect(pathProblem("a:b")).toContain("not allowed on every system");
    expect(pathProblem("x".repeat(231))).toContain("too long");
    expect(pathProblem(`${"y".repeat(201)}`)).toContain("too long");
  });
});
