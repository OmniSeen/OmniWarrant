import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PentestReportFinding } from "../../src/shared/pentest";
import { CONFIDENCE_NOTE, NOT_VALIDATED, TRUST_HEADINGS, UNRECORDED, trustBasisOf, type TrustBasis } from "../../web/src/trust-basis";
import { TrustBasisSection } from "../../web/src/components/TrustBasis";

/**
 * "Why this finding is reliable": what the page says about why a pentest finding is trusted. The words come from the finding's own record
 * and nothing else: a tester's confidence, however high, never makes a finding more reliable than what this tool saw for itself.
 */

/** A finding as a report carries it, validated and proven by default; each test changes what it is about. */
function finding(overrides: Record<string, unknown> = {}): PentestReportFinding {
  return {
    id: "F-1", title: "Order ids can be read by any user", vulnerability_class: "IDOR", endpoint: "GET /api/orders/{id}",
    steps: "1. Sign in as Bob.\n2. Request Alice's order.", request_evidence: "GET /api/orders/41 HTTP/1.1", response_evidence: "HTTP/1.1 200 OK",
    impact: "Any user reads any order.", confidence: "high", validation: "validated",
    validation_reason: "I signed in as Bob and read Alice's order: the response carried her address.",
    severity: "high", cwe: "CWE-639", validator_evidence: "# replay\ncurl -s https://shop.example/api/orders/41", remediation: "Check ownership.",
    poc: { status: "proven", reason: "the script showed the effect and its control run did not", script: "#!/bin/sh\ncurl x", output: "EFFECT", control_output: "", attack_result: "effect", control_result: "no-effect" },
    ...overrides,
  } as unknown as PentestReportFinding;
}

const row = (basis: TrustBasis, key: TrustBasis["rows"][number]["key"]) => basis.rows.find(item => item.key === key);

describe("a finding the harness proved itself", () => {
  const basis = trustBasisOf(finding());

  test("is called reliable and says what verified it", () => {
    expect(basis.reliable).toBe(true);
    expect(basis.heading).toBe(TRUST_HEADINGS.reliable);
    expect(basis.lead).toContain("Verified");
    expect(basis.lead).toContain("control run");
  });

  test("lists the replay, the script and the control run, each in the tone of what it showed", () => {
    expect(row(basis, "replay")).toMatchObject({ tone: "good", text: "A separate agent replayed the steps and saw the effect." });
    expect(row(basis, "proof")).toMatchObject({ tone: "good", text: "This tool ran the script and it showed the effect." });
    expect(row(basis, "control")?.tone).toBe("good");
    expect(row(basis, "control")?.text).toContain("did not show the effect");
  });

  test("keeps the validator's own words and says they were written", () => {
    expect(basis.reasonRecorded).toBe(true);
    expect(basis.reason).toBe("I signed in as Bob and read Alice's order: the response carried her address.");
  });
});

describe("the tester's confidence", () => {
  test("is shown as an estimate and never lends a tone, whatever it is", () => {
    for (const confidence of ["high", "medium", "low"]) {
      const shown = row(trustBasisOf(finding({ confidence })), "confidence");
      expect(shown?.tone).toBe("muted");
      expect(shown?.text).toContain(CONFIDENCE_NOTE);
      expect(shown?.text.startsWith(confidence.charAt(0).toUpperCase())).toBe(true);
    }
  });

  test("does not rescue a finding the replay rejected: it stays not confirmed, with the same heading as one with no confidence at all", () => {
    const rejected = trustBasisOf(finding({ validation: "rejected", confidence: "high", poc: undefined }));
    expect(rejected.reliable).toBe(false);
    expect(rejected.heading).toBe(TRUST_HEADINGS.notConfirmed);
    expect(row(rejected, "replay")).toMatchObject({ tone: "warn", text: "A separate agent replayed the steps and did not see the effect." });
    expect(trustBasisOf(finding({ validation: "rejected", confidence: "", poc: undefined })).heading).toBe(rejected.heading);
  });

  test("says it is not recorded when the report has none or one off the list", () => {
    for (const confidence of ["", undefined, "certain", 7]) {
      expect(row(trustBasisOf(finding({ confidence })), "confidence")).toMatchObject({ tone: "muted", text: UNRECORDED });
    }
  });
});

describe("a finding that is only validated by replay", () => {
  const basis = trustBasisOf(finding({ poc: undefined }));

  test("is still called reliable, and the lead says no script passed", () => {
    expect(basis.reliable).toBe(true);
    expect(basis.heading).toBe(TRUST_HEADINGS.reliable);
    expect(basis.lead).toContain("no proof-of-concept script passed");
  });

  test("says that no script was recorded and shows no control run, as there was none to show", () => {
    expect(row(basis, "proof")).toMatchObject({ tone: "muted", text: "No proof-of-concept script was recorded for this finding." });
    expect(row(basis, "control")).toBeUndefined();
  });
});

describe("the control run", () => {
  const withControl = (poc: Record<string, unknown>) => row(trustBasisOf(finding({ validation: "validated", poc })), "control");

  test("that also reported success is a warning and says the check proves nothing", () => {
    const control = withControl({ status: "unproven", reason: "x", attack_result: "effect", control_result: "effect" });
    expect(control?.tone).toBe("warn");
    expect(control?.text).toContain("proves nothing");
  });

  test("that did not finish is a warning and says the script was not shown to tell an attack from a normal request", () => {
    const control = withControl({ status: "unproven", reason: "x", attack_result: "effect", control_result: "timed-out" });
    expect(control?.tone).toBe("warn");
    expect(control?.text).toContain("did not finish");
  });

  test("that was never made because the script showed nothing is said, not left out, and is not a warning", () => {
    const control = withControl({ status: "unproven", reason: "x", attack_result: "no-effect", control_result: "not-run" });
    expect(control).toMatchObject({ tone: "muted" });
    expect(control?.text).toContain("No control run was made");
  });

  test("of a proven script in a report from before the result was written down is read from its status", () => {
    expect(withControl({ status: "proven", reason: "r" })?.tone).toBe("good");
  });

  test("of an unproven script in such a report is not guessed", () => {
    expect(withControl({ status: "unproven", reason: "r" })).toMatchObject({ tone: "muted", text: UNRECORDED });
  });
});

describe("a script that did not prove the finding", () => {
  test("says what it did, in the engine's words", () => {
    const proof = (poc: Record<string, unknown>) => row(trustBasisOf(finding({ poc })), "proof");
    expect(proof({ status: "unproven", reason: "", attack_result: "no-effect" })).toMatchObject({ tone: "warn", text: "This tool ran the script and it did not show the effect." });
    expect(proof({ status: "unproven", reason: "", attack_result: "timed-out" })?.text).toContain("did not finish in time");
    expect(proof({ status: "unproven", reason: "", attack_result: "no-script" })).toMatchObject({ tone: "muted" });
    expect(proof({ status: "unproven", reason: "", attack_result: "effect", control_result: "effect" })?.tone).toBe("warn");
  });

  test("falls back to the reason it recorded, and to a bare statement when there is none", () => {
    const proof = (poc: Record<string, unknown>) => row(trustBasisOf(finding({ poc })), "proof")?.text;
    expect(proof({ status: "unproven", reason: "the script did not finish in time." })).toBe("Not proven: the script did not finish in time.");
    expect(proof({ status: "failed" })).toBe("Not proven.");
  });
});

describe("a finding that is not confirmed", () => {
  test("a replay that could not settle it is a warning and the heading says it is not confirmed", () => {
    const basis = trustBasisOf(finding({ validation: "uncertain", poc: undefined }));
    expect(basis.heading).toBe(TRUST_HEADINGS.notConfirmed);
    expect(row(basis, "replay")?.tone).toBe("warn");
    expect(basis.lead).toContain("Blocked");
  });

  test("a replay still waiting for its verdict is not a warning", () => {
    const basis = trustBasisOf(finding({ validation: "pending", poc: undefined }));
    expect(basis.reliable).toBe(false);
    expect(row(basis, "replay")?.tone).toBe("muted");
  });

  test("a verdict this build does not know is not read as confirmed", () => {
    const basis = trustBasisOf(finding({ validation: "maybe", poc: undefined }));
    expect(basis.reliable).toBe(false);
    expect(basis.heading).toBe(TRUST_HEADINGS.unknown);
    expect(row(basis, "replay")).toMatchObject({ tone: "muted", text: UNRECORDED });
  });

  test("a rejected finding never counts as verified, whatever script is on record", () => {
    const basis = trustBasisOf(finding({ validation: "rejected" }));
    expect(basis.reliable).toBe(false);
    expect(basis.lead).toContain("Unverified");
  });
});

describe("the validator's reasoning", () => {
  test("says nobody wrote any when the report has none, and does not pass that line off as the validator's", () => {
    for (const validation_reason of ["", "   \n", undefined]) {
      const basis = trustBasisOf(finding({ validation_reason }));
      expect(basis.reason).toBe(NOT_VALIDATED);
      expect(basis.reasonRecorded).toBe(false);
    }
  });
});

describe("severity, quoted lines and what is left open", () => {
  test("a minimum that raised the severity is said as a sentence, and nothing is said when none did", () => {
    expect(row(trustBasisOf(finding({ severity_note: "raised from medium: CWE-918 is at least high" })), "severity")?.text)
      .toBe("Severity was raised from medium: CWE-918 is at least high.");
    expect(row(trustBasisOf(finding()), "severity")).toBeUndefined();
    expect(row(trustBasisOf(finding({ severity_note: "  " })), "severity")).toBeUndefined();
  });

  const found = { state: "found", lines: 2, found: 2 };
  test("quoted lines all found are good, one not found is a warning, and a run that did not check says nothing", () => {
    expect(row(trustBasisOf(finding({ evidence_check: { request: found, response: found } })), "quotes")).toMatchObject({ tone: "good" });
    const lost = trustBasisOf(finding({ evidence_check: { request: found, response: { state: "not_found", lines: 3, found: 1 } } }));
    expect(row(lost, "quotes")?.tone).toBe("warn");
    expect(row(lost, "quotes")?.text).toContain("response: not found (2 of 3 lines)");
    expect(row(trustBasisOf(finding()), "quotes")).toBeUndefined();
  });

  test("quotes that could not be checked are not good", () => {
    const basis = trustBasisOf(finding({ evidence_check: { request: { state: "unverifiable", lines: 0, found: 0, reason: "no transcript" } } }));
    expect(row(basis, "quotes")?.tone).toBe("muted");
  });

  test("what is missing and what was tried without success are counted and sent to the section that lists them", () => {
    const basis = trustBasisOf(finding({
      gaps: [{ what: "poc", text: "No script." }, { what: "evidence", text: "No request." }],
      counterevidence: [{ source: "replay", text: "The replay did not see it." }],
    }));
    expect(row(basis, "left-open")?.tone).toBe("warn");
    expect(row(basis, "left-open")?.text).toBe('2 things are missing from the proof and 1 attempt did not succeed. See "What the proof does not show" below.');
    expect(row(trustBasisOf(finding({ gaps: [], counterevidence: [{ source: "poc", text: "x" }] })), "left-open")?.text).toStartWith("1 attempt did not succeed.");
    expect(row(trustBasisOf(finding()), "left-open")).toBeUndefined();
  });
});

describe("a report written by an older run", () => {
  test("does not throw on fields that are missing or of another type", () => {
    const odd = [
      finding({ poc: "proven", gaps: "none", counterevidence: 3, evidence_check: "yes", severity_note: 4 }),
      finding({ poc: null, validation: undefined, confidence: null, validation_reason: 12 }),
      finding({ poc: [], validation: "validated" }),
    ];
    for (const item of odd) {
      const basis = trustBasisOf(item);
      expect(basis.rows.length).toBeGreaterThan(0);
      expect(typeof basis.heading).toBe("string");
    }
  });
});

describe("the section on the page", () => {
  const markup = (item: PentestReportFinding) => renderToStaticMarkup(createElement(TrustBasisSection, { finding: item }));

  test("shows the heading, the lead, one row per reason and the validator's words", () => {
    const html = markup(finding());
    expect(html).toContain("<h3>Why this finding is reliable</h3>");
    expect(html).toContain("Verified: this tool ran the proof-of-concept script itself");
    for (const key of ["replay", "proof", "control", "confidence"]) expect(html).toContain(`data-key="${key}"`);
    expect(html).toContain("Independent replay");
    expect(html).toContain("Tester&#x27;s confidence");
    expect(html).toContain("What the validator wrote");
    expect(html).toContain("the response carried her address");
  });

  test("carries the tone of each row as data and says the same thing in words", () => {
    const html = markup(finding());
    expect(html).toContain('data-key="replay" data-tone="good"');
    expect(html).toContain('data-key="confidence" data-tone="muted"');
    expect(html).toContain("saw the effect");
  });

  test("says that the finding is not confirmed, in the heading, when it is not", () => {
    const html = markup(finding({ validation: "rejected", poc: undefined }));
    expect(html).toContain("<h3>Why this finding is not confirmed</h3>");
    expect(html).toContain('data-reliable="false"');
    expect(html).not.toContain("is reliable");
  });

  test("says that nobody validated it, in plain text, when there is no reasoning", () => {
    expect(markup(finding({ validation_reason: "" }))).toContain(NOT_VALIDATED);
  });
});
