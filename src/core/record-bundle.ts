import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { JOURNAL_FILE, MANIFEST_FILE, SIGNATURE_FILE, type RecordCheck, type RecordVerification } from "../shared/authorization-record";
import { sha256Hex, verifyRecord, type RecordSource } from "./authorization-record";
import { DEFAULT_ZIP_LIMITS, ZipRefused, readZip, type ZipLimits } from "./record-zip";

/**
 * Checking a report bundle, the zip a run leaves when it ends. It needs nothing but the archive: no data folder, no running
 * OmniWarrant, no key, no network. The archive is read in memory, only after its limits are applied (record-zip.ts), and is never extracted.
 *
 * Two things are apart here, and a report says which one it speaks of. The record AGREES WITH ITSELF (its journal's links, the
 * manifest's head and lists, each file's fingerprint): anyone who can rewrite the archive can make that hold again unless it is
 * signed. And these are the EXACT BYTES the sender had: that needs a SHA-256 the reader got through a channel they trust
 * (`--sha256`), and without one the result says "absent", never "matched".
 */

export function bundleSource(members: ReadonlyMap<string, Buffer>): RecordSource {
  const own = new Set([MANIFEST_FILE, JOURNAL_FILE, SIGNATURE_FILE]);
  return {
    record: async name => members.get(name),
    member: async path => { const data = members.get(path); return data ? { sha256: sha256Hex(data), bytes: data.length } : { missing: true }; },
    membersPresent: async () => [...members.keys()].filter(name => !own.has(name)),
  };
}

/** Checks a bundle already in memory. Throws ZipRefused when it cannot be read or is over a limit. */
export async function verifyBundleBytes(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<RecordVerification> {
  return verifyRecord(bundleSource(readZip(bytes, limits)));
}

export type PinState = "matched" | "mismatched" | "absent";

export interface BundleReport {
  /** "refused": the archive could not be evaluated (unreadable, not a bundle, over a limit); it says why in `refusal`. */
  outcome: "verified" | "altered" | "unchecked" | "refused";
  refusal?: string;
  /** The archive's own SHA-256 and size, when it could be read. */
  sha256?: string;
  bytes?: number;
  /** Whether the archive is the file whose SHA-256 the reader was given. */
  pin: PinState;
  /** Whether the signature's key is the one the reader named. */
  signer: PinState;
  verification?: RecordVerification;
}

export const PIN = /^(?:sha256:)?([0-9a-fA-F]{64})$/;
export const SIGNER = /^[0-9a-fA-F]{16}$/;

export interface BundleOptions {
  limits?: ZipLimits;
  /** The SHA-256 the sender gave through a channel the reader trusts. */
  sha256?: string;
  /** The fingerprint of the signing key the sender gave through such a channel. */
  signer?: string;
}

/** Reads a file for checking: a regular file, within the limit, in one go. */
async function readArchive(path: string, max: number): Promise<Buffer> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK); }
  catch (error) { throw new ZipRefused((error as { code?: string }).code === "ENOENT" ? "There is no such file." : "The file cannot be opened."); }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ZipRefused("It is not a regular file.");
    if (info.size > max) throw new ZipRefused(`The archive is ${info.size.toLocaleString("en-US")} bytes, over the ${max.toLocaleString("en-US")} byte limit.`);
    const data = await handle.readFile();
    if (data.length > max) throw new ZipRefused("The archive grew past the size limit while it was read.");
    return data;
  } finally { await handle.close(); }
}

/**
 * Checks the bundle at `path`. Never throws for what is wrong with the archive: that is the report's `refused` or `altered`.
 * The pins are checked even when the archive's own record is fine, and a pin that does not match fails the report.
 */
export async function verifyBundleFile(path: string, options: BundleOptions = {}): Promise<BundleReport> {
  const limits = options.limits ?? DEFAULT_ZIP_LIMITS;
  const pin = options.sha256 ? PIN.exec(options.sha256.trim())?.[1]?.toLowerCase() : undefined;
  const signer = options.signer ? options.signer.trim().toLowerCase() : undefined;
  let bytes: Buffer;
  try { bytes = await readArchive(path, limits.maxArchiveBytes); }
  catch (error) { return { outcome: "refused", refusal: error instanceof ZipRefused ? error.message : "The file cannot be read.", pin: "absent", signer: "absent" }; }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const base = { sha256, bytes: bytes.length, pin: pin === undefined ? "absent" as const : pin === sha256 ? "matched" as const : "mismatched" as const };
  let verification: RecordVerification;
  try { verification = await verifyBundleBytes(bytes, limits); }
  catch (error) { return { ...base, outcome: "refused", refusal: error instanceof ZipRefused ? error.message : "The archive cannot be read.", signer: "absent" }; }
  if (verification.status === "none") return { ...base, outcome: "refused", refusal: `It is a zip archive, but not a report bundle: it has no ${MANIFEST_FILE}.`, signer: "absent" };
  const signerState: PinState = signer === undefined ? "absent" : verification.signature.keyId === signer && verification.signature.state === "valid" ? "matched" : "mismatched";
  const checks: RecordCheck[] = [...verification.checks];
  if (base.pin === "mismatched") checks.push({ id: "pin", label: "The archive is the file whose SHA-256 you were given", result: "fail", detail: "Its SHA-256 is not the one you supplied." });
  if (signerState === "mismatched") checks.push({ id: "pin", label: "The signature is made with the key you were given", result: "fail", detail: verification.signature.state === "valid" ? `It is signed with key ${verification.signature.keyId}, not the one you named.` : "The archive carries no valid signature." });
  const failed = checks.some(check => check.result === "fail");
  const outcome = failed ? "altered" : verification.status;
  return { ...base, outcome, signer: signerState, verification: { ...verification, checks, status: failed ? "altered" : verification.status } };
}
