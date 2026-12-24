import { createHash } from "node:crypto";
import { redactPatterns, redactStrings } from "../harnesses/pentest/redaction";
import { csvCell, csvText } from "../shared/csv";
import type { FindingRecord } from "../shared/contracts";
import {
  FORMAT_INFO, MAX_EXPORT_FINDINGS, chooseFindings, exportFileName, isPentestRecord, severityCounts, sortForExport,
  type ExportFilter, type ExportRequest, type ExportScope, type ExportWithin, type ExportableFinding,
} from "../shared/findings-export";
import { EXCHANGE_ID, type PentestExchangeDetail } from "../shared/exchanges";
import type { PentestFindingRecord } from "../shared/pentest";
import {
  combinedReport, documentNotes, foundAtOf, locationOf, placeOf, singleFindingDocument, validationLabel,
  type EvidenceEntry, type ReportContext,
} from "./findings-report";
import { writeZip } from "./record-zip";
import { SARIF_VERSION, codeFindingsSarif, isConfirmed, pentestFindingsSarif, sarifText, type SarifLog } from "./sarif";

/*
 * Making the file an export asks for: the Markdown report, the ZIP, the CSV or the JSON.
 *
 * Every finding is masked first, as every view of a run is (src/harnesses/pentest/redaction.ts): a pentest's findings come already
 * read through the secrets the owner supplied for that pentest, and every finding passes the credential patterns once more here,
 * code findings included, since an export is what leaves the dashboard. Nothing is written back: the saved scans and runs are as they were.
 *
 * Two things an export never does. It never says a proof of concept of a code scan was run (the documents say "not run" and the JSON
 * says `executed: false`). And it never hands a finding's own notes on unless they were asked for.
 */

/** A request that cannot be met, with the HTTP status that says why. The message is for the person. */
export class ExportError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "ExportError"; }
}

/** What an export reads. The dashboard builds it from the workspace and the pentests; tests give fakes. */
export interface ExportSource {
  /** The code findings the Findings page lists: the latest scan of each project. */
  codeFindings(): Promise<FindingRecord[]>;
  /** One scan's findings. */
  scanFindings(scanId: string): Promise<FindingRecord[]>;
  /** The pentest findings the Findings page lists: the latest run of each pentest. Absent where pentesting is not available. */
  pentestFindings?(): Promise<PentestFindingRecord[]>;
  runFindings?(pentestId: string, runId: string): Promise<PentestFindingRecord[]>;
  /** Several exchanges of a run with their two messages, masked. Absent: no evidence files. */
  runExchanges?(pentestId: string, runId: string, exchangeIds: readonly string[]): Promise<PentestExchangeDetail[]>;
}

export interface ExportContext {
  now: Date;
  version: string;
  /** For a test: a smaller ceiling than MAX_EXPORT_BYTES. */
  maxBytes?: number;
}
export interface ExportResult {
  /** The file's name for the download. */
  name: string;
  contentType: string;
  body: Uint8Array<ArrayBuffer>;
  /** How many findings it holds. */
  count: number;
  /** What could not be done or was left out, one sentence each. The ZIP's manifest and the notes of a document say it too. */
  notes: string[];
}

/** An archive or a document larger than this is refused: choose fewer findings, or leave the evidence out. */
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
/** The most requests (each with its response) a ZIP holds as files. */
export const MAX_EVIDENCE_EXCHANGES = 150;
export const MANIFEST_SCHEMA = "omniwarrant.findings-export-manifest/1";
export const JSON_SCHEMA = "omniwarrant.findings-export/1";

const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/* ── Which findings ── */

async function poolFor(source: ExportSource, within: ExportWithin | undefined): Promise<ExportableFinding[]> {
  if (within && "scanId" in within) return source.scanFindings(within.scanId);
  if (within) {
    if (!source.runFindings) throw new ExportError(404, "Pentesting is not available in this install.");
    return source.runFindings(within.pentestId, within.runId);
  }
  return [...await source.codeFindings(), ...(source.pentestFindings ? await source.pentestFindings() : [])];
}

/** The findings ticked in the list, each looked up by its key. A key that names nothing stops the export: the list has changed since it was drawn. */
async function selection(source: ExportSource, keys: readonly string[]): Promise<ExportableFinding[]> {
  const wanted = [...new Set(keys)];
  const scans = new Set<string>(), runs = new Map<string, { pentestId: string; runId: string }>();
  for (const key of wanted) {
    const [first = "", second = "", third] = key.split(":");
    if (third !== undefined) runs.set(`${first}:${second}`, { pentestId: first, runId: second });
    else scans.add(first);
  }
  const found = new Map<string, ExportableFinding>();
  for (const scanId of scans) for (const finding of await source.scanFindings(scanId)) found.set(finding.key, finding);
  for (const { pentestId, runId } of runs.values()) {
    if (!source.runFindings) throw new ExportError(404, "Pentesting is not available in this install.");
    for (const finding of await source.runFindings(pentestId, runId)) found.set(finding.key, finding);
  }
  const chosen = wanted.map(key => {
    const finding = found.get(key);
    if (!finding) throw new ExportError(404, `A selected finding was not found (${key}). The list has changed: reload the page and choose again.`);
    return finding;
  });
  return sortForExport(chosen);
}

/** The findings a request means, read now, in export order. */
export async function resolveFindings(source: ExportSource, request: Pick<ExportRequest, "scope" | "keys" | "filter" | "within">): Promise<ExportableFinding[]> {
  const found = request.scope === "selected"
    ? await selection(source, request.keys ?? [])
    : chooseFindings(await poolFor(source, request.within), { scope: request.scope, filter: request.filter });
  if (found.length > MAX_EXPORT_FINDINGS) throw new ExportError(413, `${found.length} findings match, and one export holds at most ${MAX_EXPORT_FINDINGS}. Narrow the list with a filter, or choose fewer findings.`);
  return found;
}

/** The list's filters as a file may say them: a project given by its folder on this machine is given by its name. */
export function publicFilter(filter: ExportFilter | undefined): ExportFilter | undefined {
  const project = filter?.project;
  if (!filter || !project || project === "all" || project === "code" || project === "pentests" || /^pentest:[a-f0-9-]{36}$/.test(project)) return filter;
  return { ...filter, project: project.split(/[\\/]/).filter(Boolean).pop() ?? "" };
}

/* ── What of a finding goes into a file ── */

/**
 * The finding without its evidence: what the quoted source code, requests, responses and scripts were, and the replies of the reviewers that cite
 * code, are left out; where it is, why it matters, how to fix it and how far it was proven stay. For a person who is handed a summary.
 */
export function withoutEvidence<T extends ExportableFinding>(finding: T): T {
  if (isPentestRecord(finding)) {
    const poc = finding.poc ? { status: finding.poc.status, ...(finding.poc.reason ? { reason: finding.poc.reason } : {}), ...(finding.poc.attack_result ? { attack_result: finding.poc.attack_result } : {}), ...(finding.poc.control_result ? { control_result: finding.poc.control_result } : {}) } : undefined;
    return { ...finding, request_evidence: "", response_evidence: "", validator_evidence: "", ...(poc ? { poc } : {}) } as T;
  }
  const poc = finding.poc ? { status: finding.poc.status, ...(finding.poc.language ? { language: finding.poc.language } : {}), ...(finding.poc.reason ? { reason: finding.poc.reason } : {}) } : undefined;
  const sweep = finding.sweep ? { ...finding.sweep, occurrences: finding.sweep.occurrences.map(({ defense: _defense, ...place }) => place) } : undefined;
  const { verdicts: _verdicts, duplicateReports: _duplicates, ...rest } = finding;
  return { ...rest, evidence: "", ...(poc ? { poc } : {}), ...(sweep ? { sweep } : {}) } as T;
}

/** The finding as an export holds it: credentials masked, and the evidence and the notes in or out as asked. */
export function prepareFinding<T extends ExportableFinding>(finding: T, options: { evidence: boolean; notes: boolean }): T {
  let record: T = redactStrings(finding, redactPatterns);
  if (!options.evidence) record = withoutEvidence(record);
  return options.notes ? record : { ...record, note: "" };
}

/** A code finding's record for JSON: without the folder of the project on this machine, and with the proof of concept said not to have run. */
function jsonRecord(finding: ExportableFinding): Record<string, unknown> {
  if (isPentestRecord(finding)) return { ...finding };
  const { root: _root, ...rest } = finding;
  return { ...rest, ...(finding.poc ? { poc: { ...finding.poc, executed: false } } : {}) };
}

/* ── CSV ── */

export const CSV_COLUMNS = [
  "Key", "Source", "Project or pentest", "Reference", "ID", "Title", "Severity", "Rated by the model", "CWE", "CWE name", "Review", "Status", "Reason",
  "Disclosure", "Proof basis", "Where", "Found at", "Summary", "Impact", "Remediation", "Steps to reproduce", "Notes",
] as const;

function csvRow(finding: ExportableFinding, notes: boolean): string[] {
  const pentest = isPentestRecord(finding);
  const info = finding.cweInfo;
  return [
    finding.key, pentest ? "pentest" : "code scan", placeOf(finding), pentest ? finding.runId : finding.scanId, finding.id, finding.title,
    finding.severity, finding.originalSeverity ?? "", finding.cwe, info?.status === "known" ? info.name ?? "" : "", validationLabel(finding), finding.status,
    finding.reason ?? "", finding.disclosure && finding.disclosure !== "none" ? finding.disclosure : "",
    // How the finding was proven: a code finding is read from the source, whatever its record says.
    pentest ? finding.proof_basis ?? "" : "static", locationOf(finding), foundAtOf(finding),
    // A pentest finding has no separate summary: its impact says what it is, and its measured impact says how much.
    pentest ? finding.impact : finding.summary, pentest ? finding.measured_impact ?? "" : finding.impact, finding.remediation,
    pentest ? finding.steps : "", notes ? finding.note : "",
  ].map(csvCell);
}

/** One row for each finding. No source code, request, response or script: they are long and are where secrets are. */
export function findingsCsv(findings: readonly ExportableFinding[], options: { notes: boolean }): string {
  return csvText(CSV_COLUMNS, findings.map(finding => csvRow(finding, options.notes)));
}

/* ── ZIP ── */

/** Plain letters, digits and hyphens, whatever the text says: accents are dropped, anything else becomes a hyphen. Empty when nothing is left. */
export const fileSlug = (text: string, max = 60): string => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");

/** `001-high-missing-ownership-check`: a name that is safe on every system, in order, and different for every finding. */
export const fileBase = (position: number, finding: ExportableFinding): string => `${String(position).padStart(3, "0")}-${finding.severity}-${fileSlug(finding.title) || "finding"}`;

export interface ManifestFile {
  /** Relative to the archive's folder. */
  path: string;
  sha256: string;
  bytes: number;
  kind: "report" | "finding" | "evidence";
  /** The finding it is about. */
  finding?: string;
  /** For an evidence file: which of the proof's requests it holds. */
  role?: string;
  /** For an evidence file: the SHA-256 the run recorded of the stored message, before it was masked once more for this export. */
  recordedSha256?: string;
  /** For an evidence file: false when the stored message was not the one that was hashed when it was written. */
  verified?: boolean;
}

export interface ExportManifest {
  schema: typeof MANIFEST_SCHEMA;
  generator: { name: "OmniWarrant"; version: string };
  generatedAt: string;
  scope: ExportScope;
  filter?: ExportFilter;
  within?: ExportWithin;
  options: { evidence: boolean; evidenceFiles: boolean; notes: boolean };
  counts: { findings: number; code: number; pentest: number; files: number; bySeverity: Record<"critical" | "high" | "medium" | "low", number> };
  /** What this export does and does not say, and what could not be done. */
  notes: string[];
  hashing: string;
  findings: { key: string; source: "code" | "pentest"; severity: string; title: string; validation: string; status: string; file: string }[];
  /** Every file of the archive but this one, which cannot hold its own SHA-256. */
  files: ManifestFile[];
}

interface Gathered {
  members: { name: string; data: Uint8Array }[];
  files: ManifestFile[];
  /** For each finding's key, its entries as the report (at the archive's root) and the finding's file (one folder down) link them. */
  atRoot: Map<string, EvidenceEntry[]>;
  inFindings: Map<string, EvidenceEntry[]>;
  notes: string[];
}

const emptyGathered = (): Gathered => ({ members: [], files: [], atRoot: new Map(), inFindings: new Map(), notes: [] });

/** Fetches the requests and responses the findings link and lays them out as files: evidence/<finding>/<exchange>/request.http and response.http. */
async function gatherEvidence(source: ExportSource, findings: readonly ExportableFinding[], bases: ReadonlyMap<string, string>): Promise<Gathered> {
  const gathered = emptyGathered();
  const linked = findings.filter(isPentestRecord).filter(finding => finding.linked_traffic?.length);
  if (!linked.length) {
    if (!findings.some(isPentestRecord)) gathered.notes.push("Evidence files come from pentests: no finding here is one, so there are none.");
    else gathered.notes.push("No finding here has requests and responses the run kept, so there are no evidence files.");
    return gathered;
  }
  if (!source.runExchanges) { gathered.notes.push("The requests and responses the runs kept are not available in this install, so there are no evidence files."); return gathered; }
  // Each run is read once, for every exchange its findings link, up to the limit.
  const wanted = new Map<string, { pentestId: string; runId: string; ids: Set<string> }>();
  const skipped = new Set<string>();
  let left = MAX_EVIDENCE_EXCHANGES, over = 0;
  for (const finding of linked) {
    for (const link of finding.linked_traffic ?? []) {
      // A name that is not one of the engine's exchange identifiers never becomes a path in the archive.
      if (!EXCHANGE_ID.test(link.exchange)) continue;
      const entry = wanted.get(finding.runId) ?? { pentestId: finding.engagementId, runId: finding.runId, ids: new Set<string>() };
      if (!entry.ids.has(link.exchange)) {
        if (left <= 0) { if (!skipped.has(`${finding.runId}:${link.exchange}`)) over++; skipped.add(`${finding.runId}:${link.exchange}`); continue; }
        left--;
        entry.ids.add(link.exchange);
      }
      wanted.set(finding.runId, entry);
    }
  }
  const details = new Map<string, PentestExchangeDetail>();
  for (const { pentestId, runId, ids } of wanted.values()) {
    for (const detail of await source.runExchanges(pentestId, runId, [...ids])) details.set(`${runId}:${detail.id}`, detail);
  }
  let missing = 0, unverified = 0;
  for (const finding of linked) {
    const base = bases.get(finding.key)!;
    for (const link of finding.linked_traffic ?? []) {
      if (!EXCHANGE_ID.test(link.exchange) || skipped.has(`${finding.runId}:${link.exchange}`)) continue;
      const detail = details.get(`${finding.runId}:${link.exchange}`);
      if (!detail) { missing++; continue; }
      if (!detail.verified) unverified++;
      const folder = `evidence/${base}/${link.exchange}`;
      const sides = (["request", "response"] as const).map(side => {
        const data = Buffer.from(redactPatterns(detail[side].text), "utf8");
        const file: ManifestFile = { path: `${folder}/${side}.http`, sha256: sha256(data), bytes: data.length, kind: "evidence", finding: finding.key, role: link.role, ...(detail[side].sha256 ? { recordedSha256: detail[side].sha256 } : {}), verified: detail.verified };
        gathered.members.push({ name: file.path, data });
        gathered.files.push(file);
        return file;
      });
      const summary = `${detail.method} ${detail.url} -> HTTP ${detail.status}`;
      const entryFor = (prefix: string): EvidenceEntry => ({ role: link.role, summary, request: { path: `${prefix}${sides[0]!.path}`, sha256: sides[0]!.sha256 }, response: { path: `${prefix}${sides[1]!.path}`, sha256: sides[1]!.sha256 } });
      gathered.atRoot.set(finding.key, [...(gathered.atRoot.get(finding.key) ?? []), entryFor("")]);
      gathered.inFindings.set(finding.key, [...(gathered.inFindings.get(finding.key) ?? []), entryFor("../")]);
    }
  }
  if (over) gathered.notes.push(`${over} linked request${over === 1 ? "" : "s"} beyond the limit of ${MAX_EVIDENCE_EXCHANGES} for one export ${over === 1 ? "was" : "were"} left out of the evidence files.`);
  if (missing) gathered.notes.push(`${missing} linked request${missing === 1 ? "" : "s"} could not be read from the run, so ${missing === 1 ? "it has" : "they have"} no evidence file.`);
  if (unverified) gathered.notes.push(`${unverified} request${unverified === 1 ? "" : "s"} did not match the SHA-256 the run recorded when ${unverified === 1 ? "it was" : "they were"} stored; ${unverified === 1 ? "its files are" : "their files are"} marked unverified in the manifest.`);
  return gathered;
}

const total = (members: readonly { data: Uint8Array }[]): number => members.reduce((sum, member) => sum + member.data.length, 0);
const tooLarge = (limit: number) => new ExportError(413, `This export is larger than ${limit >= 1024 * 1024 ? `${Math.round(limit / (1024 * 1024))} MB` : `${limit} bytes`}. Choose fewer findings, or leave the evidence out.`);

/** The notes of an export about what it holds, which the manifest and the JSON carry as they are. */
function exportNotes(findings: readonly ExportableFinding[], options: { evidence: boolean; notes: boolean }, extra: readonly string[]): string[] {
  return [
    ...documentNotes({ code: findings.some(finding => !isPentestRecord(finding)), pentest: findings.some(isPentestRecord), evidence: options.evidence }),
    ...(options.notes ? ["The notes the owner wrote on the findings are included."] : []),
    ...extra,
  ];
}

async function buildZip(source: ExportSource, findings: readonly ExportableFinding[], request: ExportRequest, context: ExportContext, name: string): Promise<ExportResult> {
  const folder = name.replace(/\.zip$/, "");
  const bases = new Map(findings.map((finding, index) => [finding.key, fileBase(index + 1, finding)]));
  const gathered = request.evidenceFiles ? await gatherEvidence(source, findings, bases) : emptyGathered();
  const text = (value: string) => Buffer.from(redactPatterns(value), "utf8");
  const documents: { name: string; data: Buffer; file: ManifestFile }[] = [];
  const add = (path: string, data: Buffer, kind: ManifestFile["kind"], finding?: string) => documents.push({ name: path, data, file: { path, sha256: sha256(data), bytes: data.length, kind, ...(finding ? { finding } : {}) } });
  const base: Omit<ReportContext, "files"> = { generatedAt: context.now, version: context.version, notes: request.notes, evidence: request.evidence };
  add("report.md", text(combinedReport(findings, { ...base, files: gathered.atRoot })), "report");
  for (const finding of findings) add(`findings/${bases.get(finding.key)}.md`, text(singleFindingDocument(finding, { ...base, files: gathered.inFindings })), "finding", finding.key);
  const files = [...documents.map(document => document.file), ...gathered.files];
  const manifest: ExportManifest = {
    schema: MANIFEST_SCHEMA, generator: { name: "OmniWarrant", version: context.version }, generatedAt: context.now.toISOString(),
    scope: request.scope, ...(request.filter ? { filter: publicFilter(request.filter) } : {}), ...(request.within ? { within: request.within } : {}),
    options: { evidence: request.evidence, evidenceFiles: request.evidenceFiles, notes: request.notes },
    counts: { findings: findings.length, code: findings.filter(finding => !isPentestRecord(finding)).length, pentest: findings.filter(isPentestRecord).length, files: files.length + 1, bySeverity: severityCounts(findings) },
    notes: exportNotes(findings, request, gathered.notes),
    hashing: "SHA-256 of each file as it is in this archive, in lowercase hexadecimal. Check one with `sha256sum <file>`, and compare it with the line for that file here.",
    findings: findings.map(finding => ({ key: finding.key, source: isPentestRecord(finding) ? "pentest" : "code", severity: finding.severity, title: finding.title, validation: finding.validation, status: finding.status, file: `findings/${bases.get(finding.key)}.md` })),
    files,
  };
  const members = [...documents.map(({ name: path, data }) => ({ name: `${folder}/${path}`, data })), ...gathered.members.map(member => ({ ...member, name: `${folder}/${member.name}` })), { name: `${folder}/manifest.json`, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8") }];
  if (total(members) > (context.maxBytes ?? MAX_EXPORT_BYTES)) throw tooLarge(context.maxBytes ?? MAX_EXPORT_BYTES);
  const body = new Uint8Array(writeZip(members, context.now));
  return { name, contentType: FORMAT_INFO.zip.mime, body, count: findings.length, notes: gathered.notes };
}

/* ── SARIF ── */

/**
 * The SARIF log of the findings: P2's converter (src/core/sarif.ts), the one `omniwarrant findings --format sarif` and the dashboard's SARIF
 * downloads use, so that the two cannot disagree about what a result is. A scan's findings and a pentest's make runs of their own; with more
 * than one run, each is named, or a reader that takes runs of one tool for one cannot tell them apart. Only the findings the review confirmed
 * are results, and the file never holds quoted code, a request, a script or a note (and masks the credentials it can recognise: src/core/sarif-redaction.ts).
 */
function buildSarif(findings: readonly ExportableFinding[], context: ExportContext, name: string): ExportResult {
  const code = findings.filter((finding): finding is FindingRecord => !isPentestRecord(finding)), pentest = findings.filter(isPentestRecord);
  const options = { version: context.version };
  const runs = [...(code.length || !pentest.length ? codeFindingsSarif(code, options).runs : []), ...(pentest.length ? pentestFindingsSarif(pentest, options).runs : [])];
  if (runs.length > 1) runs.forEach((run, index) => { run.automationDetails ??= { id: `omniwarrant/${String(run.properties.kind ?? "run")}-${index + 1}/` }; });
  const log: SarifLog = { version: SARIF_VERSION, runs };
  const body = Buffer.from(sarifText(log), "utf8");
  if (body.length > (context.maxBytes ?? MAX_EXPORT_BYTES)) throw tooLarge(context.maxBytes ?? MAX_EXPORT_BYTES);
  const results = runs.reduce((total, run) => total + run.results.length, 0);
  const left = findings.filter(finding => !isConfirmed(finding)).length;
  return {
    name, contentType: FORMAT_INFO.sarif.mime, body, count: results,
    notes: left ? [`${left} finding${left === 1 ? " was" : "s were"} left out of the SARIF file because the review did not confirm ${left === 1 ? "it" : "them"}.`] : [],
  };
}

/* ── The export ── */

/**
 * Reads the findings a request means and makes the file. The same findings and the same moment make the same file, byte for byte.
 * Throws an ExportError for what the person can fix: a key that names nothing, a selection that is too large, a file that is too big.
 */
export async function buildExport(source: ExportSource, request: ExportRequest, context: ExportContext): Promise<ExportResult> {
  const chosen = await resolveFindings(source, request);
  const name = exportFileName(request.format, context.now);
  const findings = chosen.map(finding => prepareFinding(finding, request));
  const base: ReportContext = { generatedAt: context.now, version: context.version, notes: request.notes, evidence: request.evidence };
  let text: string;
  switch (request.format) {
    case "zip": return buildZip(source, findings, request, context, name);
    // The converter takes the findings as the dashboard lists them: it masks its own log, and a result's fingerprint is made from the finding as it
    // is, so that the file is the one the command line and the downloads of a scan and a run make for the same findings.
    case "sarif": return buildSarif(chosen, context, name);
    case "markdown": text = redactPatterns(combinedReport(findings, base)); break;
    case "csv": text = findingsCsv(findings, request); break;
    case "json": {
      const document = {
        schema: JSON_SCHEMA, generator: { name: "OmniWarrant", version: context.version }, generatedAt: context.now.toISOString(),
        scope: request.scope, ...(request.filter ? { filter: publicFilter(request.filter) } : {}), ...(request.within ? { within: request.within } : {}),
        options: { evidence: request.evidence, notes: request.notes },
        notes: exportNotes(findings, request, []),
        counts: { findings: findings.length, bySeverity: severityCounts(findings) },
        findings: findings.map(jsonRecord),
      };
      text = `${JSON.stringify(document, null, 2)}\n`;
      break;
    }
  }
  const body = Buffer.from(text, "utf8");
  if (body.length > (context.maxBytes ?? MAX_EXPORT_BYTES)) throw tooLarge(context.maxBytes ?? MAX_EXPORT_BYTES);
  return { name, contentType: FORMAT_INFO[request.format].mime, body, count: findings.length, notes: [] };
}
