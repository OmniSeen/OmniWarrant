import { afterEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveName } from "../scripts/release/assets";
import { releaseTargets } from "../scripts/targets";
import { REPLACED_SUFFIX, Updater, releaseArchive, releaseTarget, removeReplacedExecutable, replaceExecutable, signedMessage, whileBusy, type UpdaterOptions } from "../src/core/updates";
import { makeZip, type FixtureEntry } from "./zip-fixture";
import { needsWindows } from "./windows";

// The update of a Windows copy: a .zip that is unpacked by OmniWarrant's own reader (src/core/zip.ts), and a running program that
// is renamed aside because Windows will not overwrite it. Nothing here needs Windows except the one test that shows what Windows
// does to a running program, so the rest runs wherever the tests do. The "program" in a fake release is a copy of the Bun that runs
// these tests: it prints its own version for --version, which is what the updater asks of a downloaded program before it trusts it.

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))); });

const testKey = generateKeyPairSync("ed25519");
const keys = [testKey.publicKey.export({ type: "spki", format: "der" }).toString("base64")];
const repository = "example-owner/example-repo";
const latestUrl = `https://api.github.com/repos/${repository}/releases/latest`;
const NOTICES = ["LICENSE", "THIRD_PARTY_NOTICES.md", "BUN-LICENSE.md", "FONT-LICENSE.txt", "DEPENDENCY-LICENSES.txt"];
/** What a release of the version Bun itself reports prints for --version, so it is a version the updater accepts. */
const BUN = Bun.version;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

let bunProgram: Promise<Buffer> | undefined;
const realProgram = () => (bunProgram ??= readFile(process.execPath));

interface ReleaseOptions {
  /** "bun" is a program that runs and prints a version; "stub" is a few bytes, for the cases that are refused before it would run. */
  program?: "bun" | "stub";
  checksum?: string;
  signature?: "none" | "stranger" | "tar";
  /** Leave the program out of the archive, or replace the whole archive with these bytes. */
  withoutProgram?: boolean;
  archive?: Buffer<ArrayBuffer>;
}

const built = new Map<string, Buffer<ArrayBuffer>>();
/** The zip of a release, made once for all the tests that need the same one: with the program of Bun in it, it is 100 MB. */
async function builtArchive(version: string, name: string, executable: string, options: ReleaseOptions): Promise<Buffer<ArrayBuffer>> {
  const key = `${version} ${options.program ?? "stub"} ${options.withoutProgram ? "empty" : "full"}`;
  let archive = built.get(key);
  if (!archive) {
    const program = options.program === "bun" ? await realProgram() : Buffer.from("MZ stub program\n");
    const entries: FixtureEntry[] = NOTICES.map(notice => ({ name: `${name}/${notice}`, data: Buffer.from(`${notice} for ${version}\n`) }));
    if (!options.withoutProgram) entries.unshift({ name: `${name}/${executable}`, data: program, method: "store" });
    archive = makeZip(entries);
    built.set(key, archive);
  }
  return archive;
}

/** A fake release of a Windows copy, a fake GitHub that serves it, and an installed copy to update. */
async function windowsRelease(version: string, options: ReleaseOptions = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-update-win-")));
  roots.push(root);
  const { name, file, executable } = releaseArchive(version, "windows-x64");
  const archive = options.archive ?? await builtArchive(version, name, executable, options);
  const archiveSha = hash(archive);
  const sha = options.checksum ?? archiveSha;
  const requests: string[] = [];
  const fake = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    if (url === latestUrl) return Response.json({ tag_name: `v${version}` });
    if (url.endsWith(`/v${version}/${file}`)) return new Response(archive, { headers: { "content-length": String(archive.byteLength) } });
    if (url.endsWith(`/v${version}/${file}.sha256`)) return new Response(`${sha}  ${file}\n`);
    if (url.endsWith(`/v${version}/${file}.sig`) && options.signature !== "none") {
      const signer = options.signature === "stranger" ? generateKeyPairSync("ed25519").privateKey : testKey.privateKey;
      // "tar" is a genuine signature of the same bytes under the name of the other kind of archive.
      return new Response(`${sign(null, signedMessage(options.signature === "tar" ? file.replace(/\.zip$/, ".tar.gz") : file, archiveSha), signer).toString("base64")}\n`);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const bin = join(root, "bin");
  await mkdir(bin);
  const execPath = join(bin, "omniwarrant.exe");
  await writeFile(execPath, "the installed program\n");
  const updater = (extra: Partial<UpdaterOptions> = {}) => new Updater({ home: join(root, "home"), version: "1.0.0", standalone: true, execPath, target: "windows-x64", fetch: fake, repository, keys, ...extra });
  return { root, bin, execPath, requests, updater, file, name };
}

test("Windows has a download, called windows and not win32, and the other systems keep theirs", () => {
  expect(releaseTarget("win32", "x64")).toBe("windows-x64");
  expect(releaseTarget("win32", "arm64")).toBe("windows-arm64");
  expect(releaseTarget("darwin", "arm64")).toBe("darwin-arm64");
  expect(releaseTarget("linux", "x64")).toBe("linux-x64");
  // No download exists for a 32-bit Windows, or for a system that is none of the three.
  expect(releaseTarget("win32", "ia32")).toBeUndefined();
  expect(releaseTarget("freebsd", "x64")).toBeUndefined();
  expect(releaseTarget("linux", "riscv64")).toBeUndefined();
});

test("the file the updater asks for is the file the packaging step writes, for every target", () => {
  const downloads = new Set<string>();
  for (const target of releaseTargets) {
    const platform = target.replace("bun-", "");
    const { file } = releaseArchive("2.5.0", platform);
    expect(file, target).toBe(archiveName("2.5.0", target));
    downloads.add(platform);
  }
  expect(releaseArchive("2.5.0", "windows-x64")).toEqual({ name: "omniwarrant-2.5.0-windows-x64", file: "omniwarrant-2.5.0-windows-x64.zip", executable: "omniwarrant.exe", zip: true });
  expect(releaseArchive("2.5.0", "linux-arm64")).toEqual({ name: "omniwarrant-2.5.0-linux-arm64", file: "omniwarrant-2.5.0-linux-arm64.tar.gz", executable: "omniwarrant", zip: false });
  // Every system the updater can name has a download that the packaging step makes.
  for (const [platform, arch] of [["win32", "x64"], ["win32", "arm64"], ["darwin", "x64"], ["darwin", "arm64"], ["linux", "x64"], ["linux", "arm64"]] as const) {
    expect(downloads.has(releaseTarget(platform, arch)!), `${platform} ${arch}`).toBe(true);
  }
});

test("the version of Bun that runs these tests is a stable one, so a fake release can carry it", () => {
  expect(BUN).toMatch(/^\d+\.\d+\.\d+$/);
});

test("a Windows update is downloaded as a zip, checked, unpacked, and swapped in with the running program renamed aside", async () => {
  const app = await windowsRelease(BUN, { program: "bun" });
  let restarted = 0;
  const updater = app.updater({ automatic: async () => true, afterInstall: async () => { restarted++; } });
  expect(await updater.view()).toMatchObject({ current: "1.0.0", latest: BUN, available: true, canInstall: true });
  const after = await updater.install();
  expect(after.state).toBe("restarting");
  expect(restarted).toBe(1);
  // The new program is in place and runs, the old one is beside it under another name, and nothing staged is left.
  const reported = Bun.spawnSync([app.execPath, "--version"], { stdout: "pipe", stderr: "ignore" });
  expect(new TextDecoder().decode(reported.stdout).trim()).toBe(BUN);
  expect(await readFile(`${app.execPath}${REPLACED_SUFFIX}`, "utf8")).toBe("the installed program\n");
  expect((await readdir(app.bin)).sort()).toEqual(["omniwarrant-licenses", "omniwarrant.exe", `omniwarrant.exe${REPLACED_SUFFIX}`]);
  expect(await readFile(join(app.bin, "omniwarrant-licenses", "BUN-LICENSE.md"), "utf8")).toBe(`BUN-LICENSE.md for ${BUN}\n`);
  // The archive, its checksum and its signature, and nothing else, from the one repository.
  const base = `https://github.com/${repository}/releases/download/v${BUN}/${app.file}`;
  expect(app.requests.filter(url => url !== latestUrl)).toEqual([base, `${base}.sha256`, `${base}.sig`]);
});

test("a download that does not match its checksum, or that OmniWarrant did not sign, changes nothing", async () => {
  const cases: [string, ReleaseOptions, string][] = [
    ["a changed download", { checksum: "0".repeat(64) }, "did not match its published checksum"],
    ["no signature", { signature: "none" }, "has no OmniWarrant signature"],
    ["another key's signature", { signature: "stranger" }, "is not signed by OmniWarrant"],
    // The signature covers the archive's name: a genuine one for the .tar.gz of the same bytes is not one for the .zip.
    ["a signature made for another archive name", { signature: "tar" }, "is not signed by OmniWarrant"],
  ];
  for (const [what, options, message] of cases) {
    const app = await windowsRelease(BUN, options);
    await expect(app.updater().install(), what).rejects.toThrow(message);
    expect(await readFile(app.execPath, "utf8"), what).toBe("the installed program\n");
    expect(await readdir(app.bin), what).toEqual(["omniwarrant.exe"]);
  }
});

test("a signed archive that is not a zip, or has no program in it, or holds one that does not report the new version, changes nothing", async () => {
  const garbage = await windowsRelease(BUN, { archive: Buffer.from("this was signed, but it is not a zip archive at all, whatever its name says") });
  await expect(garbage.updater().install()).rejects.toThrow("not a readable zip archive");
  const empty = await windowsRelease(BUN, { withoutProgram: true });
  await expect(empty.updater().install()).rejects.toThrow("missing a file");
  // The program prints the version of the Bun that runs these tests, and the release says another.
  const other = await windowsRelease("9.9.9", { program: "bun" });
  await expect(other.updater().install()).rejects.toThrow("did not start on this system");
  for (const app of [garbage, empty, other]) {
    expect(await readFile(app.execPath, "utf8")).toBe("the installed program\n");
    expect(await readdir(app.bin)).toEqual(["omniwarrant.exe"]);
  }
});

test("a program that cannot be put in place leaves the installed one where it was", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-replace-")));
  roots.push(root);
  const executable = join(root, "omniwarrant.exe");
  await writeFile(executable, "installed");
  // The new program is not there to be moved in: the one installed is renamed aside, then put back.
  await expect(replaceExecutable(executable, join(root, "missing.exe"), true)).rejects.toThrow("could not replace its own program file");
  expect(await readdir(root)).toEqual(["omniwarrant.exe"]);
  expect(await readFile(executable, "utf8")).toBe("installed");
  // Where nothing runs from the file, the same move is one rename over it, and no second copy is kept.
  await writeFile(join(root, "new.exe"), "new");
  await replaceExecutable(executable, join(root, "new.exe"), false);
  expect(await readFile(executable, "utf8")).toBe("new");
  expect(await readdir(root)).toEqual(["omniwarrant.exe"]);
  // Moving aside keeps the old one, replacing one an earlier update left.
  await writeFile(`${executable}${REPLACED_SUFFIX}`, "left by an earlier update");
  await writeFile(join(root, "newer.exe"), "newer");
  await replaceExecutable(executable, join(root, "newer.exe"), true);
  expect(await readFile(executable, "utf8")).toBe("newer");
  expect(await readFile(`${executable}${REPLACED_SUFFIX}`, "utf8")).toBe("new");
});

test("a file that Windows refuses for a moment is tried again, and any other error is the answer at once", async () => {
  const slept: number[] = [];
  const sleep = async (ms: number) => { slept.push(ms); };
  const busy = (code: string) => Object.assign(new Error(code), { code });
  let calls = 0;
  expect(await whileBusy(async () => { if (++calls < 3) throw busy("EBUSY"); return "done"; }, { sleep, delayMs: 7 })).toBe("done");
  expect([calls, slept]).toEqual([3, [7, 7]]);
  for (const code of ["EPERM", "EACCES"]) {
    calls = 0;
    expect(await whileBusy(async () => { if (++calls < 2) throw busy(code); return code; }, { sleep })).toBe(code);
  }
  calls = 0; slept.length = 0;
  await expect(whileBusy(async () => { calls++; throw busy("ENOENT"); }, { sleep })).rejects.toThrow("ENOENT");
  expect([calls, slept]).toEqual([1, []]);
  calls = 0;
  await expect(whileBusy(async () => { calls++; throw busy("EBUSY"); }, { sleep, attempts: 4 })).rejects.toThrow("EBUSY");
  expect(calls).toBe(4);
});

test("the program renamed aside is deleted at the next start, on Windows and only for a release executable", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-aside-")));
  roots.push(root);
  const execPath = join(root, "omniwarrant.exe");
  const aside = `${execPath}${REPLACED_SUFFIX}`;
  await writeFile(execPath, "current");
  await writeFile(aside, "old");
  const never = async () => { throw new Error("nothing should wait here"); };
  // Run from source, or on another system: no update ever renamed anything aside, so nothing is touched.
  expect(await removeReplacedExecutable({ execPath, standalone: false, platform: "win32", sleep: never })).toBe(false);
  expect(await removeReplacedExecutable({ execPath, standalone: true, platform: "linux", sleep: never })).toBe(false);
  expect(await readFile(aside, "utf8")).toBe("old");
  expect(await removeReplacedExecutable({ execPath, standalone: true, platform: "win32", sleep: never })).toBe(true);
  expect(await readdir(root)).toEqual(["omniwarrant.exe"]);
  // Nothing left over is nothing to do, and the program itself is never the one deleted.
  expect(await removeReplacedExecutable({ execPath, standalone: true, platform: "win32", sleep: never })).toBe(true);
  expect(await readFile(execPath, "utf8")).toBe("current");
  // One that cannot be deleted (a folder that holds something) is tried a few times, and then left alone without an error.
  await mkdir(aside);
  await writeFile(join(aside, "held"), "x");
  const slept: number[] = [];
  expect(await removeReplacedExecutable({ execPath, standalone: true, platform: "win32", attempts: 3, delayMs: 5, sleep: async ms => { slept.push(ms); } })).toBe(false);
  expect(slept).toEqual([5, 5]);
  expect(await readFile(execPath, "utf8")).toBe("current");
});

// What Windows does to a program that is running, which no other system does: it lets the file be renamed and refuses to
// overwrite or delete it. This runs a real copy of a program from the installed path, updates it, and deletes what was renamed aside
// only once that copy has stopped.
needsWindows("a program that is running is renamed aside by an update and deleted once it has stopped", async () => {
  const app = await windowsRelease(BUN, { program: "bun" });
  await copyFile(process.execPath, app.execPath);
  const running = Bun.spawn([app.execPath, "-e", "setTimeout(() => {}, 60000)"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  try {
    await Bun.sleep(500);
    // The very thing a plain rename over it cannot do on Windows.
    await expect(writeFile(app.execPath, "overwritten")).rejects.toThrow();
    await expect(rm(app.execPath)).rejects.toThrow();
    const updater = app.updater();
    const after = await updater.install();
    expect(after.state).toBe("installed");
    const reported = Bun.spawnSync([app.execPath, "--version"], { stdout: "pipe", stderr: "ignore" });
    expect(new TextDecoder().decode(reported.stdout).trim()).toBe(BUN);
    // The copy that was running still runs from the file that was renamed aside, which cannot be deleted yet.
    const aside = `${app.execPath}${REPLACED_SUFFIX}`;
    expect((await readdir(app.bin)).sort()).toEqual(["omniwarrant-licenses", "omniwarrant.exe", `omniwarrant.exe${REPLACED_SUFFIX}`]);
    const waits: number[] = [];
    const removed = await removeReplacedExecutable({
      execPath: app.execPath, standalone: true, platform: "win32", attempts: 5,
      // Each wait is the moment the old copy stops, as it does a moment after it has started the new one.
      sleep: async ms => { waits.push(ms); running.kill(); await running.exited; },
    });
    expect(removed).toBe(true);
    expect(waits.length).toBeGreaterThan(0);
    expect((await readdir(app.bin)).sort()).toEqual(["omniwarrant-licenses", "omniwarrant.exe"]);
    expect(await Bun.file(aside).exists()).toBe(false);
  } finally { running.kill(); await running.exited; }
}, 60_000);
