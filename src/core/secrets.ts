import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { SECRET_KEY_VARIABLE, type SecretsProblem, type SecretsView } from "../shared/secrets";
import { atomicJson, isMissing, readRegular } from "./files";

/**
 * Secrets at rest, when the person turns them on (Settings > Workspace, or `omniwarrant secrets enable`).
 *
 * What is sealed: the saved API keys (credentials.json), the test-account passwords, the secrets behind their one-time codes
 * and the request-header values of every pentest (engagement.json), and the raw traces of its runs (transcript.jsonl,
 * proxy-log.jsonl and exchanges.jsonl). Each value is sealed
 * on its own with AES-256-GCM: a random 96-bit nonce, and the name of the place it belongs to ("credentials.openai",
 * "engagement.credentials.password") as additional authenticated data, so a sealed value moved to another place no longer
 * opens. A sealed value reads `enc:v1:` and the base64 of nonce, ciphertext and tag; the prefix names the format.
 *
 * The key is 32 random bytes and never lives in the data folder, so that a copy or a backup of that folder does not carry
 * it: it is the OMNIWARRANT_SECRET_KEY variable (base64 or hex) when that is set, else a `secret.key` file in the
 * person's own configuration folder, created owner-only and never overwritten. A new key is never made while sealed data
 * exists, since it could not open it. What this does not do: it does not protect against a program running under the
 * same account (which can read the key as the dashboard does), nor a backup that also copies the key file.
 *
 * Nothing here talks to the network, and no key, secret or sealed value is ever put in an error message.
 */

export const SEALED_PREFIX = "enc:v1:";
export const SECRET_KEY_FILE_VARIABLE = "OMNIWARRANT_SECRET_KEY_FILE";
const NONCE_BYTES = 12, TAG_BYTES = 16, KEY_BYTES = 32;
const MARKER = "secrets.json";

/* ── Sealing one value ── */

export const isSealed = (value: unknown): value is string => typeof value === "string" && value.startsWith(SEALED_PREFIX);

/** An empty value stays empty: there is nothing to hide, and an empty field must stay empty to be refused as one. */
export function sealValue(key: Buffer, aad: string, plain: string): string {
  if (plain === "") return "";
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return SEALED_PREFIX + Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64");
}

/** Opens a sealed value, or throws without saying anything about it: the wrong key, a different place and a changed value read the same. */
export function openValue(key: Buffer, aad: string, sealed: string): string {
  const raw = Buffer.from(sealed.slice(SEALED_PREFIX.length), "base64");
  if (!isSealed(sealed) || raw.length < NONCE_BYTES + TAG_BYTES) throw new SecretsLockedError("damaged", "A sealed value is damaged.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, NONCE_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(NONCE_BYTES, raw.length - TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch { throw new SecretsLockedError("damaged", DAMAGED); }
}
const DAMAGED = "A saved secret could not be decrypted: it was sealed with another key, or the file was changed.";

/* ── Why a secret cannot be read ── */

export type LockedProblem = SecretsProblem | "damaged";
/** Sealed secrets exist and cannot be opened. The message says what to do; it never carries a secret. */
export class SecretsLockedError extends Error {
  constructor(readonly problem: LockedProblem, message: string) { super(message); this.name = "SecretsLockedError"; }
}

/* ── The key ── */

/** 32 bytes written as base64 or as hex. The error never repeats what it was given. */
export function parseSecretKey(text: string): Buffer {
  const value = text.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    const key = Buffer.from(value, "base64");
    if (key.length === KEY_BYTES) return key;
  }
  throw new Error("It must be 32 bytes written in base64 or in hex.");
}

/** A short name for a key, so that "the wrong key" can be told apart from "a damaged file". It reveals nothing useful about the key. */
export const keyId = (key: Buffer): string => createHash("sha256").update("omniwarrant secret key id\0").update(key).digest("hex").slice(0, 8);

const codeOf = (error: unknown): string | undefined => (error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined);

/** The folder for a person's own configuration files. It is outside the data folder on purpose. */
export function configDirectory(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  if (platform === "win32") return join(env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local"), "omniwarrant");
  if (platform === "darwin") return join(home, "Library", "Application Support", "omniwarrant");
  return join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "omniwarrant");
}

/**
 * Where the key file is: the file OMNIWARRANT_SECRET_KEY_FILE names, else `secret.key` in the configuration folder. A data
 * folder other than the default one (--home, OMNIWARRANT_HOME) has a key file of its own beside it there, named after the
 * folder, so that changing one folder's key does not lock another.
 */
export function keyFileFor(home: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, userHome: string = homedir()): string {
  const named = env[SECRET_KEY_FILE_VARIABLE]?.trim();
  if (named) return resolve(named);
  const folder = configDirectory(env, platform, userHome);
  const here = resolve(home), usual = resolve(userHome, ".omniwarrant");
  const same = platform === "win32" ? here.toLowerCase() === usual.toLowerCase() : here === usual;
  if (same) return join(folder, "secret.key");
  return join(folder, `secret-${createHash("sha256").update(platform === "win32" ? here.toLowerCase() : here).digest("hex").slice(0, 12)}.key`);
}

export interface FoundKey { key: Buffer; id: string; source: "environment" | "file"; file?: string }
export type KeyLookup =
  | { kind: "found"; found: FoundKey }
  | { kind: "missing"; file: string }
  | { kind: "unreadable"; source: "environment" | "file"; file?: string; reason: string };

function foundKey(key: Buffer, source: "environment" | "file", file?: string): KeyLookup {
  return { kind: "found", found: { key, id: keyId(key), source, ...(file ? { file } : {}) } };
}

/** Reads a key file, which only its owner may read and which must be a real file. */
async function readKeyFile(file: string): Promise<KeyLookup> {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (isMissing(error)) return { kind: "missing", file };
    return { kind: "unreadable", source: "file", file, reason: codeOf(error) === "ELOOP" ? "It is a link, which is not followed." : "It cannot be opened." };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { kind: "unreadable", source: "file", file, reason: "It is not a regular file." };
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) return { kind: "unreadable", source: "file", file, reason: "It must be readable by its owner only (chmod 600)." };
    if (info.size > 1024) return { kind: "unreadable", source: "file", file, reason: "It is not a key file." };
    try { return foundKey(parseSecretKey(await handle.readFile("utf8")), "file", file); }
    catch (error) { return { kind: "unreadable", source: "file", file, reason: error instanceof Error ? error.message : "It does not hold a key." }; }
  } finally { await handle.close(); }
}

/**
 * The key to use: the environment variable when it is set (a value that is not a key is an error, never a reason to fall
 * back to the file), else the key file. While a rotation is unfinished the new key waits beside the file as `<file>.next`;
 * `wanted` is the id the data folder says it was sealed with, which picks the right one of the two.
 */
export async function lookupKey(home: string, env: NodeJS.ProcessEnv = process.env, wanted?: string): Promise<KeyLookup> {
  const given = env[SECRET_KEY_VARIABLE]?.trim();
  if (given) {
    try { return foundKey(parseSecretKey(given), "environment"); }
    catch (error) { return { kind: "unreadable", source: "environment", reason: `${SECRET_KEY_VARIABLE} is not a key. ${error instanceof Error ? error.message : ""}`.trim() }; }
  }
  const file = keyFileFor(home, env);
  const primary = await readKeyFile(file);
  if (wanted && !(primary.kind === "found" && primary.found.id === wanted)) {
    const next = await readKeyFile(`${file}.next`);
    if (next.kind === "found" && next.found.id === wanted) return next;
  }
  return primary;
}

/**
 * Writes a new key file, owner-only, and never over a file that is there (O_EXCL): an existing key may be the only thing
 * that opens sealed data. Throws EEXIST when another process made it first; the caller then reads that one.
 */
export async function createKeyFile(file: string, key: Buffer = randomBytes(KEY_BYTES), options: { tighten?: boolean } = {}): Promise<Buffer> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // Only the folder this program makes for its own files is tightened; a folder the person named is theirs.
  if (options.tighten && process.platform !== "win32") await chmod(dirname(file), 0o700).catch(() => {});
  const handle = await open(file, "wx", 0o600);
  try { await handle.writeFile(`${key.toString("base64")}\n`); await handle.sync(); }
  catch (error) { await handle.close(); await unlink(file).catch(() => {}); throw error; }
  await handle.close();
  return key;
}

/* ── Whether sealing is on for a data folder ── */

const markerSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  /** The id of the key that sealed this folder's secrets: how a wrong key is told from a damaged value. */
  keyId: z.string().regex(/^[a-f0-9]{8}$/),
  since: z.string().max(40).optional(),
});
export type SecretsMarker = z.infer<typeof markerSchema>;

export async function readMarker(home: string): Promise<SecretsMarker | undefined> {
  let text: string;
  try { text = await readRegular(join(home, MARKER), 4096); }
  catch (error) { if (isMissing(error)) return undefined; throw error; }
  try { return markerSchema.parse(JSON.parse(text)); }
  // A marker nobody can read must not be taken for "off": that would write the next secret as readable text.
  catch { throw new Error(`The encryption marker ${join(home, MARKER)} is damaged. Restore it from a backup, or delete it if encryption was never turned on.`); }
}
export const writeMarker = (home: string, marker: SecretsMarker): Promise<void> => atomicJson(join(home, MARKER), marker, { durable: true });
export const removeMarker = (home: string): Promise<void> => unlink(join(home, MARKER)).catch(error => { if (!isMissing(error)) throw error; });

/**
 * A data folder's secrets: whether new ones are sealed, and the key that seals and opens them. It is read once per use,
 * so a rotation or a change of the variable is seen by the next operation.
 */
export class Vault {
  constructor(readonly home: string, readonly marker: SecretsMarker | undefined, readonly lookup: KeyLookup) {}

  /** New secrets are sealed. */
  get on(): boolean { return this.marker?.enabled === true; }

  /** The key, or why there is none. */
  usable(): { key: Buffer; id: string } | { problem: SecretsProblem; message: string } {
    const lookup = this.lookup;
    if (lookup.kind === "missing") {
      return { problem: "key-missing", message: `The saved secrets are encrypted and the key is missing. Restore the key file ${lookup.file}, or set ${SECRET_KEY_VARIABLE} to the key that encrypted them. Nothing was changed.` };
    }
    if (lookup.kind === "unreadable") {
      return { problem: "unreadable-key", message: `The key for the saved secrets cannot be used${lookup.file ? ` (${lookup.file})` : ""}. ${lookup.reason} Nothing was changed.` };
    }
    const { key, id, source, file } = lookup.found;
    if (this.marker && this.marker.keyId !== id) {
      return { problem: "wrong-key", message: `The saved secrets were encrypted with key ${this.marker.keyId}, and the key found ${source === "environment" ? `in ${SECRET_KEY_VARIABLE}` : `in ${file}`} is ${id}. Use the right key, or restore it. Nothing was changed.` };
    }
    return { key, id };
  }

  private need(): Buffer {
    const found = this.usable();
    if ("problem" in found) throw new SecretsLockedError(found.problem, found.message);
    return found.key;
  }

  /** Seals a new secret when sealing is on, and leaves it as it is when it is off. A key that is not there is an error, never a reason to write it readable. */
  seal(aad: string, plain: string): string {
    return this.on ? sealValue(this.need(), aad, plain) : plain;
  }
  /** Seals whatever the mode, for a value that was sealed already and must stay so. */
  sealAlways(aad: string, plain: string): string { return sealValue(this.need(), aad, plain); }

  /** A sealed value opened, or a readable one as it is. */
  open(aad: string, value: string): string {
    return isSealed(value) ? openValue(this.need(), aad, value) : value;
  }
  /** The same, or undefined when it cannot be opened. */
  tryOpen(aad: string, value: string): string | undefined {
    try { return this.open(aad, value); } catch (error) { if (error instanceof SecretsLockedError) return undefined; throw error; }
  }
}

export async function openVault(home: string, env: NodeJS.ProcessEnv = process.env): Promise<Vault> {
  const marker = await readMarker(home);
  return new Vault(home, marker, await lookupKey(home, env, marker?.keyId));
}

/** What Settings shows. It reads two small files and scans nothing. */
export async function secretsView(home: string, env: NodeJS.ProcessEnv = process.env): Promise<SecretsView> {
  const vault = await openVault(home, env);
  const source = env[SECRET_KEY_VARIABLE]?.trim() ? "environment" as const : "file" as const;
  const file = source === "file" ? keyFileFor(home, env) : undefined;
  const base = { keySource: source, ...(file ? { keyFile: file } : {}) };
  if (!vault.on) return { state: "off", ...base };
  const found = vault.usable();
  return "problem" in found ? { state: "locked", problem: found.problem, ...base } : { state: "on", ...base };
}
