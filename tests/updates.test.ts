import { afterEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Updater, automaticChecksOn, keyFingerprint, newer, releaseTarget, signedByOmniWarrant, signedMessage, signingKey } from "../src/core/updates";
import { startDashboard, type DashboardWorkspace } from "../src/server";
import { needsPosix } from "./platform";

const roots: string[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

// A key made for these tests stands in for OmniWarrant's release key, and a made-up repository for its releases.
const testKey = generateKeyPairSync("ed25519");
const keys = [testKey.publicKey.export({ type: "spki", format: "der" }).toString("base64")];
const repository = "example-owner/example-repo";
const latestUrl = `https://api.github.com/repos/${repository}/releases/latest`;

// The tests below that use release() pack a .tar.gz with tar and install a shell-script "executable", so they need a POSIX system.
// The update of a Windows copy (a .zip, and a running program renamed aside) is in tests/updates-windows.test.ts.
/** A release archive whose "executable" is a script that prints its version, and a fake GitHub that serves it. */
async function release(version: string, options: { prints?: string; checksum?: string; signature?: "none" | "stranger" | "endless" } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-update-")));
  roots.push(root);
  const name = `omniwarrant-${version}-test-x64`;
  await mkdir(join(root, "build", name), { recursive: true });
  await writeFile(join(root, "build", name, "omniwarrant"), `#!/bin/sh\necho ${options.prints ?? version}\n`);
  for (const notice of ["LICENSE", "THIRD_PARTY_NOTICES.md", "BUN-LICENSE.md", "FONT-LICENSE.txt", "DEPENDENCY-LICENSES.txt"]) await writeFile(join(root, "build", name, notice), `${notice} for ${version}\n`);
  const packed = Bun.spawnSync(["tar", "-czf", join(root, "archive.tar.gz"), "-C", join(root, "build"), name]);
  expect(packed.exitCode).toBe(0);
  const archive = await readFile(join(root, "archive.tar.gz"));
  const sha = options.checksum ?? createHash("sha256").update(archive).digest("hex");
  const requests: string[] = [];
  let served = 0;
  const fake = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    if (url === latestUrl) return Response.json({ tag_name: `v${version}` });
    if (url.endsWith(`/v${version}/${name}.tar.gz`)) return new Response(archive, { headers: { "content-length": String(archive.byteLength) } });
    if (url.endsWith(`/v${version}/${name}.tar.gz.sha256`)) return new Response(`${sha}  ${name}.tar.gz\n`);
    if (url.endsWith(`/v${version}/${name}.tar.gz.sig`) && options.signature === "endless") {
      // A file that never ends, with no length announced: it must be dropped after a few bytes.
      return new Response(new ReadableStream<Uint8Array>({ pull(controller) { served += 65536; controller.enqueue(new Uint8Array(65536).fill(65)); } }));
    }
    if (url.endsWith(`/v${version}/${name}.tar.gz.sig`) && options.signature !== "none") {
      const signer = options.signature === "stranger" ? generateKeyPairSync("ed25519").privateKey : testKey.privateKey;
      return new Response(`${sign(null, signedMessage(`${name}.tar.gz`, sha), signer).toString("base64")}\n`);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const bin = join(root, "bin");
  await mkdir(bin);
  const execPath = join(bin, "omniwarrant");
  await writeFile(execPath, "#!/bin/sh\necho old\n");
  await chmod(execPath, 0o755);
  const home = join(root, "home");
  return { root, home, bin, execPath, fake, requests, served: () => served };
}

test("versions compare as numbers, and only stable releases count", () => {
  expect(newer("2.10.0", "2.9.9")).toBe(true);
  expect(newer("2.1.0", "2.1.0")).toBe(false);
  expect(newer("2.0.9", "2.1.0")).toBe(false);
  expect(newer("3.0.0-beta.1", "2.1.0")).toBe(false);
  expect(releaseTarget("darwin", "arm64")).toBe("darwin-arm64");
  expect(releaseTarget("win32", "x64")).toBe("windows-x64");
  expect(releaseTarget("freebsd", "x64")).toBeUndefined();
});

needsPosix("an update is downloaded, checked, and swapped in for the running executable", async () => {
  const app = await release("9.9.9");
  let restarted = 0;
  const updater = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys, automatic: async () => true, afterInstall: async () => { restarted++; } });
  const before = await updater.view();
  expect(before).toMatchObject({ current: "2.1.0", latest: "9.9.9", available: true, canInstall: true, state: "idle" });
  const after = await updater.install();
  expect(after.state).toBe("restarting");
  expect(restarted).toBe(1);
  expect(await readFile(app.execPath, "utf8")).toContain("echo 9.9.9");
  expect(await readFile(join(app.bin, "omniwarrant-licenses", "LICENSE"), "utf8")).toBe("LICENSE for 9.9.9\n");
  // Nothing staged is left beside the executable.
  expect((await readdir(app.bin)).sort()).toEqual(["omniwarrant", "omniwarrant-licenses"]);
});

needsPosix("a download that does not match its checksum changes nothing", async () => {
  const app = await release("9.9.9", { checksum: "0".repeat(64) });
  const updater = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys });
  await expect(updater.install()).rejects.toThrow("did not match its published checksum");
  expect(await readFile(app.execPath, "utf8")).toContain("echo old");
  expect(await readdir(app.bin)).toEqual(["omniwarrant"]);
  expect((await updater.view()).state).toBe("failed");
});

needsPosix("a release OmniWarrant did not sign is not installed, even when its checksum matches", async () => {
  // Someone able to publish a release can publish a matching checksum beside it, but cannot sign it.
  for (const signature of ["none", "stranger"] as const) {
    const app = await release("9.9.9", { signature });
    const updater = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys });
    await expect(updater.install()).rejects.toThrow(signature === "none" ? "has no OmniWarrant signature" : "is not signed by OmniWarrant");
    expect(await readFile(app.execPath, "utf8")).toContain("echo old");
    expect(await readdir(app.bin)).toEqual(["omniwarrant"]);
  }
  // A signature is for one archive: it does not carry over to another name or another file.
  const digest = "a".repeat(64);
  const signature = sign(null, signedMessage("omniwarrant-9.9.9-test-x64.tar.gz", digest), testKey.privateKey).toString("base64");
  expect(signedByOmniWarrant("omniwarrant-9.9.9-test-x64.tar.gz", digest, signature, keys)).toBe(true);
  expect(signedByOmniWarrant("omniwarrant-9.9.8-test-x64.tar.gz", digest, signature, keys)).toBe(false);
  expect(signedByOmniWarrant("omniwarrant-9.9.9-test-x64.tar.gz", "b".repeat(64), signature, keys)).toBe(false);
  expect(signedByOmniWarrant("omniwarrant-9.9.9-test-x64.tar.gz", digest, signature)).toBe(false);
  expect(signedByOmniWarrant("omniwarrant-9.9.9-test-x64.tar.gz", digest, "not a signature", keys)).toBe(false);
});

needsPosix("an oversized signature file is dropped instead of being read into memory", async () => {
  const app = await release("9.9.9", { signature: "endless" });
  const updater = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys });
  await expect(updater.install()).rejects.toThrow("A release file is larger than expected.");
  expect(app.served()).toBeLessThan(1024 * 1024);
  expect(await readFile(app.execPath, "utf8")).toContain("echo old");
});

needsPosix("a download that reports another version is not installed", async () => {
  const app = await release("9.9.9", { prints: "1.0.0" });
  const updater = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys });
  await expect(updater.install()).rejects.toThrow("did not start on this system");
  expect(await readFile(app.execPath, "utf8")).toContain("echo old");
});

needsPosix("the newest version is not installed again, and a source checkout is never replaced", async () => {
  const app = await release("2.1.0");
  const current = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys });
  expect((await current.view()).available).toBe(false);
  await expect(current.install()).rejects.toThrow("already up to date");
  const source = new Updater({ home: app.home, version: "2.0.0", standalone: false, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys, automatic: async () => true });
  expect(await source.view()).toMatchObject({ available: true, canInstall: false, reason: "This copy runs from source. Update it with git." });
  await expect(source.install()).rejects.toThrow("This copy runs from source. Update it with git.");
  expect(await readFile(app.execPath, "utf8")).toContain("echo old");
});

needsPosix("with automatic checks off nothing is asked until the person asks, and one answer is reused", async () => {
  const app = await release("9.9.9");
  const off = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys, automatic: async () => false });
  expect(await off.view()).toMatchObject({ available: false, automatic: false });
  expect(app.requests).toEqual([]);
  expect((await off.view({ check: true })).latest).toBe("9.9.9");
  expect(app.requests).toHaveLength(1);
  // A second copy reads the saved answer instead of asking again.
  const next = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys });
  expect((await next.view()).latest).toBe("9.9.9");
  expect(app.requests).toHaveLength(1);
});

needsPosix("a failed check says so and keeps the last known version", async () => {
  const app = await release("9.9.9");
  let down = false;
  const flaky = (async (input: RequestInfo | URL) => { if (down) throw new Error("fetch failed"); return app.fake(input); }) as typeof fetch;
  const updater = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: flaky, repository, keys, automatic: async () => true });
  expect((await updater.view()).latest).toBe("9.9.9");
  down = true;
  const view = await updater.view({ check: true });
  expect(view).toMatchObject({ latest: "9.9.9", available: true, error: "Could not check for updates. Check your connection and try again." });
});

test("the dashboard reports, checks and starts an update, and refuses while work is running", async () => {
  const calls: string[] = [];
  const view = { current: "2.1.0", latest: "9.9.9", available: true, configured: true, repository, keys: [], canInstall: true, automatic: true, state: "idle" as const };
  const updater = { busy: false, view: async (options?: { check?: boolean }) => { calls.push(options?.check ? "check" : "view"); return view; }, install: async () => { calls.push("install"); return view; } };
  let active = 1;
  const server = startDashboard({ workspace: {} as DashboardWorkspace, port: 0, updater, lifecycle: { home: "/fixture", instanceId: "i", token: "t", activeScans: () => active, shutdown: async () => {} } });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}/api/update`;
  // This dashboard has an owner (its lifecycle token "t"): the API answers the owner only (tests/dashboard-session.test.ts).
  const owner = { "X-OmniWarrant-Token": "t" };
  const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard", ...owner };
  expect(await fetch(url, { headers: owner }).then(response => response.json())).toEqual({ update: view });
  expect((await fetch(`${url}/check`, { method: "POST", headers, body: "{}" })).status).toBe(200);
  const refused = await fetch(`${url}/install`, { method: "POST", headers, body: "{}" });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "A scan or pentest is running. Update when it finishes." });
  expect(calls).not.toContain("install");
  active = 0;
  expect((await fetch(`${url}/install`, { method: "POST", headers, body: "{}" })).status).toBe(202);
  expect(calls).toContain("install");
  // Like every other change, it is refused without the dashboard's own header.
  expect((await fetch(`${url}/install`, { method: "POST", headers: { "Content-Type": "application/json", ...owner }, body: "{}" })).status).toBe(403);
  const bare = startDashboard({ workspace: {} as DashboardWorkspace, port: 0 });
  servers.push(bare);
  expect((await fetch(`http://127.0.0.1:${bare.port}/api/update`)).status).toBe(404);
});

test("nothing new starts in the dashboard while an update is installing", async () => {
  const view = { current: "2.1.0", latest: "9.9.9", available: true, configured: true, repository, keys: [], canInstall: true, automatic: true, state: "downloading" as const };
  const updater = { busy: true, view: async () => view, install: async () => view };
  let started = 0;
  const workspace = { startScan: async () => { started++; return {}; } } as unknown as DashboardWorkspace;
  const server = startDashboard({ workspace, port: 0, updater });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}/api`;
  const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
  // The restart that ends an update would stop a scan started now, so it is refused until then.
  const refused = await fetch(`${base}/scans`, { method: "POST", headers, body: JSON.stringify({ path: "/fixture" }) });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "OmniWarrant is updating. Try again when it has restarted." });
  expect(started).toBe(0);
  // Reading, and following the update itself, still work.
  expect((await fetch(`${base}/update`)).status).toBe(200);
  expect((await fetch(`${base}/health`)).status).not.toBe(409);
  updater.busy = false;
  expect((await fetch(`${base}/scans`, { method: "POST", headers, body: JSON.stringify({ path: "/fixture" }) })).status).not.toBe(409);
});

// What follows needs no archive, so it runs wherever the tests do.

/** A fake update source that answers with a newer version and records every request made to it. */
function feed() {
  const requests: string[] = [];
  const fake = (async (input: RequestInfo | URL) => { requests.push(String(input)); return Response.json({ tag_name: "v9.9.9" }); }) as typeof fetch;
  return { requests, fake };
}
async function emptyHome() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-update-home-")));
  roots.push(home);
  return home;
}
const standalone = { version: "2.1.0", standalone: true, target: "test-x64" } as const;

test("a copy with no release repository or no signing key asks nobody, even when asked to check", async () => {
  const cases = [
    { options: { repository: undefined, keys: [] }, missing: "no release repository and no signing key", shown: [] },
    { options: { repository, keys: [] }, missing: "no signing key", shown: [] },
    { options: { repository: undefined, keys }, missing: "no release repository", shown: [keyFingerprint(keys[0]!)] },
    // A key that is not an Ed25519 public key can verify nothing, so it does not count.
    { options: { repository, keys: ["not a key", Buffer.from("plainly not a key").toString("base64")] }, missing: "no signing key", shown: [] },
  ];
  for (const { options, missing, shown } of cases) {
    const source = feed();
    const updater = new Updater({ home: await emptyHome(), ...standalone, fetch: source.fake, automatic: async () => true, ...options });
    const view = await updater.view({ check: true });
    expect(view).toMatchObject({ configured: false, available: false, canInstall: false, keys: shown });
    expect(view.latest).toBeUndefined();
    expect(view.reason).toContain(`Updates are off: this copy of OmniWarrant has ${missing} yet`);
    await expect(updater.install()).rejects.toThrow("Updates are off");
    expect(source.requests).toEqual([]);
  }
});

test("automatic checks are off unless the person turns them on, and the key is shown as its fingerprint", async () => {
  const source = feed();
  const updater = new Updater({ home: await emptyHome(), ...standalone, fetch: source.fake, repository, keys });
  const idle = await updater.view();
  expect(idle).toMatchObject({ configured: true, repository, keys: [keyFingerprint(keys[0]!)], automatic: false, available: false });
  expect(keyFingerprint(keys[0]!)).toBe(createHash("sha256").update(Buffer.from(keys[0]!, "base64")).digest("hex"));
  expect(source.requests).toEqual([]);
  // The person asks: one request, to the repository's own address and nowhere else.
  expect(await updater.view({ check: true })).toMatchObject({ latest: "9.9.9", available: true });
  expect(source.requests).toEqual([latestUrl]);
  // Turned on, the answer is refreshed when it is old and reused while it is fresh.
  const on = feed();
  const watching = new Updater({ home: await emptyHome(), ...standalone, fetch: on.fake, repository, keys, automatic: async () => true });
  expect((await watching.view()).latest).toBe("9.9.9");
  await watching.view();
  expect(on.requests).toEqual([latestUrl]);
  // A setting that cannot be read counts as no.
  const unreadable = feed();
  const broken = new Updater({ home: await emptyHome(), ...standalone, fetch: unreadable.fake, repository, keys, automatic: async () => { throw new Error("unreadable"); } });
  expect(await broken.view()).toMatchObject({ automatic: false, available: false });
  expect(unreadable.requests).toEqual([]);
});

test("the setting and the environment decide whether OmniWarrant checks on its own", () => {
  expect(automaticChecksOn(undefined, {})).toBe(false);
  expect(automaticChecksOn(false, {})).toBe(false);
  expect(automaticChecksOn(true, {})).toBe(true);
  expect(automaticChecksOn(true, { OMNIWARRANT_NO_UPDATE_CHECK: "1" })).toBe(false);
});

test("an answer is trusted only for the repository it came from", async () => {
  const stamp = new Date().toISOString();
  const saved = [
    [{ checkedAt: stamp, latest: "9.9.9" }, undefined],
    [{ checkedAt: stamp, latest: "9.9.9", repository: "someone-else/other-repo" }, undefined],
    [{ checkedAt: stamp, latest: "9.9.9", repository }, "9.9.9"],
  ] as const;
  for (const [file, expected] of saved) {
    const home = await emptyHome();
    await writeFile(join(home, "updates.json"), JSON.stringify(file), { mode: 0o600 });
    const source = feed();
    const view = await new Updater({ home, ...standalone, fetch: source.fake, repository, keys }).view();
    expect(view.latest).toBe(expected);
    expect(source.requests).toEqual([]);
  }
  // Nothing saved is read at all by a copy that has no repository: it has nothing to compare it with.
  const home = await emptyHome();
  await writeFile(join(home, "updates.json"), JSON.stringify({ checkedAt: stamp, latest: "9.9.9", repository }), { mode: 0o600 });
  expect((await new Updater({ home, ...standalone, repository: undefined, keys }).view()).latest).toBeUndefined();
});

// "Signed version" in Settings (X5): an update's signature is checked when it is installed, and OmniWarrant keeps a note of that
// for the executable it installed. The note says nothing about any other executable.

const noteAt = "2026-12-20T10:30:00.000Z";
const digestOfText = (text: string) => createHash("sha256").update(text).digest("hex");

/** A data folder holding the note an update leaves, and the executable that update installed (the note is written by hand, so this runs on every system). */
async function installedCopy(executable = "the executable of 9.9.9") {
  const root = await emptyHome();
  const execPath = join(root, "omniwarrant");
  const home = join(root, "home");
  await mkdir(home);
  await writeFile(execPath, executable);
  const note = { version: "9.9.9", key: keyFingerprint(keys[0]!), executable: digestOfText(executable), at: noteAt };
  await writeFile(join(home, "installed-update.json"), JSON.stringify(note), { mode: 0o600 });
  return { home, execPath, note };
}
const copyRunning = (copy: { home: string; execPath: string }, options: Partial<ConstructorParameters<typeof Updater>[0]> = {}) =>
  new Updater({ home: copy.home, execPath: copy.execPath, version: "9.9.9", standalone: true, target: "test-x64", fetch: feed().fake, repository, keys, ...options });

test("the key that signed a release is the one named, among several", () => {
  const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const archive = "omniwarrant-9.9.9-test-x64.tar.gz";
  const digest = "a".repeat(64);
  const signature = sign(null, signedMessage(archive, digest), testKey.privateKey).toString("base64");
  expect(signingKey(archive, digest, signature, [other, keys[0]!])).toBe(keys[0]!);
  expect(signingKey(archive, digest, signature, [keys[0]!, other])).toBe(keys[0]!);
  expect(signingKey(archive, digest, signature, [other])).toBeUndefined();
  expect(signingKey(archive, digest, signature, [])).toBeUndefined();
  expect(signingKey(archive, digest, "not a signature", keys)).toBeUndefined();
  expect(signingKey("omniwarrant-9.9.8-test-x64.tar.gz", digest, signature, keys)).toBeUndefined();
});

test("a copy whose executable is the one an update installed shows that the update's signature was checked", async () => {
  const copy = await installedCopy();
  const source = feed();
  const view = await copyRunning(copy, { fetch: source.fake }).view();
  expect(view.verified).toEqual({ version: "9.9.9", key: keyFingerprint(keys[0]!), at: noteAt });
  // The note is read from disk: nobody is asked anything.
  expect(source.requests).toEqual([]);
});

test("the note is not claimed for another version, another executable, a source checkout or a copy with nothing to check against", async () => {
  const copy = await installedCopy();
  expect((await copyRunning(copy, { version: "9.9.8" }).view()).verified).toBeUndefined();
  expect((await copyRunning(copy, { version: "10.0.0" }).view()).verified).toBeUndefined();
  expect((await copyRunning(copy, { standalone: false }).view()).verified).toBeUndefined();
  expect((await copyRunning(copy, { keys: [] }).view()).verified).toBeUndefined();
  expect((await copyRunning(copy, { repository: undefined }).view()).verified).toBeUndefined();
  expect((await copyRunning({ home: await emptyHome(), execPath: copy.execPath }).view()).verified).toBeUndefined();
  // Same version number, other bytes: the executable was replaced after the update, so it is not the one that was checked.
  await writeFile(copy.execPath, "the executable of 9.9.9, replaced");
  expect((await copyRunning(copy).view()).verified).toBeUndefined();
  // And one that cannot be read is not claimed either.
  await rm(copy.execPath);
  expect((await copyRunning(copy).view()).verified).toBeUndefined();
});

test("a note that is not exactly what the app writes is ignored", async () => {
  const copy = await installedCopy();
  const digest = copy.note.executable;
  const bad: unknown[] = [
    "not json at all", "[]", "null", "{}",
    { ...copy.note, extra: true },
    { ...copy.note, version: "9.9.9-beta.1" },
    { ...copy.note, key: "ab" },
    { ...copy.note, key: "AB".repeat(32) },
    { ...copy.note, executable: digest.slice(1) },
    { ...copy.note, at: "yesterday" },
    { ...copy.note, at: 1760000000000 },
    "x".repeat(5000),
  ];
  for (const note of bad) {
    await writeFile(join(copy.home, "installed-update.json"), typeof note === "string" ? note : JSON.stringify(note), { mode: 0o600 });
    expect((await copyRunning(copy).view()).verified, JSON.stringify(note).slice(0, 80)).toBeUndefined();
  }
  // The right note still works afterwards.
  await writeFile(join(copy.home, "installed-update.json"), JSON.stringify(copy.note), { mode: 0o600 });
  expect((await copyRunning(copy).view()).verified?.version).toBe("9.9.9");
});

needsPosix("an update that OmniWarrant installs is remembered as signed, for the executable it installed and no other", async () => {
  const app = await release("9.9.9");
  const options = { home: app.home, standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys } as const;
  const updater = new Updater({ ...options, version: "2.1.0" });
  expect((await updater.view()).verified).toBeUndefined();
  await updater.install();
  // The copy that is still running is the old one, and does not claim the new one's check.
  expect((await updater.view()).verified).toBeUndefined();
  // The next start is the new version running the executable that was installed.
  const view = await new Updater({ ...options, version: "9.9.9" }).view();
  expect(view.verified).toMatchObject({ version: "9.9.9", key: keyFingerprint(keys[0]!) });
  expect(Math.abs(Date.now() - Date.parse(view.verified!.at))).toBeLessThan(5 * 60_000);
  // The note is four plain facts: no path, no signature, no key.
  const note = JSON.parse(await readFile(join(app.home, "installed-update.json"), "utf8")) as Record<string, string>;
  expect(Object.keys(note).sort()).toEqual(["at", "executable", "key", "version"]);
  expect(note.executable).toBe(createHash("sha256").update(await readFile(app.execPath)).digest("hex"));
  expect(JSON.stringify(note)).not.toContain(keys[0]!);
  // Another executable under the same version number is not the one whose signature was checked.
  await writeFile(app.execPath, "#!/bin/sh\necho 9.9.9\n# changed afterwards\n");
  expect((await new Updater({ ...options, version: "9.9.9" }).view()).verified).toBeUndefined();
});

needsPosix("an update that is refused leaves no note, so nothing it did not check is shown as signed", async () => {
  const refused = [{ checksum: "0".repeat(64) }, { signature: "none" }, { signature: "stranger" }, { prints: "1.0.0" }] as const;
  for (const options of refused) {
    const app = await release("9.9.9", options);
    const updater = new Updater({ home: app.home, version: "2.1.0", standalone: true, execPath: app.execPath, target: "test-x64", fetch: app.fake, repository, keys });
    await expect(updater.install()).rejects.toThrow();
    expect(await readdir(app.home)).not.toContain("installed-update.json");
  }
});
