import { expect, test } from "bun:test";
import {
  MEASURED_IMPACT_LIMIT, boundedMeasuredImpact, isProofBasis, legacyProofBasis, measuredImpactOf, pentestProofBasis, proofBases,
  proofBasisHint, proofBasisLabel, proofBasisOf, proofBasisShort, proofCounts, proofSummary, withProofFields,
} from "../../src/shared/proof";
import type { PentestFindingRecord, PentestReportFinding } from "../../src/shared/pentest";
import { findingMarkdown, pentestFindingMarkdown } from "../../web/src/agent-markdown";

/** A finding as an older engine wrote it: no proof_basis, no measured_impact. */
const older = (changes: Record<string, unknown> = {}) => ({
  id: "F001", title: "Any user can read another user's order", vulnerability_class: "idor", endpoint: "GET /api/orders/{id}",
  steps: "1. Sign in as A", request_evidence: "GET /api/orders/7", response_evidence: "200 OK", impact: "Reads other users' orders",
  confidence: "high", validation: "pending", validation_reason: "", severity: "high", cwe: "CWE-639", validator_evidence: "", remediation: "",
  ...changes,
}) as PentestReportFinding;

test("the list is closed and the words for each value say what was and was not executed", () => {
  expect(proofBases).toEqual(["executed-live", "executed-lab", "static"]);
  for (const value of proofBases) expect(isProofBasis(value)).toBe(true);
  for (const value of [undefined, null, "", "live", "executed", "Executed-Live", 3, {}, ["static"]]) expect(isProofBasis(value)).toBe(false);
  expect(proofBases.map(proofBasisLabel)).toEqual(["Executed live", "Executed in the lab", "Static"]);
  expect(proofBases.map(proofBasisShort)).toEqual(["Live", "Lab", "Static"]);
  expect(proofBasisHint("static")).toContain("not triggered");
  expect(proofBasisHint("executed-live")).toContain("real responses");
  expect(proofBasisLabel(undefined)).toBe("Not recorded");
  expect(proofBasisHint(undefined)).toContain("did not record");
});

test("a finding from a run before the fields existed is called live only when its own record proves it", () => {
  // The harness ran the proof of concept against the target, or an independent replay saw the effect.
  expect(legacyProofBasis(older({ poc: { status: "proven" } }))).toBe("executed-live");
  expect(legacyProofBasis(older({ validation: "validated" }))).toBe("executed-live");
  // Anything short of that is not guessed: the tester's word alone does not make it executed.
  expect(legacyProofBasis(older())).toBeUndefined();
  expect(legacyProofBasis(older({ validation: "uncertain", poc: { status: "unproven", reason: "no script" } }))).toBeUndefined();
  expect(legacyProofBasis(older({ validation: "rejected" }))).toBeUndefined();
  expect(legacyProofBasis(older({ confidence: "high", poc: null }))).toBeUndefined();
});

test("migrating a saved finding keeps what the run recorded and never adds a stronger claim", () => {
  const recorded = withProofFields(older({ proof_basis: "executed-lab", measured_impact: "1 of 1 captured tokens cracked offline", validation: "validated" }));
  expect(recorded.proof_basis).toBe("executed-lab");
  expect(recorded.measured_impact).toBe("1 of 1 captured tokens cracked offline");
  const migrated = withProofFields(older({ validation: "validated" }));
  expect(migrated.proof_basis).toBe("executed-live");
  expect("measured_impact" in migrated).toBe(false);
  const unknown = withProofFields(older());
  expect("proof_basis" in unknown).toBe(false);
  // An unreadable value is dropped, not trusted: the record decides, and here it proves nothing.
  const garbled = withProofFields(older({ proof_basis: "proven-by-me", measured_impact: 42 }));
  expect("proof_basis" in garbled || "measured_impact" in garbled).toBe(false);
  // The rest of the finding is untouched, and the input is not changed.
  const input = older({ proof_basis: "nonsense", validation: "validated" });
  const output = withProofFields(input);
  expect(output.title).toBe(input.title);
  expect(output.steps).toBe(input.steps);
  expect((input as { proof_basis?: unknown }).proof_basis).toBe("nonsense");
});

test("a measured impact is trimmed and cut at the limit, and an empty one is kept as a recorded gap", () => {
  expect(boundedMeasuredImpact("  4 of 25 ids returned another user's order ")).toBe("4 of 25 ids returned another user's order");
  const long = boundedMeasuredImpact("n".repeat(MEASURED_IMPACT_LIMIT * 3));
  expect(long.endsWith(" [truncated]")).toBe(true);
  expect(long.length).toBeLessThanOrEqual(MEASURED_IMPACT_LIMIT + " [truncated]".length);
  expect(boundedMeasuredImpact("y".repeat(MEASURED_IMPACT_LIMIT))).toBe("y".repeat(MEASURED_IMPACT_LIMIT));
  // "" means the tester gave no number; undefined means the run predates the field.
  expect(withProofFields(older({ measured_impact: "" })).measured_impact).toBe("");
  expect(measuredImpactOf({ measured_impact: "" })).toBeUndefined();
  expect(measuredImpactOf({ measured_impact: "  " })).toBeUndefined();
  expect(measuredImpactOf({})).toBeUndefined();
  expect(measuredImpactOf({ measured_impact: " 2 of 2 accepted " })).toBe("2 of 2 accepted");
});

test("a code scan's finding is static, whatever its record says, and a proof of concept written for it stays not run", () => {
  const scanned = {
    key: "1-a:F1", scanId: "1-a", project: "shop", root: "/code/shop", status: "open", note: "", updatedAt: "", id: "F1",
    title: "SQL injection in the search route", severity: "high", cwe: "CWE-89", file: "src/search.ts", line: 10, endLine: 12,
    summary: "s", evidence: "db.query(`select ${q}`)", dataFlow: "q -> db", impact: "Reads every row", remediation: "Use parameters",
    validation: "validated", validationReason: "read the code",
    poc: { status: "written", language: "bash", script: "curl 'http://localhost/search?q=1'", expected: "rows" },
  };
  expect(proofBasisOf(scanned)).toBe("static");
  // Nothing a record carries can turn a scan's finding into an executed one: not a stray field, not a pentest-looking one.
  expect(proofBasisOf({ ...scanned, proof_basis: "executed-live" })).toBe("static");
  expect(proofBasisOf({ ...scanned, source: "scan", proof_basis: "executed-live" })).toBe("static");
  const markdown = findingMarkdown(scanned as never);
  expect(markdown).toContain("**Proof basis:** Static (read from the source; nothing was run)");
  expect(markdown).toContain("### Proof of Concept (not run)");
  expect(markdown).not.toContain("Executed live");
});

test("a pentest finding shows the basis its run recorded, or none when it recorded none", () => {
  const record = (changes: Record<string, unknown>) => ({ ...older(), source: "pentest", ...changes });
  expect(proofBasisOf(record({ proof_basis: "executed-live" }))).toBe("executed-live");
  expect(proofBasisOf(record({ proof_basis: "executed-lab" }))).toBe("executed-lab");
  expect(proofBasisOf(record({ proof_basis: "static" }))).toBe("static");
  expect(proofBasisOf(record({}))).toBeUndefined();
  expect(proofBasisOf(record({ proof_basis: "live" }))).toBeUndefined();
  expect(pentestProofBasis(older({ proof_basis: "executed-lab" }))).toBe("executed-lab");
  expect(pentestProofBasis(older())).toBeUndefined();
});

test("the counts and the summary line say how much of a run was never executed", () => {
  const findings = [
    older({ proof_basis: "executed-live" }), older({ proof_basis: "executed-live" }), older({ proof_basis: "static" }),
    older({ proof_basis: "executed-lab" }), older(),
  ];
  expect(proofCounts(findings)).toEqual({ "executed-live": 2, "executed-lab": 1, static: 1, unrecorded: 1 });
  expect(proofSummary(findings)).toBe("2 executed live, 1 executed in the lab, 1 static, 1 not recorded");
  expect(proofSummary([older({ proof_basis: "static" })])).toBe("1 static");
  expect(proofSummary([])).toBe("");
});

test("the markdown handed to an agent says how a pentest finding was proven and what it measured", () => {
  const record = {
    ...older({ proof_basis: "executed-live", measured_impact: "4 of 25 order ids returned another user's order; the rest answered 403" }),
    key: "e:r:F001", source: "pentest", engagementId: "e", engagementName: "Shop", runId: "r", targetUrl: "https://shop.example.com",
    status: "open", note: "", foundAt: "2026-01-01T00:00:00.000Z",
  } as PentestFindingRecord;
  const markdown = pentestFindingMarkdown(record);
  expect(markdown).toContain("**Proof basis:** Executed live");
  expect(markdown).toContain("### Measured Impact\n\n4 of 25 order ids returned another user's order; the rest answered 403");
  // Without a measurement there is no empty heading; without a recorded basis it says so.
  const bare = pentestFindingMarkdown({ ...record, measured_impact: undefined, proof_basis: undefined } as PentestFindingRecord);
  expect(bare).toContain("**Proof basis:** Not recorded");
  expect(bare).not.toContain("Measured Impact");
  const none = pentestFindingMarkdown({ ...record, measured_impact: "" } as PentestFindingRecord);
  expect(none).not.toContain("Measured Impact");
});
