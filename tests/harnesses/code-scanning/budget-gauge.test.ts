import { withReviews } from "./review-fixture";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";
import { newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import { scanGauges } from "../../../src/shared/run-budget";

/**
 * What a scan records of its spend limit for the page's gauge (`budget` on its report): the limit this run works under and what it has spent
 * of it. The limit counts each run apart, so it is not the scan's whole cost. A stand-in model answers; no network, no price list.
 */

const recon = { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [] };
const PRICES = { input: 10, cachedInput: 1, output: 30 };

async function project(files = 40) {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-budget-gauge-"));
  const body = "// filler\n".repeat(850);
  await Promise.all(Array.from({ length: files }, (_, index) => writeFile(join(root, `file-${index}.ts`), body)));
  return root;
}

/** A model that bills $10 for every answer at $10 per million input tokens. */
const billing = (): AgentClient => ({
  async run<T>(o: AgentOptions<T>) {
    await o.beforeRequest?.();
    o.signal?.throwIfAborted();
    o.onUsage?.(1_000_000, 0, 0);
    o.signal?.throwIfAborted();
    return o.schema.parse(withReviews(o.name === "Recon" ? recon : { findings: [] }, o.prompt));
  },
});

test("a scan with a spend limit starts it at nothing spent, keeps what this run has spent, and the page can draw it", async () => {
  const root = await project();
  try {
    const report = newReport(root, "test");
    const seen: (typeof report.budget)[] = [];
    await scan({
      report, store: new Store(root, join(root, ".omniwarrant")), client: billing(), steps: 8, workers: 1,
      limits: { spendUsd: 25, prices: PRICES }, signal: AbortSignal.timeout(15000), onChange() { seen.push(report.budget ? { ...report.budget } : undefined); },
    });
    expect(report.paused).toEqual({ reason: "spend", limitUsd: 25 });
    // The first thing the page can read is the limit with nothing spent against it.
    expect(seen.find(budget => budget !== undefined)).toEqual({ spendUsd: 25, spentUsd: 0 });
    expect(report.budget?.spendUsd).toBe(25);
    expect(report.budget!.spentUsd).toBeGreaterThanOrEqual(25);
    expect(report.budget!.spentUsd).toBe(report.usage.costUsd!);
    const gauges = scanGauges({ live: false, usage: report.usage, budget: report.budget, paused: report.paused });
    expect(gauges.gauges.find(item => item.key === "spend")).toMatchObject({ cap: 25, cause: true, level: "reached" });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("Resume starts a fresh allowance, so the gauge starts again while the scan's whole cost goes on adding up", async () => {
  const root = await project();
  try {
    const report = newReport(root, "test");
    const store = new Store(root, join(root, ".omniwarrant"));
    await scan({ report, store, client: billing(), steps: 8, workers: 1, limits: { spendUsd: 25, prices: PRICES }, signal: AbortSignal.timeout(15000), onChange() {} });
    const first = report.usage.costUsd!;
    report.paused = undefined; (report as { state: string }).state = "running";
    const seen: (typeof report.budget)[] = [];
    await scan({
      report, store, client: billing(), steps: 8, workers: 1, limits: { spendUsd: 40, prices: PRICES }, signal: AbortSignal.timeout(15000),
      onChange() { seen.push(report.budget ? { ...report.budget } : undefined); },
    });
    expect(seen.find(budget => budget !== undefined)).toEqual({ spendUsd: 40, spentUsd: 0 });
    expect(report.usage.costUsd!).toBeGreaterThan(first);
    // What this run spent is only this run's: the scan's total is more.
    expect(report.budget!.spendUsd).toBe(40);
    expect(report.budget!.spentUsd).toBeCloseTo(report.usage.costUsd! - first, 6);
    expect(report.budget!.spentUsd).toBeLessThan(report.usage.costUsd!);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("a run with no price, or no limit, has nothing to show against a limit, and an older figure does not linger", async () => {
  const root = await project(4);
  try {
    const store = new Store(root, join(root, ".omniwarrant"));
    const unpriced = newReport(root, "test");
    // A report that still holds the figure of an earlier run.
    unpriced.budget = { spendUsd: 25, spentUsd: 10 };
    await scan({ report: unpriced, store, client: billing(), steps: 8, workers: 1, limits: { spendUsd: 25 }, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(unpriced.budget).toBeUndefined();
    const unlimited = newReport(root, "test");
    await scan({ report: unlimited, store, client: billing(), steps: 8, workers: 1, limits: { prices: PRICES }, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(unlimited.budget).toBeUndefined();
    // The unpriced scan is shown as one whose spend cannot be measured, and the other as a cost with no limit.
    const gauges = scanGauges({ live: false, usage: unpriced.usage, budget: unpriced.budget });
    expect(gauges.priceUnknown).toBe(true);
    expect(scanGauges({ live: false, usage: unlimited.usage, budget: unlimited.budget }).gauges.find(item => item.key === "spend")).toMatchObject({ cap: null, level: "ok" });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("the figure is saved with the scan and read back with it", async () => {
  const root = await project(4);
  try {
    const store = new Store(root, join(root, ".omniwarrant"));
    const report = newReport(root, "test");
    await scan({ report, store, client: billing(), steps: 8, workers: 1, limits: { spendUsd: 500, prices: PRICES }, signal: AbortSignal.timeout(15000), onChange() {} });
    const saved = await store.latest(report.id);
    expect(saved.budget).toEqual(report.budget!);
    expect(saved.budget!.spendUsd).toBe(500);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);
