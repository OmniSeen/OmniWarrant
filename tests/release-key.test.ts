import { afterEach, expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { keyFingerprint, signedByOmniWarrant, signedMessage } from "../src/core/updates";

const repository = resolve(import.meta.dir, "..");
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function folder() { const root = await mkdtemp(join(tmpdir(), "omniwarrant-release-key-")); roots.push(root); return root; }
async function makeKey(...args: string[]) {
  const child = Bun.spawn([Bun.which("bun")!, join(repository, "scripts/release-key.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, out, err };
}

test("the release key tool writes the private key outside the repository and prints only the public key", async () => {
  const file = join(await folder(), "keys", "release.pem");
  const made = await makeKey(file);
  expect(made.code).toBe(0);
  const pem = await readFile(file, "utf8");
  expect(pem).toContain("BEGIN PRIVATE KEY");
  // The private key is never printed, and the key printed is the public half of the file.
  expect(made.out).not.toContain("PRIVATE KEY");
  const printed = /^ {2}(MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=)$/m.exec(made.out)?.[1];
  expect(printed).toBeDefined();
  const derived = createPublicKey(createPrivateKey(pem)).export({ type: "spki", format: "der" }).toString("base64");
  expect(printed).toBe(derived);
  expect(made.out).toContain(`Fingerprint (SHA-256): ${keyFingerprint(printed!)}`);
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  // What it signs is accepted by the public key it printed, for that archive and digest only.
  const digest = "c".repeat(64);
  const signature = sign(null, signedMessage("omniwarrant-9.9.9-test-x64.tar.gz", digest), createPrivateKey(pem)).toString("base64");
  expect(signedByOmniWarrant("omniwarrant-9.9.9-test-x64.tar.gz", digest, signature, [printed!])).toBe(true);
  expect(signedByOmniWarrant("omniwarrant-9.9.9-test-x64.tar.gz", "d".repeat(64), signature, [printed!])).toBe(false);
}, 30_000);

test("the release key tool never overwrites a key and never writes inside the repository", async () => {
  const root = await folder();
  const existing = join(root, "release.pem");
  await writeFile(existing, "an earlier key");
  const again = await makeKey(existing);
  expect(again.code).not.toBe(0);
  expect(again.err).toContain("already exists");
  expect(await readFile(existing, "utf8")).toBe("an earlier key");
  const inside = join(repository, "release-key-must-not-exist.pem");
  const refused = await makeKey(inside);
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("outside this repository");
  expect(await stat(inside).catch(() => undefined)).toBeUndefined();
  expect((await makeKey(join(repository, "scripts", "..", "also-inside.pem"))).code).not.toBe(0);
  expect((await makeKey()).code).not.toBe(0);
  expect((await makeKey(join(root, "a.pem"), join(root, "b.pem"))).code).not.toBe(0);
}, 30_000);
