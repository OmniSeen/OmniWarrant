import { describe, expect, test } from "bun:test";
import { RETEST_LABEL, reopenedPill, retestLine, seenPill } from "../../src/shared/issues";

/** What a screen says about the issue behind a pentest finding: the pills, and the line the run's progress shows for a retest. */

describe("the pill on a finding that earlier runs reported too", () => {
  test("counts the earlier runs, one or many, and says when the first began", () => {
    expect(seenPill({ earlierRuns: 1, firstSeenAt: "2026-12-01T10:00:00.000Z" })).toEqual({
      text: "Seen in 1 earlier run",
      hint: "Reported in 1 earlier run of this pentest, the first on 2026-12-01. What you decided about it carries over to this run.",
      tone: "muted",
    });
    expect(seenPill({ earlierRuns: 3, firstSeenAt: "2026-11-20T08:00:00.000Z" })).toMatchObject({ text: "Seen in 3 earlier runs", tone: "muted" });
    // A date that cannot be read is left out of the hint, not shown as nonsense.
    expect(seenPill({ earlierRuns: 2, firstSeenAt: "yesterday" })!.hint).toBe("Reported in 2 earlier runs of this pentest. What you decided about it carries over to this run.");
    expect(seenPill({ earlierRuns: 2 })!.hint).not.toContain("first on");
  });

  test("is not there for a finding that is new, whatever else the record says", () => {
    for (const earlierRuns of [undefined, 0, -1, 1.5, Number.NaN]) {
      expect(seenPill({ earlierRuns, firstSeenAt: "2026-12-01T10:00:00.000Z" })).toBeUndefined();
    }
    expect(seenPill({})).toBeUndefined();
  });
});

describe("the pill on a finding that is back after a fix", () => {
  test("says what the owner had recorded and when, and that the finding is open again", () => {
    expect(reopenedPill({ reopened: { from: "fixed", at: "2026-12-05T10:00:00.000Z" } })).toEqual({
      text: "Found again after a fix",
      hint: "You marked this fixed on 2026-12-05. This run found it again, so it is open.",
      tone: "warn",
    });
    expect(reopenedPill({ reopened: { from: "resolved", at: "2026-12-05T10:00:00.000Z" } })!.hint).toContain("You marked this resolved on 2026-12-05.");
    expect(reopenedPill({ reopened: { from: "fixed", at: "?" } })!.hint).toBe("You marked this fixed. This run found it again, so it is open.");
  });

  test("is not there for a finding that was not reopened", () => {
    expect(reopenedPill({})).toBeUndefined();
    expect(reopenedPill({ reopened: undefined })).toBeUndefined();
  });
});

describe("the line a retest adds to the run's progress", () => {
  test("names what the replay found and which issue it was about", () => {
    expect(retestLine({ event: "retest", result: "reproduced", title: "Any user can read any order", issue_id: "iss_1" })).toBe("Retest, still present: Any user can read any order");
    expect(retestLine({ event: "retest", result: "not_reproduced", title: "Coupons stack" })).toBe("Retest, no longer reproduces: Coupons stack");
    expect(retestLine({ event: "retest", result: "inconclusive", title: "Verbose errors" })).toBe("Retest, inconclusive: Verbose errors");
    expect(Object.keys(RETEST_LABEL).sort()).toEqual(["inconclusive", "not_reproduced", "reproduced"]);
  });

  test("falls back to the issue's identifier, then to a plain name, and never throws on an event it does not know", () => {
    expect(retestLine({ event: "retest", result: "reproduced", issue_id: "iss_1" })).toBe("Retest, still present: iss_1");
    expect(retestLine({ event: "retest", result: "reproduced", title: "" })).toBe("Retest, still present: an earlier issue");
    expect(retestLine({ event: "retest" })).toBe("Retest, inconclusive: an earlier issue");
    expect(retestLine({ event: "retest", result: "something new" })).toBe("Retest, something new: an earlier issue");
    expect(retestLine({ event: "phase", result: "reproduced" })).toBeNull();
    expect(retestLine({})).toBeNull();
  });
});
