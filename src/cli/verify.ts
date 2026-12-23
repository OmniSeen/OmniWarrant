import { resolve } from "node:path";
import { RECORD_PROVES_NOT, STATUS_WORDS, TAMPER_EVIDENT, type RecordCheck, type RecordVerification } from "../shared/authorization-record";
import { PIN, SIGNER, verifyBundleFile, type BundleReport } from "../core/record-bundle";
import type { CliValues } from "./args";
import { safe } from "./display";

/**
 * `omniwarrant verify <archive>`: checks a run's report bundle offline. It needs the archive and nothing else: no data folder, no
 * running dashboard, no key, no network. It never extracts the archive, and it reads it only within the limits of record-zip.ts.
 *
 * Exit status:
 *   0  the record agrees with itself, the files are the ones it lists, and any signature, SHA-256 or signer given holds
 *   1  a check failed, the SHA-256 or the signer did not match, or the archive was refused (unreadable, not a bundle, over a limit)
 *   2  usage error
 *   3  the archive checks out, but --require-signature was given and it carries no valid signature
 *
 * A pass is about the archive, not about the test: it does not show that the test happened as described, that a finding is
 * correct, that the capture is authentic or that nothing was left out. The output says so every time.
 */

export const VERIFY_EXIT = { verified: 0, failed: 1, usage: 2, notSigned: 3 } as const;

/** A mistake in how the command was written: its exit status is 2, the one `omniwarrant verify` keeps for it. */
export class VerifyUsageError extends Error {
  readonly exitCode = VERIFY_EXIT.usage;
  constructor(message: string) { super(message); this.name = "VerifyUsageError"; }
}

export type VerifyValues = Pick<CliValues, "json" | "sha256" | "signer" | "require-signature">;

/** Checks what was written on the command line before the archive is opened. */
export function verifyUsage(positionals: string[], values: VerifyValues): void {
  if (positionals.length !== 2) throw new VerifyUsageError("Usage: omniwarrant verify <archive> [--sha256 HEX] [--signer FINGERPRINT] [--require-signature] [--json]");
  if (values.sha256 !== undefined && !PIN.test(values.sha256.trim())) throw new VerifyUsageError("--sha256 takes the 64 hexadecimal digits of the archive's SHA-256, optionally written sha256:<digits>.");
  if (values.signer !== undefined && !SIGNER.test(values.signer.trim())) throw new VerifyUsageError("--signer takes the 16 hexadecimal digits of the signing key's fingerprint.");
}

const mark = (check: RecordCheck) => (check.result === "pass" ? "pass" : check.result === "fail" ? "FAIL" : "skip");

function summaryLines(verification: RecordVerification): string[] {
  const summary = verification.summary;
  if (!summary) return [];
  const who = summary.reference ? `${safe(summary.authorizedBy)} (${safe(summary.reference)})` : safe(summary.authorizedBy);
  const lines = [
    `  Run: ${safe(summary.runId)}`,
    `  Authorized by: ${who}`,
    `  Targets: ${summary.targets.map(safe).join(", ") || "none"}`,
    ...(summary.excluded.length ? [`  Excluded: ${summary.excluded.map(safe).join(", ")}`] : []),
    `  Started: ${safe(summary.startedAt)}${summary.endedAt ? `, ended ${safe(summary.endedAt)}${summary.state ? ` (${safe(summary.state)})` : ""}` : ", not ended"}`,
  ];
  for (const consent of summary.consents) lines.push(`  Consent: ${consent.action} confirmed ${safe(consent.at)} by ${safe(consent.authorizedBy)} (${consent.via})`);
  if (!summary.consents.length) lines.push("  Consent: none recorded (the run was started inside the program, with no consent dialog)");
  lines.push(`  Journal: ${summary.journalLines} line${summary.journalLines === 1 ? "" : "s"}, last ${safe(summary.journalHead).slice(0, 16)}…`);
  lines.push(`  Recorded by: OmniWarrant ${safe(summary.version)}`);
  const { signature } = verification;
  lines.push(signature.state === "valid" ? `  Signature: valid, key ${signature.keyId}. Compare this fingerprint with the one the tester gave you.`
    : signature.state === "invalid" ? "  Signature: INVALID" : signature.state === "unchecked" ? "  Signature: not checked" : "  Signature: none");
  return lines;
}

/** What the command prints for a report, apart from the standing note. */
export function verifyLines(path: string, report: BundleReport): string[] {
  const lines: string[] = [];
  if (report.outcome === "refused") lines.push(`Refused: ${safe(report.refusal ?? "the archive could not be read.")}`);
  if (report.sha256) {
    lines.push(`Archive: ${safe(path)} (${(report.bytes ?? 0).toLocaleString("en-US")} bytes)`, `Archive SHA-256: ${report.sha256}`);
    lines.push(report.pin === "matched" ? "Independent digest: matched. These are the bytes the SHA-256 you supplied names."
      : report.pin === "mismatched" ? "Independent digest: MISMATCHED. This is not the file the SHA-256 you supplied names."
      : "Independent digest: absent. No --sha256 was given, so nothing ties this file to the sender's copy.");
  }
  const verification = report.verification;
  if (verification) {
    lines.push(`Authorization record: ${STATUS_WORDS[verification.status]}`, ...summaryLines(verification));
    if (report.signer !== "absent") lines.push(report.signer === "matched" ? "Signer: matched. The signature is made with the key you named." : "Signer: MISMATCHED. The signature is not made with the key you named.");
    lines.push("Checks:");
    for (const check of verification.checks) lines.push(`  ${mark(check)}  ${safe(check.label)}${check.detail ? `: ${safe(check.detail)}` : ""}`);
  }
  const word = report.outcome === "verified" ? "verified" : report.outcome === "altered" ? "ALTERED" : report.outcome === "unchecked" ? "not fully checked" : "refused";
  lines.push(`Result: ${word}`);
  return lines;
}

/** Runs the command and returns its exit status. Prints to stdout; the caller sets the process's exit code. */
export async function runVerify(positionals: string[], values: VerifyValues, out: (text: string) => void = text => console.log(text)): Promise<number> {
  verifyUsage(positionals, values);
  const path = resolve(positionals[1]!);
  const report = await verifyBundleFile(path, {
    ...(values.sha256 !== undefined ? { sha256: values.sha256 } : {}), ...(values.signer !== undefined ? { signer: values.signer } : {}),
  });
  const signed = report.verification?.signature.state === "valid";
  // Only a record that was checked completely and held is a pass. One written by a newer OmniWarrant, which this one cannot read all of, is not.
  const code = report.outcome === "verified" ? (values["require-signature"] && !signed ? VERIFY_EXIT.notSigned : VERIFY_EXIT.verified) : VERIFY_EXIT.failed;
  if (values.json) {
    out(JSON.stringify({
      outcome: report.outcome, exit: code, ...(report.refusal ? { refusal: report.refusal } : {}),
      archive: { path, ...(report.sha256 ? { sha256: report.sha256, bytes: report.bytes } : {}) },
      pin: report.pin, signer: report.signer,
      ...(report.verification ? { status: report.verification.status, summary: report.verification.summary, signature: report.verification.signature, checks: report.verification.checks } : {}),
      requireSignature: values["require-signature"] === true,
      note: `${TAMPER_EVIDENT} ${RECORD_PROVES_NOT}`,
    }, null, 2));
    return code;
  }
  for (const line of verifyLines(path, report)) out(line);
  if (code === VERIFY_EXIT.notSigned) out("The archive checks out, but it carries no valid signature, and --require-signature was given.");
  out(`Note: ${TAMPER_EVIDENT} ${report.verification?.note ?? RECORD_PROVES_NOT}`);
  return code;
}
