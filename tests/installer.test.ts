import { afterEach, expect, test } from "bun:test";
import { createHash, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { signArchive } from "../scripts/release-signing";
import { signedMessage } from "../src/core/updates";
import { needsPosix, onWindows } from "./platform";

// install.sh is the script macOS and Linux users pipe to sh. These tests run it with /bin/sh and shell-script stand-ins for
// uname, ldd, curl and, for the cases that need one, openssl, so they need a POSIX system; Windows has its own installation
// (the script says so, and a test below checks that message).
//
// The installer installs a release only when one of the Ed25519 keys built into it signed that release, and it checks the
// signature with openssl. Checking one needs OpenSSL 3.0 or newer (the LibreSSL that macOS ships cannot), so a test that
// installs something runs the real openssl, and is skipped where there is none. The tests of what the installer does when
// the openssl is too old, absent or not to be trusted use stand-ins, and run everywhere there is a POSIX shell.
const roots: string[] = [];
const installer = resolve(import.meta.dir, "../install.sh");
// A made-up release repository: the shipped installer names none until OmniWarrant publishes a release.
const repository = "example-owner/example-repo";
const NOTICES = ["LICENSE", "THIRD_PARTY_NOTICES.md", "BUN-LICENSE.md", "FONT-LICENSE.txt", "DEPENDENCY-LICENSES.txt"];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/** An Ed25519 key pair for the tests: the private key signs, and the public half is written as the installer holds it (base64 DER). */
function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}
const release = makeKey();
const stranger = makeKey();

// Where the installer looks for Homebrew's OpenSSL 3 on a Mac: the tests look there too, to know whether one is there.
const homebrewOpenssl = ["/opt/homebrew/opt/openssl@3/bin/openssl", "/usr/local/opt/openssl@3/bin/openssl"];
/** Whether this openssl can check an Ed25519 signature: that came with OpenSSL 3.0, as the -rawin option of pkeyutl. */
function checksEd25519(command: string): boolean {
  try {
    const asked = Bun.spawnSync([command, "pkeyutl", "-help"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 10_000 });
    return `${asked.stdout}${asked.stderr}`.includes("-rawin");
  } catch { return false; }
}
/** An openssl on this machine that can check an Ed25519 signature, if there is one. */
const openssl3 = onWindows ? undefined : [Bun.which("openssl"), ...homebrewOpenssl].find((path): path is string => !!path && checksEd25519(path));
/** A test that installs a release: it needs a POSIX shell and an openssl that can check the signature. */
const needsOpenssl3 = test.skipIf(onWindows || !openssl3);

/** The openssl a fixture puts first on the PATH. "real" is the machine's own OpenSSL 3; the others stand in for what the installer must not trust. */
type OpensslKind = "real" | "old" | "liar" | "missing";
const standIns = {
  // The LibreSSL that macOS ships: it says what it is and cannot check an Ed25519 signature.
  old: '#!/bin/sh\nif [ "$1" = version ]; then echo "LibreSSL 3.3.6"; exit 0; fi\necho "pkeyutl: unknown option -rawin" >&2\nexit 1\n',
  // One that answers "verified" whatever it is asked: it proves nothing, and the installer must not rely on it.
  liar: '#!/bin/sh\nif [ "$1" = version ]; then echo "OpenSSL 3.0.0 (liar)"; fi\nexit 0\n',
};
// What the installer needs from the system besides openssl, so a PATH can be made that has no openssl in it.
const SYSTEM_TOOLS = ["awk", "tar", "mktemp", "mkdir", "chmod", "mv", "rm", "cat", "grep", "sha256sum", "shasum"];

/**
 * A copy of the installer with the places it is set up in replaced: the release repository and the release keys (empty
 * means none, as shipped) and the locations searched for Homebrew's OpenSSL (none unless a test names one, so that a Mac's
 * own Homebrew cannot change what a test sees).
 */
async function installerWith(root: string, settings: { repository: string; keys?: string; brew?: string }) {
  let text = await readFile(installer, "utf8");
  const values = { release_repository: settings.repository, release_keys: settings.keys ?? "", brew_openssl: settings.brew ?? "" };
  for (const [variable, value] of Object.entries(values)) {
    const line = new RegExp(`^${variable}='.*'$`, "m");
    expect(text).toMatch(line);
    text = text.replace(line, () => `${variable}='${value}'`);
  }
  const copy = join(root, `install-${settings.repository ? "set" : "empty"}.sh`);
  await writeFile(copy, text);
  return copy;
}
async function script(path: string, body: string) { await writeFile(path, body); await chmod(path, 0o755); }

interface FixtureOptions {
  os?: string; arch?: string; missingBinary?: boolean;
  /** The release keys built into the installer copy (space separated). Defaults to the key the fixture signs with. */
  keys?: string;
  openssl?: OpensslKind;
  /** The locations of Homebrew's OpenSSL the installer copy searches (space separated). */
  brew?: string;
}
async function fixture(options: FixtureOptions = {}) {
  const { os = "Darwin", arch = "arm64", missingBinary = false, keys = release.publicKey, openssl = "real", brew = "" } = options;
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-installer-")); roots.push(root);
  const installerCopy = await installerWith(root, { repository, keys, brew });
  const home = join(root, "home with spaces"), mocks = join(root, "commands");
  await mkdir(home); await mkdir(mocks);
  const platform = os === "Darwin" ? "darwin" : "linux";
  const target = arch === "arm64" || arch === "aarch64" ? "arm64" : "x64";
  const name = `omniwarrant-2.1.1-${platform}-${target}`;
  const archiveName = `${name}.tar.gz`;
  const archive = join(root, archiveName);
  const checksum = join(root, "checksum");
  const signature = `${archive}.sig`;
  let digest = "";
  /** Publishes these bytes as the archive, with the checksum that matches them. */
  async function publish(bytes: Uint8Array) {
    await writeFile(archive, bytes);
    digest = createHash("sha256").update(bytes).digest("hex");
    await writeFile(checksum, `${digest}  ${archiveName}\n`);
  }
  /** Packs the release folder into the archive; an `undefined` executable leaves it out. */
  async function pack(executable: string | undefined) {
    const folder = join(root, name);
    await rm(folder, { recursive: true, force: true }); await mkdir(folder);
    if (executable !== undefined) await writeFile(join(folder, "omniwarrant"), executable);
    for (const notice of NOTICES) await writeFile(join(folder, notice), "license fixture\n");
    const tar = Bun.spawn(["tar", "-czf", archive, "-C", root, name], { stdout: "pipe", stderr: "pipe" });
    expect(await tar.exited).toBe(0);
    await publish(await readFile(archive));
  }
  await pack(missingBinary ? undefined : "fixture executable; must not be run by installer\n");
  // The release is signed by the same code that signs a real one, so that what the script signs is what the installer checks.
  await signArchive(root, archiveName, release.privateKey, [release.publicKey]);
  const scripts = {
    uname: '#!/bin/sh\nif [ "$1" = -s ]; then printf "%s\\n" "$TEST_OS"; else printf "%s\\n" "$TEST_ARCH"; fi\n',
    ldd: '#!/bin/sh\nprintf "%s\\n" "${TEST_LIBC:-glibc}"\n',
    curl: `#!/bin/sh
[ -z "$TEST_DOWNLOAD_FAIL" ] || exit 22
while [ "$#" -gt 0 ]; do
  case "$1" in https://*) url=$1; shift ;; -o) dest=$2; shift 2 ;; *) shift ;; esac
done
printf '%s\\n' "$url" >> "$TEST_URL_LOG"
case "$url" in
  *.sha256\\?download=1) cp "$TEST_CHECKSUM" "$dest" ;;
  *.sig\\?download=1) [ -f "$TEST_SIGNATURE" ] || exit 22; cp "$TEST_SIGNATURE" "$dest" ;;
  *) cp "$TEST_ARCHIVE" "$dest" ;;
esac
`,
  };
  for (const [command, body] of Object.entries(scripts)) await script(join(mocks, command), body);
  if (openssl === "real" && openssl3) await script(join(mocks, "openssl"), `#!/bin/sh\nexec '${openssl3}' "$@"\n`);
  if (openssl === "old" || openssl === "liar") await script(join(mocks, "openssl"), standIns[openssl]);
  // A PATH with no openssl anywhere: wrappers for what the installer needs, and nothing else.
  const tools = join(root, "tools");
  await mkdir(tools);
  for (const tool of SYSTEM_TOOLS) {
    const found = Bun.which(tool);
    if (found) await script(join(tools, tool), `#!/bin/sh\nexec '${found}' "$@"\n`);
  }
  const log = join(root, "urls");
  const env = { ...process.env, HOME: home, PATH: openssl === "missing" ? `${mocks}:${tools}` : `${mocks}:${process.env.PATH}`, TEST_OS: os, TEST_ARCH: arch,
    TEST_ARCHIVE: archive, TEST_CHECKSUM: checksum, TEST_SIGNATURE: signature, TEST_URL_LOG: log, TEST_DOWNLOAD_FAIL: "", TEST_LIBC: "glibc" };
  async function run(args: string[] = [], extra = {}) {
    const child = Bun.spawn(["/bin/sh", installerCopy, ...args], { env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, out, err };
  }
  return {
    home, root, checksum, run, log, name, archiveName, signature,
    /** What was asked of the network, in order, or nothing if no download was attempted. */
    async urls() { return (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean); },
    /** Replaces the signature with one `key` makes of this archive's name and contents, or of the name and digest given. */
    async signWith(key: KeyObject, signed: { archive?: string; sha256?: string } = {}) {
      const signatureText = sign(null, signedMessage(signed.archive ?? archiveName, signed.sha256 ?? digest), key).toString("base64");
      await writeFile(signature, `${signatureText}\n`);
    },
    /** Writes this text as the signature file. */
    async writeSignature(text: string) { await writeFile(signature, text); },
    /** Removes the signature file: the release is published without one. */
    async unsign() { await rm(signature, { force: true }); },
    /** Replaces the archive and its checksum, as someone who can write to the release can; the signature stays as it was. */
    publish,
    /** Replaces the archive with another one that unpacks fine, and its checksum; the signature stays as it was. */
    async tamper() { await pack("tampered executable\n"); },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Nothing was installed: no installation folder, no executable, no licenses. */
async function expectNothingInstalled(f: Fixture) {
  expect(await stat(join(f.home, ".local")).catch(() => undefined)).toBeUndefined();
}

for (const [os, arch, target] of [["Darwin", "arm64", "darwin-arm64"], ["Darwin", "x86_64", "darwin-x64"], ["Linux", "aarch64", "linux-arm64"], ["Linux", "x86_64", "linux-x64"]]) {
  needsOpenssl3(`installer verifies the checksum and the signature and installs ${target} without executing it`, async () => {
    const f = await fixture({ os, arch });
    const result = await f.run();
    expect(result.code).toBe(0);
    const binary = join(f.home, ".local/bin/omniwarrant");
    expect(await readFile(binary, "utf8")).toContain("must not be run");
    expect((await stat(binary)).mode & 0o777).toBe(0o755);
    expect(await readFile(join(f.home, ".local/bin/omniwarrant-licenses/BUN-LICENSE.md"), "utf8")).toContain("license fixture");
    const base = `https://github.com/${repository}/releases/download/v2.1.1/omniwarrant-2.1.1-${target}.tar.gz`;
    const urls = await f.urls();
    // The archive, its checksum and its signature, and nothing else.
    expect(urls).toEqual([`${base}?download=1`, `${base}.sha256?download=1`, `${base}.sig?download=1`]);
    // Everything is fetched from the one repository the installer names, and nowhere else.
    for (const url of urls) expect(url.startsWith(`https://github.com/${repository}/releases/download/v2.1.1/`)).toBe(true);
    expect(result.out).toContain("Checked the SHA-256 and the OmniWarrant signature");
    expect(result.out).toContain('export PATH="$HOME/.local/bin:$PATH"');
  });
}

needsOpenssl3("installer preserves an existing installation after bad checksum or failed download", async () => {
  const f = await fixture();
  const dir = join(f.root, "custom bin"); await mkdir(dir);
  const binary = join(dir, "omniwarrant"); await writeFile(binary, "existing");
  await writeFile(f.checksum, `${"0".repeat(64)}  ${f.name}.tar.gz\n`);
  expect((await f.run(["--install-dir", dir])).err).toContain("Checksum mismatch");
  expect(await readFile(binary, "utf8")).toBe("existing");
  const missing = await f.run(["--install-dir", dir], { TEST_DOWNLOAD_FAIL: "1" });
  expect(missing.code).not.toBe(0);
  expect(missing.err).toContain("Draft releases are not installable");
  expect(await readFile(binary, "utf8")).toBe("existing");
});

needsOpenssl3("installer rejects malformed metadata, missing executable, unsupported hosts and unsafe version paths", async () => {
  const f = await fixture();
  await writeFile(f.checksum, `${"0".repeat(64)}  unrelated.tar.gz\n`);
  expect((await f.run()).err).toContain("Invalid release checksum");
  expect((await f.run(["--version", "../../evil"])).code).not.toBe(0);
  expect((await f.run(["--version", "2.1.0\n3.0.0"])).code).not.toBe(0);
  expect((await f.run(["--version", "0.2.4"])).code).not.toBe(0);
  expect((await f.run([], { TEST_OS: "Windows_NT" })).err).toContain("For Windows");
  expect((await f.run([], { TEST_ARCH: "riscv64" })).err).toContain("Unsupported processor");
  expect((await f.run([], { TEST_OS: "Linux", TEST_LIBC: "musl" })).err).toContain("Alpine/musl");
  const incomplete = await fixture({ missingBinary: true });
  expect((await incomplete.run()).err).toContain("missing the executable");
});

needsOpenssl3("installer supports custom directories and replaces an old binary", async () => {
  const f = await fixture();
  const dir = join(f.root, "custom bin"); await mkdir(dir);
  await writeFile(join(dir, "omniwarrant"), "old");
  expect((await f.run(["--version", "v2.1.1", "--install-dir", dir])).code).toBe(0);
  expect(await readFile(join(dir, "omniwarrant"), "utf8")).toContain("fixture executable");
});

needsOpenssl3("installer refuses a release that has no signature, and installs nothing", async () => {
  const f = await fixture();
  await f.unsign();
  const dir = join(f.root, "custom bin"); await mkdir(dir);
  const binary = join(dir, "omniwarrant"); await writeFile(binary, "existing");
  for (const args of [[], ["--install-dir", dir]]) {
    const refused = await f.run(args);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("has no OmniWarrant signature");
    expect(refused.err).toContain(`${f.archiveName}.sig could not be downloaded`);
    expect(refused.err).toContain("never installed");
    expect(refused.out).not.toContain("Installed OmniWarrant");
  }
  expect(await readFile(binary, "utf8")).toBe("existing");
  expect(await stat(join(dir, "omniwarrant-licenses")).catch(() => undefined)).toBeUndefined();
  await expectNothingInstalled(f);
  // Each run asked for the signature, and only after the checksum had been fetched and had matched.
  const base = `https://github.com/${repository}/releases/download/v2.1.1/${f.archiveName}`;
  expect(await f.urls()).toEqual(Array.from({ length: 2 }, () => [`${base}?download=1`, `${base}.sha256?download=1`, `${base}.sig?download=1`]).flat());
});

needsOpenssl3("installer refuses a signature made by a key that is not built into it", async () => {
  const f = await fixture();
  await f.signWith(stranger.privateKey);
  const refused = await f.run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("not signed by OmniWarrant");
  expect(refused.err).toContain("nothing was installed");
  await expectNothingInstalled(f);
});

needsOpenssl3("installer refuses a signature that was made for another archive or for other contents", async () => {
  const f = await fixture({ os: "Linux", arch: "x86_64" });
  const refusals: [string, { archive?: string; sha256?: string }][] = [
    ["a signature of another platform's archive", { archive: "omniwarrant-2.1.1-linux-arm64.tar.gz" }],
    ["a signature of the Windows archive", { archive: "omniwarrant-2.1.1-windows-x64.zip" }],
    ["a signature of another version", { archive: "omniwarrant-2.1.0-linux-x64.tar.gz" }],
    ["a signature of other contents", { sha256: "0".repeat(64) }],
    ["a signature of the archive's name alone", { sha256: "" }],
  ];
  for (const [what, signed] of refusals) {
    await f.signWith(release.privateKey, signed);
    const refused = await f.run();
    expect(refused.code, what).not.toBe(0);
    expect(refused.err, what).toContain("not signed by OmniWarrant");
    await expectNothingInstalled(f);
  }
  // The genuine signature of the same release still passes, so the refusals above were about what was signed.
  await f.signWith(release.privateKey);
  expect((await f.run()).code).toBe(0);
});

needsOpenssl3("installer refuses an archive changed after it was signed, though the checksum published beside it was changed to match", async () => {
  const f = await fixture();
  // Whoever can replace the archive can replace its checksum: the signature is what they cannot make.
  await f.tamper();
  const refused = await f.run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("not signed by OmniWarrant");
  expect(refused.out).not.toContain("Checked the SHA-256");
  await expectNothingInstalled(f);
});

needsOpenssl3("installer checks the signature before it unpacks anything from the archive", async () => {
  const f = await fixture();
  // Not even an archive: if anything were unpacked first, tar would be what failed.
  await f.publish(Buffer.from("this is not an archive\n"));
  const refused = await f.run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("not signed by OmniWarrant");
  expect(refused.err).not.toContain("missing the executable");
  await expectNothingInstalled(f);
});

needsOpenssl3("installer refuses a signature file that is not one signature on one line", async () => {
  const f = await fixture();
  const genuine = (await readFile(f.signature, "utf8")).trim();
  const bad: [string, string][] = [
    ["an empty file", ""],
    ["a blank line", "\n"],
    ["words", "this is not a signature\n"],
    ["a signature cut short", `${genuine.slice(0, 40)}\n`],
    ["a signature with something after it", `${genuine} and more\n`],
    ["two signatures", `${genuine}\n${genuine}\n`],
    ["a signature and a blank line", `${genuine}\n\n`],
    ["a signature of the right length that is not base64", `${"!".repeat(86)}==\n`],
    ["an HTML page", "<html><body>Not Found</body></html>\n"],
  ];
  for (const [what, text] of bad) {
    await f.writeSignature(text);
    const refused = await f.run();
    expect(refused.code, what).not.toBe(0);
    expect(refused.err, what).toContain("Invalid release signature file");
    await expectNothingInstalled(f);
  }
  // The signature itself was good: with it back, the same fixture installs.
  await f.writeSignature(`${genuine}\n`);
  expect((await f.run()).code).toBe(0);
});

needsOpenssl3("installer accepts a release signed by any one of the keys built into it", async () => {
  const both = `${stranger.publicKey} ${release.publicKey}`;
  const f = await fixture({ keys: both });
  expect((await f.run()).code).toBe(0);
  // Signed by a key that is not in the list, it is still refused.
  const g = await fixture({ keys: both });
  await g.signWith(makeKey().privateKey);
  expect((await g.run()).err).toContain("not signed by OmniWarrant");
});

needsPosix("installer stops before it downloads anything while no release key is built into it", async () => {
  const f = await fixture({ keys: "" });
  const refused = await f.run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("no OmniWarrant release signing key");
  expect(refused.err).toContain("nothing was downloaded");
  // The network was never asked, and nothing was written.
  expect(await f.urls()).toEqual([]);
  expect((await f.run(["--version", "2.1.1", "--install-dir", join(f.root, "bin")])).err).toContain("no OmniWarrant release signing key");
  expect(await stat(join(f.root, "bin")).catch(() => undefined)).toBeUndefined();
  await expectNothingInstalled(f);
});

needsPosix("installer refuses a built-in key that is not an Ed25519 public key, before it downloads anything", async () => {
  const other = (type: "rsa" | "x25519") => (type === "rsa" ? generateKeyPairSync("rsa", { modulusLength: 2048 }) : generateKeyPairSync("x25519"))
    .publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const cut = release.publicKey.slice(0, -4) + "=";
  // Not a key at all, a key of another kind (RSA, and X25519, which looks like Ed25519 but is not), a damaged one, and a good key kept company by a bad one.
  for (const keys of ["not-a-key", other("rsa"), other("x25519"), cut, `${release.publicKey} not-a-key`, `${release.publicKey}A`, `${release.publicKey} ${release.publicKey.replace("MCowBQYDK2VwAyEA", "MCowBQYDK2VwAyEB")}`]) {
    const f = await fixture({ keys });
    const refused = await f.run();
    expect(refused.code, keys).not.toBe(0);
    expect(refused.err, keys).toContain("not an Ed25519 public key");
    expect(await f.urls(), keys).toEqual([]);
    await expectNothingInstalled(f);
  }
});

needsPosix("installer says so, and downloads nothing, when the openssl on this computer is too old to check a signature", async () => {
  const linux = await fixture({ os: "Linux", arch: "x86_64", openssl: "old" });
  const refused = await linux.run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("LibreSSL 3.3.6");
  expect(refused.err).toContain("cannot check Ed25519 signatures");
  expect(refused.err).toContain("OpenSSL 3 or newer");
  expect(refused.err).toContain("on Linux: update your openssl package");
  expect(refused.err).toContain("nothing was downloaded");
  expect(await linux.urls()).toEqual([]);
  await expectNothingInstalled(linux);
  // On a Mac it says how to get one.
  const mac = await fixture({ os: "Darwin", arch: "arm64", openssl: "old" });
  const macRefused = await mac.run();
  expect(macRefused.code).not.toBe(0);
  expect(macRefused.err).toContain("brew install openssl@3");
  expect(await mac.urls()).toEqual([]);
  await expectNothingInstalled(mac);
});

needsPosix("installer does not trust an openssl that says every signature is good", async () => {
  const f = await fixture({ os: "Linux", arch: "x86_64", openssl: "liar" });
  // The tampered release carries a signature nobody made, and a checksum that matches it.
  await f.tamper();
  await f.writeSignature(`${"A".repeat(86)}==\n`);
  const refused = await f.run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("cannot check Ed25519 signatures");
  expect(refused.err).toContain("OpenSSL 3.0.0 (liar)");
  expect(await f.urls()).toEqual([]);
  await expectNothingInstalled(f);
});

needsPosix("installer asks for OpenSSL 3, and downloads nothing, when there is no openssl at all", async () => {
  for (const [os, hint] of [["Linux", "on Linux: update your openssl package"], ["Darwin", "brew install openssl@3"]] as const) {
    const f = await fixture({ os, openssl: "missing" });
    const refused = await f.run();
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("openssl was not found");
    expect(refused.err).toContain("OpenSSL 3 or newer is needed");
    expect(refused.err).toContain(hint);
    expect(await f.urls()).toEqual([]);
    await expectNothingInstalled(f);
  }
});

needsOpenssl3("on a Mac the installer uses Homebrew's OpenSSL 3 when the openssl on the PATH is too old", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-installer-brew-")); roots.push(root);
  const brewed = join(root, "openssl");
  await script(brewed, `#!/bin/sh\nexec '${openssl3}' "$@"\n`);
  const mac = await fixture({ os: "Darwin", arch: "arm64", openssl: "old", brew: `${join(root, "no-such-openssl")} ${brewed}` });
  const installed = await mac.run();
  expect(installed.code).toBe(0);
  expect(installed.out).toContain("Checked the SHA-256 and the OmniWarrant signature");
  // With the stand-in only, a Mac whose Homebrew has no OpenSSL 3 is told how to get it.
  const without = await fixture({ os: "Darwin", arch: "arm64", openssl: "old", brew: join(root, "no-such-openssl") });
  expect((await without.run()).err).toContain("brew install openssl@3");
  // And Linux never goes looking in Homebrew's folders: the stand-in on its PATH is all it has.
  const linux = await fixture({ os: "Linux", arch: "x86_64", openssl: "old", brew: brewed });
  expect((await linux.run()).err).toContain("cannot check Ed25519 signatures");
});

test("the installer's self-test is the RFC 8032 test vector: the signature is good for its message and for no other", async () => {
  const text = await readFile(installer, "utf8");
  const key = /^selftest_key='(.*)'$/m.exec(text)?.[1];
  const signature = /^selftest_signature='(.*)'$/m.exec(text)?.[1];
  expect(key).toBeDefined();
  expect(signature).toBeDefined();
  const publicKey = createPublicKey({ key: Buffer.from(key!, "base64"), format: "der", type: "spki" });
  expect(publicKey.asymmetricKeyType).toBe("ed25519");
  // The public key of RFC 8032, section 7.1, test 2, with its signature of the one-byte message "r". The installer checks
  // that an openssl accepts it for "r" and refuses it for any other message ("q" is the one it uses).
  expect(Buffer.from(key!, "base64").subarray(-32).toString("hex")).toBe("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
  expect(verify(null, Buffer.from("r"), publicKey, Buffer.from(signature!, "base64"))).toBe(true);
  expect(verify(null, Buffer.from("q"), publicKey, Buffer.from(signature!, "base64"))).toBe(false);
});

// This one needs no more than a shell: the installer stops before it looks for anything else, so it also runs where
// the only shell is the one that comes with Git for Windows.
const shell = Bun.which("sh");
test.skipIf(!shell)("the installer stops before it downloads anything while no release repository is set", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-installer-empty-")); roots.push(root);
  const empty = await installerWith(root, { repository: "", keys: release.publicKey });
  const run = async (...args: string[]) => {
    const child = Bun.spawn([shell!, empty, ...args], { env: { ...process.env, HOME: root }, stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, out, err };
  };
  const refused = await run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("No release has been published yet");
  expect(refused.err).toContain("nothing was downloaded");
  // Neither a version nor a directory changes that, and nothing is written.
  expect((await run("--version", "2.1.1", "--install-dir", join(root, "bin"))).err).toContain("No release has been published yet");
  expect(await stat(join(root, "bin")).catch(() => undefined)).toBeUndefined();
  expect(await stat(join(root, ".local")).catch(() => undefined)).toBeUndefined();
  // Asking for help still works.
  const help = await run("--help");
  expect(help.code).toBe(0);
  expect(help.out).toContain("Usage: install.sh");
});
