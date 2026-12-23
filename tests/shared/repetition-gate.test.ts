import { expect, test } from "bun:test";
import { isRepeatKind, repeatPhrase, stallBadge } from "../../src/shared/repetition";

/** A route that answered many different requests the same way closes the work item as stalled, like a tester that repeats itself. */

test("the stop of a constant gate is a kind of repeat the dashboard knows", () => {
  expect(isRepeatKind("gate")).toBe(true);
  expect(repeatPhrase("gate", 8)).toBe("same answer 8 times");
  expect(repeatPhrase("gate", undefined)).toBe("same answer");
});

test("a work item closed because a route answered every request alike carries a pill that says so", () => {
  expect(stallBadge({ status: "blocked", stalled: "gate", stalled_after: 8 })).toBe("Blocked: same answer 8 times");
  expect(stallBadge({ status: "found", stalled: "gate", stalled_after: 8, findings: 1 })).toBe("Stopped early: same answer 8 times");
});

test("the kinds that were already known read as they did", () => {
  expect(stallBadge({ status: "blocked", stalled: "failure", stalled_after: 5 })).toBe("Blocked: same error 5 times");
  expect(stallBadge({ status: "blocked", stalled: "poll", stalled_after: 5 })).toBe("Blocked: same read 5 times");
  expect(stallBadge({ status: "blocked", stalled: "gates", stalled_after: 8 })).toBeUndefined();
});
