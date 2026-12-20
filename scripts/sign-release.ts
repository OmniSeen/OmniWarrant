import { createPrivateKey } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { version } from "../package.json";
import { releaseArchives, signArchive } from "./release-signing";

// Signs each release archive, the .tar.gz of macOS and Linux and the .zip of Windows, so that the installer and the
// in-app updater accept it. The private key stays outside the repository: OMNIWARRANT_RELEASE_KEY_FILE names a PEM
// file holding it.
const keyFile = process.env.OMNIWARRANT_RELEASE_KEY_FILE;
if (!keyFile) throw new Error("Set OMNIWARRANT_RELEASE_KEY_FILE to the release signing key (a PEM file).");
const key = createPrivateKey(await readFile(keyFile));
const folder = join(import.meta.dir, "..", "dist", "releases");
const archives = releaseArchives(await readdir(folder), version);
if (!archives.length) throw new Error(`No release archives for ${version} in dist/releases. Run bun run package:standalone first.`);
for (const archive of archives) {
  await signArchive(folder, archive, key);
  console.log(`Signed ${archive}`);
}
