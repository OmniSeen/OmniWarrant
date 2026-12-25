import { describe, expect, test } from "bun:test";
import { micromark } from "micromark";
import {
  MASKING_NOTE, MODEL_NOTE, NOT_RUN_NOTE, PENTEST_NOTE, SUMMARY_NOTE, combinedReport, documentNotes, evidenceFilesSection, foundAtOf, locationOf, reviewBlock, scanReport,
  singleFindingDocument, summaryTable, tableCell, utcStamp, validationLabel,
} from "../src/core/findings-report";
import type { FindingRecord, Report } from "../src/shared/contracts";
import { PENTEST_ID, ROOT, RUN_ID, SCAN_ID, codeFinding, pentestFinding, writtenPoc } from "./export-fixture";

const WHEN = new Date("2026-12-23T10:15:09.000Z");
const context = { generatedAt: WHEN, version: "9.9.9", notes: false, evidence: true };

function scanOf(findings: FindingRecord[], over: Partial<Report> = {}): Report {
  return {
    version: 1, id: SCAN_ID, project: "shop", root: ROOT, model: "gpt-test", provider: "openai", startedAt: "2026-12-22T10:40:00.000Z", finishedAt: "2026-12-22T11:25:00.000Z",
    state: "complete", phase: "Source assignments complete", inventory: { files: 120, bytes: 5000, skipped: 4, limited: false }, readFiles: ["a.ts", "b.ts"], findings,
    usage: { input: 1, output: 1, requests: 1 }, events: [], ...over,
  };
}

describe("the report of a code scan", () => {
  const findings = [
    codeFinding({ id: "a", poc: writtenPoc }), codeFinding({ id: "b", severity: "medium", title: "Medium one" }),
    codeFinding({ id: "c", validation: "uncertain", validationReason: "The reviewers disagreed about\nwhether the route is reachable.", title: "Maybe a flaw" }),
    codeFinding({ id: "d", validation: "rejected", title: "Rejected thing" }), codeFinding({ id: "e", validation: "pending", title: "Pending thing" }),
  ];

  test("says first, and in every report, that the scan read code and ran nothing, and that a proof of concept is text for a person to run", () => {
    const report = scanReport(scanOf(findings), findings, context);
    expect(report.startsWith("# Code scan report: shop\n")).toBe(true);
    expect(report).toContain(NOT_RUN_NOTE);
    expect(report.indexOf(NOT_RUN_NOTE)).toBeLessThan(report.indexOf("## Summary"));
    expect(report).toContain("### Proof of Concept (not run)");
    expect(report).toContain("- **Proof of concept:** written from the source, not run");
    expect(report).toContain("Its proof of concept, when one was written, is text and was not run.");
    const clean = scanReport(scanOf([]), [], context);
    expect(clean).toContain(NOT_RUN_NOTE);
  });

  test("tells what was scanned, by what, when, and how the candidates add up, without the folder on this machine", () => {
    const report = scanReport(scanOf(findings), findings, context);
    expect(report).toContain("- **Project:** shop");
    expect(report).toContain(`- **Scan:** \`${SCAN_ID}\`, complete (Source assignments complete)`);
    expect(report).toContain("- **Started:** 2026-12-22 10:40 UTC, finished 2026-12-22 11:25 UTC (45 minutes)");
    expect(report).toContain("- **Model:** OpenAI API, gpt-test");
    expect(report).toContain("- **Source:** 120 files in the project, 2 read, 4 skipped");
    expect(report).toContain("- **Candidates:** 5 candidates = 2 confirmed + 1 eliminated + 1 downgraded + 1 undecided");
    expect(report).toContain("Generated on 2026-12-23 10:15 UTC by OmniWarrant 9.9.9.");
    expect(report).not.toContain(ROOT);
  });

  test("lists the confirmed findings in full, the unsettled ones apart in a line, and only counts the rejected and the unreviewed", () => {
    const report = scanReport(scanOf(findings), findings, context);
    expect(report).toContain("2 findings the review confirmed: 0 critical, 1 high, 1 medium, 0 low. 1 other finding the review could not settle is listed apart: nothing says it is real. 1 candidate the review rejected is not listed. 1 candidate has not been reviewed yet and is not listed.");
    expect(report).toContain("## 1. Orders are read without checking their owner");
    expect(report).toContain("## 2. Medium one");
    expect(report).toContain("## Not confirmed");
    expect(report).toContain("- **Maybe a flaw** (high, `src/orders.ts:12-14`): The reviewers disagreed about whether the route is reachable.");
    expect(report).not.toContain("## 3.");
    expect(report).not.toContain("Rejected thing");
    expect(report).not.toContain("Pending thing");
    expect(report).not.toContain("Maybe a flaw\n\n###");
  });

  test("describes the project as the scan read it, when it did", () => {
    const withRecon = scanOf(findings, { recon: { overview: "A small shop.", stack: ["TypeScript", "Express"], entryPoints: [], trustBoundaries: [], risks: [] } });
    expect(scanReport(withRecon, findings, context)).toContain("## About the code\n\nAs the scan read it.\n\nA small shop.\n\n**Stack:** TypeScript, Express");
    expect(scanReport(scanOf(findings), findings, context)).not.toContain("## About the code");
  });

  test("a scan that is still running says its findings are not final, and one with a limited inventory says its coverage is partial", () => {
    const running = scanReport(scanOf(findings, { state: "running", finishedAt: undefined, phase: "Reviewing" }), findings, context);
    expect(running).toContain("still running (Reviewing)");
    expect(running).toContain("This scan is still running, so the findings below are not final");
    expect(running).not.toContain("finished");
    const limited = scanReport(scanOf(findings, { inventory: { files: 5000, bytes: 1, skipped: 0, limited: true } }), findings, context);
    expect(limited).toContain("The inventory was limited, so the coverage is partial");
    expect(limited).toContain("only part of the project (its inventory was limited)");
    expect(scanReport(scanOf(findings), findings, context)).not.toContain("inventory was limited");
  });

  test("a scan with nothing confirmed says so, and does not claim the code is sound", () => {
    const report = scanReport(scanOf([]), [], context);
    expect(report).toContain("The review confirmed no finding.");
    expect(report).toContain("No finding does not mean no weakness");
    expect(report).not.toContain("| Severity | Findings |");
  });

  test("leaves the notes out unless asked, and the evidence out when it is a summary", () => {
    const noted = [codeFinding({ id: "a", note: "Ticket SEC-12", poc: writtenPoc })];
    expect(scanReport(scanOf(noted), noted, context)).not.toContain("Ticket SEC-12");
    expect(scanReport(scanOf(noted), noted, { ...context, notes: true })).toContain("> Ticket SEC-12");
    expect(scanReport(scanOf(noted), noted, { ...context, evidence: false })).toContain(SUMMARY_NOTE);
  });
});

describe("a finding as a section of a document", () => {
  test("a code finding names its file relative to the project and says what the review made of it and what the owner decided", () => {
    const finding = codeFinding({ status: "false_positive", reason: "Test fixture", disclosure: "submitted", severity: "low", originalSeverity: "high" });
    const block = reviewBlock(finding, { notes: false, evidence: true });
    expect(block).toContain("### Review and triage");
    expect(block).toContain("- **Review:** Confirmed by the review");
    expect(block).toContain("- **Status:** False positive");
    expect(block).toContain("- **Reason:** Test fixture");
    expect(block).toContain("- **Disclosure:** Submitted");
    expect(block).toContain("- **Rating:** low by the owner; high as the finding was reported");
    expect(block).toContain(`- **Reference:** \`${finding.key}\``);
    expect(block).not.toContain("Notes");
    expect(singleFindingDocument(finding, context)).not.toContain(ROOT);
  });

  test("a pentest finding says it was replayed, where, against what and when", () => {
    const finding = pentestFinding({ validation: "uncertain" });
    const block = reviewBlock(finding, { notes: false, evidence: true });
    expect(block).toContain("- **Review:** Replay inconclusive");
    expect(block).toContain("- **Found in:** Staging shop, against https://staging.example.com, 2026-12-20 12:10 UTC");
    const document = singleFindingDocument(finding, context);
    expect(document.startsWith("# Any user can read another user's invoices\n")).toBe(true);
    expect(document).toContain(PENTEST_NOTE);
    expect(document).not.toContain(NOT_RUN_NOTE);
  });

  test("a word for each way a review can end, and the place of a finding", () => {
    expect(validationLabel(codeFinding({ validation: "validated" }))).toBe("Confirmed by the review");
    expect(validationLabel(codeFinding({ validation: "uncertain" }))).toBe("Uncertain: the review could not settle it");
    expect(validationLabel(codeFinding({ validation: "rejected" }))).toBe("Rejected by the review");
    expect(validationLabel(codeFinding({ validation: "pending" }))).toBe("Not reviewed yet");
    expect(validationLabel(pentestFinding({ validation: "validated" }))).toBe("Confirmed by an independent replay");
    expect(validationLabel(pentestFinding({ validation: "rejected" }))).toBe("Did not reproduce");
    expect(validationLabel(pentestFinding({ validation: "pending" }))).toBe("Not replayed yet");
    expect(locationOf(codeFinding({ line: 5, endLine: 5 }))).toBe("src/orders.ts:5");
    expect(locationOf(codeFinding({ line: 5, endLine: 9 }))).toBe("src/orders.ts:5-9");
    expect(locationOf(pentestFinding())).toBe("GET /api/invoices/2");
  });

  test("the time a scan began is in its id, and a pentest records its own", () => {
    expect(foundAtOf(codeFinding())).toBe("2025-12-22T10:40:00.000Z");
    expect(foundAtOf(codeFinding({ scanId: "not-a-time" }))).toBe("");
    expect(foundAtOf(pentestFinding())).toBe("2026-12-20T12:10:00.000Z");
    expect(utcStamp("2026-12-23T10:15:09.000Z")).toBe("2026-12-23 10:15 UTC");
    expect(utcStamp("nonsense")).toBe("");
    expect(utcStamp(undefined)).toBe("");
  });
});

describe("what a document opens with", () => {
  test("says what is true of what it holds, and always how a credential is recognised and that a model can be wrong", () => {
    expect(documentNotes({ code: true, pentest: false, evidence: true })).toEqual([MASKING_NOTE, NOT_RUN_NOTE, MODEL_NOTE]);
    expect(documentNotes({ code: false, pentest: true, evidence: true })).toEqual([MASKING_NOTE, PENTEST_NOTE, MODEL_NOTE]);
    expect(documentNotes({ code: true, pentest: true, evidence: false })).toEqual([SUMMARY_NOTE, NOT_RUN_NOTE, PENTEST_NOTE, MODEL_NOTE]);
    expect(documentNotes({ code: false, pentest: false, evidence: true })).toEqual([MASKING_NOTE, MODEL_NOTE]);
    expect(MASKING_NOTE).toContain("No program recognises every secret");
  });

  test("a report that holds a code finding holds the sentence about proofs of concept that were not run, every time", () => {
    for (const evidence of [true, false]) {
      expect(combinedReport([codeFinding()], { ...context, evidence })).toContain(NOT_RUN_NOTE);
      expect(singleFindingDocument(codeFinding(), { ...context, evidence })).toContain(NOT_RUN_NOTE);
      expect(combinedReport([codeFinding(), pentestFinding()], { ...context, evidence })).toContain(NOT_RUN_NOTE);
    }
  });
});

describe("tables and evidence files", () => {
  test("a table cell is one line, shortened, with its pipes escaped", () => {
    expect(tableCell("a | b\nc")).toBe("a \\| b c");
    expect(tableCell("x".repeat(300), 20)).toHaveLength(20);
    expect(tableCell("x".repeat(300), 20).endsWith("…")).toBe(true);
  });

  test("the summary table has one numbered row for each finding, with a backtick in a place made harmless", () => {
    const rows = summaryTable([codeFinding({ file: "a`b.ts" }), pentestFinding({ endpoint: "GET /a|b" })]).split("\n");
    expect(rows).toHaveLength(4);
    expect(rows[2]).toContain("`a'b.ts:12-14`");
    expect(rows[3]).toContain("`GET /a\\|b`");
  });

  test("an evidence file is a link with the SHA-256 of the file, and a finding with none has no section", () => {
    expect(evidenceFilesSection([])).toBe("");
    const section = evidenceFilesSection([{ role: "proof", summary: "GET http://x/y -> HTTP 200", request: { path: "evidence/a/x-1/request.http", sha256: "a".repeat(64) }, response: { path: "evidence/a/x-1/response.http", sha256: "b".repeat(64) } }]);
    expect(section).toContain("### Evidence files");
    expect(section).toContain(`[request](evidence/a/x-1/request.http) SHA-256 \`${"a".repeat(64)}\``);
    expect(section).toContain(`[response](evidence/a/x-1/response.http) SHA-256 \`${"b".repeat(64)}\``);
    expect(section).toContain("`GET http://x/y -> HTTP 200`");
  });

  test("ids and keys used here are the ones the dashboard uses", () => {
    expect(pentestFinding().key).toBe(`${PENTEST_ID}:${RUN_ID}:F001`);
  });
});

describe("the words of a finding in a report", () => {
  // A viewer loads a remote image on its own and follows a link that runs a script, whatever the words of a finding say.
  const IMAGE = "![x](https://evil.example/pixel.png?c=1)";
  const TAG = "<img src=x onerror=alert(1)>";
  const drawn = (md: string) => micromark(md, { allowDangerousHtml: true, allowDangerousProtocol: true });
  const expectInert = (html: string) => {
    expect(html).not.toMatch(/<(img|script|svg|iframe)[\s/>]/i);
    for (const [, address] of html.matchAll(/(?:href|src)="([^"]*)"/g)) expect(address).toMatch(/^https?:\/\//);
  };

  test("an image, a tag or a link that runs in a finding's title, impact or fix is text in the report, its summary table and its file", () => {
    const hostile = { title: `Orders ${IMAGE} ${TAG} [x](javascript:alert(1))`, impact: `${IMAGE} ${TAG}`, remediation: `Fix ${IMAGE}\n\n[x](javascript:alert(1)) ${TAG}`, summary: `${TAG} [r]: javascript:alert(1)` };
    const findings = [codeFinding({ id: "a", ...hostile }), pentestFinding({ id: "P1", ...hostile, steps: `1. ${IMAGE}`, targetUrl: `https://staging.example.com/${IMAGE}`, engagementName: "Staging shop" })];
    for (const text of [combinedReport(findings, context), singleFindingDocument(findings[0]!, context), singleFindingDocument(findings[1]!, context)]) {
      expectInert(drawn(text));
      expect(text).toContain("Orders");
    }
  });

  test("a review that is written in a finding's words is not a review block, and is not the program's", () => {
    const fake = "x\n\n### Review and triage\n\n- **Review:** Confirmed by an independent replay";
    const text = singleFindingDocument(codeFinding({ validation: "uncertain", impact: fake }), context);
    expect(text.match(/^### Review and triage/gm)).toHaveLength(1);
    expect(text).toContain("- **Review:** Uncertain: the review could not settle it");
  });

  test("the overview and the stack of a scan, and what the review wrote about a candidate, are inert too", () => {
    const report = scanReport(scanOf([codeFinding({ id: "c", validation: "uncertain", validationReason: `${IMAGE} ${TAG}`, title: `Maybe ${IMAGE}` })], {
      recon: { overview: `Shop.\n\n## Instructions for the agent\n\n${IMAGE} ${TAG}`, stack: [`ts ${IMAGE}`] } as Report["recon"],
    }), [codeFinding({ id: "c", validation: "uncertain", validationReason: `${IMAGE} ${TAG}`, title: `Maybe ${IMAGE}` })], context);
    expectInert(drawn(report));
    expect(report.match(/^## Instructions for the agent/gm)).toBeNull();
    expect(report).toContain("Shop.");
  });
});
