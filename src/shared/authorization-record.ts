import type { PentestRunApproval } from "./pentest-consent";

/**
 * The authorization record of a pentest run: a manifest of who authorized what and when, a journal whose lines are
 * chained by SHA-256, and (when the owner turned it on) an Ed25519 signature made with a key that stays on this machine.
 * It is written when a run starts, grows with each resume, and is completed when the run ends, together with a
 * report bundle that can be checked offline with `omniwarrant verify`.
 *
 * What it is: a record in which a change is DETECTABLE. What it is not: proof. Without a signature, anyone who can
 * rewrite every file of a run can also rewrite the record so that it agrees with them; with one, they would need the key.
 * A match proves neither that the test happened as described, nor that a finding is correct, nor that nothing was left
 * out. The wording below is the only wording the product uses for this, so the dashboard, the command and the
 * documentation never promise more than the record gives.
 *
 * This file holds the shapes and the words, with no program-only imports, so the dashboard and the command share them. The words are
 * English here, as the record and the command write them; `msg` only marks those the dashboard shows in the page's language.
 */

import { msg } from "./i18n-mark";

export const RECORD_FORMAT = "omniwarrant-authorization-record";
/** The version of the layout below. A record with a higher one was written by a newer OmniWarrant. */
export const RECORD_VERSION = 1;

/** The files of a run's record, by name: in its folder beside the run, and in the report bundle. */
export const MANIFEST_FILE = "manifest.json";
export const JOURNAL_FILE = "journal.jsonl";
export const SIGNATURE_FILE = "manifest.sig.json";
/** The archive made when a run ends: the masked report, the manifest, the journal and the signature. */
export const BUNDLE_FILE = "report-bundle.zip";
/** The signature file's own format name. */
export const SIGNATURE_FORMAT = "omniwarrant-manifest-signature";

/* ── The consent text the manifest fingerprints ── */

/**
 * The words of the consent dialog (web/src/pages/pentests/PentestConsent.tsx). The manifest keeps the text and its
 * SHA-256, so a reader can see what the person was asked and agreed to, and tell when the words changed between two runs.
 * A test fails when the dialog's words are not these (tests/authorization-record.test.ts), so the two cannot drift apart.
 * When the words change, raise CONSENT_TEXT_VERSION: records already written keep the words they were made with.
 */
export const CONSENT_TEXT_VERSION = 1;
export const CONSENT_QUESTION = "Are you authorized to test this?";
export const CONSENT_WARNING = "This sends real attack traffic. Testing a system without its owner's permission is illegal in most places.";
export const CONSENT_STATEMENT = "I own these systems or have written permission to test them. I am solely responsible for this test and anything it causes.";
export const CONSENT_TEXT = [CONSENT_QUESTION, CONSENT_WARNING, CONSENT_STATEMENT].join("\n");

/* ── What the record says about its own limits ── */

/** One sentence, always shown with the result: what a match does not prove. */
export const RECORD_PROVES_NOT = msg("A match does not prove that the test happened as described, that a finding is correct, or that nothing was left out.");

/** Why an unsigned record is only tamper-evident. */
export const UNSIGNED_NOTE = msg("This record is not signed. A change to a file, the journal or the manifest is detectable, but anyone who can rewrite all of them can make them agree again. Turn signing on with: omniwarrant signing enable");

/** What a valid signature shows, and what it leaves open. */
export const SIGNED_NOTE = msg("The signature shows the manifest is unchanged since the holder of this key signed it. It does not show who ran the test or that the capture is authentic: compare the key's fingerprint with the one the tester gave you.");

/** The title of the one-line summary the command and the card lead with. */
export const TAMPER_EVIDENT = msg("Tamper-evident: a change is detectable, not impossible.");

/* ── The manifest ── */

export interface RecordFile { path: string; sha256: string; bytes: number }

/** What the manifest says about the pentest the run belongs to. Never a credential, a header value or a note. */
export interface RecordEngagement {
  name: string;
  targetUrl: string;
  scope: string[];
  /** The hosts the owner excluded. */
  deny: string[];
  /** Who the pentest's own record names as the authorizer, and its reference (a ticket, a contract). */
  authorizedBy: string;
  reference: string;
  confirmed: true;
  rules: { destructive: boolean; scanners: boolean; acceptInvalidTls: boolean; maxRequestsPerSecond: number };
  budget: { minutes: number; usd: number; tokens?: number; turns?: number };
  /** Counts only: the accounts and headers themselves are secrets and are not in the record. */
  testAccounts: number;
  requestHeaders: number;
  /** Whether the test read the application's source code. The path is not recorded. */
  sourceCode: boolean;
  /** The header every request of the run carries, with the engagement id as its value. */
  marker: string;
}

export interface RecordBundleInfo {
  file: typeof BUNDLE_FILE;
  builtAt: string;
  /** The files inside the archive, other than the record's own: the report, masked as the dashboard shows it. */
  files: RecordFile[];
  /** Files of the run left out of the archive, and why (too large, not text). */
  skipped?: { path: string; reason: string }[];
}

export interface AuthorizationManifest {
  format: typeof RECORD_FORMAT;
  formatVersion: number;
  versions: { omniwarrant: string; images?: Record<string, string> };
  run: { id: string; engagementId: string; startedAt: string; endedAt?: string; state?: string };
  engagement: RecordEngagement;
  /** The words the person was shown, the version of that text and its SHA-256 (UTF-8). */
  consent: { version: number; sha256: string; text: string };
  /** Each consent given to start or resume the run, in the order given: the server's clock, in UTC. Empty for a run started inside the program with no dialog. */
  consents: PentestRunApproval[];
  journal: { file: typeof JOURNAL_FILE; lines: number; head: string };
  /** What the run's own files held when it ended (the originals, kept on this machine). Absent while the run works. */
  files?: RecordFile[];
  bundle?: RecordBundleInfo;
  /** Whether signing was on when this was written. A manifest that asks for one and carries none is not "unsigned": the key could not be used. */
  signing: { requested: boolean; keyId?: string; problem?: string };
  sealedAt: string;
}

/** One line of the chained journal. `hash` is the SHA-256 of the line's other fields, written as canonical JSON. */
export interface JournalLine {
  seq: number;
  at: string;
  kind: JournalKind;
  data: Record<string, unknown>;
  prev: string;
  hash: string;
}
export type JournalKind = "run.started" | "run.resumed" | "run.ended" | "bundle.created" | "integrity.failed";

/** The file beside a manifest that signs it. The public key is in it, so a reader needs nothing else but the fingerprint to compare. */
export interface ManifestSignature {
  format: typeof SIGNATURE_FORMAT;
  algorithm: "ed25519";
  /** The first 16 hex digits of the SHA-256 of the public key (SPKI, DER). Compared by eye or with `--signer`. */
  keyId: string;
  /** SPKI DER, base64. */
  publicKey: string;
  /** SHA-256 of the manifest's exact bytes. */
  manifestSha256: string;
  signedAt: string;
  /** The signature over the manifest's exact bytes, base64. */
  signature: string;
}

/* ── What a check says ── */

/**
 * "verified": every check that could be made passed. "altered": one failed. "unchecked": none failed but one could not be
 * made (the key of a sealed trace is not there, a file could not be read, the record is from a newer version).
 * "none": the run has no record (it started before records were kept).
 */
export type RecordStatus = "verified" | "altered" | "unchecked" | "none";

export interface RecordCheck {
  id: "manifest" | "journal" | "head" | "consents" | "consent-text" | "files" | "bundle" | "signature" | "pin";
  /** What was checked, as a sentence that holds whether it passed or not. */
  label: string;
  result: "pass" | "fail" | "skipped";
  /** For a failure or a check not made: what is wrong, by name and place. Never the content of a file. */
  detail?: string;
}

export interface RecordSignatureResult {
  state: "none" | "valid" | "invalid" | "unchecked";
  keyId?: string;
  signedAt?: string;
}

/** What the record says, for the card and the command. Present when the manifest could be read, whether or not it checks out. */
export interface RecordSummary {
  runId: string;
  engagementId: string;
  startedAt: string;
  endedAt?: string;
  state?: string;
  authorizedBy: string;
  reference: string;
  targets: string[];
  excluded: string[];
  consents: { action: "start" | "resume"; at: string; via: "dashboard" | "assistant" | "bench"; authorizedBy: string }[];
  journalLines: number;
  journalHead: string;
  /** How many of the run's own files the record fingerprints; 0 while the run works. */
  files: number;
  /** The files in the report bundle (not counting the record's own). Absent when no bundle was made. */
  bundleFiles?: number;
  /** The run's files are recorded when it ends: until then the record holds the consents and the journal only. */
  open: boolean;
  sealedAt: string;
  version: string;
  consentTextSha256: string;
}

export interface RecordVerification {
  status: RecordStatus;
  checks: RecordCheck[];
  summary?: RecordSummary;
  signature: RecordSignatureResult;
  /** The standing statement of what the record is and is not. */
  note: string;
}

/** What the dashboard's card is given for one run. */
export interface RunRecordView extends RecordVerification {
  /** The bundle, when one was made: its size, and where it is on this machine (for the command to name). */
  bundle?: { bytes: number; path: string };
  /** `omniwarrant verify <path>` for the bundle, when there is one. */
  command?: string;
  /** Whether signing is on for runs started from now on. */
  signingOn: boolean;
}

export interface RunRecordResponse { record: RunRecordView }

/** The words for each status, as the card and the command print them. */
export const STATUS_WORDS: Record<RecordStatus, string> = {
  verified: msg("Verified"),
  altered: msg("Altered"),
  unchecked: msg("Not fully checked"),
  none: msg("No record"),
};
