import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { signedByOmniWarrant } from "../../src/core/updates";
import { releaseTargets } from "../targets";

/** The checksum list of a release: one line per file, in the format `sha256sum -c` reads. */
export const CHECKSUMS = "SHA256SUMS";

/** The component list of a release. */
export const sbomName = (version: string) => `omniwarrant-${version}.cdx.json`;

/**
 * The archive a target is packed into. This is the name scripts/package-standalone.ts gives it and the name the
 * updater and the installer download: .zip for Windows, .tar.gz for macOS and Linux.
 */
export function archiveName(version: string, target: string): string {
  return `omniwarrant-${version}-${target.replace("bun-", "")}.${target.startsWith("bun-windows-") ? "zip" : "tar.gz"}`;
}

/** The archives a release holds, one per target. A release with fewer is published incomplete. */
export const expectedArchives = (version: string): string[] => releaseTargets.map(target => archiveName(version, target));

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const readIfPresent = (path: string) => readFile(path).catch(() => undefined);

/** Everything in the folder, folders included, so that a stray one is noticed. */
const entryNames = async (dir: string): Promise<string[]> => (await readdir(dir)).sort();

async function fileNames(dir: string): Promise<string[]> {
  return (await readdir(dir, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name).sort();
}

/**
 * The content of the checksum list for every file in the folder except the list itself: `<sha256>  <name>`, sorted by
 * name, with the two spaces `sha256sum` writes.
 */
export async function checksumsText(dir: string): Promise<string> {
  const lines: string[] = [];
  for (const name of (await fileNames(dir)).filter(name => name !== CHECKSUMS)) lines.push(`${sha256(await readFile(join(dir, name)))}  ${name}`);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** Writes the checksum list into the folder and returns what it wrote. */
export async function writeChecksums(dir: string): Promise<string> {
  const text = await checksumsText(dir);
  await writeFile(join(dir, CHECKSUMS), text);
  return text;
}

/**
 * What is wrong with a folder that is about to become a release, as sentences. An empty list means it is complete:
 * - every target has its archive, with the checksum file the build wrote beside it and a signature;
 * - each archive is what its checksum file says it is, so nothing changed between the build and now;
 * - each signature is valid for that exact archive under one of the release keys (the same test the updater runs
 *   before it installs anything), so a release no copy of OmniWarrant would accept is never published;
 * - the component list is there, nothing else is, and the checksum list, if it exists, matches the files.
 */
export async function releaseProblems(dir: string, version: string, keys: readonly string[]): Promise<string[]> {
  const problems: string[] = [];
  const names = await entryNames(dir).catch(() => undefined);
  if (!names) return [`${dir} cannot be read.`];
  if (keys.length === 0) problems.push("No release key is built into OmniWarrant (RELEASE_KEYS in src/shared/identity.ts), so no signature can be checked.");
  const expected = new Set<string>([sbomName(version), CHECKSUMS]);
  for (const archive of expectedArchives(version)) {
    for (const name of [archive, `${archive}.sha256`, `${archive}.sig`]) expected.add(name);
    const bytes = await readIfPresent(join(dir, archive));
    if (!bytes?.length) { problems.push(`${archive} is missing or empty.`); continue; }
    const actual = sha256(bytes);
    const listed = await readIfPresent(join(dir, `${archive}.sha256`));
    const line = listed === undefined ? undefined : /^([0-9a-f]{64}) {2}(\S+)\n?$/.exec(listed.toString("utf8"));
    if (listed === undefined) problems.push(`${archive}.sha256 is missing.`);
    else if (!line || line[2] !== archive) problems.push(`${archive}.sha256 is not "<sha256>  ${archive}".`);
    else if (line[1] !== actual) problems.push(`${archive} is not what its checksum file says: it changed after it was built.`);
    const signature = await readIfPresent(join(dir, `${archive}.sig`));
    if (signature === undefined) problems.push(`${archive}.sig is missing: the archive was not signed.`);
    else if (keys.length && !signedByOmniWarrant(archive, actual, signature.toString("utf8"), keys)) {
      problems.push(`${archive}.sig is not a valid signature of this archive by a release key.`);
    }
  }
  if (!names.includes(sbomName(version))) problems.push(`${sbomName(version)} is missing.`);
  if (names.includes(CHECKSUMS) && (await readFile(join(dir, CHECKSUMS), "utf8")) !== await checksumsText(dir)) {
    problems.push(`${CHECKSUMS} does not match the files beside it.`);
  }
  for (const name of names) if (!expected.has(name)) problems.push(`${name} is not part of a release.`);
  return problems;
}
