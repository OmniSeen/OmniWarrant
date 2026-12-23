import { expect, test } from "bun:test";
import {
  MISSING_LENGTH, MISSING_SHOWN, NOT_CHECKED_HINT, NOT_CHECKED_LABEL, citationFields, citationHint, citationLabel, citationStates,
  citationSummary, citationTone, citationWords, evidenceCheckOf, isCitationState, readEvidenceCheck, readQuoteCheck, withEvidenceCheck,
  type QuoteCheck,
} from "../../src/shared/citations";
import type { PentestFindingRecord, PentestReportFinding } from "../../src/shared/pentest";
import { pentestFindingMarkdown } from "../../web/src/agent-markdown";

const found: QuoteCheck = { state: "found", lines: 3, found: 3 };
const notFound: QuoteCheck = { state: "not_found", lines: 4, found: 2, missing: ["secret: the-flag-is-here-12345", "a second invented line"] };
const cut: QuoteCheck = { state: "unverifiable", lines: 1, found: 0, reason: "1 command output was cut at the size limit, so the line may be in the part that was cut" };

test("the three answers are a closed list and each has its own words, colour and hint", () => {
  expect(citationStates).toEqual(["found", "not_found", "unverifiable"]);
  expect(citationFields).toEqual(["request", "response", "validator"]);
  for (const value of citationStates) expect(isCitationState(value)).toBe(true);
  for (const value of [undefined, null, "", "verified", "Found", "not found", 1, {}]) expect(isCitationState(value)).toBe(false);
  expect([found, notFound, cut].map(citationLabel)).toEqual(["Quote verified", "Quote not found", "Quote not verifiable"]);
  expect([found, notFound, cut].map(citationTone)).toEqual(["good", "warn", "muted"]);
  const notes = " Lines that start with # are the tester's own notes and were not checked.";
  expect(citationHint(found)).toBe(`All 3 quoted lines were found in what the run's commands sent or printed.${notes}`);
  expect(citationHint({ state: "found", lines: 1, found: 1 })).toBe(`The line quoted was found in what the run's commands sent or printed.${notes}`);
  expect(citationHint(notFound)).toBe("2 quoted lines were not found in what the run's commands sent or printed (of 4). For example: secret: the-flag-is-here-12345");
  expect(citationHint({ state: "not_found", lines: 1, found: 0 })).toBe("1 quoted line was not found in what the run's commands sent or printed (of 1).");
  expect(citationHint(cut)).toContain("Could not be checked: 1 command output was cut at the size limit");
  expect(citationHint({ state: "unverifiable", lines: 0, found: 0 })).toBe("Could not be checked.");
});

test("a run that did not check says so instead of guessing", () => {
  expect(citationLabel(undefined)).toBe(NOT_CHECKED_LABEL);
  expect(NOT_CHECKED_LABEL).toBe("Not checked");
  expect(citationTone(undefined)).toBe("muted");
  expect(citationHint(undefined)).toBe(NOT_CHECKED_HINT);
  expect(citationWords(undefined)).toBe("not checked");
  expect(citationSummary({})).toBe("");
});

test("one answer reads as words, and all of a finding's answers as one line", () => {
  expect([found, notFound, cut].map(citationWords)).toEqual(["found", "not found (2 of 4 lines)", "not verifiable"]);
  expect(citationSummary({ evidence_check: { request: found, response: notFound, validator: cut } }))
    .toBe("request: found; response: not found (2 of 4 lines); replay: not verifiable");
  expect(citationSummary({ evidence_check: { response: found } })).toBe("response: found");
  expect(citationSummary({ evidence_check: { response: "nope" } })).toBe("");
});

test("an answer is read defensively: what is not one of the three, or makes no sense, is dropped or bounded", () => {
  expect(readQuoteCheck(notFound)).toEqual(notFound);
  expect(readQuoteCheck(found)).toEqual(found);
  for (const bad of [undefined, null, "found", 3, [], {}, { state: "verified" }, { state: "FOUND", lines: 1, found: 1 }]) expect(readQuoteCheck(bad)).toBeUndefined();
  // Counts that are not counts become zero; more found than looked up is cut back to the lines looked up.
  expect(readQuoteCheck({ state: "found", lines: "3", found: -1 })).toEqual({ state: "found", lines: 0, found: 0 });
  expect(readQuoteCheck({ state: "found", lines: 2.5, found: 1 })).toEqual({ state: "found", lines: 0, found: 0 });
  expect(readQuoteCheck({ state: "found", lines: 2, found: 9 })).toEqual({ state: "found", lines: 2, found: 2 });
  expect(readQuoteCheck({ state: "found", lines: 10_000_000, found: 1 })).toEqual({ state: "found", lines: 0, found: 0 });
  // The lines that were not found: at most five, text only, none empty, each cut at the length the engine keeps.
  const many = Array.from({ length: 9 }, (_, n) => `line ${n} ${"x".repeat(400)}`);
  const read = readQuoteCheck({ state: "not_found", lines: 9, found: 0, missing: [...many, 7, "", "   ", null] })!;
  expect(read.missing).toHaveLength(MISSING_SHOWN);
  expect(read.missing!.every(line => line.length <= MISSING_LENGTH + 3 && line.endsWith("..."))).toBe(true);
  expect(readQuoteCheck({ state: "not_found", lines: 1, found: 0, missing: "one line" })).toEqual({ state: "not_found", lines: 1, found: 0 });
  expect(readQuoteCheck({ state: "unverifiable", lines: 0, found: 0, reason: `  ${"r".repeat(900)}  ` })!.reason!.length).toBeLessThan(310);
  expect(readQuoteCheck({ state: "unverifiable", lines: 0, found: 0, reason: 5 })).toEqual({ state: "unverifiable", lines: 0, found: 0 });
});

test("a finding's answers keep the fields that are readable and none when nothing is", () => {
  expect(readEvidenceCheck({ request: found, response: notFound, validator: cut })).toEqual({ request: found, response: notFound, validator: cut });
  expect(readEvidenceCheck({ response: found, request: "garbled", extra: found })).toEqual({ response: found });
  for (const bad of [undefined, null, "found", 4, [found], {}, { request: "x" }]) expect(readEvidenceCheck(bad)).toBeUndefined();
  expect(evidenceCheckOf({ evidence_check: { response: notFound } })).toEqual({ response: notFound });
  expect(evidenceCheckOf({})).toBeUndefined();
});

test("a finding with its answers settled drops what cannot be read and leaves every other field as it was", () => {
  const original = { id: "F001", title: "t", evidence_check: { request: "garbled", response: notFound } };
  const settled = withEvidenceCheck(original);
  expect(settled).toEqual({ id: "F001", title: "t", evidence_check: { response: notFound } });
  expect(original.evidence_check.request).toBe("garbled"); // the value given is not changed
  const unreadable = withEvidenceCheck({ id: "F002", evidence_check: { request: 1 } });
  expect("evidence_check" in unreadable).toBe(false);
  expect("evidence_check" in withEvidenceCheck({ id: "F003" })).toBe(false);
});

const pentest = (changes: Record<string, unknown> = {}) => ({
  id: "F001", title: "Any user can read another user's order", vulnerability_class: "idor", endpoint: "GET /api/orders/{id}",
  steps: "1. Sign in as A", request_evidence: "GET /api/orders/7", response_evidence: "200 OK", impact: "Reads other users' orders",
  confidence: "high", validation: "validated", validation_reason: "", severity: "high", cwe: "CWE-639", validator_evidence: "", remediation: "",
  key: "e:r:F001", source: "pentest", engagementId: "e", engagementName: "Staging", runId: "r", targetUrl: "https://staging.example.com",
  status: "open", note: "", foundAt: "2026-01-01T00:00:00.000Z", ...changes,
}) as unknown as PentestFindingRecord & PentestReportFinding;

test("the finding copied for an agent says what was checked, and says nothing for a run that did not check", () => {
  const markdown = pentestFindingMarkdown(pentest({ evidence_check: { request: found, response: notFound } }));
  expect(markdown).toContain("**Quotes checked:** request: found; response: not found (2 of 4 lines)");
  expect(markdown.indexOf("**Quotes checked:**")).toBeLessThan(markdown.indexOf("### Request"));
  expect(pentestFindingMarkdown(pentest())).not.toContain("Quotes checked");
  expect(pentestFindingMarkdown(pentest({ evidence_check: { response: "garbled" } }))).not.toContain("Quotes checked");
});
