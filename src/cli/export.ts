import { stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
// The same text the dashboard copies "for an agent" (web/src/agent-markdown.ts): one wording in the terminal and on the screen.
import { findingsMarkdown } from "../../web/src/agent-markdown";
import { codeFindingsSarif, isConfirmed, sarifText } from "../core/sarif";
import type { FindingRecord, Report } from "../shared/contracts";
import type { CliValues } from "./args";
import { safe } from "./display";

/**
 * What `omniwarrant findings --format` prints, and the file `--sarif` writes (docs/EXPORT.md).
 *
 * The listing (text) and the JSON are every finding, as `findings` has always shown them. The Markdown and the SARIF are reports of
 * the findings the review confirmed: a candidate that was rejected or left uncertain is not something to fix or to raise an alert for.
 */

export const outputFormats = ["text", "json", "markdown", "sarif"] as const;
export type OutputFormat = typeof outputFormats[number];

/** The format a command prints: --format, else json for --json, else the listing. The two flags cannot ask for different things. */
export function outputFormat(values: Pick<CliValues, "json" | "format">): OutputFormat {
  const asked = values.format;
  if (asked === undefined) return values.json ? "json" : "text";
  if (!(outputFormats as readonly string[]).includes(asked)) throw new Error(`Unknown format: ${safe(asked)}. Use text, json, markdown or sarif.`);
  if (values.json && asked !== "json") throw new Error("Use --json or --format, not both.");
  return asked as OutputFormat;
}

/** The file --sarif names, as it was typed, or undefined when there is none. Printing to the terminal is `--format sarif`. */
export function sarifTarget(values: Pick<CliValues, "sarif">): string | undefined {
  const file = values.sarif;
  if (file === undefined) return undefined;
  if (!file.trim()) throw new Error("--sarif needs a file name.");
  if (file === "-") throw new Error("--sarif writes a file. To print the SARIF file instead, use omniwarrant findings --format sarif.");
  return file;
}

/**
 * Looks at where the file will go before anything that costs time or money starts: a scan that ends and then cannot write
 * its file has been paid for twice.
 */
export async function checkSarifTarget(file: string): Promise<void> {
  const target = resolve(file);
  const folder = await stat(dirname(target)).catch(() => undefined);
  if (!folder?.isDirectory()) throw new Error(`Cannot write ${safe(file)}: its folder does not exist.`);
  const existing = await stat(target).catch(() => undefined);
  if (existing?.isDirectory()) throw new Error(`Cannot write ${safe(file)}: it is a folder. Give a file name.`);
}

/** Writes the SARIF log of these findings and says how many results it holds. */
export async function writeSarif(file: string, findings: readonly FindingRecord[]): Promise<number> {
  const log = codeFindingsSarif(findings);
  try { await writeFile(resolve(file), sarifText(log)); }
  catch (error) { throw new Error(`Could not write ${safe(file)} (${(error as NodeJS.ErrnoException).code ?? "write failed"}).`); }
  return log.runs.reduce((total, run) => total + run.results.length, 0);
}

/**
 * A SARIF file made from saved scans must not say "nothing found" about a project nobody scanned: a tool that takes a result the
 * file lacks for a result that is fixed would close every alert. With no scan there is nothing to speak of, and it is refused.
 */
export function requireScans(scans: readonly unknown[], everyProject: boolean): void {
  if (scans.length) return;
  throw new Error(everyProject ? "No scan has been run yet. Run omniwarrant scan first." : "No scan has been run for this directory. Run omniwarrant scan here first, or name the project: omniwarrant findings DIRECTORY.");
}

/** What to say before a SARIF file of saved scans is used: a project whose latest scan did not complete has not said what its code holds. `scans` come newest first. */
export function unfinishedScanNotes(scans: readonly Pick<Report, "root" | "project" | "state">[]): string[] {
  const seen = new Set<string>(), notes: string[] = [];
  for (const scan of scans) {
    if (scan.state === "running" || seen.has(scan.root)) continue;
    seen.add(scan.root);
    if (scan.state !== "complete") notes.push(`The latest scan of ${safe(scan.project)} did not complete (${scan.state}): the file holds only what it found, and GitHub takes an alert that a new file lacks for one that is fixed.`);
  }
  return notes;
}

/** What `--format` prints, other than the listing. */
export function renderFindings(format: Exclude<OutputFormat, "text">, findings: readonly FindingRecord[]): string {
  if (format === "json") return JSON.stringify(findings, null, 2);
  if (format === "sarif") return sarifText(codeFindingsSarif(findings)).trimEnd();
  const confirmed = findings.filter(isConfirmed);
  if (!confirmed.length) return "No confirmed findings match.";
  // One project is named in the title; findings of several keep the folder each one was found in.
  const projects = new Set(confirmed.map(finding => finding.root));
  return findingsMarkdown(confirmed, projects.size === 1 ? { project: confirmed[0]!.project, root: confirmed[0]!.root } : {});
}

/** The sentence that says some findings are not in a report, or undefined when all are. For the error stream: it never mixes into the report. */
export function leftOutNote(findings: readonly FindingRecord[]): string | undefined {
  const left = findings.filter(finding => !isConfirmed(finding)).length;
  return left ? `${left} finding${left === 1 ? " was" : "s were"} left out because the review did not confirm ${left === 1 ? "it" : "them"}.` : undefined;
}
