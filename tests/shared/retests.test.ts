import { describe, expect, test } from "bun:test";
import { retestPill } from "../../src/shared/issues";
import {
  FIX_PROPOSAL_TEXT, NO_ISSUE_REASON, NO_SCRIPT_REASON, RETEST_VERDICT_HINT, RETEST_VERDICT_LABEL, RUN_IN_PROGRESS_REASON, STILL_REPRODUCED_TEXT, fixDoubt,
  fixProposal, latestRetest, newestFirst, retestBlock, retestRequestSchema, retestVerdictLabel, retestsSince,
} from "../../src/shared/retests";
import { assessEvidence, retestVerdicts } from "../../src/shared/verification";

/**
 * What the Retest button and its history card say, and when. The words are shared with the dashboard, and so are these rules:
 * a retest is a statement about one script on one day, and only the owner ever marks a finding fixed.
 */

const attempt = (verdict: "reproduced" | "not_reproduced" | "inconclusive", at: string, run = `run-${at.slice(8, 10)}`) => ({ verdict, at, run });
const DAY1 = "2026-12-21T10:00:00.000Z", DAY2 = "2026-12-22T10:00:00.000Z", DAY3 = "2026-12-23T10:00:00.000Z";

describe("the request a retest is made with", () => {
  const consent = { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] };

  test("it carries an issue and the consent dialog's answer, and nothing else", () => {
    expect(retestRequestSchema.safeParse({ issue: "iss_1", consent }).success).toBe(true);
    expect(retestRequestSchema.safeParse({ issue: " iss_1 ", consent }).data?.issue).toBe("iss_1");
    expect(retestRequestSchema.safeParse({ issue: "iss_1", consent, extra: true }).success).toBe(false);
  });

  test("a retest without the answer, or with one the dialog would not send, is refused", () => {
    expect(retestRequestSchema.safeParse({ issue: "iss_1" }).success).toBe(false);
    expect(retestRequestSchema.safeParse({ consent }).success).toBe(false);
    expect(retestRequestSchema.safeParse({ issue: "", consent }).success).toBe(false);
    for (const wrong of [{ ...consent, agreed: false }, { ...consent, authorizedBy: "  " }, { ...consent, targets: [] }, { agreed: true }]) {
      expect(retestRequestSchema.safeParse({ issue: "iss_1", consent: wrong }).success).toBe(false);
    }
  });
});

describe("the words of a verdict", () => {
  test("every verdict has a label and a hint, and not reproduced never says the finding is fixed", () => {
    for (const verdict of retestVerdicts) {
      expect(RETEST_VERDICT_LABEL[verdict]).toBeTruthy();
      expect(RETEST_VERDICT_HINT[verdict]).toBeTruthy();
      expect(retestVerdictLabel(verdict)).toBe(RETEST_VERDICT_LABEL[verdict]);
    }
    expect(RETEST_VERDICT_HINT.not_reproduced).toContain("can mean the flaw is fixed, or that the route moved");
    expect(RETEST_VERDICT_HINT.inconclusive).toContain("Nothing is decided");
    // What counts as no effect is the script's own exit code 1 without a network or proxy error: anything else is said to be inconclusive.
    expect(RETEST_VERDICT_HINT.not_reproduced).toContain("exit code 1");
    expect(RETEST_VERDICT_HINT.inconclusive).toContain("the target down, a refused request, a crash");
    // A value this build does not know (a file from a newer one) is shown as it is.
    expect(retestVerdictLabel("later_verdict")).toBe("later_verdict");
  });
});

describe("when the button can be pressed", () => {
  test("it needs an issue and a script on record, and no other run working", () => {
    expect(retestBlock({}, false)).toBe(NO_ISSUE_REASON);
    expect(retestBlock({ issueId: "iss_1" }, false)).toBe(NO_SCRIPT_REASON);
    expect(retestBlock({ issueId: "iss_1", retestable: true }, true)).toBe(RUN_IN_PROGRESS_REASON);
    expect(retestBlock({ issueId: "iss_1", retestable: true }, false)).toBeUndefined();
    // A script alone, with no issue to file the attempt under, is not enough.
    expect(retestBlock({ retestable: true }, false)).toBe(NO_ISSUE_REASON);
  });
});

describe("the latest attempt", () => {
  test("is the one made last, and of two made at the same moment the one listed last", () => {
    expect(latestRetest(undefined)).toBeUndefined();
    expect(latestRetest([])).toBeUndefined();
    expect(latestRetest([attempt("reproduced", DAY2), attempt("not_reproduced", DAY1)])?.at).toBe(DAY2);
    expect(latestRetest([attempt("reproduced", DAY1, "a"), attempt("not_reproduced", DAY1, "b")])?.run).toBe("b");
    expect(newestFirst([attempt("reproduced", DAY1), attempt("inconclusive", DAY3), attempt("not_reproduced", DAY2)]).map(item => item.verdict)).toEqual(["inconclusive", "not_reproduced", "reproduced"]);
  });
});

describe("the offer to mark a finding fixed", () => {
  test("is made after a latest attempt that did not reproduce the flaw, for a finding nobody decided about", () => {
    const offer = fixProposal([attempt("reproduced", DAY1), attempt("not_reproduced", DAY2)], "open");
    expect(offer).toEqual({ run: "run-22", at: DAY2, text: FIX_PROPOSAL_TEXT });
    // It says whose assessment it is, and that nothing is recorded until it is saved.
    expect(FIX_PROPOSAL_TEXT).toContain("your own assessment");
    expect(FIX_PROPOSAL_TEXT).toContain("not recorded until you save it");
  });

  test("carries the engine's reason for the attempt, which names the script's exit code, so that the card shows it beside the offer", () => {
    const reason = "the script ended with exit code 1, as it does when the effect is absent, and its output shows no network, proxy or script error: the effect no longer occurs this way";
    expect(fixProposal([{ ...attempt("not_reproduced", DAY2), reason }], "open")?.reason).toBe(reason);
    expect(fixProposal([attempt("not_reproduced", DAY2)], "open")).not.toHaveProperty("reason");
    // The attempts of a failed run are never offered as a fix, whatever their reason says.
    const failed = "the script ended with exit code 7 without the effect, not with the 1 it gives when the effect is absent";
    expect(fixProposal([{ ...attempt("inconclusive", DAY2), reason: failed }], "open")).toBeUndefined();
  });

  test("is never made after an attempt that could not conclude, nor after one that reproduced the flaw", () => {
    expect(fixProposal([attempt("inconclusive", DAY2)], "open")).toBeUndefined();
    expect(fixProposal([attempt("reproduced", DAY2)], "open")).toBeUndefined();
    // An earlier "not reproduced" does not stand once a later attempt could not conclude, or found the flaw again.
    expect(fixProposal([attempt("not_reproduced", DAY1), attempt("inconclusive", DAY2)], "open")).toBeUndefined();
    expect(fixProposal([attempt("not_reproduced", DAY1), attempt("reproduced", DAY2)], "open")).toBeUndefined();
    expect(fixProposal([], "open")).toBeUndefined();
  });

  test("is not made for a finding the owner already decided about", () => {
    const history = [attempt("not_reproduced", DAY2)];
    for (const status of ["fixed", "resolved", "false_positive", "risk_accepted", "duplicate", "dismissed"]) expect(fixProposal(history, status)).toBeUndefined();
    expect(fixProposal(history, "open")).toBeDefined();
  });
});

describe("an attempt made before a run found the flaw again", () => {
  const history = [attempt("not_reproduced", DAY1), attempt("reproduced", DAY3)];

  test("counts for the finding only when it is later than the finding", () => {
    expect(retestsSince(history, DAY2).map(item => item.at)).toEqual([DAY3]);
    expect(retestsSince(history, DAY1).map(item => item.at)).toEqual([DAY3]);
    expect(retestsSince(history, DAY3)).toEqual([]);
    // Without the finding's moment, or with one that cannot be read, nothing is left out.
    expect(retestsSince(history, undefined)).toEqual(history);
    expect(retestsSince(history, "not a date")).toEqual(history);
    expect(retestsSince(undefined, DAY1)).toEqual([]);
  });

  test("neither offers the fix nor warns about it, and the badge says nothing of a finding made after it", () => {
    // Retested and not reproduced on day 1; a run found the flaw again on day 2: that finding was never retested.
    const retested = [attempt("not_reproduced", DAY1)];
    expect(fixProposal(retested, "open", "2026-12-20T10:00:00.000Z")).toBeDefined();
    expect(fixProposal(retested, "open", DAY1)).toBeUndefined();
    expect(fixProposal(retested, "open", DAY2)).toBeUndefined();
    expect(fixDoubt([attempt("reproduced", DAY1)], "fixed", DAY2)).toBeUndefined();
    expect(retestPill({ retests: retested, foundAt: DAY2 })).toBeUndefined();
    // The same attempt is the finding's own when the finding was made before it.
    expect(retestPill({ retests: retested, foundAt: "2026-12-20T10:00:00.000Z" })).toMatchObject({ text: "Retest: not reproduced" });
  });
});

describe("the warning for a finding marked fixed that a retest still reproduces", () => {
  test("is raised when the owner marked the finding fixed and the latest attempt reproduced the flaw", () => {
    const history = [attempt("not_reproduced", DAY1), attempt("reproduced", DAY2)];
    for (const status of ["fixed", "resolved"]) expect(fixDoubt(history, status)).toEqual({ run: "run-22", at: DAY2, text: STILL_REPRODUCED_TEXT });
    // It says what it is and what it leaves alone: a warning, with the status still the owner's.
    expect(STILL_REPRODUCED_TEXT).toContain("only you change it");
  });

  test("is not raised for an attempt that did not reproduce the flaw, one that could not conclude, an earlier one, or a finding that is not marked fixed", () => {
    expect(fixDoubt([attempt("not_reproduced", DAY2)], "fixed")).toBeUndefined();
    expect(fixDoubt([attempt("inconclusive", DAY2)], "fixed")).toBeUndefined();
    expect(fixDoubt([attempt("reproduced", DAY1), attempt("not_reproduced", DAY2)], "fixed")).toBeUndefined();
    expect(fixDoubt([], "fixed")).toBeUndefined();
    for (const status of ["open", "false_positive", "risk_accepted", "duplicate", "dismissed"]) expect(fixDoubt([attempt("reproduced", DAY2)], status)).toBeUndefined();
  });

  test("never offers the fix at the same time: the two are about different findings", () => {
    for (const verdict of ["reproduced", "not_reproduced", "inconclusive"] as const) {
      for (const status of ["open", "fixed", "resolved", "false_positive"]) {
        const history = [attempt(verdict, DAY2)];
        expect(Boolean(fixDoubt(history, status) && fixProposal(history, status))).toBe(false);
      }
    }
  });
});

describe("the badge a finding carries in the list", () => {
  test("says what the latest retest said, and nothing for a finding that was never retested", () => {
    expect(retestPill({})).toBeUndefined();
    expect(retestPill({ retests: [] })).toBeUndefined();
    expect(retestPill({ retests: [attempt("reproduced", DAY1), attempt("not_reproduced", DAY2)] })).toMatchObject({ text: "Retest: not reproduced", tone: "muted" });
    expect(retestPill({ retests: [attempt("not_reproduced", DAY1), attempt("reproduced", DAY3)] })).toMatchObject({ text: "Retest: reproduced", tone: "warn" });
    expect(retestPill({ retests: [attempt("inconclusive", DAY2)] })).toMatchObject({ text: "Retest: inconclusive", tone: "muted" });
  });

  test("never reads a result that is not reproduced as a fix", () => {
    const pill = retestPill({ retests: [attempt("not_reproduced", DAY2)] })!;
    expect(pill.hint).toContain("2026-12-22");
    expect(pill.hint).toContain("not proof of a fix");
    expect(`${pill.text} ${pill.hint}`.toLowerCase()).not.toMatch(/\bfixed\b/);
  });
});

describe("what a retest does to the proof level", () => {
  // A finding with its proof of concept and control, its requests linked and hashed, and its quotes found: level 3.
  const hash = "a".repeat(64), other = "b".repeat(64);
  const proven = {
    validation: "validated", poc: { status: "proven" },
    linked_traffic: [
      { exchange: "x-0123456789", role: "proof", run: "attack", request_sha256: hash, response_sha256: other },
      { exchange: "x-abcdef0123", role: "control", run: "control", request_sha256: hash, response_sha256: other },
    ],
    evidence_check: { request: { state: "found" }, response: { state: "found" } },
  };
  const found = "2026-12-20T10:00:00.000Z";

  test("a later retest that reproduced it lifts the finding to level 4, and one that did not never does", () => {
    expect(assessEvidence(proven, { foundAt: found })?.level).toBe(3);
    expect(assessEvidence({ ...proven, retests: [attempt("reproduced", DAY2)] }, { foundAt: found })?.level).toBe(4);
    for (const verdict of ["not_reproduced", "inconclusive"] as const) {
      expect(assessEvidence({ ...proven, retests: [attempt(verdict, DAY2)] }, { foundAt: found })?.level).toBe(3);
    }
    // The latest conclusive attempt decides: a flaw that came back after a retest that did not reproduce it is level 4, and the reverse is not.
    expect(assessEvidence({ ...proven, retests: [attempt("not_reproduced", DAY1), attempt("reproduced", DAY2)] }, { foundAt: found })?.level).toBe(4);
    expect(assessEvidence({ ...proven, retests: [attempt("reproduced", DAY1), attempt("not_reproduced", DAY2)] }, { foundAt: found })?.level).toBe(3);
  });
});
