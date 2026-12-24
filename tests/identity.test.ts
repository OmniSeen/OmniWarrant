import { afterEach, expect, spyOn, test } from "bun:test";
import { createPublicKey } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { getDashboardStatus, runDashboard, stopDashboard } from "../src/cli/dashboard";
import { LocalWorkspace } from "../src/core/workspace";
import { DOCS_URL, IMAGE_REGISTRY, RELEASE_KEYS, RELEASE_REPOSITORY, SOURCE_URL, projectLinks, releaseSource } from "../src/shared/identity";
import { formatFingerprint, updateSummary, type UpdateView } from "../src/shared/updates";
import { isReleaseKey, keyFingerprint } from "../src/core/updates";

const root = resolve(import.meta.dir, "..");

// The words this file forbids are put together from pieces, so the file that forbids them does not contain them.
const brand = ["open", "hack"].join("");
const forbidden = [new RegExp(`${brand}\\.com`, "i"), new RegExp(`${brand}ai`, "i")];
// OpenHack's release key, kept only as the SHA-256 of its bytes. OmniWarrant must never accept what it signed.
const THEIR_KEY_FINGERPRINT = "bd8bf35cf0b200d9cae97b0d225fe49905f3b6e481f180f57c4dc895733a45ca";
/**
 * Files that name OpenHack's repository on purpose: they record where the code came from. tests/docs.test.ts
 * writes the same words only to keep them out of the project's documents.
 */
const PROVENANCE = new Set(["NOTICE.md", "ORIGINE.md", "tests/docs.test.ts"]);

/** Every file the repository holds or is about to hold, without anything git ignores. */
function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
  if (listed.exitCode === 0) return new TextDecoder().decode(listed.stdout).split("\0").filter(Boolean);
  // Without git (an exported copy): walk the folders that hold code and text.
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!["node_modules", "dist", ".git", ".venv", "__pycache__", ".pytest_cache"].includes(entry.name)) walk(path); }
      else if (entry.isFile()) found.push(path);
    }
  };
  walk("");
  return found;
}
/** A file's text, or undefined for a binary file or one that is gone. */
function textOf(file: string): string | undefined {
  try {
    const bytes = readFileSync(join(root, file));
    return bytes.subarray(0, 8000).includes(0) ? undefined : bytes.toString("latin1");
  } catch { return undefined; }
}

test("no address of an OpenHack service is left anywhere in the repository", () => {
  const found: string[] = [];
  for (const file of repositoryFiles()) {
    if (PROVENANCE.has(file)) continue;
    const text = textOf(file);
    if (text === undefined) continue;
    for (const pattern of forbidden) if (pattern.test(text)) found.push(`${file}: ${pattern.source}`);
  }
  expect(found).toEqual([]);
});

test("OpenHack's release key is not built in anywhere, and a key built in is a real Ed25519 key", () => {
  const seen: string[] = [];
  for (const file of repositoryFiles()) {
    const text = textOf(file);
    if (text === undefined) continue;
    // Every Ed25519 public key written as base64 DER starts the same way.
    for (const match of text.matchAll(/MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=/g)) seen.push(`${file}: ${keyFingerprint(match[0])}`);
  }
  expect(seen.filter(entry => entry.endsWith(THEIR_KEY_FINGERPRINT))).toEqual([]);
  expect(RELEASE_KEYS.map(keyFingerprint)).not.toContain(THEIR_KEY_FINGERPRINT);
  for (const key of RELEASE_KEYS) {
    expect(isReleaseKey(key)).toBe(true);
    expect(createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }).asymmetricKeyType).toBe("ed25519");
  }
  // The fingerprint above is theirs: the key it came from, written in two pieces so this file does not hold it whole.
  expect(keyFingerprint(["MCowBQYDK2VwAyEA", "Myg0ZNrxS78cH/YhLpaKmCkIfi85E2p3Nf7ds8QrelI="].join(""))).toBe(THEIR_KEY_FINGERPRINT);
});

test("what the owner supplies in the identity module is well formed", () => {
  // Empty is allowed, and means the feature stays off. A value that is set must be usable.
  expect(() => releaseSource(RELEASE_REPOSITORY)).not.toThrow();
  if (IMAGE_REGISTRY !== undefined) expect(IMAGE_REGISTRY).toMatch(/^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-z0-9._-]+)+$/);
  // A link that is set must be one the sidebar will actually show.
  expect(projectLinks(DOCS_URL, SOURCE_URL)).toHaveLength([DOCS_URL, SOURCE_URL].filter(link => link !== undefined).length);
});

test("the installer and the updater name the same release repository, or both name none", () => {
  const installer = readFileSync(join(root, "install.sh"), "utf8");
  const named = /^release_repository='(.*)'$/m.exec(installer)?.[1];
  expect(named).toBeDefined();
  expect(named).toBe(RELEASE_REPOSITORY ?? "");
});

test("the installer and the updater trust the same release keys, or both trust none", () => {
  const installer = readFileSync(join(root, "install.sh"), "utf8");
  const named = /^release_keys='(.*)'$/m.exec(installer)?.[1];
  expect(named).toBeDefined();
  // The installer keeps them as one text, separated by spaces: the same keys, whatever the order.
  expect(named!.split(" ").filter(Boolean).sort()).toEqual([...RELEASE_KEYS].sort());
});

test("a release repository is a plain owner/name, so a typo cannot become another host or path", () => {
  expect(releaseSource(undefined)).toBeUndefined();
  expect(releaseSource("example-owner/example-repo")).toEqual({
    repository: "example-owner/example-repo",
    latestUrl: "https://api.github.com/repos/example-owner/example-repo/releases/latest",
    downloadBase: "https://github.com/example-owner/example-repo/releases/download",
  });
  expect(releaseSource("a/b.c_d-e")?.repository).toBe("a/b.c_d-e");
  for (const bad of ["", "owner", "owner/", "/repo", "owner/repo/extra", "../repo", "owner/..", "owner/.", "-owner/repo", "owner-/repo", "own er/repo", "owner/re po",
    "https://github.com/owner/repo", "owner/repo?x=1", "owner/repo#x", "owner\\repo", "owner/repo\n", "evil.example/owner/repo", "o@evil.example/repo"]) {
    expect(() => releaseSource(bad)).toThrow("owner/name");
  }
});

test("the sidebar shows a documentation or source link only when one is set, and only over https", () => {
  expect(projectLinks(undefined, undefined)).toEqual([]);
  expect(projectLinks("https://docs.example.test/", "https://example.test/source")).toEqual([
    { kind: "docs", label: "Docs", href: "https://docs.example.test/" },
    { kind: "source", label: "Source code", href: "https://example.test/source" },
  ]);
  expect(projectLinks("http://docs.example.test/", "javascript:alert(1)")).toEqual([]);
  expect(projectLinks("", "ftp://example.test/")).toEqual([]);
});

const baseView: UpdateView = { current: "2.1.0", available: false, configured: false, keys: [], canInstall: false, automatic: false, state: "idle" };

test("Settings says where updates come from and which key signs them, or that there is neither", () => {
  expect(updateSummary(undefined)).toEqual({ status: "", source: "None", keys: [] });
  const off = updateSummary({ ...baseView, reason: "Updates are off: this copy has no signing key yet." });
  expect(off).toEqual({ status: "Updates are off: this copy has no signing key yet.", source: "None", keys: [] });
  const fingerprint = "ab".repeat(32);
  const ready: UpdateView = { ...baseView, configured: true, repository: "example-owner/example-repo", keys: [fingerprint], canInstall: true };
  expect(updateSummary(ready)).toEqual({ status: "", source: "github.com/example-owner/example-repo", keys: [formatFingerprint(fingerprint)] });
  expect(updateSummary({ ...ready, latest: "2.1.0" }).status).toBe("You have the newest version.");
  expect(updateSummary({ ...ready, latest: "2.2.0", available: true }).status).toBe("Version 2.2.0 is available.");
  expect(updateSummary({ ...ready, latest: "2.2.0", available: true, canInstall: false, reason: "This copy runs from source. Update it with git." }).status)
    .toBe("Version 2.2.0 is available. This copy runs from source. Update it with git.");
  expect(updateSummary({ ...ready, latest: "2.2.0", available: true }, "2.2.0").status).toBe("Updating to 2.2.0…");
  // A fingerprint is shown in groups of eight so two can be compared by eye.
  expect(formatFingerprint(fingerprint)).toBe(Array.from({ length: 8 }, () => "abababab").join(" "));
});

const roots: string[] = [];
const stopping: { workspace: LocalWorkspace; port: number }[] = [];
afterEach(async () => {
  for (const item of stopping.splice(0)) await stopDashboard(item.workspace, item.port).catch(() => {});
  await Promise.all(roots.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

test("starting the dashboard and using it makes no request to anything outside this machine", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-quiet-")));
  roots.push(home);
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("probe") });
  const port = probe.port!;
  probe.stop(true);
  const real = globalThis.fetch;
  const warned = spyOn(console, "error").mockImplementation(() => {});
  const outside: string[] = [];
  // The old switch for the hosted account does nothing any more.
  const switched = process.env.OMNIWARRANT_ACCOUNT;
  process.env.OMNIWARRANT_ACCOUNT = "1";
  // Only this machine may be reached: anything else is recorded and refused.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return real(input, init);
    outside.push(url.href);
    throw new Error("No outbound request is allowed in this test.");
  }) as typeof fetch;
  try {
    // A settings file from an earlier build, with the retired setting, and the person's choice left at its default.
    await writeFile(join(home, "settings.json"), JSON.stringify({ provider: "openai", model: "gpt-5-mini", workers: 4, steps: 20, context: "", port, telemetry: true }));
    const workspace = new LocalWorkspace({ home });
    await runDashboard(workspace, port, true);
    stopping.push({ workspace, port });
    expect((await getDashboardStatus(workspace, port)).state).toBe("running");
    const base = `http://127.0.0.1:${port}/api`;
    // The dashboard answers its owner: the way `omniwarrant` asks is the token of the state file (src/server/session.ts).
    const { token } = JSON.parse(await readFile(join(home, `dashboard-${port}.json`), "utf8")) as { token: string };
    const owner = { headers: { "X-OmniWarrant-Token": token } };
    for (const path of ["/health", "/settings", "/update", "/scans", "/findings", "/pentests"]) expect((await fetch(base + path, owner)).status).toBe(200);
    // Nothing of OpenHack's, or of any hosted account, is served any more.
    for (const path of ["/account", "/account/sign-in", "/telemetry", "/mailbox"]) expect((await fetch(base + path, owner)).status).toBe(404);
    const update = (await (await fetch(`${base}/update`, owner)).json() as { update: UpdateView }).update;
    expect(update.automatic).toBe(false);
    expect(update.available).toBe(false);
  } finally {
    globalThis.fetch = real; warned.mockRestore();
    if (switched === undefined) delete process.env.OMNIWARRANT_ACCOUNT; else process.env.OMNIWARRANT_ACCOUNT = switched;
  }
  expect(outside).toEqual([]);
  // The retired setting in the saved file was dropped without a word.
  expect(warned.mock.calls.map(call => String(call[0])).filter(text => text.includes("saved setting"))).toEqual([]);
});

test("what belonged to OpenHack's hosted services is gone from the repository", () => {
  for (const gone of ["src/core/telemetry.ts", "src/core/account.ts", "src/shared/account.ts", "web/src/components/OmniWarrantAccount.tsx", "web/src/pages/ProPage.tsx", "web/public/pro", "deploy"]) {
    expect(existsSync(join(root, gone)), gone).toBe(false);
  }
  const everything = repositoryFiles().map(file => relative(root, join(root, file)).replaceAll("\\", "/"));
  expect(everything.filter(file => file.startsWith("deploy/") || file.startsWith("web/public/pro/"))).toEqual([]);
});
