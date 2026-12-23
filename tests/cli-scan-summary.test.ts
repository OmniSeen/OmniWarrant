import { afterEach, expect, test } from "bun:test";
import { printScan } from "../src/cli/display";
import type { Report } from "../src/shared/contracts";

/*
 * `omniwarrant show` and the end of `omniwarrant scan` print the same summary of a scan. Its tokens line says how many
 * of them the provider read from its prompt cache, where there is a count to say (src/shared/scan-cache.ts).
 */

const log = console.log;
afterEach(() => { console.log = log; });

function summary(patch: Partial<Report>): string {
  const lines: string[] = [];
  console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
  printScan({
    version: 1, id: "scan-1", project: "shop", root: "/work/shop", model: "claude-test", startedAt: "2026-12-23T10:00:00.000Z", state: "complete",
    phase: "Source assignments complete", inventory: { files: 40, bytes: 1000, skipped: 0, limited: false }, readFiles: [], findings: [],
    usage: { input: 10_000, output: 500, requests: 12 }, events: [], ...patch,
  });
  return lines.join("\n");
}
const execution = (cached: number): NonNullable<Report["execution"]> =>
  ({ version: 1, workers: 4, steps: 8, context: "", paused: false, elapsed: 0, cached, tasks: [], events: [] });
const tokensLine = (text: string) => text.split("\n").find(line => line.startsWith("Tokens:"));

test("a Claude scan's summary says how many tokens were read from the cache", () => {
  expect(tokensLine(summary({ provider: "anthropic", execution: execution(6200) }))).toBe("Tokens: 10,500 (6,200 read from cache) · Estimated cost: unknown");
});

test("a Claude scan that read nothing from the cache says so, and a provider that reports nothing is left as it was", () => {
  expect(tokensLine(summary({ provider: "anthropic", execution: execution(0) }))).toBe("Tokens: 10,500 (0 read from cache) · Estimated cost: unknown");
  expect(tokensLine(summary({ provider: "openai", execution: execution(0) }))).toBe("Tokens: 10,500 · Estimated cost: unknown");
  expect(tokensLine(summary({ provider: "anthropic" }))).toBe("Tokens: 10,500 · Estimated cost: unknown");
});
