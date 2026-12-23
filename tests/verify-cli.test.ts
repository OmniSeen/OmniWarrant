import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { helpFor, parseCli, validateCli } from "../src/cli/args";
import { runCli } from "../src/cli/run";
import { VERIFY_EXIT, VerifyUsageError } from "../src/cli/verify";
import { sha256Hex } from "../src/core/authorization-record";
import { DEFAULT_ZIP_LIMITS, readZip, writeZip } from "../src/core/record-zip";
import { verifyBundleFile } from "../src/core/record-bundle";
import { LocalWorkspace } from "../src/core/workspace";
import { RECORD_PROVES_NOT, TAMPER_EVIDENT } from "../src/shared/authorization-record";
import { expectMode } from "./platform";
import { PASSWORD, START, consent, useWorlds, world } from "./record-fixture";
import { makeZip } from "./zip-fixture";

/**
 * `omniwarrant verify <archive>` and `omniwarrant signing`: what a person sees, and the exit status a script reads. The
 * archives are real report bundles, made by the same code a run uses, and then changed the ways a reader must catch.
 */

useWorlds();

interface Ran { out: string; code?: number; error?: Error }
/** Runs a command in-process, capturing what it prints. A command that throws is the dashboard's `omniwarrant: <message>` and status 1, or 2 for a usage error of `verify`. */
async function cli(...args: string[]): Promise<Ran> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
  try {
    const status = await runCli(args);
    return { out: lines.join("\n"), ...(typeof status === "number" ? { code: status } : {}) };
  } catch (error) { return { out: lines.join("\n"), error: error as Error }; }
  finally { console.log = log; }
}

const unsigned = async () => { const w = await world(); await w.finished(); return w; };
const signed = async () => { const w = await world({ signing: true }); await w.finished(); return w; };

describe("a bundle that checks out", () => {
  test("says who authorized what and when, that it is unsigned, and what a pass does not prove; exit 0", async () => {
    const w = await unsigned();
    const { out, code, error } = await cli("verify", w.paths.bundle);
    expect(error).toBeUndefined();
    expect(code).toBe(VERIFY_EXIT.verified);
    expect(out).toContain("Authorization record: Verified");
    expect(out).toContain("Authorized by: Jordan Lee (SOW-12)");
    expect(out).toContain("Targets: staging.example.com, *.api.example.com");
    expect(out).toContain("Excluded: admin.staging.example.com");
    expect(out).toContain("Consent: start confirmed 2026-12-23T09:59:00.000Z by Jordan Lee (dashboard)");
    expect(out).toContain("Journal: 3 lines");
    expect(out).toContain("Signature: none");
    expect(out).toContain("Independent digest: absent");
    expect(out).toContain("No --sha256 was given, so nothing ties this file to the sender's copy");
    expect(out).toContain("Result: verified");
    expect(out).toContain(TAMPER_EVIDENT);
    expect(out).toContain(RECORD_PROVES_NOT);
    expect(out).toContain("not signed");
    // What was checked, one line each.
    expect(out).toMatch(/pass {2}The journal's lines are chained without a break/);
    expect(out).toMatch(/pass {2}The report bundle holds the files that were recorded/);
    expect(out).not.toContain(PASSWORD);
  });

  test("--json is one document with the exit status, the summary and every check", async () => {
    const w = await unsigned();
    const { out, code } = await cli("verify", w.paths.bundle, "--json");
    expect(code).toBe(0);
    const document = JSON.parse(out) as Record<string, any>;
    expect(document).toMatchObject({ outcome: "verified", exit: 0, status: "verified", pin: "absent", signer: "absent", requireSignature: false });
    expect(document.archive.sha256).toBe(sha256Hex(await readFile(w.paths.bundle)));
    expect(document.summary).toMatchObject({ authorizedBy: "Jordan Lee", reference: "SOW-12", journalLines: 3 });
    expect(document.checks.length).toBeGreaterThan(5);
    expect(document.note).toContain(TAMPER_EVIDENT);
    expect(document.note).toContain(RECORD_PROVES_NOT);
  });

  test("it works from any folder with no data folder: nothing is read from or written to one", async () => {
    const w = await unsigned();
    const stranger = await mkdtemp(join(tmpdir(), "omniwarrant-verify-elsewhere-"));
    const before = process.cwd();
    try {
      process.chdir(stranger);
      const { code } = await cli("verify", resolve(w.paths.bundle), "--home", join(stranger, "no-such-data-folder"));
      expect(code).toBe(0);
      await expect(stat(join(stranger, "no-such-data-folder"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { process.chdir(before); await rm(stranger, { recursive: true, force: true }); }
  });

  test("a name with a terminal escape in the archive is printed without it", async () => {
    const w = await world();
    await w.lay();
    await w.start("start", consent("start", "Jordan\u001b[2J Lee"));
    await w.end();
    await w.bundle();
    const { out } = await cli("verify", w.paths.bundle);
    expect(out).toContain("Jordan [2J Lee");
    expect(out).not.toContain("\u001b");
  });
});

describe("the SHA-256 and the signer the reader was given", () => {
  test("a matching --sha256 is reported matched, with or without the sha256: prefix", async () => {
    const w = await unsigned();
    const digest = sha256Hex(await readFile(w.paths.bundle));
    for (const given of [digest, `sha256:${digest}`, digest.toUpperCase()]) {
      const { out, code } = await cli("verify", w.paths.bundle, "--sha256", given);
      expect(code).toBe(0);
      expect(out).toContain("Independent digest: matched");
    }
  });

  test("a different --sha256 is a failure, whatever the archive's own record says: exit 1", async () => {
    const w = await unsigned();
    const { out, code } = await cli("verify", w.paths.bundle, "--sha256", "0".repeat(64));
    expect(code).toBe(VERIFY_EXIT.failed);
    expect(out).toContain("Independent digest: MISMATCHED");
    expect(out).toMatch(/FAIL {2}The archive is the file whose SHA-256 you were given/);
    expect(out).toContain("Result: ALTERED");
  });

  test("--signer matches the key that signed it, and a different fingerprint fails", async () => {
    const w = await signed();
    const keyId = (await verifyBundleFile(w.paths.bundle)).verification!.signature.keyId!;
    const right = await cli("verify", w.paths.bundle, "--signer", keyId.toUpperCase());
    expect(right.code).toBe(0);
    expect(right.out).toContain("Signer: matched");
    expect(right.out).toContain(`Signature: valid, key ${keyId}`);
    const wrong = await cli("verify", w.paths.bundle, "--signer", "0123456789abcdef");
    expect(wrong.code).toBe(1);
    expect(wrong.out).toContain("Signer: MISMATCHED");
    // An unsigned bundle cannot satisfy a signer.
    const bare = await unsigned();
    expect((await cli("verify", bare.paths.bundle, "--signer", keyId)).code).toBe(1);
  });

  test("--require-signature: exit 3 for a bundle that checks out but is not signed, 0 for one that is", async () => {
    const bare = await unsigned();
    const refused = await cli("verify", bare.paths.bundle, "--require-signature");
    expect(refused.code).toBe(VERIFY_EXIT.notSigned);
    expect(refused.out).toContain("checks out, but it carries no valid signature");
    expect((await cli("verify", (await signed()).paths.bundle, "--require-signature")).code).toBe(0);
  });
});

describe("a bundle that was changed", () => {
  /** Rewrites a member of the bundle, keeping every other byte, the way someone editing the archive would. */
  async function edited(path: string, change: (members: Map<string, Buffer>) => void): Promise<string> {
    const members = readZip(await readFile(path));
    change(members);
    const copy = `${path}.edited.zip`;
    await writeFile(copy, writeZip([...members].map(([name, data]) => ({ name, data })), new Date(START)));
    return copy;
  }

  test("a report edited after the bundle was made: exit 1, naming the file", async () => {
    const w = await unsigned();
    const copy = await edited(w.paths.bundle, members => members.set("report.md", Buffer.from("# Report\n\nNo findings at all.\n")));
    const { out, code } = await cli("verify", copy);
    expect(code).toBe(VERIFY_EXIT.failed);
    expect(out).toContain("Authorization record: Altered");
    expect(out).toMatch(/FAIL {2}The report bundle holds the files that were recorded: report\.md is not what was recorded/);
    expect(out).toContain("Result: ALTERED");
  });

  test("a file added to the archive, and a file removed from it", async () => {
    const w = await unsigned();
    const added = await cli("verify", await edited(w.paths.bundle, members => members.set("extra.txt", Buffer.from("planted"))));
    expect(added.code).toBe(1);
    expect(added.out).toContain("extra.txt is not in the record");
    const removed = await cli("verify", await edited(w.paths.bundle, members => members.delete("report.json")));
    expect(removed.code).toBe(1);
    expect(removed.out).toContain("report.json is missing");
  });

  test("a journal line edited: the chain says which line", async () => {
    const w = await unsigned();
    const copy = await edited(w.paths.bundle, members => members.set("journal.jsonl", Buffer.from(members.get("journal.jsonl")!.toString("utf8").replace("Jordan Lee", "Mallory Grey"))));
    const { out, code } = await cli("verify", copy);
    expect(code).toBe(1);
    expect(out).toContain("Line 1 of the journal was changed after it was written");
  });

  test("an edit to a signed bundle's manifest is caught by the signature even when the rest is made to agree", async () => {
    const w = await signed();
    const copy = await edited(w.paths.bundle, members => members.set("manifest.json", Buffer.from(members.get("manifest.json")!.toString("utf8").replace('"name": "Staging"', '"name": "Elsewhere"'))));
    const { out, code } = await cli("verify", copy);
    expect(code).toBe(1);
    expect(out).toContain("Signature: INVALID");
    expect(out).toContain("changed after it was signed");
  });
});

describe("an archive that is refused", () => {
  test("a file that is not there, a folder, and a file that is not a zip: exit 1, saying why", async () => {
    const folder = await mkdtemp(join(tmpdir(), "omniwarrant-verify-refused-"));
    try {
      const missing = await cli("verify", join(folder, "nothing.zip"));
      expect(missing.code).toBe(1);
      expect(missing.out).toContain("Refused: There is no such file.");
      expect(missing.out).toContain("Result: refused");
      const directory = await cli("verify", folder);
      expect(directory.code).toBe(1);
      expect(directory.out).toContain("Refused:");
      await writeFile(join(folder, "text.zip"), "this is only text");
      const text = await cli("verify", join(folder, "text.zip"));
      expect(text.code).toBe(1);
      expect(text.out).toContain("Refused: It is not a zip archive");
    } finally { await rm(folder, { recursive: true, force: true }); }
  });

  test("a zip that is not a report bundle", async () => {
    const folder = await mkdtemp(join(tmpdir(), "omniwarrant-verify-refused-"));
    try {
      await writeFile(join(folder, "other.zip"), writeZip([{ name: "notes.txt", data: Buffer.from("hello") }], new Date(START)));
      const { out, code } = await cli("verify", join(folder, "other.zip"), "--json");
      expect(code).toBe(1);
      expect(JSON.parse(out)).toMatchObject({ outcome: "refused", exit: 1, refusal: expect.stringContaining("not a report bundle") });
    } finally { await rm(folder, { recursive: true, force: true }); }
  });

  test("a zip bomb is refused by its declared sizes, without being unpacked", async () => {
    const folder = await mkdtemp(join(tmpdir(), "omniwarrant-verify-refused-"));
    try {
      await writeFile(join(folder, "bomb.zip"), makeZip([{ name: "manifest.json", data: Buffer.alloc(80 * 1024 * 1024) }]));
      const { out, code } = await cli("verify", join(folder, "bomb.zip"));
      expect(code).toBe(1);
      expect(out).toMatch(/Refused: "manifest\.json" unpacks to 83,886,080 bytes, over the 67,108,864 byte limit for one member/);
    } finally { await rm(folder, { recursive: true, force: true }); }
  });

  test("an archive over the size limit is refused before it is read, and the limits are the ones verify applies", async () => {
    const w = await unsigned();
    const report = await verifyBundleFile(w.paths.bundle, { limits: { ...DEFAULT_ZIP_LIMITS, maxArchiveBytes: 100 } });
    expect(report.outcome).toBe("refused");
    expect(report.refusal).toMatch(/over the 100 byte limit/);
    expect((await verifyBundleFile(w.paths.bundle, { limits: { ...DEFAULT_ZIP_LIMITS, maxEntries: 2 } })).refusal).toMatch(/over the 2 member limit/);
  });
});

describe("a command written wrongly is a usage error: status 2, never a failed check", () => {
  test("no archive, two archives, a bad --sha256, a bad --signer, an option that does not exist", async () => {
    const w = await unsigned();
    for (const args of [["verify"], ["verify", w.paths.bundle, "second.zip"], ["verify", w.paths.bundle, "--sha256", "abc"], ["verify", w.paths.bundle, "--signer", "xyz"], ["verify", w.paths.bundle, "--bogus"]]) {
      const { error, out } = await cli(...args);
      expect(error).toBeInstanceOf(VerifyUsageError);
      expect((error as VerifyUsageError).exitCode).toBe(2);
      expect(out).toBe("");
    }
  });

  test("--sha256, --signer and --require-signature belong to verify alone", () => {
    expect(() => validateCli(["scans"], parseCli(["scans", "--sha256", "a".repeat(64)]).values)).toThrow(/--sha256 is not supported here/);
    expect(() => validateCli(["config"], parseCli(["config", "--require-signature"]).values)).toThrow(/not supported here/);
    expect(() => validateCli(["verify", "x.zip"], parseCli(["verify", "x.zip", "--sha256", "a".repeat(64), "--signer", "0123456789abcdef", "--require-signature", "--json"]).values)).not.toThrow();
  });

  test("the help says what it checks, the limits, the exit codes and what a pass does not prove", () => {
    const help = helpFor("verify");
    for (const text of ["--sha256", "--signer", "--require-signature", "Exit codes: 0 verified", "128 MiB", "2000 members", "tamper-evident, not tamper-proof", "does not prove that the test happened as described"]) expect(help).toContain(text);
    expect(helpFor()).toContain("verify <archive>");
    expect(helpFor()).toContain("signing [status|enable|disable]");
  });
});

describe("the exit status of the real program", () => {
  async function run(...args: string[]) {
    const cwd = await mkdtemp(join(tmpdir(), "omniwarrant-verify-process-"));
    try {
      const child = Bun.spawn([Bun.which("bun")!, resolve(import.meta.dir, "../src/cli/index.ts"), ...args], { cwd, env: { ...process.env, OMNIWARRANT_HOME: join(cwd, "data") }, stdout: "pipe", stderr: "pipe" });
      return { code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() };
    } finally { await rm(cwd, { recursive: true, force: true }); }
  }

  test("0 for a bundle that checks out, 1 for one that does not or is refused, 2 for a command written wrongly, 3 for unsigned with --require-signature", async () => {
    const w = await unsigned();
    const ok = await run("verify", w.paths.bundle);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("Result: verified");
    const members = readZip(await readFile(w.paths.bundle));
    members.set("report.md", Buffer.from("changed"));
    const copy = join(w.base, "changed.zip");
    await writeFile(copy, writeZip([...members].map(([name, data]) => ({ name, data })), new Date(START)));
    expect((await run("verify", copy)).code).toBe(1);
    expect((await run("verify", join(w.base, "missing.zip"))).code).toBe(1);
    const wrong = await run("verify", w.paths.bundle, "--sha256", "nope");
    expect(wrong.code).toBe(2);
    expect(wrong.err).toContain("--sha256 takes the 64 hexadecimal digits");
    expect((await run("verify")).code).toBe(2);
    expect((await run("verify", w.paths.bundle, "--require-signature")).code).toBe(3);
  }, 60_000);
});

describe("omniwarrant signing", () => {
  let original: string | undefined;
  let base: string;
  beforeEach(async () => { original = process.env.OMNIWARRANT_SIGNING_KEY_FILE; base = await mkdtemp(join(tmpdir(), "omniwarrant-signing-")); process.env.OMNIWARRANT_SIGNING_KEY_FILE = join(base, "keys", "record-signing.key"); });
  afterEach(async () => { if (original === undefined) delete process.env.OMNIWARRANT_SIGNING_KEY_FILE; else process.env.OMNIWARRANT_SIGNING_KEY_FILE = original; await rm(base, { recursive: true, force: true }); });
  const workspace = () => new LocalWorkspace({ home: join(base, "home") });
  async function signing(...args: string[]): Promise<Ran> {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
    try { await runCli(["signing", ...args], workspace()); return { out: lines.join("\n") }; }
    catch (error) { return { out: lines.join("\n"), error: error as Error }; }
    finally { console.log = log; }
  }

  test("status says it is off, where the key will be made, and changes nothing", async () => {
    const { out, error } = await signing();
    expect(error).toBeUndefined();
    expect(out).toContain("Signing of authorization records: off");
    expect(out).toContain(process.env.OMNIWARRANT_SIGNING_KEY_FILE!);
    expect(out).toContain("made when signing is turned on");
    expect(out).toContain("omniwarrant signing enable");
    await expect(stat(process.env.OMNIWARRANT_SIGNING_KEY_FILE!)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("enable makes a key of this installation, owner-only and outside the data folder, and says what a signature gives and does not", async () => {
    const { out, error } = await signing("enable");
    expect(error).toBeUndefined();
    const keyFile = process.env.OMNIWARRANT_SIGNING_KEY_FILE!;
    await expectMode(keyFile, 0o600);
    expect(out).toContain("Signing of authorization records is on.");
    expect(out).toContain("A key was made");
    expect(out).toMatch(/fingerprint [0-9a-f]{16}/);
    expect(out).toContain("not the release key");
    expect(out).toContain("does not show who ran the test or that the capture is authentic");
    expect(out).not.toContain("PRIVATE KEY");
    // Nothing of the key is in the data folder.
    expect(await readFile(join(base, "home", "signing.json"), "utf8")).not.toContain("PRIVATE");
    const status = await signing("status", "--json");
    expect(JSON.parse(status.out)).toMatchObject({ enabled: true, key: "ready", keyFile });
  });

  test("enable again keeps the key it made, and a key that cannot be used is never written over", async () => {
    await signing("enable");
    const keyFile = process.env.OMNIWARRANT_SIGNING_KEY_FILE!;
    const first = await readFile(keyFile, "utf8");
    const again = await signing("enable");
    expect(again.out).toContain("The key that was already there is used");
    expect(await readFile(keyFile, "utf8")).toBe(first);
    await writeFile(keyFile, "this is not a key");
    const refused = await signing("enable");
    expect(refused.error?.message).toContain("no new one was made over it");
    expect(await readFile(keyFile, "utf8")).toBe("this is not a key");
  });

  test("disable stops signing, keeps the key, and says reports already signed stay checkable", async () => {
    await signing("enable");
    const { out } = await signing("disable");
    expect(out).toContain("Signing of authorization records is off.");
    expect(out).toContain("already signed stay signed");
    expect((await stat(process.env.OMNIWARRANT_SIGNING_KEY_FILE!)).isFile()).toBe(true);
    expect(JSON.parse((await signing("status", "--json")).out)).toMatchObject({ enabled: false, key: "ready" });
  });

  test("on with the key gone says runs are not signed and say so in their manifest; an action that does not exist is refused", async () => {
    await signing("enable");
    await rm(process.env.OMNIWARRANT_SIGNING_KEY_FILE!);
    expect((await signing()).out).toContain("Runs started now are not signed, and say so in their manifest");
    expect((await signing("rotate")).error?.message).toContain("Use omniwarrant signing");
  });
});
