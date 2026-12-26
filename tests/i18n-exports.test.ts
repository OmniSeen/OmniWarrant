import { afterEach, describe, expect, test } from "bun:test";
import { fill, setSharedTranslator } from "../src/shared/i18n-mark";
import { citationSummary } from "../src/shared/citations";
import { severityTrailText } from "../src/shared/severity";
import { mixedFindingsMarkdown } from "../web/src/agent-markdown";

/**
 * What is copied out of the dashboard for a coding agent stays English, whatever the page's language: shared code builds some sentences
 * in the page's language (say()), and none of those may reach the copied text. The test hands shared code a translator that marks every
 * sentence it touches, as the dashboard would in another language, and looks for the mark.
 */

const MARK = "⟦translated⟧";

const pentest = {
  source: "pentest", key: "p/r/F001", title: "Order of another user", severity: "high", originalSeverity: "high", vulnerability_class: "idor",
  endpoint: "GET /api/orders/{id}", cwe: "CWE-639", targetUrl: "http://shop.test", impact: "Reads any order.", steps: "1. Sign in.",
  request_evidence: "GET /api/orders/2", response_evidence: "HTTP/1.1 200 OK", remediation: "Check the owner.",
  validation: "validated", confidence: "high", proof_basis: "executed-lab", proof_level: "replayed", evidence_level: 2,
  severity_trace: { declared: "medium", validated: "high", final: "high" }, severity_note: "raised",
  evidence_check: { request: { state: "not_found", lines: 4, found: 2 }, response: { state: "found", lines: 1, found: 1 } },
  poc: { status: "proven", script: "curl http://shop.test/api/orders/2" },
  linked_traffic: [{ exchange: "x-0123456789", role: "proof", run: "attack", method: "GET", url: "http://shop.test/api/orders/2", status: 200, request_sha256: "a".repeat(64), response_sha256: "b".repeat(64) }],
  supersedes: { id: "F000", direction: "stronger", was: { validation: "pending" }, now: { validation: "validated" } },
  gaps: [{ text: "No control run." }],
};

const code = {
  id: "c1", scanId: "s1", title: "SQL built from input", severity: "critical", cwe: "CWE-89", file: "src/a.ts", line: 3, summary: "Joins input into SQL.",
  live: { result: "reproduced", pentestName: "Shop", at: "2026-12-20T10:00:00Z" },
  sweep: { status: "swept", pattern: "query(`${x}`)", occurrences: [{ file: "src/b.ts", line: 9, disposition: "confirmed", reason: "Same join." }] },
  poc: { status: "written", script: "curl x", warnings: ["Deletes rows."] },
};

describe("what is copied for a coding agent", () => {
  afterEach(() => setSharedTranslator((key, vars) => fill(key, vars), "en-US"));

  test("stays English when the dashboard is in another language", () => {
    const english = mixedFindingsMarkdown([pentest, code] as never);
    setSharedTranslator((key, vars) => `${MARK}${fill(key, vars)}`, "fr-FR");
    const elsewhere = mixedFindingsMarkdown([pentest, code] as never);
    expect(elsewhere).not.toContain(MARK);
    expect(elsewhere).toBe(english);
    expect(english).toContain("**Severity trail:** declared medium, validated high, final high (raised)");
    expect(english).toContain("**Quotes checked:** request: not found (2 of 4 lines); response: found");
  });

  test("the helpers a screen shares with it answer in English unless the screen hands them its translator", () => {
    setSharedTranslator((key, vars) => `${MARK}${fill(key, vars)}`, "fr-FR");
    expect(citationSummary(pentest)).not.toContain(MARK);
    expect(severityTrailText(pentest)).not.toContain(MARK);
  });
});
