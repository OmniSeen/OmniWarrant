import { expect, test } from "bun:test";
import cases from "../../src/harnesses/pentest/engine/tests/evidence_level_cases.json";
import type { PentestFindingRecord, PentestReportFinding } from "../../src/shared/pentest";
import {
  MAX_RETESTS, REJECTED_LINE, TOP_LEVEL, assessEvidence, codeVerification, evidenceLevelCounts, evidenceLevelHint, evidenceLevelLine,
  evidenceLevelName, evidenceLevelOf, evidenceLevelShort, evidenceLevels, inboxEvidenceLevel, inboxVerification, isEvidenceLevel,
  levelFilterOptions, levelFilters, matchesLevel, matchesVerification, needsLine, needsList, readRetests, retestStanding,
  verificationFilterOptions, verificationHint, verificationLabel, verificationOf, verificationShort, verificationStates, withEvidenceLevel,
} from "../../src/shared/verification";
import { findingMarkdown, pentestFindingMarkdown } from "../../web/src/agent-markdown";

/** A finding as an older engine wrote it: no evidence level, no verification. */
const older = (changes: Record<string, unknown> = {}) => ({
  id: "F001", title: "Any user can read another user's order", vulnerability_class: "idor", endpoint: "GET /api/orders/{id}",
  steps: "1. Sign in as A", request_evidence: "GET /api/orders/7", response_evidence: "200 OK", impact: "Reads other users' orders",
  confidence: "high", validation: "pending", validation_reason: "", severity: "high", cwe: "CWE-639", validator_evidence: "", remediation: "",
  ...changes,
}) as PentestReportFinding;

// ------------------------------------------------------------------------------------------------------ the scale

test("the scale is closed from 0 to 4, and each level and state has words that say what was and was not shown", () => {
  expect(evidenceLevels).toEqual([0, 1, 2, 3, 4]);
  expect(cases.levels).toEqual([...evidenceLevels]);
  expect(TOP_LEVEL).toBe(4);
  expect(verificationStates).toEqual(["verified", "validated", "unverified", "blocked"]);
  expect(cases.states).toEqual([...verificationStates]);
  expect(evidenceLevels.map(evidenceLevelName)).toEqual([
    "Not replayed", "Validator only", "Proof of concept and control", "Proof of concept, control and linked traffic", "Retested"]);
  expect(evidenceLevels.map(evidenceLevelShort)).toEqual(["Level 0", "Level 1", "Level 2", "Level 3", "Level 4"]);
  expect(evidenceLevelLine(2)).toBe("2 of 4, Proof of concept and control");
  expect(evidenceLevelHint(0)).toContain("nothing but the tester's own report");
  expect(evidenceLevelHint(3)).toContain("SHA-256");
  expect(evidenceLevelHint(3)).toContain("opened under Linked traffic");
  expect(evidenceLevelHint(1)).not.toContain("Linked traffic");
  expect(evidenceLevelHint(4)).toContain("later retest");
  expect(verificationLabel("verified")).toBe("Verified by proof of concept");
  expect(verificationStates.map(verificationShort)).toEqual(["Verified", "Validated", "Unverified", "Blocked"]);
  expect(verificationHint("blocked")).toContain("could not reach a verdict");
  // A finding the record does not place says so instead of guessing.
  expect(evidenceLevelName(undefined)).toBe("Not recorded");
  expect(evidenceLevelLine(undefined)).toBe("Not recorded");
  expect(evidenceLevelHint(undefined)).toContain("did not record");
  expect(verificationLabel(undefined)).toBe("Not recorded");
  expect(verificationHint(undefined)).toContain("does not say");
});

test("a code scan's checks are described as what they are: a second reading of the code, never a run", () => {
  expect(verificationHint("validated", "code")).toContain("The code was read, never run.");
  expect(verificationHint("unverified", "code")).toContain("never run");
  expect(verificationHint("validated", "pentest")).toContain("independent replay");
});

test("only a whole number from 0 to 4 is a level", () => {
  for (const level of evidenceLevels) expect(isEvidenceLevel(level)).toBe(true);
  for (const value of [-1, 5, 2.5, "2", null, undefined, true, [2], {}, Number.NaN]) expect(isEvidenceLevel(value)).toBe(false);
});

test("every level, every state and every thing the next level can need is reached by the shared cases", () => {
  const reached = [...cases.cases, ...cases.recorded].map(item => item.expected);
  expect(new Set(reached.map(item => item.level))).toEqual(new Set(evidenceLevels));
  expect(new Set(reached.map(item => item.verification))).toEqual(new Set(verificationStates));
  expect(new Set(reached.flatMap(item => item.missing))).toEqual(new Set([
    "rejected", "replay", "script", "attack-traffic", "control-traffic", "files", "request-quote", "response-quote", "replay-quote", "retest", "retest-failed"]));
});

// ------------------------------------------------------------------------------------------------------ the engine's answers

test("the level, the state and what is missing follow the finding's own record: the engine and the dashboard read the same cases", () => {
  for (const item of cases.cases) {
    const found = assessEvidence(item.entry, { foundAt: (item as { found_at?: string }).found_at });
    expect([item.name, JSON.stringify(found)]).toEqual([item.name, JSON.stringify(item.expected)]);
    expect([item.name, verificationOf(item.entry)]).toEqual([item.name, item.expected.verification]);
  }
});

test("a level the run recorded is held to what the record proves and never raised by it", () => {
  for (const item of cases.recorded) {
    const found = assessEvidence(item.entry, { foundAt: (item as { found_at?: string }).found_at });
    expect([item.name, JSON.stringify(found)]).toEqual([item.name, JSON.stringify(item.expected)]);
  }
});

test("a record that is no help has no level and no state", () => {
  for (const item of cases.unplaced) {
    expect([item.name, assessEvidence(item.entry), verificationOf(item.entry), evidenceLevelOf(item.entry)]).toEqual([item.name, undefined, undefined, undefined]);
  }
  expect(needsLine(undefined)).toBe("");
  expect(needsList(undefined)).toEqual([]);
});

test("a replay's verdict and a script's status give one state, and a rejected finding is never verified", () => {
  const grid: [string, string | undefined, string][] = [
    ["validated", "proven", "verified"], ["uncertain", "proven", "verified"], ["pending", "proven", "verified"], ["rejected", "proven", "unverified"],
    ["validated", "unproven", "validated"], ["validated", undefined, "validated"], ["uncertain", "unproven", "blocked"], ["uncertain", undefined, "blocked"],
    ["pending", "unproven", "unverified"], ["pending", undefined, "unverified"], ["rejected", "unproven", "unverified"], ["rejected", undefined, "unverified"],
  ];
  for (const [validation, status, state] of grid) expect([validation, status, verificationOf({ validation, poc: status ? { status } : null })]).toEqual([validation, status, state]);
});

test("a finding is verified exactly from level 2 up, and a replay alone is validated", () => {
  for (const item of cases.cases) {
    expect([item.name, item.expected.verification === "verified"]).toEqual([item.name, item.expected.level >= 2]);
    if (item.expected.level === 1) expect([item.name, item.expected.verification]).toEqual([item.name, "validated"]);
  }
});

test("levels 3 and 4 are never reached without the script's proof under them: no traffic or retest on record counts", () => {
  const solid = cases.cases.find(item => item.name.startsWith("both runs linked with their hashes"))!.entry;
  for (const validation of ["validated", "uncertain", "pending", "rejected"]) {
    const stripped = { ...solid, validation, poc: { status: "unproven", script: "#!/bin/sh" }, retests: [{ at: "2026-02-01T10:00:00Z", verdict: "reproduced" }] };
    expect([validation, evidenceLevelOf(stripped)]).toEqual([validation, validation === "validated" ? 1 : 0]);
  }
});

test("what the tester declared never moves the level", () => {
  const boasting = older({
    validation: "pending", confidence: "high", proof_basis: "executed-live", measured_impact: "25 of 25 orders read",
    verification: "verified", evidence_level: 4, retests: [{ at: "2099-01-01T00:00:00Z", verdict: "reproduced" }],
  } as Record<string, unknown>);
  // The record decides: a retest the finding carries lifts only a finding that already stands at level 3.
  expect(evidenceLevelOf(boasting)).toBe(0);
  expect(withEvidenceLevel(boasting).verification).toBe("unverified");
  expect(withEvidenceLevel(boasting).evidence_level).toBe(0);
});

// ------------------------------------------------------------------------------------------------------ the retests

test("the latest conclusive retest that is later than the finding decides, and one that could not conclude says nothing", () => {
  const reproduced = { at: "2026-02-01T10:00:00Z", verdict: "reproduced" };
  const fixed = { at: "2026-03-01T10:00:00Z", verdict: "not_reproduced" };
  const unsure = { at: "2026-04-01T10:00:00Z", verdict: "inconclusive" };
  expect(retestStanding({ retests: [reproduced] })).toBe("reproduced");
  expect(retestStanding({ retests: [reproduced, fixed, unsure] })).toBe("not_reproduced");
  expect(retestStanding({ retests: [fixed, reproduced] })).toBe("not_reproduced");
  expect(retestStanding({ retests: [unsure] })).toBeUndefined();
  expect(retestStanding({ retests: [] })).toBeUndefined();
  expect(retestStanding({})).toBeUndefined();
  expect(retestStanding({ retests: [reproduced] }, "2026-02-01T10:00:00Z")).toBeUndefined();
  expect(retestStanding({ retests: [reproduced] }, "2026-01-01T00:00:00Z")).toBe("reproduced");
  expect(retestStanding({ retests: [{ at: "2026-02-01T10:00:00Z", result: "reproduced" }] })).toBe("reproduced");
  // Two conclusive retests at one moment: the one that did not reproduce the effect decides.
  expect(retestStanding({ retests: [reproduced, { ...reproduced, verdict: "not_reproduced" }] })).toBe("not_reproduced");
  // A moment is read only as the dashboard writes one.
  for (const at of ["2026-02-01", "01/02/2026", "2026-02-01T10:00:00", "now", 1_800_000_000, null, "", "2026-02-30T10:00:00Z", "2026-13-01T10:00:00Z", "2026-00-10T10:00:00Z", "2026-02-00T10:00:00Z", "0050-02-01T10:00:00Z", "2026-02-01T24:00:00Z", "2026-02-01T10:60:00Z"]) {
    expect([at, retestStanding({ retests: [{ at, verdict: "reproduced" }] })]).toEqual([at, undefined]);
  }
});

test("a finding that carries its own moment is held to it: a retest has to be later", () => {
  const solid = cases.cases.find(item => item.name.startsWith("both runs linked with their hashes"))!.entry;
  const record = (foundAt: string) => ({ ...solid, foundAt, retests: [{ at: "2026-02-01T10:00:00Z", verdict: "reproduced" }] });
  expect(evidenceLevelOf(record("2026-01-01T00:00:00.000Z"))).toBe(4);
  expect(evidenceLevelOf(record("2026-02-01T10:00:00.000Z"))).toBe(3);
  expect(evidenceLevelOf(record("2026-03-01T00:00:00.000Z"))).toBe(3);
  // The moment passed in wins over the record's own.
  expect(evidenceLevelOf(record("2026-03-01T00:00:00.000Z"), { foundAt: "2026-01-01T00:00:00Z" })).toBe(4);
});

test("retests are read defensively and bounded", () => {
  expect(readRetests([
    { at: "2026-02-01T10:00:00Z", verdict: "reproduced", run: "r-1" }, { at: "2026-02-01T10:00:00Z", result: "not_reproduced" },
    { at: "soon", verdict: "reproduced" }, { at: "2026-02-01T10:00:00Z", verdict: "fixed" }, "reproduced", null, 7, {},
  ])).toEqual([{ at: "2026-02-01T10:00:00Z", verdict: "reproduced", run: "r-1" }, { at: "2026-02-01T10:00:00Z", verdict: "not_reproduced" }]);
  expect(readRetests("reproduced")).toEqual([]);
  expect(readRetests([{ at: "2026-02-01T10:00:00Z", verdict: "reproduced", run: "x".repeat(300) }])[0]!.run).toHaveLength(80);
  expect(readRetests(Array.from({ length: MAX_RETESTS * 2 }, () => ({ at: "2026-02-01T10:00:00Z", verdict: "inconclusive" })))).toHaveLength(MAX_RETESTS);
});

// ------------------------------------------------------------------------------------------------------ settling a finding

const solidEntry = () => ({ ...cases.cases.find(item => item.name.startsWith("both runs linked with their hashes"))!.entry });

test("settling a finding keeps the level its run recorded, holds it to its record, and derives one for a run from before", () => {
  // The level the run recorded, as its record bears out.
  const recorded = withEvidenceLevel(older({ ...solidEntry(), evidence_level: 3 } as Record<string, unknown>));
  expect(recorded.evidence_level).toBe(3);
  expect(recorded.verification).toBe("verified");
  // The run's own check of the stored files found them wanting: the lower level stands.
  expect(withEvidenceLevel(older({ ...solidEntry(), evidence_level: 2 } as Record<string, unknown>)).evidence_level).toBe(2);
  // A record that does not bear out the level it carries.
  expect(withEvidenceLevel(older({ validation: "validated", evidence_level: 3 } as Record<string, unknown>)).evidence_level).toBe(1);
  // An older run: the level from its record only.
  expect(withEvidenceLevel(older({ ...solidEntry() } as Record<string, unknown>)).evidence_level).toBe(3);
  expect(withEvidenceLevel(older({ validation: "validated" })).evidence_level).toBe(1);
  expect(withEvidenceLevel(older({ validation: "uncertain" })).verification).toBe("blocked");
  // A record that says nothing has nothing written: no level is made up.
  const unknown = withEvidenceLevel(older({ validation: "bogus" }));
  expect("evidence_level" in unknown || "verification" in unknown).toBe(false);
});

test("a retest on the record lifts a finding at level 3 to level 4, and a retest that is not readable is dropped", () => {
  const retested = withEvidenceLevel(older({ ...solidEntry(), retests: [
    { at: "2026-02-01T10:00:00Z", verdict: "reproduced", run: "r-2" }, { at: "later", verdict: "reproduced" }, "junk"] } as Record<string, unknown>));
  expect(retested.evidence_level).toBe(4);
  expect(retested.retests).toEqual([{ at: "2026-02-01T10:00:00Z", verdict: "reproduced", run: "r-2" }]);
  // A list of retests that is not a list is dropped, and a list with nothing readable in it is an empty one.
  expect("retests" in withEvidenceLevel(older({ ...solidEntry(), retests: "reproduced" } as Record<string, unknown>))).toBe(false);
  expect(withEvidenceLevel(older({ ...solidEntry(), retests: [{ at: "later", verdict: "reproduced" }] } as Record<string, unknown>)).retests).toEqual([]);
  expect("retests" in withEvidenceLevel(older({ ...solidEntry() } as Record<string, unknown>))).toBe(false);
});

test("settling is repeatable: a finding that was settled reads the same when it is settled again, and the input is not changed", () => {
  const input = older({ ...solidEntry(), retests: [{ at: "2026-02-01T10:00:00Z", verdict: "reproduced" }], verification: "nonsense", evidence_level: 9 } as Record<string, unknown>);
  const once = withEvidenceLevel(input);
  expect(withEvidenceLevel(once)).toEqual(once);
  expect(once.evidence_level).toBe(4);
  expect(once.verification).toBe("verified");
  // A level 4 that was written is read as 3 again: only a retest on the record keeps it.
  const without = { ...once, retests: undefined } as PentestReportFinding;
  expect(withEvidenceLevel(without).evidence_level).toBe(3);
  expect((input as { verification?: unknown }).verification).toBe("nonsense");
  expect((input as { evidence_level?: unknown }).evidence_level).toBe(9);
  expect(once.title).toBe(input.title);
});

test("the counts say how much of a run rests on the tester's word", () => {
  const findings = [older({ ...solidEntry() } as Record<string, unknown>), older({ validation: "validated" }), older({ validation: "validated" }), older(), older({ validation: "bogus" })];
  expect(evidenceLevelCounts(findings)).toEqual({ 0: 1, 1: 2, 2: 0, 3: 1, 4: 0, unrecorded: 1 });
  expect(evidenceLevelCounts([])).toEqual({ 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, unrecorded: 0 });
});

// ------------------------------------------------------------------------------------------------------ what the next level needs

test("what the next level needs is said in one sentence, and a rejected finding says why it stays", () => {
  const none = assessEvidence(older({ validation: "pending" }));
  expect(needsLine(none)).toBe("Level 1 needs an independent replay that saw the effect.");
  expect(needsList(none)).toEqual(["An independent replay that saw the effect."]);
  expect(needsLine(assessEvidence(older({ validation: "validated" })))).toBe(
    "Level 2 needs a proof-of-concept script that showed the effect, with a control run that did not.");
  const proven = assessEvidence(older({ validation: "validated", poc: { status: "proven" } }));
  expect(needsLine(proven)).toBe(
    "Level 3 needs the attack run's decisive request linked to the finding with the SHA-256 of what was stored; the control run's request linked to the finding with the SHA-256 of what was stored; "
    + "the quoted request to be found in what the run's commands sent or printed; the quoted response to be found in what the run's commands printed.");
  expect(needsList(proven)).toHaveLength(4);
  expect(needsLine(assessEvidence({ ...solidEntry() }))).toBe("Level 4 needs a later retest that reproduced the effect.");
  expect(needsLine(assessEvidence({ ...solidEntry(), retests: [{ at: "2026-02-01T10:00:00Z", verdict: "not_reproduced" }] })))
    .toBe("Level 4 needs a later retest that reproduced the effect (the latest one did not reproduce it).");
  expect(needsLine(assessEvidence({ ...solidEntry(), retests: [{ at: "2026-02-01T10:00:00Z", verdict: "reproduced" }] }))).toBe("");
  expect(needsLine(assessEvidence(older({ validation: "rejected" })))).toBe(REJECTED_LINE);
  expect(needsList(assessEvidence(older({ validation: "rejected" })))).toEqual([REJECTED_LINE]);
  expect(needsList(assessEvidence({ ...solidEntry(), retests: [{ at: "2026-02-01T10:00:00Z", verdict: "reproduced" }] }))).toEqual([]);
});

// ------------------------------------------------------------------------------------------------------ the list's filters

test("the level filter keeps the findings at that level or above, and a finding with no level never passes one", () => {
  expect(levelFilters).toEqual(["all", "0", "1+", "2+", "3+", "4"]);
  expect(levelFilterOptions().map(option => option.value)).toEqual([...levelFilters]);
  expect(levelFilterOptions().map(option => option.label)).toEqual(["Any", "0 · Not replayed", "1 or more", "2 or more", "3 or more", "4 · Retested"]);
  const passes = (filter: string) => evidenceLevels.filter(level => matchesLevel(level, filter));
  expect(passes("all")).toEqual([0, 1, 2, 3, 4]);
  expect(passes("0")).toEqual([0]);
  expect(passes("1+")).toEqual([1, 2, 3, 4]);
  expect(passes("2+")).toEqual([2, 3, 4]);
  expect(passes("3+")).toEqual([3, 4]);
  expect(passes("4")).toEqual([4]);
  for (const filter of ["0", "1+", "2+", "3+", "4"]) expect([filter, matchesLevel(undefined, filter)]).toEqual([filter, false]);
  // Everything, or an old link that names a filter this build does not know, keeps every finding, whatever its level.
  for (const filter of ["all", "", "5+", "2", "bogus"]) expect([filter, matchesLevel(undefined, filter), matchesLevel(3, filter)]).toEqual([filter, true, true]);
});

test("the verification filter keeps one state, and a filter this build does not know keeps everything", () => {
  expect(verificationFilterOptions()).toEqual([
    { value: "all", label: "Any" }, { value: "verified", label: "Verified" }, { value: "validated", label: "Validated" },
    { value: "unverified", label: "Unverified" }, { value: "blocked", label: "Blocked" },
  ]);
  for (const state of verificationStates) {
    expect(verificationStates.filter(other => matchesVerification(other, state))).toEqual([state]);
    expect(matchesVerification(undefined, state)).toBe(false);
  }
  for (const filter of ["all", "", "fixed", "Verified"]) expect([filter, matchesVerification(undefined, filter), matchesVerification("blocked", filter)]).toEqual([filter, true, true]);
});

// ------------------------------------------------------------------------------------------------------ pentest and code findings in one list

const code = { key: "scan:1", file: "src/a.ts", line: 3, validation: "validated", poc: { status: "written", script: "curl http://localhost/x" } };
const pentest = (changes: Record<string, unknown> = {}) => ({ ...older(changes), source: "pentest", key: "e:r:F001" });

test("a code scan has no level, is never verified, and its written proof of concept is never counted as run", () => {
  expect(inboxEvidenceLevel(code)).toBeUndefined();
  expect(inboxEvidenceLevel({ ...code, validation: "uncertain", poc: { status: "proven" } })).toBeUndefined();
  expect(inboxVerification(code)).toBe("validated");
  for (const validation of ["uncertain", "pending", "rejected"]) expect(inboxVerification({ ...code, validation })).toBe("unverified");
  // Whatever its record says, it is neither verified nor blocked.
  expect(inboxVerification({ ...code, poc: { status: "proven" }, validation: "pending" })).toBe("unverified");
  expect(inboxVerification({ ...code, validation: "uncertain" })).not.toBe("blocked");
  expect(codeVerification({ validation: "validated" })).toBe("validated");
  expect(codeVerification({})).toBe("unverified");
  // The filters: a code finding passes "validated" or "unverified" and never "verified", and no level filter.
  expect(matchesVerification(inboxVerification(code), "verified")).toBe(false);
  expect(matchesVerification(inboxVerification(code), "validated")).toBe(true);
  expect(matchesLevel(inboxEvidenceLevel(code), "0")).toBe(false);
});

test("a pentest finding of the inbox has its level and its state", () => {
  expect(inboxEvidenceLevel(pentest({ validation: "validated", poc: { status: "proven" } }))).toBe(2);
  expect(inboxVerification(pentest({ validation: "validated", poc: { status: "proven" } }))).toBe("verified");
  expect(inboxVerification(pentest({ validation: "uncertain" }))).toBe("blocked");
  expect(inboxVerification(pentest({ validation: "bogus" }))).toBeUndefined();
});

// ------------------------------------------------------------------------------------------------------ the markdown for an agent

const asRecord = (finding: PentestReportFinding) => ({
  ...finding, key: "e:r:F001", source: "pentest", engagementId: "e", engagementName: "Shop", runId: "r", targetUrl: "https://shop.example.com",
  status: "open", note: "", foundAt: "2026-01-01T00:00:00.000Z",
}) as PentestFindingRecord;

test("the markdown handed to an agent says where a pentest finding stands on the scale and what the next level needs", () => {
  const markdown = pentestFindingMarkdown(asRecord(older({ validation: "validated", poc: { status: "proven" } })));
  expect(markdown).toContain("**Evidence level:** 2 of 4, Proof of concept and control");
  expect(markdown).toContain("**Verification:** Verified by proof of concept");
  expect(markdown).toContain("**Next level:** Level 3 needs the attack run's decisive request linked");
  const weak = pentestFindingMarkdown(asRecord(older()));
  expect(weak).toContain("**Evidence level:** 0 of 4, Not replayed");
  expect(weak).toContain("**Verification:** Unverified");
  expect(weak).toContain("**Next level:** Level 1 needs an independent replay that saw the effect.");
  // At the top there is no next level to name, and a record that says nothing says so.
  const top = pentestFindingMarkdown(asRecord(older({ ...solidEntry(), retests: [{ at: "2026-02-01T10:00:00Z", verdict: "reproduced" }] } as Record<string, unknown>)));
  expect(top).toContain("**Evidence level:** 4 of 4, Retested");
  expect(top).not.toContain("**Next level:**");
  expect(pentestFindingMarkdown(asRecord(older({ validation: "bogus" })))).toContain("**Evidence level:** Not recorded");
  // A code scan's markdown has no level and no verification line: it ran nothing.
  const scanned = findingMarkdown({ title: "SQL injection", severity: "high", cwe: "CWE-89", file: "src/a.ts", line: 3, endLine: 3, summary: "s", impact: "i", evidence: "e", dataFlow: "d", remediation: "r" } as never, "/repo");
  expect(scanned).not.toContain("Evidence level");
  expect(scanned).not.toContain("**Verification:**");
});
