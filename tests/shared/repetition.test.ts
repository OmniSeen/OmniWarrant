import { expect, test } from "bun:test";
import { isRepeatKind, repeatPhrase, stallBadge } from "../../src/shared/repetition";

test("a repeat is named by what the tester kept doing and how many times", () => {
  expect(repeatPhrase("failure", 5)).toBe("same error 5 times");
  expect(repeatPhrase("poll", 4)).toBe("same read 4 times");
  expect(repeatPhrase("failure", 1)).toBe("same error 1 time");
});

test("a count that cannot be trusted is left out rather than shown", () => {
  for (const count of [undefined, null, "5", 0, -2, 2.5, Number.NaN]) expect(repeatPhrase("failure", count)).toBe("same error");
});

test("only the kinds the engine writes are known", () => {
  expect(isRepeatKind("failure")).toBe(true);
  expect(isRepeatKind("poll")).toBe(true);
  expect(isRepeatKind("gate")).toBe(true);
  for (const value of ["", "warn", "stop", "FAILURE", undefined, null, 3]) expect(isRepeatKind(value)).toBe(false);
});

test("a work item closed for repeating itself carries a pill that says so", () => {
  expect(stallBadge({ status: "blocked", stalled: "failure", stalled_after: 5 })).toBe("Blocked: same error 5 times");
  expect(stallBadge({ status: "blocked", stalled: "poll", stalled_after: 5 })).toBe("Blocked: same read 5 times");
});

test("a stalled item that had already found something says it stopped early, not that it is blocked", () => {
  expect(stallBadge({ status: "found", stalled: "failure", stalled_after: 5, findings: 1 })).toBe("Stopped early: same error 5 times");
});

test("an item that was not stalled has no pill, whatever else its data holds", () => {
  expect(stallBadge({ status: "blocked", reason: "spend limit reached" })).toBeUndefined();
  expect(stallBadge({ status: "found", findings: 2 })).toBeUndefined();
  expect(stallBadge({ status: "blocked", stalled: "something else", stalled_after: 5 })).toBeUndefined();
  expect(stallBadge({})).toBeUndefined();
});
