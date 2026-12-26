import { findingMarkdown, flatLine, inert, oneLine, pentestFindingMarkdown, plainText } from "../../web/src/agent-markdown";
import { unreadSentence } from "../harnesses/code-scanning/coverage";
import { ciSentence, coverageStatement, gapSentence, secretSentence } from "../shared/local-checks";
import type { FindingRecord, Report } from "../shared/contracts";
import { isPentestRecord, severityCounts, type ExportableFinding } from "../shared/findings-export";
import type { PentestFindingRecord } from "../shared/pentest";
import { providerLabel, type ProviderRef } from "../shared/providers";
import { scanTally, tallyLine } from "../shared/sweep";
import { DISCLOSURE_LABEL, isDisclosureState, statusLabel } from "../shared/triage";

/*
 * The documents an export is made of, as Markdown a person reads: a report of several findings, the file of one finding, and the report
 * of a code scan. They hold what the dashboard shows of a finding, in the dashboard's own words (web/src/agent-markdown.ts writes each
 * finding), with what a reader who was not here needs added: who found it, whether the review confirmed it, what the owner decided.
 *
 * Some sentences are in every document that needs them and cannot be turned off, because leaving them out would make the document say
 * more than it knows: that the proof of concept of a code scan was written from the source and has not been run, and that the masking
 * of credentials recognises them by their shape and no more.
 */

/** What the reader is told once, at the top: what was masked, and what could not be. */
export const MASKING_NOTE = "Credentials that OmniWarrant recognises by their shape (authorization and cookie headers, bearer tokens, JWTs, passwords in addresses and secret-looking query values) were replaced with [redacted]. No program recognises every secret: read the evidence (quoted source code, requests, responses and scripts) before you hand this on.";
export const SUMMARY_NOTE = "This is a summary: the quoted source code, requests, responses and scripts were left out. Credentials that OmniWarrant recognises by their shape were replaced with [redacted] in what is left.";
/** A scan reads code and never runs it; its proof of concept is text. */
export const NOT_RUN_NOTE = "Findings of a code scan come from reading the source. OmniWarrant did not run the code, and it did not run any proof of concept: a proof of concept is a script that a model wrote from the source, for you to read and to run yourself, only on a system you are authorised to test.";
export const PENTEST_NOTE = "Findings of a pentest come from a run against a target whose owner authorized the test. Each says how far it was proven; a proof of concept of a pentest was run by the pentest harness in its sandbox, with a control run, and its output is in the finding.";
export const MODEL_NOTE = "A model wrote and a model reviewed each finding, and a model can be wrong. The status of a finding is the owner's own assessment: OmniWarrant does not check it.";

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
/** A table cell: one line, the pipes escaped, and nothing in it that loads an image or adds a tag. Its words may come from a model (`inert`). */
export const tableCell = (text: string, max = 140): string => inert(clip(flatLine(text), max).replaceAll("|", "\\|"));
/** A code span for a table: backticks inside it would end it, so they become quotes. What a code span holds is drawn as it is, so it is not changed. */
const tableCode = (text: string, max = 120): string => {
  const shown = clip(flatLine(text), max).replaceAll("`", "'").replaceAll("|", "\\|");
  return shown ? `\`${shown}\`` : "";
};
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
const LEVELS = ["critical", "high", "medium", "low"] as const;
const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** "2026-12-23 10:15 UTC", or "" for a date that is not one. */
export function utcStamp(iso: string | Date | undefined): string {
  const date = iso instanceof Date ? iso : new Date(iso ?? "");
  return Number.isNaN(date.getTime()) ? "" : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** Where a finding is: a code finding's file and lines, a pentest finding's request. */
export function locationOf(finding: ExportableFinding): string {
  if (isPentestRecord(finding)) return finding.endpoint;
  return `${finding.file}:${finding.line}${finding.endLine > finding.line ? `-${finding.endLine}` : ""}`;
}

/** The project or the pentest a finding belongs to. */
export const placeOf = (finding: ExportableFinding): string => (isPentestRecord(finding) ? finding.engagementName : finding.project);

/** What the review decided, in words: a pentest's review is a replay, a scan's is a council of readers of the code. */
export function validationLabel(finding: ExportableFinding): string {
  const replay = isPentestRecord(finding);
  switch (finding.validation) {
    case "validated": return replay ? "Confirmed by an independent replay" : "Confirmed by the review";
    case "uncertain": return replay ? "Replay inconclusive" : "Uncertain: the review could not settle it";
    case "rejected": return replay ? "Did not reproduce" : "Rejected by the review";
    default: return replay ? "Not replayed yet" : "Not reviewed yet";
  }
}

/** When a finding was found: a pentest records it; a scan's id begins with the time it started. */
export function foundAtOf(finding: ExportableFinding): string {
  if (isPentestRecord(finding)) return finding.foundAt;
  const stamp = Number(finding.scanId.split("-")[0]);
  return Number.isFinite(stamp) && stamp > 0 ? new Date(stamp).toISOString() : "";
}

/** The part of a finding's page that says who it belongs to, what the review made of it and what the owner decided. */
export function reviewBlock(finding: ExportableFinding, options: { notes: boolean; evidence: boolean }): string {
  const lines = [
    `- **Review:** ${validationLabel(finding)}`,
    `- **Status:** ${statusLabel(finding.status)}`,
    ...(finding.reason ? [`- **Reason:** ${oneLine(finding.reason)}`] : []),
    ...(finding.disclosure && finding.disclosure !== "none" ? [`- **Disclosure:** ${isDisclosureState(finding.disclosure) ? DISCLOSURE_LABEL[finding.disclosure] : finding.disclosure}`] : []),
    ...(finding.originalSeverity ? [`- **Rating:** ${finding.severity} by the owner; ${finding.originalSeverity} as the finding was reported`] : []),
  ];
  if (!isPentestRecord(finding)) {
    if (finding.poc?.status === "written") lines.push(`- **Proof of concept:** written from the source, not run${options.evidence ? "" : " (left out of this summary)"}`);
    else if (finding.poc) lines.push("- **Proof of concept:** none was written");
  }
  lines.push(isPentestRecord(finding)
    ? `- **Found in:** ${oneLine(finding.engagementName)}, against ${oneLine(finding.targetUrl)}${finding.foundAt ? `, ${utcStamp(finding.foundAt)}` : ""}`
    : `- **Found in:** ${oneLine(finding.project)}${foundAtOf(finding) ? `, scan of ${utcStamp(foundAtOf(finding))}` : ""}`);
  // The client a pentest was set up for (src/shared/scope-library.ts), so that a report handed to a client says whose it is.
  if (isPentestRecord(finding) && finding.clientName) lines.push(`- **Client:** ${oneLine(finding.clientName)}`);
  lines.push(`- **Reference:** \`${finding.key}\``);
  const notes = options.notes && finding.note.trim() ? `\n\n**Notes**\n\n${finding.note.trim().split("\n").map(line => `> ${line}`).join("\n")}` : "";
  return `### Review and triage\n\n${lines.join("\n")}${notes}`;
}

/** One request and response an export holds as files for a finding: where each is in the archive and its SHA-256. */
export interface EvidenceEntry {
  /** "baseline", "proof" or "control". */
  role: string;
  /** What the request was, for the line that names it. */
  summary: string;
  request: { path: string; sha256: string };
  response: { path: string; sha256: string };
}

export function evidenceFilesSection(entries: readonly EvidenceEntry[]): string {
  if (!entries.length) return "";
  const lines = entries.map(entry => `- ${entry.role}: ${tableCode(entry.summary, 200)}\n  - [request](${entry.request.path}) SHA-256 \`${entry.request.sha256}\`\n  - [response](${entry.response.path}) SHA-256 \`${entry.response.sha256}\``);
  return `### Evidence files\n\nThe requests and responses the proof of concept sent, as the egress proxy saw them, with credentials masked. Each file is listed with its SHA-256 as it is in this archive; the manifest lists them too.\n\n${lines.join("\n")}`;
}

export interface ReportContext {
  generatedAt: Date;
  version: string;
  /** The owner's notes on the findings are in the document. */
  notes: boolean;
  /** The quoted code, requests, responses and scripts are in the document. */
  evidence: boolean;
  /** For each finding's key, its evidence files in the archive. */
  files?: ReadonlyMap<string, readonly EvidenceEntry[]>;
}

interface SectionOptions {
  /** The heading of the finding: ## in a report, # in the file of one finding. */
  heading: "#" | "##";
  /** "1. " in front of the title, in a report that numbers them. */
  number?: number;
  notes: boolean;
  evidence: boolean;
  /** The finding's evidence files, when the archive holds them. */
  files?: readonly EvidenceEntry[] | undefined;
}

/** One finding as a section of a document: the finding as the dashboard writes it, its review and triage, and its evidence files. */
export function findingSection(finding: ExportableFinding, options: SectionOptions): string {
  // A title is one line: a model can write one with a line break in it, which would end the heading.
  const title = oneLine(finding.title);
  const titled = { ...finding, title: options.number ? `${options.number}. ${title}` : title };
  const body = isPentestRecord(titled)
    ? pentestFindingMarkdown(titled as PentestFindingRecord, options.heading)
    // The folder of the project is the machine's own: the place of the code is given relative to the project.
    : findingMarkdown(titled as FindingRecord, undefined, options.heading);
  return [body, reviewBlock(finding, options), options.files ? evidenceFilesSection(options.files) : ""].filter(Boolean).join("\n\n");
}

/** The notes a document opens with, for what it holds. The sentence about proofs of concept that were not run is there whenever a code finding is. */
export function documentNotes(held: { code: boolean; pentest: boolean; evidence: boolean }): string[] {
  return [
    held.evidence ? MASKING_NOTE : SUMMARY_NOTE,
    ...(held.code ? [NOT_RUN_NOTE] : []),
    ...(held.pentest ? [PENTEST_NOTE] : []),
    MODEL_NOTE,
  ];
}
const heldBy = (findings: readonly ExportableFinding[], evidence: boolean) => ({ code: findings.some(finding => !isPentestRecord(finding)), pentest: findings.some(isPentestRecord), evidence });

/** A block quote that is one quote, not several: blank quoted lines keep the paragraphs apart. */
const quoted = (notes: readonly string[]): string => notes.map(note => `> ${note}`).join("\n>\n");

/** The summary table: one row for each finding, in the order of the report. */
export function summaryTable(findings: readonly ExportableFinding[]): string {
  const rows = findings.map((finding, index) =>
    `| ${index + 1} | ${finding.severity} | ${tableCell(finding.title)} | ${tableCode(locationOf(finding))} | ${tableCell(validationLabel(finding), 60)} | ${statusLabel(finding.status)} |`);
  return ["| # | Severity | Finding | Where | Review | Status |", "|---|---|---|---|---|---|", ...rows].join("\n");
}

function severityTable(findings: readonly ExportableFinding[]): string {
  const counts = severityCounts(findings);
  return ["| Severity | Findings |", "|---|---|", ...LEVELS.map(level => `| ${capital(level)} | ${counts[level]} |`)].join("\n");
}
const countsLine = (findings: readonly ExportableFinding[]): string => {
  const counts = severityCounts(findings);
  return LEVELS.map(level => `${counts[level]} ${level}`).join(", ");
};

/** The report of the findings chosen for an export: a summary, then each finding, a rule between them. */
export function combinedReport(findings: readonly ExportableFinding[], context: ReportContext): string {
  const head = [
    "# OmniWarrant findings report",
    `Generated on ${utcStamp(context.generatedAt)} by OmniWarrant ${context.version}. ${plural(findings.length, "finding")}: ${countsLine(findings)}.`,
    quoted(documentNotes(heldBy(findings, context.evidence))),
    "## Summary",
    findings.length ? `${severityTable(findings)}\n\n${summaryTable(findings)}` : "No finding matches what was asked for.",
  ].join("\n\n");
  const sections = findings.map((finding, index) => findingSection(finding, { heading: "##", number: index + 1, notes: context.notes, evidence: context.evidence, files: context.files?.get(finding.key) }));
  return `${[head, ...sections].join("\n\n---\n\n")}\n`;
}

/** The file of one finding, for the ZIP: its own heading, then the notes a reader needs. */
export function singleFindingDocument(finding: ExportableFinding, context: ReportContext): string {
  return `${[
    findingSection(finding, { heading: "#", notes: context.notes, evidence: context.evidence, files: context.files?.get(finding.key) }),
    quoted(documentNotes(heldBy([finding], context.evidence))),
    `Generated on ${utcStamp(context.generatedAt)} by OmniWarrant ${context.version}.`,
  ].join("\n\n---\n\n")}\n`;
}

/* ── The report of a code scan ── */

/** What the rule checks found, apart from the findings: nothing here was reviewed. Names and paths are the project's own text. */
function ruleLeads(scan: Report): string[] {
  const local = scan.local;
  if (!local) return [];
  const { components, secrets, ci } = local, at = (file: string, line: number) => tableCode(`${file}:${line}`);
  const more = (count: number) => count ? [`- ${count} more are not listed.`] : [];
  const sections: string[] = [];
  if (components.vulnerable.length) sections.push(`## Components with known vulnerabilities\n\nLeads from the lockfiles, matched by exact version${components.kev ? "" : ". The list of exploited vulnerabilities (CISA KEV) could not be read"}. Whether the project uses the affected code was not checked.\n\n${components.vulnerable.map(item =>
    `- ${tableCode(`${item.name} ${item.version}`)} (${item.ecosystem}, ${at(item.file, item.line)}): ${item.vulnerabilities.map(v => `${oneLine(v.id)}${v.exploited ? " **exploited in the wild (CISA KEV)**" : ""}${v.severity ? ` ${oneLine(v.severity).toLowerCase()}` : ""}${v.fixed.length ? `, fixed in ${oneLine(v.fixed.slice(0, 4).join(", "))}` : ""}`).join("; ")}${item.total > item.vulnerabilities.length ? `; and ${item.total - item.vulnerabilities.length} more` : ""}`).join("\n")}`);
  const gaps = [...components.gaps.map(gap => `- ${tableCode(gap.file)}: ${gapSentence(gap.gap, gap.count)}`), ...components.notes.map(note => `- ${oneLine(note)}`)];
  if (gaps.length) sections.push(`## Dependencies not checked\n\n${gaps.slice(0, 60).join("\n")}`);
  if (secrets.leads.length) sections.push(`## Committed secrets\n\nFound by their shape. No value is written here or was sent to the model.\n\n${[...secrets.leads.map(lead => `- ${at(lead.file, lead.line)}${lead.name ? ` (${tableCode(lead.name)})` : ""}: ${secretSentence(lead.kind)}`), ...more(secrets.more)].join("\n")}`);
  if (ci.leads.length) sections.push(`## CI workflows\n\n${[...ci.leads.map(lead => `- ${at(lead.file, lead.line)}: ${ciSentence(lead.rule)}${lead.detail ? ` ${tableCode(lead.detail)}` : ""}`), ...more(ci.more)].join("\n")}`);
  return sections;
}

function coverageSection(scan: Report): string {
  const { checked, notChecked } = coverageStatement(scan);
  return `## What this audit checked\n\n${checked.map(line => `- ${oneLine(line)}`).join("\n")}\n\n## What it did not check\n\n${notChecked.map(line => `- ${oneLine(line)}`).join("\n")}`;
}

const SCAN_STATE: Record<Report["state"], string> = { running: "still running", complete: "complete", partial: "partial", failed: "failed", cancelled: "cancelled" };

function duration(from: string, to: string | undefined): string {
  const start = Date.parse(from), end = Date.parse(to ?? "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const minutes = Math.round((end - start) / 60_000);
  return minutes < 1 ? "under a minute" : minutes < 60 ? plural(minutes, "minute") : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/**
 * The report of one code scan: what it read, what the review made of each candidate, and the findings it kept. It lists the findings the
 * review confirmed in full and the ones it could not settle in one line each; the candidates it rejected are counted and not listed. The
 * folder of the project on this machine is not in it. `findings` are the scan's findings as the dashboard lists them, with their triage.
 */
export function scanReport(scan: Report, findings: readonly FindingRecord[], context: { generatedAt: Date; version: string; notes?: boolean; evidence?: boolean }): string {
  const evidence = context.evidence ?? true, notes = context.notes ?? false;
  const confirmed = findings.filter(finding => finding.validation === "validated"), unsettled = findings.filter(finding => finding.validation === "uncertain");
  const rejected = findings.filter(finding => finding.validation === "rejected").length, pending = findings.filter(finding => finding.validation === "pending").length;
  const length = duration(scan.startedAt, scan.finishedAt);
  const read = scan.readFiles.length;
  const facts = [
    `- **Project:** ${scan.project}`,
    `- **Scan:** \`${scan.id}\`, ${SCAN_STATE[scan.state]}${scan.phase ? ` (${oneLine(scan.phase)})` : ""}`,
    `- **Started:** ${utcStamp(scan.startedAt)}${scan.finishedAt ? `, finished ${utcStamp(scan.finishedAt)}${length ? ` (${length})` : ""}` : ""}`,
    `- **Model:** ${providerLabel((scan.provider ?? "openai") as ProviderRef)}, ${scan.model}`,
    `- **Source:** ${plural(scan.inventory.files, "file")} in the project${read ? `, ${read} read` : ""}${scan.inventory.skipped ? `, ${scan.inventory.skipped} skipped` : ""}${scan.inventory.limited ? ". The inventory was limited, so the coverage is partial" : ""}${scan.inventory.unread?.length ? `. ${oneLine(unreadSentence(scan.inventory.unread)).replace(/\.$/, "")}` : ""}`,
    `- **Candidates:** ${tallyLine(scanTally(scan))}`,
  ];
  const recon = scan.recon;
  const about = recon && (recon.overview || recon.stack.length)
    ? [`## About the code\n\nAs the scan read it.\n\n${[recon.overview ? plainText(clip(recon.overview, 1500)) : "", recon.stack.length ? `**Stack:** ${recon.stack.slice(0, 15).map(oneLine).join(", ")}` : ""].filter(Boolean).join("\n\n")}`]
    : [];
  const summary = [
    scan.state === "running" ? "This scan is still running, so the findings below are not final: more can appear, and some can change or drop out before it finishes." : "",
    confirmed.length ? `${plural(confirmed.length, "finding")} the review confirmed: ${countsLine(confirmed)}.` : "The review confirmed no finding.",
    unsettled.length ? `${plural(unsettled.length, "other finding")} the review could not settle ${unsettled.length === 1 ? "is" : "are"} listed apart: nothing says ${unsettled.length === 1 ? "it is" : "they are"} real.` : "",
    rejected ? `${plural(rejected, "candidate")} the review rejected ${rejected === 1 ? "is" : "are"} not listed.` : "",
    pending ? `${plural(pending, "candidate")} ${pending === 1 ? "has" : "have"} not been reviewed yet and ${pending === 1 ? "is" : "are"} not listed.` : "",
  ].filter(Boolean).join(" ");
  const doubtful = unsettled.length
    ? [`## Not confirmed\n\nThe review could not settle these. They are leads for a person to check.\n\n${unsettled.map(finding => `- **${oneLine(finding.title)}** (${finding.severity}, ${tableCode(locationOf(finding)) || "no location"}): ${clip(oneLine(finding.validationReason), 300)}`).join("\n")}`]
    : [];
  const how = [
    "## How to read this report",
    [
      "- Each candidate was read against the code by a reviewer who argued for it, one who tested it and a judge. Confirmed means the review upheld it from the code; it does not mean that anyone exploited it.",
      "- A finding says where it is, why it matters and how to fix it. Its proof of concept, when one was written, is text and was not run.",
      `- No finding does not mean no weakness: the scan covered ${scan.inventory.limited ? "only part of the project (its inventory was limited)" : "what it read"}, and a reviewer can miss a flaw.`,
    ].join("\n"),
  ].join("\n\n");
  const head = [
    `# Code scan report: ${scan.project}`,
    quoted(documentNotes({ code: true, pentest: false, evidence })),
    `Generated on ${utcStamp(context.generatedAt)} by OmniWarrant ${context.version}.`,
    facts.join("\n"),
    `## Summary\n\n${summary}`,
    ...(confirmed.length ? [`${severityTable(confirmed)}\n\n${summaryTable(confirmed)}`] : []),
    ...about,
  ].join("\n\n");
  const sections = confirmed.map((finding, index) => findingSection(finding, { heading: "##", number: index + 1, notes, evidence }));
  return `${[head, ...sections, [...doubtful, ...ruleLeads(scan), coverageSection(scan), how].join("\n\n")].join("\n\n---\n\n")}\n`;
}
