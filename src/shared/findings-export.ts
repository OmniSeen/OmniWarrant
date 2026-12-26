import { z } from "zod";
import type { FindingRecord } from "./contracts";
import { msg } from "./i18n-mark";
import type { PentestFindingRecord } from "./pentest";
import { severityLevels } from "./severity";
import { MAX_BULK_FINDINGS, isClosedStatus, isDisclosureState } from "./triage";

/*
 * Exporting findings: what the Export window asks for, which findings that means, and what is made of them.
 *
 * Everything here is plain data and pure functions, so that the window, the server and the tests share one meaning of "the
 * current filter" and of "all": the window counts what it will export with the same function the server exports with.
 * What is written (the Markdown, the ZIP, the CSV and the JSON) is src/core/findings-export.ts; the route is src/server/exports.ts.
 */

/** A finding as the findings list shows it: a code finding or a pentest finding. */
export type ExportableFinding = FindingRecord | PentestFindingRecord;
export const isPentestRecord = (finding: ExportableFinding): finding is PentestFindingRecord => "source" in finding && finding.source === "pentest";

/* ── What can be asked for ── */

export const EXPORT_FORMATS = ["markdown", "zip", "csv", "json", "sarif"] as const;
export type ExportFormat = typeof EXPORT_FORMATS[number];

export interface FormatInfo {
  label: string;
  /** The file's extension, without the dot. */
  extension: string;
  mime: string;
  /** What the file holds, for the window. */
  detail: string;
}
export const FORMAT_INFO: Record<ExportFormat, FormatInfo> = {
  markdown: { label: "Markdown", extension: "md", mime: "text/markdown; charset=utf-8", detail: msg("One report: a summary, then each finding.") },
  zip: { label: "ZIP", extension: "zip", mime: "application/zip", detail: msg("The report, one Markdown file for each finding and a manifest with the SHA-256 of every file.") },
  csv: { label: "CSV", extension: "csv", mime: "text/csv; charset=utf-8", detail: msg("One row for each finding, for a spreadsheet or a ticket tracker. No source code, requests or scripts.") },
  json: { label: "JSON", extension: "json", mime: "application/json; charset=utf-8", detail: msg("The findings with all their fields, for tools.") },
  sarif: { label: "SARIF", extension: "sarif", mime: "application/sarif+json; charset=utf-8", detail: msg("The confirmed findings as SARIF 2.1.0, for GitHub code scanning and CI tools. No source code, requests, responses or scripts.") },
};

/** A CSV and a SARIF file hold no evidence whatever is asked: the quoted code, the requests and the scripts are where secrets are. */
export const holdsEvidence = (format: ExportFormat): boolean => format !== "csv" && format !== "sarif";
/** A SARIF file holds none of the owner's notes either; a CSV has a column for them. */
export const holdsNotes = (format: ExportFormat): boolean => format !== "sarif";

/** Which findings: the ones ticked in the list, the ones the list shows with its filters, or every finding. */
export const EXPORT_SCOPES = ["selected", "filtered", "all"] as const;
export type ExportScope = typeof EXPORT_SCOPES[number];

/** The most findings a ticked selection can name: with the longest keys it still fits the dashboard's 64 KB request limit (the same ceiling as a bulk change of status). */
export const MAX_EXPORT_KEYS = MAX_BULK_FINDINGS;
/** The most findings one export holds, however they were chosen. */
export const MAX_EXPORT_FINDINGS = 1000;

/** A code finding's key is `scan:finding`; a pentest finding's is `pentest:run:finding`. The same shapes the dashboard's routes accept. */
export const CODE_KEY = /^[a-zA-Z0-9-]+:[a-zA-Z0-9-]+$/;
export const PENTEST_KEY = /^[a-f0-9-]{36}:[a-f0-9-]{36}:[A-Za-z0-9_-]{1,40}$/;
const SCAN_ID = /^[a-zA-Z0-9-]{1,80}$/;
const UUID = /^[a-f0-9-]{36}$/;

/**
 * The list's filters, as the page keeps them in its address. A criterion that is missing does not filter: only what the person
 * set narrows the export. Candidates the review rejected are left out unless `rejected` asks for them.
 */
export const exportFilterSchema = z.object({
  /** "all", "code", "pentests", "pentest:<id>", "client:<id>" (the pentests of one saved client) or a project's folder, as the Findings page's project filter says. */
  project: z.string().max(4096).optional(),
  severity: z.enum(["all", ...severityLevels]).optional(),
  /** "open", "closed", "all", or one status. */
  status: z.string().max(40).optional(),
  /** Only the findings the review confirmed. */
  validated: z.boolean().optional(),
  /** "all" or one disclosure state. */
  disclosure: z.string().max(40).optional(),
  /** Candidates the review rejected are listed too. */
  rejected: z.boolean().optional(),
  /** The list's search: a word of the title, the place, the project and the CWE. */
  search: z.string().max(200).optional(),
}).strict();
export type ExportFilter = z.infer<typeof exportFilterSchema>;

/** The findings of one scan or one pentest run only: the Export button of a scan's page and of a run's page. */
export const exportWithinSchema = z.union([
  z.object({ scanId: z.string().regex(SCAN_ID, msg("Invalid scan.")) }).strict(),
  z.object({ pentestId: z.string().regex(UUID, msg("Invalid pentest.")), runId: z.string().regex(UUID, msg("Invalid run.")) }).strict(),
]);
export type ExportWithin = z.infer<typeof exportWithinSchema>;

export const exportRequestSchema = z.object({
  format: z.enum(EXPORT_FORMATS),
  scope: z.enum(EXPORT_SCOPES),
  /** For `selected`: the keys of the ticked findings. */
  keys: z.array(z.string().trim().min(1).max(400)).max(MAX_EXPORT_KEYS).optional(),
  /** For `filtered`: the list's filters. */
  filter: exportFilterSchema.optional(),
  /** Narrows `filtered` and `all` to one scan or one run. */
  within: exportWithinSchema.optional(),
  /** The source excerpts, requests, responses and scripts are in the documents. Off: a summary of each finding. */
  evidence: z.boolean().default(true),
  /** ZIP only: the requests and responses a run kept for its findings go in as files, each with its SHA-256. */
  evidenceFiles: z.boolean().default(false),
  /** The notes the person wrote on a finding. Off: they stay in the dashboard. */
  notes: z.boolean().default(false),
}).strict().superRefine((value, context) => {
  if (value.scope === "selected") {
    if (!value.keys?.length) context.addIssue({ code: "custom", path: ["keys"], message: msg("Choose at least one finding to export.") });
    for (const key of value.keys ?? []) {
      if (!CODE_KEY.test(key) && !PENTEST_KEY.test(key)) context.addIssue({ code: "custom", path: ["keys"], message: msg("Invalid finding key.") });
    }
    if (value.filter || value.within) context.addIssue({ code: "custom", path: ["scope"], message: msg("A selection is named by its keys: leave the filter and the scan or run out.") });
  } else if (value.keys) {
    context.addIssue({ code: "custom", path: ["keys"], message: msg("Keys go with a selection only.") });
  }
  if (value.scope === "all" && value.filter) context.addIssue({ code: "custom", path: ["filter"], message: msg("All findings means no filter.") });
  if (value.evidenceFiles && value.format !== "zip") context.addIssue({ code: "custom", path: ["evidenceFiles"], message: msg("Evidence files can only go in a ZIP.") });
  else if (value.evidenceFiles && !value.evidence) context.addIssue({ code: "custom", path: ["evidenceFiles"], message: msg("Evidence files are evidence: turn the evidence on, or leave them out.") });
});
/** What the server works with: the request with its defaults filled in. */
export type ExportRequest = z.output<typeof exportRequestSchema>;
/** What a caller sends: the options may be left out. */
export type ExportRequestInput = z.input<typeof exportRequestSchema>;

/* ── Which findings ── */

/** What the list's search looks in: the title, where it is, which project or pentest, and the CWE (the same words the list searches). */
export function exportSearchText(finding: ExportableFinding): string {
  const place = isPentestRecord(finding) ? finding.engagementName : finding.project;
  const where = isPentestRecord(finding) ? finding.endpoint : `${finding.file}:${finding.line}`;
  return `${finding.title} ${where} ${place} ${finding.cwe}`.toLowerCase();
}

function matchesProject(finding: ExportableFinding, project: string | undefined): boolean {
  if (!project || project === "all") return true;
  if (isPentestRecord(finding)) return project === "pentests" || project === `pentest:${finding.engagementId}` || (finding.clientId !== undefined && project === `client:${finding.clientId}`);
  return project === "code" || finding.root === project;
}

function matchesStatus(status: string, wanted: string | undefined): boolean {
  if (!wanted || wanted === "all") return true;
  if (wanted === "open") return !isClosedStatus(status);
  if (wanted === "closed") return isClosedStatus(status);
  return status === wanted;
}

/** Whether the list, set as `filter` says, shows this finding. A disclosure filter this build does not know (an old link) keeps everything, as the list does. */
export function matchesExportFilter(finding: ExportableFinding, filter: ExportFilter = {}): boolean {
  if (!filter.rejected && finding.validation === "rejected") return false;
  if (filter.validated && finding.validation !== "validated") return false;
  if (filter.severity && filter.severity !== "all" && finding.severity !== filter.severity) return false;
  if (!matchesStatus(finding.status, filter.status)) return false;
  if (filter.disclosure && isDisclosureState(filter.disclosure) && (finding.disclosure ?? "none") !== filter.disclosure) return false;
  if (!matchesProject(finding, filter.project)) return false;
  const needle = filter.search?.trim().toLowerCase();
  return !needle || exportSearchText(finding).includes(needle);
}

const RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
/**
 * The order of an export: the most severe first, then code before pentests, then by project or pentest, title and key, so that the same
 * findings always make the same file.
 */
export function compareForExport(a: ExportableFinding, b: ExportableFinding): number {
  const place = (finding: ExportableFinding) => (isPentestRecord(finding) ? finding.engagementName : finding.project);
  return (RANK[a.severity] ?? 4) - (RANK[b.severity] ?? 4)
    || Number(isPentestRecord(a)) - Number(isPentestRecord(b))
    || place(a).localeCompare(place(b))
    || a.title.localeCompare(b.title)
    || a.key.localeCompare(b.key);
}
export const sortForExport = <T extends ExportableFinding>(findings: readonly T[]): T[] => [...findings].sort(compareForExport);

/**
 * The findings of `pool` that a request means, in export order. A selection is the ticked keys the pool still holds; the filtered
 * scope is the list as it shows; all is every finding (the ones the review rejected apart). The window counts with this, and the
 * server, which reads a selection's findings by their keys, uses it for the other two.
 */
export function chooseFindings<T extends ExportableFinding>(pool: readonly T[], request: { scope: ExportScope; keys?: readonly string[] | undefined; filter?: ExportFilter | undefined }): T[] {
  const keys = new Set(request.keys ?? []);
  const chosen = request.scope === "selected" ? pool.filter(finding => keys.has(finding.key))
    : request.scope === "all" ? pool.filter(finding => matchesExportFilter(finding))
    : pool.filter(finding => matchesExportFilter(finding, request.filter));
  return sortForExport(chosen);
}

/** How many of each rating a set of findings has. */
export function severityCounts(findings: readonly { severity: string }[]): Record<"critical" | "high" | "medium" | "low", number> {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) if (finding.severity in counts) counts[finding.severity as keyof typeof counts]++;
  return counts;
}

/** The name an export file gets: `omniwarrant-findings-20261223-101500.zip`, in UTC so that two people name it alike. */
export function exportFileName(format: ExportFormat, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");
  return `omniwarrant-findings-${stamp}.${FORMAT_INFO[format].extension}`;
}
