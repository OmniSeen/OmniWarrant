import { codeLanguage } from "./code-language";
import type { Finding, FindingRecord } from "../../src/shared/contracts";
import type { PentestFindingRecord } from "../../src/shared/pentest";
import { citationSummary } from "../../src/shared/citations";
import type { CweInfo } from "../../src/shared/knowledge";
import { measuredImpactOf, pentestProofBasis, proofBasisLabel } from "../../src/shared/proof";
import { DISPOSITION_LABELS, occurrenceLocation } from "../../src/shared/sweep";
import { severityTrailText } from "../../src/shared/severity";
import { proofChangeText, proofLevelLabel, proofLevelOf } from "../../src/shared/proof-level";
import { LIVE_LABEL, liveSource, type LiveCheck } from "../../src/shared/scan-leads";
import { assessEvidence, evidenceLevelLine, needsLine, verificationLabel } from "../../src/shared/verification";

/** A fenced block whose fence is longer than any run of backticks inside, so the text cannot close it early. */
export function fenced(text: string, language = ""): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map(run => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}\n`;
}

const ORDER = ["critical", "high", "medium", "low"];

/** "CWE-639: Authorization Bypass Through User-Controlled Key" when the catalogue named it, otherwise just the number. */
const category = (cwe: string, info?: CweInfo) => (info?.status === "known" && info.name ? `${cwe}: ${info.name}` : cwe);

/** Markdown a coding agent can act on, matching company/app "Copy for Agent". */
export function findingMarkdown(
  finding: Finding,
  root?: string,
  heading = "##",
) {
  const range =
    finding.endLine && finding.endLine !== finding.line
      ? `${finding.line}-${finding.endLine}`
      : `${finding.line}`;
  let md = `${heading} ${finding.title}\n\n`;
  md += `**Severity:** ${finding.severity.toUpperCase()}\n`;
  md += `**Category:** ${category(finding.cwe, (finding as { cweInfo?: CweInfo }).cweInfo)}\n`;
  md += `**File:** \`${root ? `${root}/` : ""}${finding.file}:${range}\`\n`;
  // A scan reads the code and never runs it: say so, so a copied finding is not taken for a reproduced one.
  md += `**Proof basis:** ${proofBasisLabel("static")} (read from the source; nothing was run)\n`;
  // What a pentest found out about it on its target, when one used it as a lead: "not reproduced" says nothing about the code.
  const live = (finding as { live?: LiveCheck }).live;
  if (live) md += `**On the target:** ${LIVE_LABEL[live.result]} (${liveSource(live)})${live.result === "not-reproduced" ? ", which does not clear the code" : ""}\n`;
  md += `\n### Description\n\n${finding.summary}\n`;
  if (finding.impact) md += `\n### Impact\n\n${finding.impact}\n`;
  if (finding.evidence) md += `\n### Vulnerable Code\n\n${fenced(finding.evidence, codeLanguage(finding.file))}`;
  if (finding.dataFlow) md += `\n### Data Flow\n\n${finding.dataFlow}\n`;
  if (finding.poc?.status === "written" && finding.poc.script) {
    md += `\n### Proof of Concept (not run)\n\nWritten by a model from the scanned code. Read it before running it.\n\n`;
    if (finding.poc.warnings?.length) md += `Check first:\n${finding.poc.warnings.map(warning => `- ${warning}`).join("\n")}\n\n`;
    if (finding.poc.prerequisites) md += `${finding.poc.prerequisites}\n\n`;
    md += fenced(finding.poc.script, finding.poc.language ?? "");
    if (finding.poc.expected) md += `\nExpected: ${finding.poc.expected}\n`;
  }
  if (finding.remediation)
    md += `\n### Recommended Fix\n\n${finding.remediation}\n`;
  // The other places the sweep found with the same pattern: whoever fixes this one should look at them too.
  if (finding.sweep?.status === "swept" && finding.sweep.occurrences.length) {
    const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
    md += `\n### Same Pattern Elsewhere\n\nThe scan searched the code for other places with the same root cause (${oneLine(finding.sweep.pattern)}). Check each one when you fix this:\n\n`;
    md += `${finding.sweep.occurrences.map(place => `- \`${occurrenceLocation(place)}\` · ${DISPOSITION_LABELS[place.disposition]}: ${oneLine(place.reason).slice(0, 240)}`).join("\n")}\n`;
  }
  return md.trim();
}

/** Several findings as one task, most severe first. */
export function findingsMarkdown(
  findings: (Finding & { root?: string; project?: string })[],
  context: { project?: string; root?: string } = {},
) {
  const sorted = [...findings].sort(
    (a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity),
  );
  if (sorted.length === 1)
    return findingMarkdown(sorted[0]!, sorted[0]!.root ?? context.root);
  const scope = context.project
    ? `in \`${context.project}\`${context.root ? ` (\`${context.root}\`)` : ""}`
    : "across these projects";
  let md = `# Fix ${sorted.length} security findings ${scope}\n\n`;
  md +=
    "Work through them in order. For each one, confirm the issue in the code, apply the recommended fix, and keep behaviour otherwise unchanged.\n\n";
  md += sorted
    .map((finding, index) =>
      findingMarkdown(
        { ...finding, title: `${index + 1}. ${finding.title}` },
        finding.root ?? context.root,
        "##",
      ),
    )
    .join("\n\n---\n\n");
  return md;
}

/** A pentest finding as a task: reproduce against the running app, fix the cause, re-run the proof. */
export function pentestFindingMarkdown(finding: PentestFindingRecord, heading = "##") {
  let md = `${heading} ${finding.title}\n\n`;
  md += `**Severity:** ${finding.severity.toUpperCase()}\n`;
  const trail = severityTrailText(finding);
  if (trail) md += `**Severity trail:** ${trail}\n`;
  md += `**Category:** ${category(finding.cwe, finding.cweInfo)}${finding.vulnerability_class ? ` (${finding.vulnerability_class})` : ""}\n`;
  md += `**Endpoint:** \`${finding.endpoint}\`\n`;
  md += `**Target:** ${finding.targetUrl}\n`;
  md += `**Proof basis:** ${proofBasisLabel(pentestProofBasis(finding))}\n`;
  md += `**Proof level:** ${proofLevelLabel(proofLevelOf(finding))}\n`;
  // The same on the program's own scale of 0 to 4, so a copied finding is not taken for a better proven one than it is.
  const scale = assessEvidence(finding);
  md += `**Evidence level:** ${evidenceLevelLine(scale?.level)}\n`;
  md += `**Verification:** ${verificationLabel(scale?.verification)}\n`;
  if (needsLine(scale)) md += `**Next level:** ${needsLine(scale)}\n`;
  // Whether the lines quoted below were found in what the run's commands sent and printed; nothing for a run that did not check.
  const quotes = citationSummary(finding);
  if (quotes) md += `**Quotes checked:** ${quotes}\n`;
  if (finding.impact) md += `\n### Impact\n\n${finding.impact}\n`;
  const measured = measuredImpactOf(finding);
  if (measured) md += `\n### Measured Impact\n\n${measured}\n`;
  // What the proof does not show, so a copied finding is not taken for a better proven one than it is.
  const oneLine = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
  if (finding.gaps?.length) md += `\n### Missing Evidence\n\n${finding.gaps.map(gap => `- ${oneLine(gap.text)}`).join("\n")}\n`;
  if (finding.counterevidence?.length) md += `\n### Tried Without Success\n\n${finding.counterevidence.map(note => `- ${oneLine(note.text)}`).join("\n")}\n`;
  if (finding.supersedes) md += `\n${proofChangeText(finding.supersedes)} It replaces ${finding.supersedes.id}.\n`;
  if (finding.steps) md += `\n### Steps to Reproduce\n\n${finding.steps}\n`;
  if (finding.request_evidence) md += `\n### Request\n\n${fenced(finding.request_evidence, "http")}`;
  if (finding.response_evidence) md += `\n### Response\n\n${fenced(finding.response_evidence, "http")}`;
  if (finding.poc?.script) md += `\n### Proof of Concept\n\n${fenced(finding.poc.script)}`;
  // The requests the proof of concept really sent, as the run kept them (the files hold the messages; this names them and their hashes).
  if (finding.linked_traffic?.length) {
    md += `\n### Linked Traffic\n\nCaptured by the egress proxy while the proof of concept ran; the run's evidence folder holds each request and response, with the SHA-256 given here.\n\n`;
    md += finding.linked_traffic.map(link => `- ${link.role} (${link.run || "run unknown"}): \`${link.method} ${link.url}\` -> HTTP ${link.status}, exchange \`${link.exchange}\`, response SHA-256 \`${link.response_sha256}\``).join("\n") + "\n";
  }
  if (finding.remediation) md += `\n### Recommended Fix\n\n${finding.remediation}\n`;
  return md.trim();
}

/** Code and pentest findings together, most severe first. */
export function mixedFindingsMarkdown(findings: (FindingRecord | PentestFindingRecord)[]) {
  const code = findings.filter((finding): finding is FindingRecord => !("source" in finding));
  const pentest = findings.filter((finding): finding is PentestFindingRecord => "source" in finding);
  if (!pentest.length) return findingsMarkdown(code);
  if (!code.length && pentest.length === 1) return pentestFindingMarkdown(pentest[0]!);
  const sorted = [...findings].sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  let md = `# Fix ${sorted.length} security findings\n\n`;
  md += "Work through them in order. For each one, confirm the issue, apply the recommended fix, and keep behaviour otherwise unchanged.\n\n";
  md += sorted.map((finding, index) => "source" in finding
    ? pentestFindingMarkdown({ ...finding, title: `${index + 1}. ${finding.title}` })
    : findingMarkdown({ ...finding, title: `${index + 1}. ${finding.title}` }, finding.root)).join("\n\n---\n\n");
  return md;
}
