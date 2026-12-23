import { describe, expect, test } from "bun:test";
import { cacheReads, cacheReadsNote, cacheShare } from "../../src/shared/scan-cache";
import type { Report } from "../../src/shared/contracts";

/*
 * The "Read from cache" count in a scan's detail (the dashboard and `omniwarrant show`): what is shown, for which
 * scans, and in which words. The count itself is added up by the scanner (tests/harnesses/code-scanning/cache-reads.test.ts).
 */

const execution = (cached: number): NonNullable<Report["execution"]> =>
  ({ version: 1, workers: 4, steps: 8, context: "", paused: false, elapsed: 0, cached, tasks: [], events: [] });
const scan = (patch: { provider?: string; input?: number; cached?: number }): Pick<Report, "provider" | "usage" | "execution"> => ({
  ...(patch.provider ? { provider: patch.provider } : {}),
  usage: { input: patch.input ?? 10_000, output: 500, requests: 12 },
  ...(patch.cached === undefined ? {} : { execution: execution(patch.cached) }),
});

describe("what a scan read from its provider's cache", () => {
  test("a Claude scan shows the tokens its provider read from the cache, and their share of its input", () => {
    expect(cacheReads(scan({ provider: "anthropic", input: 10_000, cached: 6200 }))).toEqual({ tokens: 6200, share: 0.62 });
  });

  test("for Claude a zero is an answer: the cache was not used", () => {
    expect(cacheReads(scan({ provider: "anthropic", cached: 0 }))).toEqual({ tokens: 0, share: 0 });
  });

  test("another provider shows the count when it has one, and nothing when it has none, which may only mean it does not say", () => {
    expect(cacheReads(scan({ provider: "openai", cached: 4000 }))).toEqual({ tokens: 4000, share: 0.4 });
    expect(cacheReads(scan({ cached: 4000 }))).toEqual({ tokens: 4000, share: 0.4 });
    expect(cacheReads(scan({ provider: "openai", cached: 0 }))).toBeUndefined();
    expect(cacheReads(scan({ cached: 0 }))).toBeUndefined();
    expect(cacheReads(scan({ provider: "claude-code", cached: 0 }))).toBeUndefined();
  });

  test("a scan saved before its execution was recorded has no count, Claude or not", () => {
    expect(cacheReads(scan({ provider: "anthropic" }))).toBeUndefined();
    expect(cacheReads(scan({}))).toBeUndefined();
  });

  test("a count that cannot be right is not shown, and a share is never over a whole", () => {
    expect(cacheReads(scan({ provider: "anthropic", cached: -5 }))).toBeUndefined();
    expect(cacheReads(scan({ provider: "anthropic", cached: Number.NaN }))).toBeUndefined();
    expect(cacheReads(scan({ provider: "anthropic", cached: Number.POSITIVE_INFINITY }))).toBeUndefined();
    expect(cacheReads(scan({ provider: "anthropic", input: 1000, cached: 5000 }))).toEqual({ tokens: 5000, share: 1 });
    expect(cacheReads(scan({ provider: "anthropic", input: 0, cached: 300 }))).toEqual({ tokens: 300 });
  });
});

describe("the words", () => {
  test("a share is a whole percentage, and under one percent it says so", () => {
    expect(cacheShare(0.62)).toBe("62%");
    expect(cacheShare(0.994)).toBe("99%");
    expect(cacheShare(1)).toBe("100%");
    expect(cacheShare(0)).toBe("0%");
    expect(cacheShare(0.004)).toBe("<1%");
  });

  test("the note says what the count is and what it saves", () => {
    const note = cacheReadsNote({ tokens: 6200, share: 0.62 });
    expect(note).toContain("read from its prompt cache instead of processing again");
    expect(note).toContain("62% of this scan's input");
    expect(note).toContain("cheaper");
    expect(cacheReadsNote({ tokens: 300 })).not.toContain("%");
  });

  test("the note for a zero says why the cache may not have been used, without blaming anything", () => {
    const note = cacheReadsNote({ tokens: 0, share: 0 });
    expect(note).toContain("none of this scan's input");
    expect(note).toContain("shorter than the model's minimum");
    expect(note).toContain("five minutes");
  });
});
