import { withoutHiddenCharacters } from "../shared/hidden-text";
import { ciSentence, coverageStatement, secretSentence } from "../shared/local-checks";
import { providerLabel } from "../shared/providers";
import { cacheReads } from "../shared/scan-cache";
import type { FindingRecord, Report } from "../shared/contracts";
import { occurrencePill, scanTally, sweepRows, sweepTotals, tallyLine, totalsLine } from "../shared/sweep";
// Source and project names are untrusted terminal input: the control characters, and the ones that reverse or hide text (direction overrides, zero-width marks), become spaces.
export const safe = (value: unknown) => withoutHiddenCharacters(String(value));
/** The same for a text of several lines (a report): its line breaks and tabs stay. */
export const safeLines = (text: string) => withoutHiddenCharacters(text.replace(/\r\n?/g, "\n"), " ", "\n\t");
export function printScans(scans: Report[]) {
  if (!scans.length) return console.log("No scans found. Run omniwarrant scan in your project, or omniwarrant scans --all.");
  for (const scan of scans) console.log(`${safe(scan.id)}  ${scan.state.padEnd(10)}  ${safe(scan.project)}  ${scan.findings.length} findings\n  ${safe(scan.root)}`);
}
/** " · 3 occurrences" for a confirmed finding that a sweep found more of; nothing for any other. */
const occurrences = (finding: Pick<FindingRecord, "validation" | "sweep">) => {
  const pill = finding.validation === "validated" ? occurrencePill(finding.sweep) : undefined;
  return pill ? ` · ${pill.text}` : "";
};
export function printFindings(findings: FindingRecord[]) {
  if (!findings.length) return console.log("No findings match.");
  for (const finding of findings) {
    // The disclosure state shows only once someone set it; the reason, for a status that was given one.
    const disclosure = finding.disclosure && finding.disclosure !== "none" ? `  disclosure: ${finding.disclosure}` : "";
    console.log(`${safe(finding.key)}  ${finding.severity.toUpperCase()}  ${finding.status}${disclosure}  ${finding.validation}\n  ${safe(finding.title)}\n  ${safe(finding.root)}/${safe(finding.file)}:${finding.line}${occurrences(finding)}${finding.reason ? `\n  Reason: ${safe(finding.reason)}` : ""}`);
  }
}
export function printScan(scan: Report) {
  const cache = cacheReads(scan);
  console.log(`${safe(scan.project)} · ${scan.state}\nScan: ${safe(scan.id)}\nPath: ${safe(scan.root)}\nProvider: ${providerLabel(scan.provider ?? "openai")}\nModel: ${safe(scan.model)}\nFiles: ${scan.inventory.files} · Findings: ${scan.findings.length}\nTokens: ${(scan.usage.input + scan.usage.output).toLocaleString("en-US")}${cache ? ` (${cache.tokens.toLocaleString("en-US")} read from cache)` : ""} · Estimated cost: ${scan.usage.costUsd === undefined ? "unknown" : scan.usage.costUsd > 0 && scan.usage.costUsd < 0.01 ? "<$0.01" : `$${scan.usage.costUsd.toFixed(2)}`}\n${safe(scan.phase)}`);
  if (scan.error) console.log(`Error: ${safe(scan.error)}`);
  for (const finding of scan.findings) console.log(`  ${finding.severity.toUpperCase()} [${finding.validation}] ${safe(finding.title)} (${safe(finding.file)}:${finding.line})${occurrences(finding)}`);
  // The count that checks the scan, and what its sweeps found: said only where there is something to count.
  const tally = scanTally(scan), swept = sweepRows(scan.findings);
  if (tally.candidates) console.log(`Count check: ${tallyLine(tally)}`);
  if (swept.length) console.log(`Sweep: ${totalsLine(sweepTotals(swept))}`);
  printRuleChecks(scan);
}
/** The leads found by rule, then what the audit looked at and what it did not. */
function printRuleChecks(scan: Report) {
  const local = scan.local;
  if (local) {
    for (const item of local.components.vulnerable) console.log(`  COMPONENT ${safe(item.name)} ${safe(item.version)} (${safe(item.file)}:${item.line}): ${item.vulnerabilities.map(v => `${safe(v.id)}${v.exploited ? " [exploited, CISA KEV]" : ""}`).join(", ")}`);
    for (const lead of local.secrets.leads) console.log(`  SECRET ${safe(lead.file)}:${lead.line}: ${secretSentence(lead.kind)}`);
    for (const lead of local.ci.leads) console.log(`  CI ${safe(lead.file)}:${lead.line}: ${ciSentence(lead.rule)}${lead.detail ? ` ${safe(lead.detail)}` : ""}`);
    const more = local.secrets.more + local.ci.more;
    if (more) console.log(`  ${more} more leads are not listed.`);
  }
  if (scan.state === "running") return;
  const { checked, notChecked } = coverageStatement(scan);
  for (const line of checked) console.log(`Checked: ${safe(line)}`);
  for (const line of notChecked) console.log(`Not checked: ${safe(line)}`);
}
