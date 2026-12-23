import { expect, test } from "bun:test";
import type { PentestFindingRecord } from "../../src/shared/pentest";
import {
  SEVERITY_NOT_VALIDATED, SEVERITY_STEP_HINTS, readSeverityTrace, severityLevels, severityNoteSentence, severitySteps, severityTraceOf,
  severityTrailText, withSeverityTrace,
} from "../../src/shared/severity";
import { pentestFindingMarkdown } from "../../web/src/agent-markdown";

// The engine records, for each finding, the three ratings it went through: what the tester's report amounts to, what
// the independent validator rated, and the one the report shows after the minimum for its class. The dashboard reads
// that record as untrusted data, and never shows a trail that does not end at the severity the finding carries.

const trace = { declared: "low", validated: "medium", final: "high" } as const;
const finding = (changes: Record<string, unknown> = {}) => ({ severity: "high", severity_trace: trace, ...changes });

test("a trace as the engine writes it is read as it is", () => {
  expect(readSeverityTrace(trace)).toEqual(trace);
  expect(readSeverityTrace({ declared: "high", validated: null, final: "high" })).toEqual({ declared: "high", validated: null, final: "high" });
  // A trace written without the validated rating (nobody rated it) reads the same as one with null.
  expect(readSeverityTrace({ declared: "medium", final: "medium" })).toEqual({ declared: "medium", validated: null, final: "medium" });
  expect(severityLevels).toEqual(["critical", "high", "medium", "low"]);
});

test("a trace that cannot be read is none: nothing is made up", () => {
  for (const unreadable of [
    undefined, null, "high", 3, [], {}, [trace],
    { declared: "High", validated: null, final: "high" },
    { declared: "high", validated: "urgent", final: "high" },
    { declared: "high", validated: "", final: "high" },
    { declared: "high", validated: 2, final: "high" },
    { declared: "high", validated: null },
    { validated: "high", final: "high" },
    { declared: "informational", validated: null, final: "high" },
  ]) expect(readSeverityTrace(unreadable)).toBeUndefined();
});

test("a finding keeps its trace when it ends at the finding's severity, and loses it otherwise", () => {
  expect(withSeverityTrace(finding())).toEqual(finding());
  expect(withSeverityTrace(finding({ severity_trace: { ...trace, final: "critical" } })).severity_trace).toBeUndefined();
  expect(withSeverityTrace(finding({ severity: "critical" })).severity_trace).toBeUndefined();
  expect(withSeverityTrace(finding({ severity_trace: "high" })).severity_trace).toBeUndefined();
  // Everything else about the finding is untouched, and a run from before the trace was kept has none to lose.
  expect(withSeverityTrace({ severity: "low", title: "Older" })).toEqual({ severity: "low", title: "Older" });
  expect(withSeverityTrace({ ...finding({ severity_trace: { nope: true } }), title: "x" })).toEqual({ severity: "high", title: "x" });
});

test("a screen reads the trace of a finding only when it ends at the severity the screen shows", () => {
  expect(severityTraceOf(finding())).toEqual(trace);
  expect(severityTraceOf(finding({ severity: "medium" }))).toBeUndefined();
  expect(severityTraceOf({ severity: "high" })).toBeUndefined();
  expect(severityTraceOf({})).toBeUndefined();
});

test("the steps are listed in the order the ratings were made, with what each one is", () => {
  const steps = severitySteps(trace);
  expect(steps.map(step => [step.key, step.label, step.level])).toEqual([["declared", "Declared", "low"], ["validated", "Validated", "medium"], ["final", "Final", "high"]]);
  expect(steps.map(step => step.hint)).toEqual([SEVERITY_STEP_HINTS.declared, SEVERITY_STEP_HINTS.validated, SEVERITY_STEP_HINTS.final]);
  // The declared rating is said to follow the tester's confidence: the tester never states a severity.
  expect(SEVERITY_STEP_HINTS.declared).toContain("confidence");
  const unvalidated = severitySteps({ declared: "high", validated: null, final: "high" });
  expect(unvalidated[1]).toMatchObject({ key: "validated", level: null });
  expect(SEVERITY_NOT_VALIDATED).toBe("Not validated");
});

test("the engine's note about a minimum reads as a sentence, and a finding without one has none", () => {
  expect(severityNoteSentence("raised from medium: CWE-918 is at least high")).toBe("Severity was raised from medium: CWE-918 is at least high.");
  expect(severityNoteSentence("raised from high: server side request forgery is at least high.")).toBe("Severity was raised from high: server side request forgery is at least high.");
  expect(severityNoteSentence("held at high by the owner")).toBe("Severity held at high by the owner.");
  for (const none of [undefined, "", "   "]) expect(severityNoteSentence(none)).toBe("");
});

test("the three ratings on one line for an agent say what was raised and why", () => {
  expect(severityTrailText(finding({ severity_note: "raised from medium: CWE-918 is at least high" })))
    .toBe("declared low, validated medium, final high (raised from medium: CWE-918 is at least high)");
  expect(severityTrailText({ severity: "high", severity_trace: { declared: "high", validated: null, final: "high" } })).toBe("declared high, not validated, final high");
  expect(severityTrailText({ severity: "high" })).toBe("");
  expect(severityTrailText(finding({ severity: "low" }))).toBe("");
});

const record = (changes: Record<string, unknown> = {}) => ({
  id: "F001", title: "Image fetcher", vulnerability_class: "SSRF", endpoint: "GET /api/fetch", steps: "1. fetch", request_evidence: "req", response_evidence: "res",
  impact: "reads internal pages", confidence: "low", validation: "validated", validation_reason: "replayed", severity: "high", cwe: "CWE-918", validator_evidence: "",
  remediation: "allow-list the hosts", severity_note: "raised from medium: CWE-918 is at least high", severity_trace: trace,
  key: "e:r:F001", source: "pentest", engagementId: "e", engagementName: "Shop", runId: "r", targetUrl: "https://shop.example.com",
  status: "open", note: "", foundAt: "2026-01-01T00:00:00.000Z", ...changes,
}) as unknown as PentestFindingRecord;

test("the markdown handed to an agent says the three ratings right under the severity", () => {
  const markdown = pentestFindingMarkdown(record());
  expect(markdown).toContain("**Severity:** HIGH\n**Severity trail:** declared low, validated medium, final high (raised from medium: CWE-918 is at least high)\n");
  // A run from before the ratings were kept, or a trace that does not end at the severity, adds nothing.
  expect(pentestFindingMarkdown(record({ severity_trace: undefined }))).not.toContain("Severity trail");
  expect(pentestFindingMarkdown(record({ severity: "low" }))).not.toContain("Severity trail");
});
