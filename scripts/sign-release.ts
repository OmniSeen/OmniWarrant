import { createHash, createPrivateKey, sign } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { version } from "../package.json";
import { signedByOmniWarrant, signedMessage } from "../src/core/updates";

// Signs each release archive so the in-app updater accepts it. The private key stays outside the
// repository: OMNIWARRANT_RELEASE_KEY_FILE names a PEM file holding it.
const keyFile = process.env.OMNIWARRANT_RELEASE_KEY_FILE;
if (!keyFile) throw new Error("Set OMNIWARRANT_RELEASE_KEY_FILE to the release signing key (a PEM file).");
const key = createPrivateKey(await readFile(keyFile));
const folder = join(import.meta.dir, "..", "dist", "releases");
const archives = (await readdir(folder)).filter(name => name.startsWith(`omniwarrant-${version}-`) && name.endsWith(".tar.gz")).sort();
if (!archives.length) throw new Error(`No release archives for ${version} in dist/releases. Run bun run package:standalone first.`);
for (const archive of archives) {
  const sha256 = createHash("sha256").update(await readFile(join(folder, archive))).digest("hex");
  const signature = sign(null, signedMessage(archive, sha256), key).toString("base64");
  // A signature the app would refuse is worse than none: stop before it is published.
  if (!signedByOmniWarrant(archive, sha256, signature)) throw new Error("This key is not one of the release keys built into OmniWarrant. Add its public key to RELEASE_KEYS in src/shared/identity.ts first (bun run release:key prints it).");
  await writeFile(join(folder, `${archive}.sig`), `${signature}\n`);
  console.log(`Signed ${archive}`);
}
