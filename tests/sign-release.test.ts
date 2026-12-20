import { afterEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseArchives, signArchive } from "../scripts/release-signing";
import { signedByOmniWarrant } from "../src/core/updates";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function folder() { const root = await mkdtemp(join(tmpdir(), "omniwarrant-sign-release-")); roots.push(root); return root; }
function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("the archives to sign are the .tar.gz of macOS and Linux and the .zip of Windows, for this version only", () => {
  const names = [
    "omniwarrant-2.1.1-darwin-arm64.tar.gz", "omniwarrant-2.1.1-darwin-x64.tar.gz", "omniwarrant-2.1.1-linux-arm64.tar.gz", "omniwarrant-2.1.1-linux-x64.tar.gz",
    "omniwarrant-2.1.1-windows-arm64.zip", "omniwarrant-2.1.1-windows-x64.zip",
    // What sits beside the archives is not an archive: checksums, signatures from an earlier run, other versions, other files.
    "omniwarrant-2.1.1-linux-x64.tar.gz.sha256", "omniwarrant-2.1.1-linux-x64.tar.gz.sig",
    "omniwarrant-2.1.1-windows-x64.zip.sha256", "omniwarrant-2.1.1-windows-x64.zip.sig",
    "omniwarrant-2.1.10-linux-x64.tar.gz", "omniwarrant-2.1.0-windows-x64.zip", "omniwarrant-2.1.1.tar.gz",
    "other-2.1.1-linux-x64.tar.gz", "omniwarrant-2.1.1-linux-x64.tgz", "omniwarrant-2.1.1-windows-x64.7z", "notes.txt",
  ];
  expect(releaseArchives(names, "2.1.1")).toEqual([
    "omniwarrant-2.1.1-darwin-arm64.tar.gz", "omniwarrant-2.1.1-darwin-x64.tar.gz", "omniwarrant-2.1.1-linux-arm64.tar.gz", "omniwarrant-2.1.1-linux-x64.tar.gz",
    "omniwarrant-2.1.1-windows-arm64.zip", "omniwarrant-2.1.1-windows-x64.zip",
  ]);
  expect(releaseArchives([], "2.1.1")).toEqual([]);
  expect(releaseArchives(["omniwarrant-2.1.1-windows-x64.zip"], "3.0.0")).toEqual([]);
});

test("a Windows .zip is signed the way a .tar.gz is, and each signature holds for its own archive only", async () => {
  const root = await folder();
  const { privateKey, publicKey } = makeKey();
  const zip = "omniwarrant-9.9.9-windows-x64.zip", tarball = "omniwarrant-9.9.9-linux-x64.tar.gz";
  const zipBytes = Buffer.from("PK a zip archive"), tarballBytes = Buffer.from("a tarball");
  await writeFile(join(root, zip), zipBytes);
  await writeFile(join(root, tarball), tarballBytes);
  await signArchive(root, zip, privateKey, [publicKey]);
  await signArchive(root, tarball, privateKey, [publicKey]);
  // The signature is one line of base64 beside the archive, named after it: the form the installer and the updater read.
  const zipSignature = await readFile(join(root, `${zip}.sig`), "utf8");
  const tarballSignature = await readFile(join(root, `${tarball}.sig`), "utf8");
  expect(zipSignature).toMatch(/^[A-Za-z0-9+/]{86}==\n$/);
  expect(tarballSignature).toMatch(/^[A-Za-z0-9+/]{86}==\n$/);
  expect(zipSignature).not.toBe(tarballSignature);
  // The archives themselves are left as they were.
  expect(await readFile(join(root, zip))).toEqual(zipBytes);
  // The same check the app makes accepts it for this archive's name and contents, and for nothing else.
  expect(signedByOmniWarrant(zip, sha256(zipBytes), zipSignature, [publicKey])).toBe(true);
  expect(signedByOmniWarrant(tarball, sha256(tarballBytes), tarballSignature, [publicKey])).toBe(true);
  expect(signedByOmniWarrant(tarball, sha256(zipBytes), zipSignature, [publicKey])).toBe(false);
  expect(signedByOmniWarrant(zip, sha256(tarballBytes), zipSignature, [publicKey])).toBe(false);
  expect(signedByOmniWarrant(zip, sha256(Buffer.from("PK a changed zip archive")), zipSignature, [publicKey])).toBe(false);
  expect(signedByOmniWarrant(zip, sha256(zipBytes), zipSignature, [makeKey().publicKey])).toBe(false);
});

test("nothing is signed with a key the app does not trust, and no signature file is left behind", async () => {
  const root = await folder();
  const { privateKey } = makeKey();
  const zip = "omniwarrant-9.9.9-windows-x64.zip";
  await writeFile(join(root, zip), "PK a zip archive");
  // A key that is not among the trusted ones is refused for a .zip as for a .tar.gz.
  await expect(signArchive(root, zip, privateKey, [makeKey().publicKey])).rejects.toThrow("not one of the release keys built into OmniWarrant");
  // With no list given, the keys built into the app decide: a key made for this test is never one of them.
  await expect(signArchive(root, zip, privateKey)).rejects.toThrow("not one of the release keys built into OmniWarrant");
  await expect(signArchive(root, zip, privateKey, [])).rejects.toThrow("not one of the release keys");
  expect(await stat(join(root, `${zip}.sig`)).catch(() => undefined)).toBeUndefined();
  // A file that is not there is an error too, not a signature of nothing.
  await expect(signArchive(root, "omniwarrant-9.9.9-windows-arm64.zip", privateKey, [])).rejects.toThrow();
  expect(await stat(join(root, "omniwarrant-9.9.9-windows-arm64.zip.sig")).catch(() => undefined)).toBeUndefined();
});
