import { describe, expect, test } from "bun:test";
import {
  MAX_BULK_FINDINGS, REASON_MAX, REASON_REQUIRED, applyTriagePatch, bulkTriagePatchSchema, currentStatuses, disclosureLabel, disclosureStates,
  isClosedStatus, isDisclosureState, isPentestKey, isTriageStatus, legacyStatuses, ratedSeverity, severityLevels, statusLabel, triagePatchSchema, triageStatuses,
  type TriageEntry,
} from "../../src/shared/triage";
import { severities, statuses, triageSchema } from "../../src/harnesses/code-scanning/types";
import { severityTraceOf } from "../../src/shared/severity";
import { pentestTriagePatchSchema } from "../../src/shared/pentest";
import { triagePatchSchema as contractsPatchSchema } from "../../src/shared/contracts";

const NOW = "2026-12-23T10:00:00.000Z";
const LATER = "2026-12-23T11:00:00.000Z";
const entry = (over: Partial<TriageEntry> = {}): TriageEntry => ({ status: "open", note: "", updatedAt: "2026-12-01T00:00:00.000Z", ...over });

describe("the words of triage", () => {
  test("a finding is open, fixed, a false positive, a risk accepted or a duplicate, and the two older names stay valid", () => {
    expect([...currentStatuses]).toEqual(["open", "fixed", "false_positive", "risk_accepted", "duplicate"]);
    expect([...legacyStatuses]).toEqual(["resolved", "dismissed"]);
    expect([...triageStatuses]).toEqual(["open", "fixed", "false_positive", "risk_accepted", "duplicate", "resolved", "dismissed"]);
    for (const status of triageStatuses) expect(isTriageStatus(status)).toBe(true);
    for (const wrong of ["closed", "Fixed", "", "ignored", undefined, 3]) expect(isTriageStatus(wrong)).toBe(false);
  });

  test("the disclosure states are none, submitted, accepted, rejected and duplicate", () => {
    expect([...disclosureStates]).toEqual(["none", "submitted", "accepted", "rejected", "duplicate"]);
    for (const state of disclosureStates) expect(isDisclosureState(state)).toBe(true);
    expect(isDisclosureState("open")).toBe(false);
  });

  test("only open is not closed, so every decision, old or new, counts as closed", () => {
    expect(isClosedStatus("open")).toBe(false);
    for (const status of triageStatuses.filter(item => item !== "open")) expect(isClosedStatus(status)).toBe(true);
  });

  test("every status and disclosure state has a label, and a word this build does not know is shown as it is", () => {
    expect(triageStatuses.map(statusLabel)).toEqual(["Open", "Fixed", "False positive", "Risk accepted", "Duplicate", "Resolved", "Dismissed"]);
    expect(statusLabel("quarantined")).toBe("quarantined");
    expect(disclosureStates.map(disclosureLabel)).toEqual(["None", "Submitted", "Accepted", "Rejected", "Duplicate"]);
  });

  test("the code scan, the contract and the pentest share one list of statuses and one patch schema", () => {
    expect([...statuses]).toEqual([...triageStatuses]);
    expect(contractsPatchSchema).toBe(triagePatchSchema);
    expect(pentestTriagePatchSchema).toBe(triagePatchSchema);
    expect(isPentestKey("a:b:c")).toBe(true);
    expect(isPentestKey("a:b")).toBe(false);
    // The levels of a rating are the scan's own.
    expect([...severityLevels]).toEqual([...severities]);
  });
});

describe("a change to one finding's triage", () => {
  test("takes every status, the older names included, and a disclosure state, a reason and a note", () => {
    for (const status of triageStatuses) expect(triagePatchSchema.parse({ status }).status).toBe(status);
    expect(triagePatchSchema.parse({ status: "false_positive", reason: "Test fixture", disclosure: "submitted", note: "n" })).toEqual({ status: "false_positive", reason: "Test fixture", disclosure: "submitted", note: "n" });
    expect(triagePatchSchema.parse({ disclosure: "none" })).toEqual({ disclosure: "none" });
  });

  test("refuses an empty change, a status or a disclosure state that does not exist, and any other field", () => {
    expect(triagePatchSchema.safeParse({}).success).toBe(false);
    expect(triagePatchSchema.safeParse({ status: undefined }).success).toBe(false);
    expect(triagePatchSchema.safeParse({ status: "ignored" }).success).toBe(false);
    expect(triagePatchSchema.safeParse({ status: "closed" }).success).toBe(false);
    expect(triagePatchSchema.safeParse({ disclosure: "pending" }).success).toBe(false);
    expect(triagePatchSchema.safeParse({ status: "open", priority: "low" }).success).toBe(false);
  });

  test("keeps a reason to its limit, and a note to its own", () => {
    expect(triagePatchSchema.safeParse({ status: "fixed", reason: "x".repeat(REASON_MAX) }).success).toBe(true);
    expect(triagePatchSchema.safeParse({ status: "fixed", reason: "x".repeat(REASON_MAX + 1) }).success).toBe(false);
    expect(triagePatchSchema.safeParse({ note: "x".repeat(10000) }).success).toBe(true);
    expect(triagePatchSchema.safeParse({ note: "x".repeat(10001) }).success).toBe(false);
  });
});

describe("the owner's rating of a finding", () => {
  test("is one of the four levels, and is no change of the status", () => {
    for (const severity of severityLevels) expect(triagePatchSchema.parse({ severity })).toEqual({ severity });
    for (const wrong of ["original", "info", "High", ""]) expect(triagePatchSchema.safeParse({ severity: wrong }).success).toBe(false);
    expect(applyTriagePatch(entry({ status: "fixed" }), { severity: "low" }, NOW)).toEqual({ status: "fixed", note: "", severity: "low", updatedAt: NOW });
  });

  test("is kept when it differs from the model's, and taken off when it is the model's own", () => {
    const rated = applyTriagePatch(entry(), { severity: "low" }, NOW, "high");
    expect(rated.severity).toBe("low");
    const back = applyTriagePatch(rated, { severity: "high" }, LATER, "high");
    expect(back).toEqual({ status: "open", note: "", updatedAt: LATER });
    expect("severity" in back).toBe(false);
    // Where the caller does not know the model's rating, what was given is kept.
    expect(applyTriagePatch(entry(), { severity: "high" }, NOW).severity).toBe("high");
  });

  test("stays through a change of status, note, reason or disclosure, and through reopening", () => {
    const rated = applyTriagePatch(entry(), { severity: "medium" }, NOW, "critical");
    for (const patch of [{ status: "fixed" as const }, { note: "n" }, { disclosure: "submitted" as const }]) expect(applyTriagePatch(rated, patch, LATER, "critical").severity).toBe("medium");
    const accepted = applyTriagePatch(rated, { status: "risk_accepted", reason: "Behind the VPN" }, LATER, "critical");
    expect(applyTriagePatch(accepted, { status: "open" }, LATER, "critical").severity).toBe("medium");
  });

  test("shows on a record as the owner's, with the model's beside it, and with no trace when the two agree", () => {
    expect(ratedSeverity("high", "low")).toEqual({ severity: "low", originalSeverity: "high" });
    expect(ratedSeverity("high", "critical")).toEqual({ severity: "critical", originalSeverity: "high" });
    expect(ratedSeverity("high", undefined)).toEqual({ severity: "high" });
    // A rating that is the model's own is no change, also when the model later rates the finding as the owner did.
    expect(ratedSeverity("high", "high")).toEqual({ severity: "high" });
    expect("originalSeverity" in ratedSeverity("high", "high")).toBe(false);
  });

  test("the trail of how the run rated a finding is still shown once the owner rated it otherwise", () => {
    const trace = { declared: "high", validated: "high", final: "high" } as const;
    // The record's severity is the owner's; the run's own rating, which the trail ends at, is beside it.
    expect(severityTraceOf({ severity: "low", originalSeverity: "high", severity_trace: trace })).toEqual(trace);
    expect(severityTraceOf({ severity: "high", severity_trace: trace })).toEqual(trace);
    // A trail that ends at another rating than the run's is still dropped, as before.
    expect(severityTraceOf({ severity: "low", severity_trace: trace })).toBeUndefined();
    expect(severityTraceOf({ severity: "low", originalSeverity: "medium", severity_trace: trace })).toBeUndefined();
  });

  test("a bulk change does not take a severity: one rating for many findings is not a triage", () => {
    expect(bulkTriagePatchSchema.safeParse({ keys: ["scan-1:f1"], status: "fixed", severity: "low" }).success).toBe(false);
    expect(bulkTriagePatchSchema.safeParse({ keys: ["scan-1:f1"], severity: "low" }).success).toBe(false);
  });
});

describe("a change for many findings", () => {
  const keys = ["scan-1:f1", "scan-1:f2"];

  test("names its findings and one change, and takes no note", () => {
    expect(bulkTriagePatchSchema.parse({ keys, status: "fixed" })).toEqual({ keys, status: "fixed" });
    expect(bulkTriagePatchSchema.parse({ keys, disclosure: "rejected" })).toEqual({ keys, disclosure: "rejected" });
    // A note would replace what each finding's own note says.
    expect(bulkTriagePatchSchema.safeParse({ keys, status: "fixed", note: "same for all" }).success).toBe(false);
  });

  test("refuses no findings, too many, a blank key, and a request that changes nothing", () => {
    expect(bulkTriagePatchSchema.safeParse({ keys: [], status: "fixed" }).success).toBe(false);
    expect(bulkTriagePatchSchema.safeParse({ keys: ["  "], status: "fixed" }).success).toBe(false);
    expect(bulkTriagePatchSchema.safeParse({ keys }).success).toBe(false);
    const many = Array.from({ length: MAX_BULK_FINDINGS + 1 }, (_, index) => `scan-1:f${index}`);
    expect(bulkTriagePatchSchema.safeParse({ keys: many, status: "fixed" }).success).toBe(false);
    expect(bulkTriagePatchSchema.safeParse({ keys: many.slice(0, MAX_BULK_FINDINGS), status: "fixed" }).success).toBe(true);
  });

  test("refuses a risk accepted for many findings without a reason, whatever a finding had before", () => {
    for (const reason of [undefined, "", "   \n"]) {
      const result = bulkTriagePatchSchema.safeParse({ keys, status: "risk_accepted", ...(reason === undefined ? {} : { reason }) });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]).toMatchObject({ message: REASON_REQUIRED, path: ["reason"] });
    }
    expect(bulkTriagePatchSchema.safeParse({ keys, status: "risk_accepted", reason: "Behind the VPN" }).success).toBe(true);
  });
});

describe("applying a change", () => {
  test("a finding nobody triaged is open with no note, and a status alone leaves the rest empty", () => {
    expect(applyTriagePatch(undefined, { status: "fixed" }, NOW)).toEqual({ status: "fixed", note: "", updatedAt: NOW });
  });

  test("a risk is never accepted without a reason: none, an empty one or a blank one is refused", () => {
    for (const reason of [undefined, "", " \t\n"]) {
      expect(() => applyTriagePatch(entry(), { status: "risk_accepted", ...(reason === undefined ? {} : { reason }) }, NOW)).toThrow(REASON_REQUIRED);
    }
    expect(applyTriagePatch(entry(), { status: "risk_accepted", reason: "  Internal tool, behind the VPN  " }, NOW))
      .toEqual({ status: "risk_accepted", note: "", reason: "Internal tool, behind the VPN", updatedAt: NOW });
  });

  test("an earlier reason is not reused when a risk is accepted again: the new decision gives its own", () => {
    const accepted = applyTriagePatch(entry(), { status: "risk_accepted", reason: "First reason" }, NOW);
    const fixed = applyTriagePatch(accepted, { status: "fixed" }, NOW);
    expect(fixed.reason).toBeUndefined();
    expect(() => applyTriagePatch(fixed, { status: "risk_accepted" }, LATER)).toThrow(REASON_REQUIRED);
  });

  test("a risk that is already accepted keeps its reason through a change of note or disclosure, and can change it", () => {
    const accepted = applyTriagePatch(entry(), { status: "risk_accepted", reason: "Behind the VPN" }, NOW);
    expect(applyTriagePatch(accepted, { note: "Review in March" }, LATER)).toMatchObject({ status: "risk_accepted", reason: "Behind the VPN", note: "Review in March", updatedAt: LATER });
    expect(applyTriagePatch(accepted, { disclosure: "submitted" }, LATER)).toMatchObject({ reason: "Behind the VPN", disclosure: "submitted" });
    expect(applyTriagePatch(accepted, { status: "risk_accepted" }, LATER).reason).toBe("Behind the VPN");
    expect(applyTriagePatch(accepted, { reason: "Accepted by the CTO" }, LATER).reason).toBe("Accepted by the CTO");
    // Taking the reason away from a risk would leave it unexplained.
    expect(() => applyTriagePatch(accepted, { reason: "  " }, LATER)).toThrow(REASON_REQUIRED);
  });

  test("a reason is optional for the other decisions, belongs to the decision it was given for, and a new status starts without one", () => {
    const falsePositive = applyTriagePatch(entry(), { status: "false_positive", reason: "Test fixture, never deployed" }, NOW);
    expect(falsePositive.reason).toBe("Test fixture, never deployed");
    expect(applyTriagePatch(falsePositive, { status: "duplicate" }, LATER).reason).toBeUndefined();
    expect(applyTriagePatch(falsePositive, { status: "duplicate", reason: "Same as f3" }, LATER).reason).toBe("Same as f3");
    expect(applyTriagePatch(falsePositive, { status: "false_positive" }, LATER).reason).toBe("Test fixture, never deployed");
    expect(applyTriagePatch(falsePositive, { reason: "" }, LATER).reason).toBeUndefined();
  });

  test("reopening a finding ends the decision and drops its reason, but not its note or its disclosure state", () => {
    const accepted = applyTriagePatch(entry({ note: "Looked at it" }), { status: "risk_accepted", reason: "Behind the VPN", disclosure: "submitted" }, NOW);
    const reopened = applyTriagePatch(accepted, { status: "open" }, LATER);
    expect(reopened).toEqual({ status: "open", note: "Looked at it", disclosure: "submitted", updatedAt: LATER });
    // An open finding has no decision to explain.
    expect(applyTriagePatch(entry(), { reason: "nothing to explain" }, NOW).reason).toBeUndefined();
  });

  test("the disclosure state is set and taken off apart from the status, and none is not stored", () => {
    const submitted = applyTriagePatch(entry({ status: "fixed" }), { disclosure: "submitted" }, NOW);
    expect(submitted).toEqual({ status: "fixed", note: "", disclosure: "submitted", updatedAt: NOW });
    expect(applyTriagePatch(submitted, { status: "open" }, LATER).disclosure).toBe("submitted");
    expect(applyTriagePatch(submitted, { disclosure: "accepted" }, LATER).disclosure).toBe("accepted");
    const cleared = applyTriagePatch(submitted, { disclosure: "none" }, LATER);
    expect(cleared).toEqual({ status: "fixed", note: "", updatedAt: LATER });
    expect("disclosure" in cleared).toBe(false);
  });

  test("a status that only changes the disclosure or the note does not move", () => {
    const resolved = entry({ status: "resolved", note: "Patched" });
    expect(applyTriagePatch(resolved, { disclosure: "duplicate" }, NOW)).toEqual({ status: "resolved", note: "Patched", disclosure: "duplicate", updatedAt: NOW });
  });

  test("the older names are stored as they are given, and a finding can leave them for a new status", () => {
    expect(applyTriagePatch(entry(), { status: "resolved" }, NOW).status).toBe("resolved");
    expect(applyTriagePatch(entry(), { status: "dismissed" }, NOW).status).toBe("dismissed");
    expect(applyTriagePatch(entry({ status: "dismissed" }), { status: "false_positive" }, NOW).status).toBe("false_positive");
  });

  test("a stored entry holds only what was given, so a file written before reasons existed is the same shape", () => {
    const stored = triageSchema.parse(applyTriagePatch(undefined, { status: "dismissed", note: "n" }, NOW));
    expect(Object.keys(stored).sort()).toEqual(["note", "status", "updatedAt"]);
    // What an earlier build wrote reads as it was.
    expect(triageSchema.parse({ status: "resolved", note: "old", updatedAt: "2026-01-01T00:00:00.000Z" })).toEqual({ status: "resolved", note: "old", updatedAt: "2026-01-01T00:00:00.000Z" });
  });

  test("a change does not modify the entry it was applied to", () => {
    const before = entry({ status: "fixed", reason: "Patched in 4.2" });
    const copy = structuredClone(before);
    applyTriagePatch(before, { status: "open", note: "x", disclosure: "rejected" }, NOW);
    expect(before).toEqual(copy);
  });
});
