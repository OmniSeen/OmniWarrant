/**
 * A test account's one-time-code secret: the text an authenticator app is set up with (RFC 6238, "TOTP"). The owner gives
 * one for an account of their own test environment so that the tester can sign in through that account's two-factor step
 * without a person. It is a credential: it is stored like a password (sealed when encryption is on), it is write-only
 * (nothing sends it back), and every view of a run masks it.
 *
 * What is accepted is the secret as an app shows it, in either case, in groups ("jbsw y3dp ehpk 3pxp") or with hyphens,
 * and the `otpauth://` address a setup QR code holds (the secret is taken out of it). What the engine and the sandbox
 * generate is the standard code every authenticator app shows: HMAC-SHA1, six digits, thirty seconds. A setup that asks
 * for another algorithm, length or period is refused here, rather than saved and then answered with codes the target
 * rejects.
 */

/** 16 base32 characters are 80 bits, the least an authenticator app is set up with. */
export const MIN_TOTP_CHARS = 16;
/** Far more than any real secret (a 512-bit key is 103 characters); the cap only stops a pasted page. */
export const MAX_TOTP_CHARS = 128;
/** The longest text read as a secret or an address before it is normalized. */
export const MAX_TOTP_INPUT = 512;

const BASE32 = /^[A-Z2-7]+$/;
const SHAPE = `${MIN_TOTP_CHARS} to ${MAX_TOTP_CHARS} letters A to Z and digits 2 to 7`;
/** Said when what was typed is not a secret. It never repeats what was typed. */
export const TOTP_SHAPE_PROBLEM = `A one-time-code secret is ${SHAPE}, as the authenticator setup shows it (spaces are fine).`;
export const TOTP_SETTINGS_PROBLEM = "Only the standard one-time-code setup is supported: SHA-1, six digits, a new code every 30 seconds.";

/** The secret an `otpauth://totp/...` address holds, or a problem when it holds none or asks for a setup that is not the standard one. */
function fromAddress(text: string): { secret: string } | { problem: string } {
  let address: URL;
  try { address = new URL(text); } catch { return { problem: TOTP_SHAPE_PROBLEM }; }
  if (address.protocol !== "otpauth:" || address.hostname.toLowerCase() !== "totp") return { problem: "Only a time-based (TOTP) setup address is supported." };
  const only = (name: string, standard: string) => {
    const given = address.searchParams.get(name);
    return given === null || given.toUpperCase() === standard;
  };
  if (!only("algorithm", "SHA1") || !only("digits", "6") || !only("period", "30")) return { problem: TOTP_SETTINGS_PROBLEM };
  return { secret: address.searchParams.get("secret") ?? "" };
}

/** The secret in the form the engine reads (upper case, no spaces, hyphens or padding), or what is wrong with the text. */
export function readTotpSecret(text: string): { secret: string } | { problem: string } {
  if (text.length > MAX_TOTP_INPUT) return { problem: TOTP_SHAPE_PROBLEM };
  const trimmed = text.trim();
  let candidate = trimmed;
  if (/^otpauth:\/\//i.test(trimmed)) {
    const found = fromAddress(trimmed);
    if ("problem" in found) return found;
    candidate = found.secret;
  }
  const secret = candidate.replace(/[\s-]+/g, "").replace(/=+$/, "").toUpperCase();
  // Base32 text has 0, 2, 4, 5 or 7 characters left over in its last group of eight; the others cannot be the start of a byte.
  if (!BASE32.test(secret) || secret.length < MIN_TOTP_CHARS || secret.length > MAX_TOTP_CHARS || [1, 3, 6].includes(secret.length % 8)) return { problem: TOTP_SHAPE_PROBLEM };
  return { secret };
}

/** Why a text is not a usable secret, or undefined when it is. */
export function totpSecretProblem(text: string): string | undefined {
  const read = readTotpSecret(text);
  return "problem" in read ? read.problem : undefined;
}
