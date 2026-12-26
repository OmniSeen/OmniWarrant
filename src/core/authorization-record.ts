import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import {
  JOURNAL_FILE, MANIFEST_FILE, RECORD_FORMAT, RECORD_PROVES_NOT, RECORD_VERSION, SIGNATURE_FILE, SIGNATURE_FORMAT, SIGNED_NOTE, UNSIGNED_NOTE,
  type JournalKind, type JournalLine, type ManifestSignature, type RecordCheck, type RecordFile, type RecordSignatureResult,
  type RecordStatus, type RecordSummary, type RecordVerification,
} from "../shared/authorization-record";

/**
 * Checking an authorization record. This is the one place that decides whether a record holds together, and it is the same
 * code for the card on a run's page, for the report bundle's own check and for `omniwarrant verify`. It reads through a
 * `RecordSource`, so it never knows whether the files come from a folder, a zip archive or a test.
 *
 * It decides three things apart: the record agrees with itself (the journal's links, the manifest's head and lists, the
 * consents in both places), the files agree with the record (each digest), and the signature, when there is one, is the
 * signature of exactly these manifest bytes. It never opens a file's content to say what it holds: an error names a file
 * and a place, never a line of it. It talks to nothing outside the process.
 */

/* ── Hashing and canonical JSON ── */

export const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, sorted(item)]));
  }
  return value;
}

/** JSON with every object's keys in order and no spaces: the same value always gives the same text, so it can be hashed and compared. */
export const canonicalJson = (value: unknown): string => JSON.stringify(sorted(value));

/* ── The journal ── */

/** Where a run's chain begins. It names the run, so lines cannot be moved from one run's journal to another's. */
export const genesisHash = (runId: string): string => sha256Hex(`omniwarrant authorization journal v1\n${runId}`);

export const lineHash = (line: Omit<JournalLine, "hash">): string => sha256Hex(canonicalJson({ seq: line.seq, at: line.at, kind: line.kind, data: line.data, prev: line.prev }));

/** The line that follows `lines` in a journal. */
export function nextLine(runId: string, lines: readonly JournalLine[], kind: JournalKind, data: Record<string, unknown>, at: string): JournalLine {
  const last = lines[lines.length - 1];
  const body = { seq: (last?.seq ?? 0) + 1, at, kind, data, prev: last?.hash ?? genesisHash(runId) };
  return { ...body, hash: lineHash(body) };
}

export const journalText = (lines: readonly JournalLine[]): string => lines.map(line => JSON.stringify(line)).join("\n") + (lines.length ? "\n" : "");

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const journalLineSchema = z.object({
  seq: z.number().int().min(1), at: z.string().min(1).max(40),
  kind: z.enum(["run.started", "run.resumed", "run.ended", "bundle.created", "integrity.failed"]),
  data: z.record(z.string(), z.unknown()), prev: hex64, hash: hex64,
}).strict();

/** The lines of a journal, or what is wrong with its text. A line that is not a journal line stops the reading: nothing after it can be trusted. */
export function parseJournal(text: string): { lines: JournalLine[]; problem?: string } {
  const lines: JournalLine[] = [];
  const rows = text.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  for (const [index, row] of rows.entries()) {
    let parsed: z.ZodSafeParseResult<JournalLine>;
    try { parsed = journalLineSchema.safeParse(JSON.parse(row)); } catch { return { lines, problem: `Line ${index + 1} of the journal is not valid JSON.` }; }
    if (!parsed.success) return { lines, problem: `Line ${index + 1} of the journal is not a journal line.` };
    lines.push(parsed.data);
  }
  return { lines };
}

/** What breaks the chain, from the first line: a number out of order, a link to the wrong line, or a line that does not match its own hash. */
export function chainProblem(runId: string, lines: readonly JournalLine[]): string | undefined {
  for (const [index, line] of lines.entries()) {
    if (line.seq !== index + 1) return `Line ${index + 1} of the journal is numbered ${line.seq}: a line was removed, added or moved.`;
    const expectedPrev = index === 0 ? genesisHash(runId) : lines[index - 1]!.hash;
    if (line.prev !== expectedPrev) return `Line ${index + 1} of the journal does not follow the line before it: the chain is broken there.`;
    if (lineHash(line) !== line.hash) return `Line ${index + 1} of the journal was changed after it was written: its fingerprint does not match.`;
  }
  return undefined;
}

/* ── The manifest, as far as checking it needs ── */

const file = z.looseObject({ path: z.string().min(1).max(300), sha256: hex64, bytes: z.number().int().min(0) });
const consent = z.looseObject({
  via: z.enum(["dashboard", "assistant", "bench"]), action: z.enum(["start", "resume"]), at: z.string(), authorizedBy: z.string(), reference: z.string(), targets: z.array(z.string()),
});
const manifestSchema = z.looseObject({
  format: z.literal(RECORD_FORMAT), formatVersion: z.number().int().min(1),
  versions: z.looseObject({ omniwarrant: z.string() }),
  run: z.looseObject({ id: z.string().min(1).max(100), engagementId: z.string(), startedAt: z.string(), endedAt: z.string().optional(), state: z.string().optional() }),
  engagement: z.looseObject({ name: z.string(), targetUrl: z.string(), scope: z.array(z.string()), deny: z.array(z.string()), authorizedBy: z.string(), reference: z.string(), confirmed: z.literal(true) }),
  consent: z.looseObject({ version: z.number().int(), sha256: hex64, text: z.string() }),
  consents: z.array(consent),
  journal: z.looseObject({ file: z.literal(JOURNAL_FILE), lines: z.number().int().min(0), head: hex64 }),
  files: z.array(file).optional(),
  bundle: z.looseObject({ file: z.string(), builtAt: z.string(), files: z.array(file) }).optional(),
  signing: z.looseObject({ requested: z.boolean(), keyId: z.string().optional(), problem: z.string().optional() }),
  sealedAt: z.string(),
});
type Manifest = z.infer<typeof manifestSchema>;

const signatureSchema = z.object({
  format: z.literal(SIGNATURE_FORMAT), algorithm: z.literal("ed25519"), keyId: z.string().regex(/^[0-9a-f]{16}$/),
  publicKey: z.string().min(1).max(200), manifestSha256: hex64, signedAt: z.string(), signature: z.string().min(1).max(200),
}).strict();

/** The fingerprint of a public key (SPKI, DER): what a person compares with the one the tester gave them. */
export const keyFingerprint = (publicKeyDer: Uint8Array): string => sha256Hex(publicKeyDer).slice(0, 16);

/* ── Where the files come from ── */

/** What a file holds now: its fingerprint and size, that it is not there, or why it could not be read (a locked key, a read error). */
export type FileState = { sha256: string; bytes: number } | { missing: true } | { unchecked: string };

export interface RecordSource {
  /** One of the record's own files (manifest, journal, signature): its bytes, or undefined when it is not there. */
  record(name: string): Promise<Buffer | undefined>;
  /** The run's own files, when the source holds them: what each holds now. A report bundle does not hold them. */
  original?(path: string): Promise<FileState>;
  /** Every path of the run's own files now, to find one the record does not list. */
  originalsPresent?(): Promise<string[]>;
  /** The files of the report bundle, when the source has one. */
  member?(path: string): Promise<FileState>;
  /** Every member of the bundle other than the record's own files. */
  membersPresent?(): Promise<string[]>;
}

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_JOURNAL_BYTES = 16 * 1024 * 1024;
const MAX_JOURNAL_LINES = 50_000;
const SHOWN = 5;

const list = (items: readonly string[]): string => `${items.slice(0, SHOWN).join(", ")}${items.length > SHOWN ? `, and ${items.length - SHOWN} more` : ""}`;
const fileList = (files: readonly RecordFile[]): string => canonicalJson([...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(({ path, sha256, bytes }) => ({ path, sha256, bytes })));
/** The fingerprint of a list of files, as the journal's `run.ended` and `bundle.created` lines carry it. */
export const filesFingerprint = (files: readonly RecordFile[]): string => sha256Hex(fileList(files));

const lifecycle = (lines: readonly JournalLine[]) => lines.filter(line => line.kind === "run.started" || line.kind === "run.resumed" || line.kind === "run.ended");

/** The manifest's facts a person reads first. */
export function summarize(manifest: Manifest): RecordSummary {
  const consents = manifest.consents.map(({ action, at, via, authorizedBy }) => ({ action, at, via, authorizedBy: authorizedBy.trim() }));
  const last = manifest.consents[manifest.consents.length - 1];
  return {
    runId: manifest.run.id, engagementId: manifest.run.engagementId, startedAt: manifest.run.startedAt,
    ...(manifest.run.endedAt ? { endedAt: manifest.run.endedAt } : {}), ...(manifest.run.state ? { state: manifest.run.state } : {}),
    authorizedBy: (last?.authorizedBy ?? manifest.engagement.authorizedBy).trim(), reference: (last?.reference ?? manifest.engagement.reference).trim(),
    targets: manifest.engagement.scope, excluded: manifest.engagement.deny, consents,
    journalLines: manifest.journal.lines, journalHead: manifest.journal.head,
    files: manifest.files?.length ?? 0, ...(manifest.bundle ? { bundleFiles: manifest.bundle.files.length } : {}),
    open: manifest.files === undefined, sealedAt: manifest.sealedAt, version: manifest.versions.omniwarrant, consentTextSha256: manifest.consent.sha256,
  };
}

/** The signature file, read as far as checking it needs. */
function readSignature(bytes: Buffer): ManifestSignature | undefined {
  try { const parsed = signatureSchema.safeParse(JSON.parse(bytes.toString("utf8"))); return parsed.success ? parsed.data : undefined; } catch { return undefined; }
}

function checkSignature(manifestBytes: Buffer, signatureBytes: Buffer | undefined, manifest: Manifest): { check?: RecordCheck; result: RecordSignatureResult } {
  const label = "The signature is the signature of exactly this manifest";
  if (!signatureBytes) {
    // A manifest that asks for a signature, with no problem noted, and none beside it: it was removed.
    if (manifest.signing.requested && !manifest.signing.problem) {
      return { check: { id: "signature", label, result: "fail", detail: `The manifest says it was signed, but ${SIGNATURE_FILE} is not there.` }, result: { state: "invalid" } };
    }
    return { result: { state: "none" } };
  }
  const signature = readSignature(signatureBytes);
  if (!signature) return { check: { id: "signature", label, result: "fail", detail: `${SIGNATURE_FILE} is not a signature this program can read.` }, result: { state: "invalid" } };
  const fail = (detail: string) => ({ check: { id: "signature" as const, label, result: "fail" as const, detail }, result: { state: "invalid" as const, keyId: signature.keyId, signedAt: signature.signedAt } });
  let publicKey: ReturnType<typeof createPublicKey>;
  let der: Buffer;
  try {
    der = Buffer.from(signature.publicKey, "base64");
    publicKey = createPublicKey({ key: der, format: "der", type: "spki" });
    if (publicKey.asymmetricKeyType !== "ed25519") return fail("The signature's key is not an Ed25519 key.");
  } catch { return fail("The signature's key cannot be read."); }
  if (keyFingerprint(der) !== signature.keyId) return fail("The key's fingerprint is not the one the signature names.");
  if (sha256Hex(manifestBytes) !== signature.manifestSha256) return fail("The manifest was changed after it was signed.");
  let valid = false;
  try { valid = verify(null, manifestBytes, publicKey, Buffer.from(signature.signature, "base64")); } catch { valid = false; }
  if (!valid) return fail("The signature does not match the manifest.");
  return { check: { id: "signature", label, result: "pass", detail: `Signed with key ${signature.keyId}.` }, result: { state: "valid", keyId: signature.keyId, signedAt: signature.signedAt } };
}

async function compareFiles(
  files: readonly RecordFile[], read: (path: string) => Promise<FileState>, present: (() => Promise<string[]>) | undefined, own: ReadonlySet<string>,
): Promise<{ failed: string[]; unchecked: string[] }> {
  const failed: string[] = [], unchecked: string[] = [];
  for (const entry of files) {
    const state = await read(entry.path);
    if ("missing" in state) failed.push(`${entry.path} is missing`);
    else if ("unchecked" in state) unchecked.push(`${entry.path} (${state.unchecked})`);
    else if (state.sha256 !== entry.sha256 || state.bytes !== entry.bytes) failed.push(`${entry.path} is not what was recorded`);
  }
  if (present) {
    const listed = new Set(files.map(item => item.path));
    const extra = (await present()).filter(path => !listed.has(path) && !own.has(path));
    if (extra.length) failed.push(`${list(extra)} ${extra.length === 1 ? "is" : "are"} not in the record`);
  }
  return { failed, unchecked };
}

/**
 * Checks a record. The result's status is "altered" when any check fails, "unchecked" when none fails but one could not be
 * made, "none" when the source has no manifest, and "verified" otherwise.
 *
 * `expected` is for a source that is a run's own folder, when the run's own file says a record was started for it: a manifest
 * that is not there is then a record that was removed, "altered", and not a run from before records were kept, "none". A
 * report bundle has no such word to go by: a zip with no manifest is simply not a bundle.
 */
export async function verifyRecord(source: RecordSource, options: { expected?: boolean } = {}): Promise<RecordVerification> {
  const checks: RecordCheck[] = [];
  const done = (status: RecordStatus, summary?: RecordSummary, signature: RecordSignatureResult = { state: "none" }, note?: string): RecordVerification => ({
    status, checks, ...(summary ? { summary } : {}), signature,
    note: note ?? `${signature.state === "valid" ? SIGNED_NOTE : UNSIGNED_NOTE} ${RECORD_PROVES_NOT}`,
  });
  const failNow = (label: string, detail: string): RecordVerification => { checks.push({ id: "manifest", label, result: "fail", detail }); return done("altered"); };

  const manifestBytes = await source.record(MANIFEST_FILE);
  if (!manifestBytes) {
    if (!options.expected) return done("none");
    // There is no manifest to say whether the record was signed, so nothing is said about it.
    checks.push({
      id: "manifest", label: "The run's authorization record is there", result: "fail",
      detail: `This run was started with an authorization record, and ${MANIFEST_FILE} is not there: the record was removed or moved.`,
    });
    return done("altered", undefined, { state: "none" }, RECORD_PROVES_NOT);
  }
  const label = `${MANIFEST_FILE} is a readable authorization manifest`;
  if (manifestBytes.length > MAX_MANIFEST_BYTES) return failNow(label, `${MANIFEST_FILE} is larger than a manifest is.`);
  let raw: unknown;
  try { raw = JSON.parse(manifestBytes.toString("utf8")); } catch { return failNow(label, `${MANIFEST_FILE} is not valid JSON.`); }
  const version = raw && typeof raw === "object" ? (raw as { formatVersion?: unknown }).formatVersion : undefined;
  if (typeof version === "number" && version > RECORD_VERSION) {
    checks.push({ id: "manifest", label, result: "skipped", detail: `It was written by a newer OmniWarrant (record format ${version}); this one reads format ${RECORD_VERSION}. Update OmniWarrant to check it.` });
    return done("unchecked");
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return failNow(label, `${MANIFEST_FILE} is not complete${issue ? ` (${issue.path.join(".") || "its top level"}: ${issue.message})` : ""}.`);
  }
  const manifest = parsed.data;
  checks.push({ id: "manifest", label, result: "pass" });
  const summary = summarize(manifest);

  /* The journal: unbroken links, and the head the manifest names. */
  const journalBytes = await source.record(JOURNAL_FILE);
  const journalLabel = "The journal's lines are chained without a break";
  let lines: JournalLine[] = [];
  if (!journalBytes) checks.push({ id: "journal", label: journalLabel, result: "fail", detail: `${JOURNAL_FILE} is missing.` });
  else if (journalBytes.length > MAX_JOURNAL_BYTES) checks.push({ id: "journal", label: journalLabel, result: "fail", detail: `${JOURNAL_FILE} is larger than a journal is.` });
  else {
    const text = journalBytes.toString("utf8");
    if (text.split("\n").length > MAX_JOURNAL_LINES) checks.push({ id: "journal", label: journalLabel, result: "fail", detail: `${JOURNAL_FILE} has more lines than a journal has.` });
    else {
      const read = parseJournal(text);
      lines = read.lines;
      const problem = read.problem ?? chainProblem(manifest.run.id, lines)
        ?? (lines[0]?.kind !== "run.started" ? "The journal does not begin with the line that started the run." : undefined);
      const flagged = lines.find(line => line.kind === "integrity.failed");
      const noted = flagged ? `The record itself noted, at ${flagged.at}, that its journal no longer matched its manifest.` : undefined;
      checks.push({
        id: "journal", label: journalLabel,
        ...(problem || noted ? { result: "fail" as const, detail: [problem, noted].filter(Boolean).join(" ") }
          : { result: "pass" as const, detail: `${lines.length} line${lines.length === 1 ? "" : "s"}.` }),
      });
    }
  }
  const last = lines[lines.length - 1];
  const headLabel = "The manifest names the journal's last line";
  if (journalBytes && lines.length) {
    const ok = manifest.journal.lines === lines.length && manifest.journal.head === last!.hash;
    checks.push({ id: "head", label: headLabel, result: ok ? "pass" : "fail", ...(ok ? {} : { detail: manifest.journal.lines === lines.length ? "The journal's last line is not the one the manifest names." : `The journal has ${lines.length} lines, the manifest names ${manifest.journal.lines}.` }) });
  }

  /* What the manifest says must be what the journal says. */
  const starts = lines.filter(line => line.kind === "run.started" || line.kind === "run.resumed");
  const dataConsents = starts.flatMap(line => (line.data.consent ? [line.data.consent] : []));
  const latest = starts[starts.length - 1];
  const agree = canonicalJson(dataConsents) === canonicalJson(manifest.consents)
    && (!latest || canonicalJson(latest.data.engagement) === canonicalJson(manifest.engagement))
    && lines.filter(line => line.kind === "run.started").length <= 1
    && starts.every(line => line.data.runId === manifest.run.id);
  if (lines.length) {
    checks.push({
      id: "consents", label: "The consents and the engagement in the manifest are the ones the journal recorded",
      result: agree ? "pass" : "fail", ...(agree ? {} : { detail: "The manifest and the journal disagree about who consented, when, or what was authorized." }),
    });
  }
  const textOk = sha256Hex(manifest.consent.text) === manifest.consent.sha256 && (!latest || (latest.data.consentTextSha256 === manifest.consent.sha256));
  checks.push({ id: "consent-text", label: "The consent text matches its fingerprint", result: textOk ? "pass" : "fail", ...(textOk ? {} : { detail: "The consent text, its fingerprint and the journal do not agree." }) });

  /* The run's own files. */
  const cycle = lifecycle(lines);
  const end = cycle[cycle.length - 1];
  const ended = end?.kind === "run.ended";
  const own = new Set<string>();
  const filesLabel = ended ? "The run's files are the ones recorded when it ended" : "The run's files";
  if (lines.length && ended !== (manifest.files !== undefined)) {
    checks.push({ id: "files", label: filesLabel, result: "fail", detail: ended ? "The run ended, but the manifest lists no files." : "The manifest lists files for a run the journal does not show ended." });
  } else if (ended && manifest.files) {
    const bound = end!.data.filesSha256 === filesFingerprint(manifest.files) && end!.data.finishedAt === manifest.run.endedAt && end!.data.state === manifest.run.state;
    if (!bound) checks.push({ id: "files", label: filesLabel, result: "fail", detail: "The list of files, or how the run ended, is not what the journal recorded." });
    else if (source.original) {
      const { failed, unchecked } = await compareFiles(manifest.files, path => source.original!(path), source.originalsPresent, own);
      checks.push(failed.length ? { id: "files", label: filesLabel, result: "fail", detail: `${failed.join("; ")}.` }
        : unchecked.length ? { id: "files", label: filesLabel, result: "skipped", detail: `Not checked: ${list(unchecked)}.` }
        : { id: "files", label: filesLabel, result: "pass", detail: `${manifest.files.length} file${manifest.files.length === 1 ? "" : "s"}.` });
    } else {
      checks.push({ id: "files", label: "The list of the run's files is the one the journal recorded", result: "pass", detail: `${manifest.files.length} file${manifest.files.length === 1 ? "" : "s"}; the originals stay on the machine that ran the test.` });
    }
  } else if (lines.length) {
    checks.push({ id: "files", label: filesLabel, result: "pass", detail: "The run has not ended: its files are recorded when it does." });
  }

  /* The report bundle. */
  if (manifest.bundle) {
    const bundleLabel = "The report bundle holds the files that were recorded";
    const made = [...lines].reverse().find(line => line.kind === "bundle.created");
    if (!made || made.data.bundleFilesSha256 !== filesFingerprint(manifest.bundle.files)) {
      checks.push({ id: "bundle", label: bundleLabel, result: "fail", detail: "The list of the bundle's files is not the one the journal recorded." });
    } else if (source.member) {
      const own2 = new Set([MANIFEST_FILE, JOURNAL_FILE, SIGNATURE_FILE]);
      const { failed, unchecked } = await compareFiles(manifest.bundle.files, path => source.member!(path), source.membersPresent, own2);
      checks.push(failed.length ? { id: "bundle", label: bundleLabel, result: "fail", detail: `${failed.join("; ")}.` }
        : unchecked.length ? { id: "bundle", label: bundleLabel, result: "skipped", detail: `Not checked: ${list(unchecked)}.` }
        : { id: "bundle", label: bundleLabel, result: "pass", detail: `${manifest.bundle.files.length} file${manifest.bundle.files.length === 1 ? "" : "s"}.` });
    }
  }

  /* The signature, last: it covers the manifest as it was checked above. */
  const signature = checkSignature(manifestBytes, await source.record(SIGNATURE_FILE), manifest);
  if (signature.check) checks.push(signature.check);

  const status: RecordStatus = checks.some(check => check.result === "fail") ? "altered" : checks.some(check => check.result === "skipped") ? "unchecked" : "verified";
  return done(status, summary, signature.result);
}
