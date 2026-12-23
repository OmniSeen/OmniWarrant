import { describe, expect, test } from "bun:test";
import { MAX_BULK_FINDINGS, REASON_MAX, REASON_REQUIRED, bulkTriagePatchSchema, triagePatchSchema } from "../../src/shared/triage";
import {
  bulkProblem, bulkReasonShown, bulkRequest, bulkSummary, checkState, disclosureFilterOptions, disclosureOf, disclosureOptions, draftChanged, draftOf, draftPatch,
  draftProblem, emptyBulk, findingsCount, isClosed, matchesDisclosure, reasonRequired, reasonShown, selectedAmong, severityOptions, statusOptions, toggleAll, toggleKey,
  type BulkDraft, type TriageDraft,
} from "../../web/src/triage-view";

const draft = (over: Partial<TriageDraft> = {}): TriageDraft => ({ status: "open", note: "", reason: "", disclosure: "none", severity: "high", modelRated: "high", ...over });
const bulk = (over: Partial<BulkDraft> = {}): BulkDraft => ({ ...emptyBulk(), ...over });

describe("the status menu", () => {
  test("offers the five statuses a person chooses from, in the order they are decided", () => {
    expect(statusOptions("open")).toEqual([
      { value: "open", label: "Open" }, { value: "fixed", label: "Fixed" }, { value: "false_positive", label: "False positive" },
      { value: "risk_accepted", label: "Risk accepted" }, { value: "duplicate", label: "Duplicate" },
    ]);
    expect(statusOptions("risk_accepted").map(item => item.value)).toEqual(["open", "fixed", "false_positive", "risk_accepted", "duplicate"]);
  });

  test("lists an older name only on a finding that has it, so that it reads as it is and is not chosen for another", () => {
    expect(statusOptions("resolved").at(-1)).toEqual({ value: "resolved", label: "Resolved" });
    expect(statusOptions("dismissed").at(-1)).toEqual({ value: "dismissed", label: "Dismissed" });
    expect(statusOptions("resolved")).toHaveLength(6);
    expect(statusOptions("dismissed").map(item => item.value)).not.toContain("resolved");
    expect(statusOptions("fixed").map(item => item.value)).not.toContain("dismissed");
  });

  test("the disclosure menu offers the five states, and its filter adds Any in front", () => {
    expect(disclosureOptions().map(item => item.value)).toEqual(["none", "submitted", "accepted", "rejected", "duplicate"]);
    expect(disclosureFilterOptions()).toEqual([{ value: "all", label: "Any" }, ...disclosureOptions()]);
  });
});

describe("a finding's own form", () => {
  test("starts from what is saved, and a finding nobody triaged has no reason and no disclosure state", () => {
    expect(draftOf({ status: "open", note: "", severity: "high" })).toEqual(draft());
    expect(draftOf({ status: "risk_accepted", note: "n", reason: "Why", disclosure: "submitted", severity: "high" })).toEqual(draft({ status: "risk_accepted", note: "n", reason: "Why", disclosure: "submitted" }));
  });

  test("a finding the owner rated otherwise than the model keeps the model's rating in the form, so that it can be chosen again", () => {
    const rated = draftOf({ status: "open", note: "", severity: "medium", originalSeverity: "critical" });
    expect(rated).toMatchObject({ severity: "medium", modelRated: "critical" });
    expect(draftOf({ status: "open", note: "", severity: "low" })).toMatchObject({ severity: "low", modelRated: "low" });
    expect(severityOptions()).toEqual([{ value: "critical", label: "Critical" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }]);
  });

  test("the owner's rating is a change like the others, and the model's own level is how it is taken off", () => {
    const saved = draftOf({ status: "open", note: "", severity: "high" });
    expect(draftChanged(saved, { ...saved, severity: "low" })).toBe(true);
    expect(draftPatch(saved, { ...saved, severity: "low" })).toEqual({ severity: "low" });
    const rated = draftOf({ status: "open", note: "", severity: "low", originalSeverity: "high" });
    expect(draftPatch(rated, { ...rated, severity: "high" })).toEqual({ severity: "high" });
    expect(triagePatchSchema.safeParse(draftPatch(rated, { ...rated, severity: "high" })).success).toBe(true);
    expect(draftPatch(rated, { ...rated, severity: "low", note: "n" })).toEqual({ note: "n" });
  });

  test("a reason is asked for a decision, and required for a risk accepted", () => {
    expect(reasonShown("open")).toBe(false);
    for (const status of ["fixed", "false_positive", "risk_accepted", "duplicate", "resolved", "dismissed"] as const) expect(reasonShown(status)).toBe(true);
    expect(reasonRequired("risk_accepted")).toBe(true);
    for (const status of ["open", "fixed", "false_positive", "duplicate", "resolved", "dismissed"] as const) expect(reasonRequired(status)).toBe(false);
  });

  test("knows when the person changed something, and ignores a reason that is not shown", () => {
    const saved = draft({ status: "fixed", reason: "Patched" });
    expect(draftChanged(saved, saved)).toBe(false);
    expect(draftChanged(saved, { ...saved, note: "x" })).toBe(true);
    expect(draftChanged(saved, { ...saved, reason: "Patched in 4.2" })).toBe(true);
    expect(draftChanged(saved, { ...saved, disclosure: "submitted" })).toBe(true);
    expect(draftChanged(saved, { ...saved, status: "duplicate" })).toBe(true);
    // Reopened: the reason has no field, so what it holds is not a change.
    expect(draftChanged(draft({ status: "open" }), draft({ status: "open", reason: "typed before reopening" }))).toBe(false);
  });

  test("stops a risk accepted without a reason, and a note or a reason that is too long", () => {
    expect(draftProblem(draft({ status: "risk_accepted" }))).toBe("Say why this risk is accepted.");
    expect(draftProblem(draft({ status: "risk_accepted", reason: "  \n " }))).toBe("Say why this risk is accepted.");
    expect(draftProblem(draft({ status: "risk_accepted", reason: "Behind the VPN" }))).toBeUndefined();
    expect(draftProblem(draft({ status: "fixed" }))).toBeUndefined();
    expect(draftProblem(draft({ note: "x".repeat(10001) }))).toBe("Notes must be 10,000 characters or fewer.");
    expect(draftProblem(draft({ status: "fixed", reason: "x".repeat(REASON_MAX + 1) }))).toContain("2,000 characters");
  });

  test("sends only what changed, so that saving a note never puts back a status someone else changed", () => {
    const saved = draft({ status: "fixed", note: "n", reason: "Patched", disclosure: "submitted" });
    expect(draftPatch(saved, { ...saved, note: "new note" })).toEqual({ note: "new note" });
    expect(draftPatch(saved, { ...saved, disclosure: "none" })).toEqual({ disclosure: "none" });
    expect(draftPatch(saved, { ...saved, reason: "Patched in 4.2" })).toEqual({ reason: "Patched in 4.2" });
    expect(draftPatch(saved, saved)).toEqual({});
  });

  test("a new status goes with its own reason, and a reopened finding sends none", () => {
    const saved = draft({ status: "open" });
    expect(draftPatch(saved, draft({ status: "risk_accepted", reason: "Behind the VPN" }))).toEqual({ status: "risk_accepted", reason: "Behind the VPN" });
    expect(draftPatch(saved, draft({ status: "false_positive" }))).toEqual({ status: "false_positive" });
    expect(draftPatch(draft({ status: "fixed", reason: "Patched" }), draft({ status: "open", reason: "Patched" }))).toEqual({ status: "open" });
    expect(draftPatch(draft({ status: "fixed", reason: "Patched" }), draft({ status: "duplicate", reason: "Patched" }))).toEqual({ status: "duplicate", reason: "Patched" });
  });

  test("what it sends is always a change the server takes, or no change at all", () => {
    const saved = draft({ status: "open" });
    for (const next of [draft({ status: "fixed" }), draft({ status: "risk_accepted", reason: "r" }), draft({ disclosure: "accepted" }), draft({ note: "n" })]) {
      expect(triagePatchSchema.safeParse(draftPatch(saved, next)).success).toBe(true);
    }
    expect(triagePatchSchema.safeParse(draftPatch(saved, saved)).success).toBe(false);
  });
});

describe("the list's filters", () => {
  test("a finding with no disclosure state is none, and a filter keeps what has its state", () => {
    expect(disclosureOf({})).toBe("none");
    expect(disclosureOf({ disclosure: "accepted" })).toBe("accepted");
    expect(matchesDisclosure({}, "none")).toBe(true);
    expect(matchesDisclosure({}, "submitted")).toBe(false);
    expect(matchesDisclosure({ disclosure: "submitted" }, "submitted")).toBe(true);
    expect(matchesDisclosure({ disclosure: "submitted" }, "none")).toBe(false);
    expect(matchesDisclosure({ disclosure: "rejected" }, "all")).toBe(true);
  });

  test("a filter from an old link that this build does not know keeps everything", () => {
    expect(matchesDisclosure({ disclosure: "rejected" }, "whatever")).toBe(true);
    expect(matchesDisclosure({}, "")).toBe(true);
  });

  test("closed is anything that is not open: every decision, old or new", () => {
    expect(isClosed({ status: "open" })).toBe(false);
    for (const status of ["fixed", "false_positive", "risk_accepted", "duplicate", "resolved", "dismissed"]) expect(isClosed({ status })).toBe(true);
  });
});

describe("ticking findings", () => {
  const listed = ["a", "b", "c", "d"];

  test("ticks and unticks one finding without touching the others, and returns a new set each time", () => {
    const none = new Set<string>();
    const one = toggleKey(none, "b", true);
    expect([...one]).toEqual(["b"]);
    expect(none.size).toBe(0);
    expect([...toggleKey(one, "c", true)]).toEqual(["b", "c"]);
    expect([...toggleKey(one, "b", false)]).toEqual([]);
    expect([...toggleKey(one, "x", false)]).toEqual(["b"]);
  });

  test("select all ticks every listed finding, and unticking leaves ones that are not in the list alone", () => {
    const all = toggleAll(new Set(["z"]), listed, true);
    expect([...all].sort()).toEqual(["a", "b", "c", "d", "z"]);
    expect([...toggleAll(all, listed, false)]).toEqual(["z"]);
  });

  test("only what the list shows counts as selected, in the order of the list", () => {
    expect(selectedAmong(new Set(["d", "z", "a"]), listed)).toEqual(["a", "d"]);
    expect(selectedAmong(new Set(), listed)).toEqual([]);
  });

  test("the box over the list is empty, partly filled or full", () => {
    expect(checkState(new Set(), listed)).toBe("none");
    expect(checkState(new Set(["a"]), listed)).toBe("some");
    expect(checkState(new Set(listed), listed)).toBe("all");
    // A finding that is hidden or gone does not count, so the box cannot read "all" for it.
    expect(checkState(new Set(["z"]), listed)).toBe("none");
    expect(checkState(new Set(["a", "z"]), ["a"])).toBe("all");
    expect(checkState(new Set(), [])).toBe("none");
  });
});

describe("a change for the ticked findings", () => {
  const keys = ["scan-1:f1", "scan-1:f2"];

  test("starts as nothing to change, and says so", () => {
    expect(emptyBulk()).toEqual({ status: "keep", reason: "", disclosure: "keep" });
    expect(bulkProblem(emptyBulk(), 2)).toBe("Choose a status, a disclosure state or both.");
    expect(bulkSummary(2, emptyBulk())).toBe("Choose what to change.");
  });

  test("needs findings, and no more than the server takes", () => {
    expect(bulkProblem(bulk({ status: "fixed" }), 0)).toBe("Select at least one finding.");
    expect(bulkProblem(bulk({ status: "fixed" }), MAX_BULK_FINDINGS)).toBeUndefined();
    expect(bulkProblem(bulk({ status: "fixed" }), MAX_BULK_FINDINGS + 1)).toContain(`at most ${MAX_BULK_FINDINGS}`);
  });

  test("a risk accepted for many findings needs its reason, and a blank one does not count", () => {
    expect(bulkProblem(bulk({ status: "risk_accepted" }), 3)).toBe(REASON_REQUIRED);
    expect(bulkProblem(bulk({ status: "risk_accepted", reason: "   " }), 3)).toBe(REASON_REQUIRED);
    expect(bulkProblem(bulk({ status: "risk_accepted", reason: "Behind the VPN" }), 3)).toBeUndefined();
    expect(bulkProblem(bulk({ status: "fixed", reason: "x".repeat(REASON_MAX + 1) }), 3)).toContain("2,000 characters");
    expect(bulkProblem(bulk({ disclosure: "submitted" }), 3)).toBeUndefined();
  });

  test("the reason has a field for a decision only, not when the status is kept or the findings are reopened", () => {
    expect(bulkReasonShown(bulk())).toBe(false);
    expect(bulkReasonShown(bulk({ status: "open" }))).toBe(false);
    expect(bulkReasonShown(bulk({ disclosure: "submitted" }))).toBe(false);
    expect(bulkReasonShown(bulk({ status: "false_positive" }))).toBe(true);
  });

  test("sends the keys and only the parts that were chosen, and what it sends is a request the server takes", () => {
    expect(bulkRequest(keys, bulk({ status: "fixed" }))).toEqual({ keys, status: "fixed" });
    expect(bulkRequest(keys, bulk({ disclosure: "accepted" }))).toEqual({ keys, disclosure: "accepted" });
    expect(bulkRequest(keys, bulk({ status: "risk_accepted", reason: "Behind the VPN", disclosure: "submitted" }))).toEqual({ keys, status: "risk_accepted", reason: "Behind the VPN", disclosure: "submitted" });
    // A reason typed and then a status that has none to explain is not sent.
    expect(bulkRequest(keys, bulk({ status: "open", reason: "typed before" }))).toEqual({ keys, status: "open" });
    expect(bulkRequest(keys, bulk({ status: "fixed", reason: "  " }))).toEqual({ keys, status: "fixed" });
    for (const draft of [bulk({ status: "fixed" }), bulk({ status: "risk_accepted", reason: "r" }), bulk({ disclosure: "none" })]) {
      expect(bulkTriagePatchSchema.safeParse(bulkRequest(keys, draft)).success).toBe(true);
    }
  });

  test("a request the screen allows is never one the server refuses", () => {
    for (const status of ["keep", "open", "fixed", "false_positive", "risk_accepted", "duplicate"] as const) {
      for (const disclosure of ["keep", "none", "submitted", "rejected"] as const) {
        const next = bulk({ status, disclosure, reason: status === "risk_accepted" ? "A reason" : "" });
        if (bulkProblem(next, keys.length) === undefined) expect(bulkTriagePatchSchema.safeParse(bulkRequest(keys, next)).success).toBe(true);
      }
    }
  });

  test("says what it will do, in words", () => {
    expect(bulkSummary(3, bulk({ status: "false_positive" }))).toBe("Mark these 3 findings as false positive.");
    expect(bulkSummary(1, bulk({ status: "risk_accepted", reason: "r" }))).toBe("Mark this finding as risk accepted.");
    expect(bulkSummary(2, bulk({ disclosure: "submitted" }))).toBe("Set the disclosure of these 2 findings to submitted.");
    expect(bulkSummary(4, bulk({ status: "fixed", disclosure: "accepted" }))).toBe("Mark these 4 findings as fixed and set the disclosure of each to accepted.");
    expect(findingsCount(1)).toBe("1 finding");
    expect(findingsCount(5)).toBe("5 findings");
  });
});
