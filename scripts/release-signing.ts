import { createHash, sign, type KeyObject } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { signedByOmniWarrant, signedMessage } from "../src/core/updates";

/**
 * The release archives of `version` among the names in a folder: the .tar.gz of macOS and Linux and the .zip of
 * Windows. The .sha256 and .sig files beside them are not archives, and neither is another version's.
 */
export function releaseArchives(names: readonly string[], version: string): string[] {
  const prefix = `omniwarrant-${version}-`;
  return names.filter(name => name.startsWith(prefix) && (name.endsWith(".tar.gz") || name.endsWith(".zip"))).sort();
}

/**
 * Signs one archive of `folder` and writes the signature beside it, as `<archive>.sig`. What is signed is the archive's
 * name and its SHA-256, the same two lines for every kind of archive and the same two lines the installer and the
 * in-app updater check. `keys` are the public keys the app accepts (the ones built in, unless a test gives others): a
 * signature the app would refuse is worse than none, so nothing is written unless one of them accepts it.
 */
export async function signArchive(folder: string, archive: string, key: KeyObject, keys?: readonly string[]): Promise<void> {
  const sha256 = createHash("sha256").update(await readFile(join(folder, archive))).digest("hex");
  const signature = sign(null, signedMessage(archive, sha256), key).toString("base64");
  if (!signedByOmniWarrant(archive, sha256, signature, keys)) throw new Error("This key is not one of the release keys built into OmniWarrant. Add its public key to RELEASE_KEYS in src/shared/identity.ts first (bun run release:key prints it).");
  await writeFile(join(folder, `${archive}.sig`), `${signature}\n`);
}
