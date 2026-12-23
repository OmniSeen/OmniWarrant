import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { SIGNATURE_FORMAT, type ManifestSignature } from "../shared/authorization-record";
import { keyFingerprint, sha256Hex } from "./authorization-record";
import { configDirectory } from "./secrets";
import { atomicJson, isMissing, readRegular } from "./files";

/**
 * Signing a run's authorization record, when the person turns it on (`omniwarrant signing enable`). It is off until then.
 *
 * The key is an Ed25519 key pair made on this machine for this installation. It is NOT the key that signs releases
 * (RELEASE_KEYS in src/shared/identity.ts, whose private half never belongs on a user's machine), and it is not the secrets key
 * of src/core/secrets.ts: it signs, and it never encrypts. The private key is one PEM file in the account's configuration
 * folder, outside the data folder, created owner-only and never overwritten, with a file of its own for a data folder other than
 * the default one. The public half travels with every signature, together with a short fingerprint a person compares.
 *
 * What a signature gives: the manifest is unchanged since the holder of this key signed it. What it does not: who ran the
 * test, whether the capture is authentic, or that the person who reads it trusts this key. The owner on whose machine the
 * key lives can sign anything, so the signature proves integrity since this installation signed, never the test itself.
 *
 * The marker `<data folder>/signing.json` says whether signing is on. The key is never in the data folder, so a backup of
 * that folder carries the marker without the key: a run then goes unsigned, says so in its manifest, and is not held up.
 * Nothing here talks to the network, and no key is ever put in an error message or a log.
 */

export const SIGNING_MARKER = "signing.json";
export const SIGNING_KEY_FILE_VARIABLE = "OMNIWARRANT_SIGNING_KEY_FILE";
const MAX_KEY_FILE_BYTES = 4096;

const markerSchema = z.object({ enabled: z.boolean(), keyId: z.string().optional(), updatedAt: z.string().optional() }).strict();

/** Where the private key is: the file OMNIWARRANT_SIGNING_KEY_FILE names, else `record-signing.key` in the configuration folder (named after the data folder when it is not the default one). */
export function signingKeyFileFor(home: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, userHome: string = homedir()): string {
  const named = env[SIGNING_KEY_FILE_VARIABLE]?.trim();
  if (named) return resolve(named);
  const folder = configDirectory(env, platform, userHome);
  const here = resolve(home), usual = resolve(userHome, ".omniwarrant");
  const same = platform === "win32" ? here.toLowerCase() === usual.toLowerCase() : here === usual;
  if (same) return join(folder, "record-signing.key");
  return join(folder, `record-signing-${createHash("sha256").update(platform === "win32" ? here.toLowerCase() : here).digest("hex").slice(0, 12)}.key`);
}

export interface Signer {
  keyId: string;
  /** SPKI DER, base64. */
  publicKey: string;
  signManifest(manifest: Buffer, at: Date): ManifestSignature;
}

function signerOf(privateKey: KeyObject): Signer {
  const der = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const keyId = keyFingerprint(der);
  return {
    keyId, publicKey: Buffer.from(der).toString("base64"),
    signManifest(manifest, at) {
      return {
        format: SIGNATURE_FORMAT, algorithm: "ed25519", keyId, publicKey: Buffer.from(der).toString("base64"),
        manifestSha256: sha256Hex(manifest), signedAt: at.toISOString(), signature: sign(null, manifest, privateKey).toString("base64"),
      };
    },
  };
}

type KeyLookup = { kind: "found"; signer: Signer } | { kind: "missing" } | { kind: "unreadable"; reason: string };

/** Reads the key file, which only its owner may read and which must be a real file. */
async function readKeyFile(file: string): Promise<KeyLookup> {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (isMissing(error)) return { kind: "missing" };
    return { kind: "unreadable", reason: (error as { code?: string }).code === "ELOOP" ? "It is a link, which is not followed." : "It cannot be opened." };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { kind: "unreadable", reason: "It is not a regular file." };
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) return { kind: "unreadable", reason: "It must be readable by its owner only (chmod 600)." };
    if (info.size > MAX_KEY_FILE_BYTES) return { kind: "unreadable", reason: "It is not a signing key." };
    try {
      const key = createPrivateKey(await handle.readFile("utf8"));
      if (key.asymmetricKeyType !== "ed25519") return { kind: "unreadable", reason: "It is not an Ed25519 key." };
      return { kind: "found", signer: signerOf(key) };
    } catch { return { kind: "unreadable", reason: "It does not hold a signing key." }; }
  } finally { await handle.close(); }
}

export interface SigningState {
  /** The owner turned signing on. */
  enabled: boolean;
  keyFile: string;
  /** The key the marker names, or the one in the file. */
  keyId?: string;
  /** What the key file is: usable, not there, or there and not usable (and why). */
  key: "ready" | "missing" | "unreadable";
  reason?: string;
}

async function readMarker(home: string): Promise<{ enabled: boolean; keyId?: string } | { problem: string }> {
  try {
    const parsed = markerSchema.safeParse(JSON.parse(await readRegular(join(home, SIGNING_MARKER), 4096)));
    return parsed.success ? parsed.data : { problem: "The signing marker cannot be read." };
  } catch (error) { return isMissing(error) ? { enabled: false } : { problem: "The signing marker cannot be read." }; }
}

/**
 * What signing is on this machine, looking only. A marker that cannot be read is never taken for "off": it is reported, and the
 * runs that start meanwhile say so in their manifest.
 */
export async function signingState(home: string, env: NodeJS.ProcessEnv = process.env): Promise<SigningState & { problem?: string }> {
  const keyFile = signingKeyFileFor(home, env);
  const marker = await readMarker(home);
  const key = await readKeyFile(keyFile);
  const base = { keyFile, key: key.kind === "found" ? "ready" as const : key.kind, ...(key.kind === "unreadable" ? { reason: key.reason } : {}), ...(key.kind === "found" ? { keyId: key.signer.keyId } : {}) };
  if ("problem" in marker) return { enabled: true, ...base, problem: marker.problem };
  return { enabled: marker.enabled, ...base };
}

/** The signer for a run that is starting or being recorded, and, when signing is on but cannot be done, why not. Never throws. */
export async function currentSigner(home: string, env: NodeJS.ProcessEnv = process.env): Promise<{ requested: boolean; signer?: Signer; problem?: string }> {
  try {
    const state = await signingState(home, env);
    if (!state.enabled) return { requested: false };
    if (state.problem) return { requested: true, problem: state.problem };
    if (state.key === "missing") return { requested: true, problem: "The signing key is not there." };
    if (state.key === "unreadable") return { requested: true, problem: `The signing key cannot be used. ${state.reason ?? ""}`.trim() };
    const found = await readKeyFile(state.keyFile);
    return found.kind === "found" ? { requested: true, signer: found.signer } : { requested: true, problem: "The signing key cannot be used." };
  } catch { return { requested: true, problem: "The signing key cannot be used." }; }
}

/** Makes the key when there is none, and turns signing on. A key already there is kept; one that cannot be used is never replaced. */
export async function enableSigning(home: string, env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()): Promise<SigningState & { created: boolean }> {
  const file = signingKeyFileFor(home, env);
  let created = false;
  const existing = await readKeyFile(file);
  if (existing.kind === "unreadable") throw new Error(`The signing key file cannot be used, so no new one was made over it. ${existing.reason}`);
  if (existing.kind === "missing") {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const { privateKey } = generateKeyPairSync("ed25519");
    // "wx": a key that appeared in the meantime is never overwritten.
    const handle = await open(file, "wx", 0o600);
    try { await handle.writeFile(privateKey.export({ format: "pem", type: "pkcs8" })); } finally { await handle.close(); }
    created = true;
  }
  const found = await readKeyFile(file);
  if (found.kind !== "found") throw new Error("The signing key could not be read back after it was made.");
  await mkdir(home, { recursive: true, mode: 0o700 });
  await atomicJson(join(home, SIGNING_MARKER), { enabled: true, keyId: found.signer.keyId, updatedAt: now().toISOString() }, { durable: true });
  return { ...(await signingState(home, env)), created };
}

/** Turns signing off for runs from now on. The key file is kept: records already signed with it stay checkable, and it can be turned on again. */
export async function disableSigning(home: string, env: NodeJS.ProcessEnv = process.env, now: () => Date = () => new Date()): Promise<SigningState> {
  const marker = await readMarker(home);
  if (!("problem" in marker) && !marker.enabled) return signingState(home, env);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await atomicJson(join(home, SIGNING_MARKER), { enabled: false, ...("problem" in marker ? {} : marker.keyId ? { keyId: marker.keyId } : {}), updatedAt: now().toISOString() }, { durable: true });
  return signingState(home, env);
}
