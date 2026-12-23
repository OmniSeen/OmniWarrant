import { expect, test } from "bun:test";
import cases from "../../src/harnesses/pentest/engine/tests/proof_level_cases.json";
import {
  MAX_EVIDENCE_NOTES, MAX_EVIDENCE_NOTE_LENGTH, describeProof, isProofLevel, proofChange, proofChangeText, proofLevelCounts, proofLevelFor,
  proofLevelHint, proofLevelLabel, proofLevelOf, proofLevelRank, proofLevelShort, proofLevels, proofSnapshot, withProofLevel,
} from "../../src/shared/proof-level";
import type { PentestFindingRecord, PentestReportFinding } from "../../src/shared/pentest";
import { findingMarkdown, pentestFindingMarkdown } from "../../web/src/agent-markdown";

/** A finding as an older engine wrote it: no proof, no counterevidence, no gaps. */
const older = (changes: Record<string, unknown> = {}) => ({
  id: "F001", title: "Any user can read another user's order", vulnerability_class: "idor", endpoint: "GET /api/orders/{id}",
  steps: "1. Sign in as A", request_evidence: "GET /api/orders/7", response_evidence: "200 OK", impact: "Reads other users' orders",
  confidence: "high", validation: "pending", validation_reason: "", severity: "high", cwe: "CWE-639", validator_evidence: "", remediation: "",
  ...changes,
}) as PentestReportFinding;

test("the ladder is closed, weakest first, and each level has words that say what was and was not shown", () => {
  expect(proofLevels).toEqual(["not-reproduced", "replayed", "poc-executed", "poc-with-control"]);
  expect(cases.levels).toEqual([...proofLevels]);
  for (const value of proofLevels) expect(isProofLevel(value)).toBe(true);
  for (const value of [undefined, null, "", "proven", "Replayed", 2, {}, ["replayed"]]) expect(isProofLevel(value)).toBe(false);
  expect(proofLevels.map(proofLevelLabel)).toEqual(["Not reproduced", "Replayed", "Proof of concept executed", "Proof of concept and control"]);
  expect(proofLevels.map(proofLevelShort)).toEqual(["Not reproduced", "Replayed", "PoC run", "PoC and control"]);
  expect(proofLevels.map(proofLevelRank)).toEqual([0, 1, 2, 3]);
  expect(proofLevelHint("not-reproduced")).toContain("Only the tester's own report");
  expect(proofLevelHint("poc-with-control")).toContain("control run");
  expect(proofLevelLabel(undefined)).toBe("Not recorded");
  expect(proofLevelHint(undefined)).toContain("did not record");
  expect(proofLevelRank(undefined)).toBe(-1);
});

test("the level is the engine's answer: both read the same cases", () => {
  expect(new Set(cases.cases.map(item => item.expected))).toEqual(new Set(proofLevels));
  for (const item of cases.cases) expect([item.name, proofLevelFor(item.validation, item.poc)]).toEqual([item.name, item.expected]);
});

test("a finding keeps the level its run recorded, or the one its own record proves, and nothing stronger", () => {
  expect(proofLevelOf(older({ proof: "poc-executed" }))).toBe("poc-executed");
  // A run from before the field: the replay's verdict and the proof of concept's status are all it can claim.
  expect(proofLevelOf(older({ validation: "validated", poc: { status: "proven" } }))).toBe("poc-with-control");
  expect(proofLevelOf(older({ validation: "validated" }))).toBe("replayed");
  expect(proofLevelOf(older({ validation: "pending" }))).toBe("not-reproduced");
  expect(proofLevelOf(older({ validation: "rejected" }))).toBe("not-reproduced");
  // A value off the list is not kept; the record decides. With a record that says nothing, there is no level.
  expect(proofLevelOf(older({ proof: "proven-by-me", validation: "uncertain" }))).toBe("not-reproduced");
  expect(proofLevelOf(older({ proof: 3, validation: "validated" }))).toBe("replayed");
  expect(proofLevelOf(older({ validation: "bogus" }))).toBeUndefined();
  expect(proofLevelOf({})).toBeUndefined();
});

test("settling a finding keeps what the run recorded, derives the level for an older one, and drops what cannot be read", () => {
  const recorded = withProofLevel(older({
    proof: "replayed", validation: "validated",
    counterevidence: [{ source: "poc", text: "  The proof-of-concept script was run and did not prove the finding.  " }],
    gaps: [{ what: "poc", text: "No proof-of-concept script was run for this finding." }],
  }));
  expect(recorded.proof).toBe("replayed");
  expect(recorded.counterevidence).toEqual([{ source: "poc", text: "The proof-of-concept script was run and did not prove the finding." }]);
  expect(recorded.gaps).toEqual([{ what: "poc", text: "No proof-of-concept script was run for this finding." }]);

  // An older run: the level from its record; the notes it never recorded stay absent instead of being invented.
  const migrated = withProofLevel(older({ validation: "validated" }));
  expect(migrated.proof).toBe("replayed");
  expect("counterevidence" in migrated || "gaps" in migrated).toBe(false);
  const unknown = withProofLevel(older({ validation: "bogus" }));
  expect("proof" in unknown).toBe(false);

  // Unreadable notes are dropped, long ones cut, and a long list is bounded.
  const garbled = withProofLevel(older({
    proof: "proven-by-me", validation: "uncertain",
    counterevidence: [7, null, "junk", { text: 5 }, { source: "replay", text: "   " }, { source: "x".repeat(200), text: "y".repeat(MAX_EVIDENCE_NOTE_LENGTH * 3) }],
    gaps: Array.from({ length: MAX_EVIDENCE_NOTES * 2 }, (_, index) => ({ what: "poc", text: `gap ${index}` })),
  }));
  expect(garbled.proof).toBe("not-reproduced");
  expect(garbled.counterevidence).toHaveLength(1);
  expect(garbled.counterevidence![0]!.source).toHaveLength(40);
  expect(garbled.counterevidence![0]!.text).toHaveLength(MAX_EVIDENCE_NOTE_LENGTH);
  expect(garbled.gaps).toHaveLength(MAX_EVIDENCE_NOTES);
  expect(withProofLevel(older({ counterevidence: "not a list", gaps: {} })).gaps).toBeUndefined();

  // The rest of the finding is untouched, and the input is not changed.
  const input = older({ proof: "nonsense", validation: "validated" });
  const output = withProofLevel(input);
  expect(output.title).toBe(input.title);
  expect(output.steps).toBe(input.steps);
  expect((input as { proof?: unknown }).proof).toBe("nonsense");
});

test("the counts say how much of a run rests on the tester's word", () => {
  const findings = [
    older({ proof: "poc-with-control" }), older({ validation: "validated" }), older({ validation: "validated" }), older({ validation: "pending" }),
    older({ validation: "bogus" }),
  ];
  expect(proofLevelCounts(findings)).toEqual({ "not-reproduced": 1, replayed: 2, "poc-executed": 0, "poc-with-control": 1, unrecorded: 1 });
  expect(proofLevelCounts([])).toEqual({ "not-reproduced": 0, replayed: 0, "poc-executed": 0, "poc-with-control": 0, unrecorded: 0 });
});

test("a change of proof is told from the level, the replay's verdict and the proof of concept, and says which way it went", () => {
  const before = older({ validation: "validated", poc: { status: "unproven", reason: "the spend limit was reached before a proof of concept could be written" } });
  const stronger = older({ validation: "validated", poc: { status: "proven" } });
  expect(proofSnapshot(before)).toEqual({ proof: "replayed", validation: "validated", poc: "unproven" });
  expect(proofChange(before, stronger)).toEqual({
    was: { proof: "replayed", validation: "validated", poc: "unproven" }, now: { proof: "poc-with-control", validation: "validated", poc: "proven" }, direction: "stronger",
  });
  expect(proofChange(stronger, before)?.direction).toBe("weaker");
  // The same level reached another way is a change of verdict, not a better proof.
  expect(proofChange(older({ validation: "pending" }), older({ validation: "rejected" }))?.direction).toBe("different");
  expect(proofChange(older({ validation: "validated" }), older({ validation: "bogus" }))?.direction).toBe("different");
  // Nothing changed: the later check agrees with the earlier one in all three.
  expect(proofChange(before, older({ validation: "validated", poc: { status: "unproven", reason: "the time limit was reached" } }))).toBeUndefined();
  expect(proofChange(older(), older({ title: "other words", impact: "other words" }))).toBeUndefined();
});

test("a change of proof is described in words a person can read", () => {
  expect(describeProof({ proof: "replayed", validation: "validated", poc: "unproven" })).toBe("Replayed (replay confirmed; script not proven)");
  expect(describeProof({ proof: "not-reproduced", validation: "pending" })).toBe("Not reproduced (never replayed)");
  expect(describeProof({})).toBe("Not recorded");
  const change = proofChange(older({ validation: "pending" }), older({ validation: "validated", poc: { status: "proven" } }))!;
  expect(proofChangeText(change)).toBe(
    "Checked again after the run was resumed. Before: Not reproduced (never replayed). Now: Proof of concept and control (replay confirmed; script proven) (stronger).");
  expect(proofChangeText({ ...change, direction: "different" })).toContain("(a different verdict).");
});

test("the markdown handed to an agent says how far a pentest finding was proven, what is missing and what was tried", () => {
  const record = {
    ...older({
      proof: "replayed", validation: "validated",
      gaps: [{ what: "poc", text: "No proof-of-concept script was run for this finding." }],
      counterevidence: [{ source: "replay", text: "An independent replay\ncould not complete the steps." }],
    }),
    key: "e:r:F001", source: "pentest", engagementId: "e", engagementName: "Shop", runId: "r", targetUrl: "https://shop.example.com",
    status: "open", note: "", foundAt: "2026-01-01T00:00:00.000Z",
  } as PentestFindingRecord;
  const markdown = pentestFindingMarkdown(record);
  expect(markdown).toContain("**Proof level:** Replayed");
  expect(markdown).toContain("### Missing Evidence\n\n- No proof-of-concept script was run for this finding.");
  expect(markdown).toContain("### Tried Without Success\n\n- An independent replay could not complete the steps.");
  // A finding whose run recorded none of it has no empty headings, and one saved before the field still names its level.
  const bare = pentestFindingMarkdown({ ...record, gaps: undefined, counterevidence: undefined, proof: undefined } as PentestFindingRecord);
  expect(bare).toContain("**Proof level:** Replayed");
  expect(bare).not.toContain("Missing Evidence");
  expect(bare).not.toContain("Tried Without Success");
  const replaced = pentestFindingMarkdown({
    ...record, supersedes: { id: "F001", part: 2, ...proofChange(older({ validation: "pending" }), older({ validation: "validated" }))! },
  } as PentestFindingRecord);
  expect(replaced).toContain("Checked again after the run was resumed. Before: Not reproduced (never replayed). Now: Replayed (replay confirmed) (stronger). It replaces F001.");
});

test("a code scan's finding has no proof level: it reads the source and runs nothing", () => {
  const scanned = {
    key: "1-a:F1", scanId: "1-a", project: "shop", root: "/code/shop", status: "open", note: "", updatedAt: "", id: "F1",
    title: "SQL injection in the search route", severity: "high", cwe: "CWE-89", file: "src/search.ts", line: 10, endLine: 12,
    summary: "s", evidence: "db.query(`select ${q}`)", dataFlow: "q -> db", impact: "Reads every row", remediation: "Use parameters",
    validation: "validated", validationReason: "read the code",
    poc: { status: "written", language: "bash", script: "curl 'http://localhost/search?q=1'", expected: "rows" },
  };
  const markdown = findingMarkdown(scanned as never);
  expect(markdown).not.toContain("Proof level");
  expect(markdown).toContain("### Proof of Concept (not run)");
});
