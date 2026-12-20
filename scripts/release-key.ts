import { generateKeyPairSync } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { keyFingerprint } from "../src/core/updates";

// Makes the key pair that signs OmniWarrant releases: bun run release:key <private-key-file>
// The private key is written to the file you name, which must be outside this repository, readable only by you and
// not already there. It is never printed. What is printed is the public key and its fingerprint: put the public
// key in RELEASE_KEYS in src/shared/identity.ts, and publish the fingerprint where people can compare it.
const repository = resolve(import.meta.dir, "..");
const target = process.argv[2];
if (!target || process.argv.length > 3) throw new Error("Usage: bun run release:key <private-key-file>  (a new file outside this repository)");
const file = resolve(target);
const inside = relative(repository, file);
if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) {
  throw new Error("The private key must be written outside this repository, so it can never be committed. Choose a path elsewhere.");
}
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
await mkdir(dirname(file), { recursive: true });
try {
  // "wx": never overwrite a key that already exists; a release signed with another key would not be accepted.
  await writeFile(file, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${file} already exists. Choose a new file; an existing key is never overwritten.`);
  throw error;
}
const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
console.log(`Private key written to ${file}. Keep it secret and back it up: no release can be signed without it.`);
console.log(`Public key (add it to RELEASE_KEYS in src/shared/identity.ts):\n  ${spki}`);
console.log(`Fingerprint (SHA-256): ${keyFingerprint(spki)}`);
console.log("Sign releases with: OMNIWARRANT_RELEASE_KEY_FILE=<that file> bun run sign:release");
