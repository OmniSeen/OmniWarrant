import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { USAGE_LANES, overviewOf, summarizeUsage, type PentestRunUsage, type UsageRecord } from "../src/shared/usage";
import { PentestUsage, UsageOverviewView } from "../web/src/pages/pentests/PentestUsage";
import { CostTab } from "../web/src/pages/pentests/RunCost";
import { RUN_TABS } from "../web/src/pages/pentests/routes";
import {
  LANE_LABELS, LANE_NOTES, bytes, busiestWorkerNote, compact, contextCaveat, contextParts, costCell, emptyText, laneRows, modelRows, percent, periodLabel,
  periodOptions, seconds, sizesNote, spreadText, usd, workerRows,
} from "../web/src/pages/pentests/run-cost";

/*
 * The run's Cost tab and the usage page: the words, the numbers and the bars, from a run's usage record. Everything on them is a count
 * or a label. These tests also check that nothing on them can send, approve or change anything: they only read.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");
const NOON = Date.parse("2026-12-20T12:00:00Z");

function record(extra: Partial<UsageRecord> = {}): UsageRecord {
  return { at: NOON, lane: "tester", model: "gpt-test", status: "ok", latencyMs: 2000, inputTokens: 1000, cachedTokens: 600, outputTokens: 50, costUsd: 0.01, ...extra };
}
const failed = (extra: Partial<UsageRecord> = {}) => record({ status: "error", errorKind: "rate_limit", inputTokens: undefined, cachedTokens: undefined, outputTokens: undefined, costUsd: undefined, ...extra });

const view = (records: UsageRecord[], extra: Partial<PentestRunUsage> = {}): PentestRunUsage => ({ available: true, live: false, summary: summarizeUsage(records), skipped: 0, truncated: false, ...extra });
const render = (usage: PentestRunUsage | undefined, options: { error?: string | null; live?: boolean } = {}) =>
  renderToStaticMarkup(createElement(CostTab, { usage, error: options.error ?? null, live: options.live ?? false }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

// --- the words --------------------------------------------------------------------------------------------------------------------

test("every part of a run the engine names has a label and a line saying what it does", () => {
  for (const lane of USAGE_LANES) {
    expect(LANE_LABELS[lane], lane).toBeTruthy();
    expect(LANE_NOTES[lane], lane).toBeTruthy();
  }
  expect(Object.keys(LANE_LABELS).sort()).toEqual([...USAGE_LANES].sort());
});

test("tokens, shares, dollars, bytes and seconds are written short and never round a small thing to nothing", () => {
  expect([0, 7, 999, 1000, 1234, 15_000, 123_456, 2_500_000, 1_234_567_890].map(compact)).toEqual(["0", "7", "999", "1K", "1.23K", "15K", "123K", "2.5M", "1.23B"]);
  expect(compact(Number.NaN)).toBe("—");
  expect([null, 0, 0.004, 0.4, 0.995, 1].map(percent)).toEqual(["—", "0%", "<1%", "40%", "100%", "100%"]);
  expect([0, 0.0042, 0.01, 1.5, 123.456].map(usd)).toEqual(["$0.00", "$0.0042", "$0.01", "$1.50", "$123.46"]);
  expect([0, 512, 2048, 1536 * 1024].map(bytes)).toEqual(["0 B", "512 B", "2 KB", "1.5 MB"]);
  expect([0.2, 0, 8, 65, 120].map(seconds)).toEqual(["<1s", "0s", "8s", "1m 5s", "2m"]);
});

test("a cost that is not known reads as unknown, and a partly known one is said to be a floor", () => {
  const known = summarizeUsage([record()]);
  expect(costCell(known)).toMatchObject({ value: "$0.01" });
  const none = summarizeUsage([record({ costUsd: undefined })]);
  expect(costCell(none, "gpt-test")).toEqual({ value: "Unknown", note: "No price is known for gpt-test" });
  expect(costCell(none).note).toBe("No price is known for the model");
  const mixed = summarizeUsage([record(), record({ costUsd: undefined })]);
  expect(costCell(mixed).value).toBe("$0.01+");
  expect(costCell(mixed).note).toContain("1 of 2 requests have no known price");
  // Nothing to price is a dash: neither free nor unknown.
  expect(costCell(summarizeUsage([failed()]))).toEqual({ value: "—", note: "" });
  expect(costCell(summarizeUsage([]))).toEqual({ value: "—", note: "" });
});

// --- the bars --------------------------------------------------------------------------------------------------------------------

test("each part of a run is a row with a bar as long as its tokens are of the busiest part's, in three parts", () => {
  const rows = laneRows(summarizeUsage([
    record({ inputTokens: 8000, cachedTokens: 6000, outputTokens: 2000 }), record({ lane: "review", inputTokens: 1000, cachedTokens: 0, outputTokens: 1000 }),
    failed({ lane: "validate" }),
  ]));
  expect(rows.map(row => [row.key, row.label])).toEqual([["tester", "Testing"], ["review", "Review"], ["validate", "Replay of findings"]]);
  expect(rows[0]).toMatchObject({ calls: 1, bar: 100, cache: "75%", median: "2s" });
  expect(rows[0]!.parts.cached).toBeCloseTo(60);
  expect(rows[0]!.parts.input).toBeCloseTo(20);
  expect(rows[0]!.parts.output).toBeCloseTo(20);
  expect(rows[1]).toMatchObject({ bar: 20, cache: "0%" });
  // A part whose requests all failed has no bar, no cache rate, no median and no cost to report.
  expect(rows[2]).toMatchObject({ calls: 1, failed: 1, bar: 0, cache: "—", median: "—", cost: { value: "—" } });
  expect(rows[2]!.parts).toEqual({ cached: 0, input: 0, output: 0 });
});

test("the testers of a run are listed with their assignments, and a model is named in its own row", () => {
  const records = [
    record({ worker: "w1", assignment: "injection" }), record({ worker: "w1", assignment: "injection" }), record({ worker: "w2", assignment: "access control", costUsd: undefined }),
    record({ lane: "review", model: "gpt-other", costUsd: undefined }),
  ];
  const summary = summarizeUsage(records);
  expect(workerRows(summary).map(row => [row.label, row.assignments, row.calls])).toEqual([["w1", ["injection"], 2], ["w2", ["access control"], 1]]);
  const models = modelRows(summary.models);
  expect(models.map(row => row.label)).toEqual(["gpt-test", "gpt-other"]);
  expect(models[1]!.cost).toEqual({ value: "Unknown", note: "No price is known for gpt-other" });
  expect(workerRows(summarizeUsage([record()]))).toEqual([]);
});

test("one tester that stands out among several is named, and a run whose work was spread says nothing", () => {
  const worker = (key: string, calls: number, tokens: number, assignments: string[] = []) => ({ ...summarizeUsage([]), key, cacheRate: null, latency: null, calls, inputTokens: tokens, outputTokens: 0, assignments });
  const spread = [worker("w1", 10, 1000), worker("w2", 9, 900), worker("w3", 11, 1100), worker("w4", 10, 1000)];
  expect(busiestWorkerNote(spread)).toBeNull();
  const lopsided = [worker("w3", 60, 9000, ["authentication and sessions", "injection"]), worker("w1", 10, 500), worker("w2", 10, 500), worker("w4", 20, 1000)];
  const note = busiestWorkerNote(lopsided)!;
  expect(note).toContain("w3 made 60% of the testers' requests and used 82% of their tokens.");
  expect(note).toContain("authentication and sessions, injection");
  // Two testers, one, or none cannot be compared.
  expect(busiestWorkerNote(lopsided.slice(0, 2))).toBeNull();
  expect(busiestWorkerNote([])).toBeNull();
});

test("what a request carries is split into four parts that add up, with a caveat that matches how it was measured", () => {
  const context = { measured: 4, full: 1, average: { instructions: 8000, tools: 2000, history: 4000, outputs: 6000 }, tools: 1 };
  const parts = contextParts(context);
  expect(parts.map(part => [part.key, part.bytes])).toEqual([["instructions", 8000], ["tools", 2000], ["history", 4000], ["outputs", 6000]]);
  expect(parts.reduce((sum, part) => sum + part.share, 0)).toBeCloseTo(1);
  expect(parts[3]).toMatchObject({ label: "Command output" });
  expect(contextParts({ ...context, average: { instructions: 0, tools: 0, history: 0, outputs: 0 } }).every(part => part.share === 0)).toBe(true);
  expect(contextCaveat({ ...context, full: 4 })).toContain("Every request carried the whole conversation");
  expect(contextCaveat({ ...context, full: 0 })).toContain("only the newest turn");
  expect(contextCaveat(context)).toContain("1 of 4 requests carried the whole conversation");
});

test("the tab says why it is empty", () => {
  const empty: PentestRunUsage = { available: false, live: false, skipped: 0, truncated: false };
  expect(emptyText(empty)).toContain("no record of its model requests");
  expect(emptyText({ ...empty, live: true })).toContain("Nothing is recorded yet");
  expect(emptyText(view([]))).toBe("This run made no model request.");
  expect(emptyText(view([], { live: true }))).toBe("No model request has been made yet.");
  expect(emptyText(view([record()]))).toBeNull();
});

test("how long answers took and how big requests were are said in two sentences", () => {
  const lines = spreadText(summarizeUsage([record({ latencyMs: 1000, inputTokens: 100 }), record({ latencyMs: 5000, inputTokens: 900 }), record({ latencyMs: 61_000, inputTokens: 40_000 })]));
  expect(lines).toEqual([
    "Answers took 5s at the median, 1m 1s for nine in ten, and 1m 1s at the slowest.",
    "A request sent 900 tokens in at the median, 40K for nine in ten, and 40K at the largest.",
  ]);
  expect(spreadText(summarizeUsage([]))).toEqual([]);
});

test("the usage page's period is one of three, and any other number of days in the address stays in the list in its place", () => {
  expect([1, 7, 30, 90, 365].map(periodLabel)).toEqual(["Last day", "Last 7 days", "Last 30 days", "Last 90 days", "Last 365 days"]);
  expect(periodOptions(30)).toEqual([{ value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }]);
  // The address can ask for 14 or 365 (the server accepts 1 to 365): the choice must not come up empty.
  expect(periodOptions(14).map(option => option.value)).toEqual(["7", "14", "30", "90"]);
  expect(periodOptions(365).map(option => option.value)).toEqual(["7", "30", "90", "365"]);
  expect(periodOptions(1)[0]).toEqual({ value: "1", label: "Last day" });
  for (const days of [1, 7, 14, 30, 90, 365]) expect(periodOptions(days).some(option => option.value === String(days)), String(days)).toBe(true);
});

// --- the tab ----------------------------------------------------------------------------------------------------------------------

const busy = [
  record({ worker: "w1", assignment: "access control", inputTokens: 40_000, cachedTokens: 30_000, outputTokens: 2000, sections: { instructions: 8000, tools: 400, toolCount: 1, history: 300, outputs: 9000, full: false } }),
  record({ worker: "w2", assignment: "injection", inputTokens: 5000, cachedTokens: 0, outputTokens: 500 }),
  record({ worker: "w3", assignment: "business logic", inputTokens: 5000, cachedTokens: 0, outputTokens: 500 }),
  record({ lane: "review", inputTokens: 3000, cachedTokens: 0, outputTokens: 900 }),
  failed({ lane: "poc" }),
];

test("the Cost tab shows the totals, the parts, the testers and what a request carries", () => {
  const html = render(view(busy));
  const words = text(html);
  expect(words).toContain("Model requests 5");
  expect(words).toContain("1 request failed and cost nothing");
  expect(words).toContain("Cache hit rate");
  expect(words).toContain("By part of the run");
  expect(words).toContain("Testing");
  expect(words).toContain("Review");
  expect(words).toContain("Testers");
  expect(words).toContain("access control");
  expect(words).toContain("What a request carries");
  expect(words).toContain("Command output");
  expect(words).toContain("Counts only: no prompt, answer, command output or error text is recorded");
  expect(html).toContain('aria-label="Model requests by part of the run"');
  expect(html).toContain('aria-label="Model requests by tester"');
  // The bars say what they hold to a reader who cannot see them.
  expect(html).toContain("30K cached input, 10K other input, 2K output tokens");
});

test("the Cost tab says where the size of each part of a request is switched off, whether or not the record has sizes", () => {
  const withSizes = text(render(view(busy)));
  expect(withSizes).toContain("What a request carries");
  expect(withSizes).toContain(sizesNote(summarizeUsage(busy).context));
  expect(sizesNote(summarizeUsage(busy).context)).toBe("The size of each part of a request is counted unless you turn that off in Settings, under Workspace.");
  // A run that was made with the counting off has no such sizes: the section is not there, and the tab says why and where the switch is.
  const without = text(render(view([record(), record({ worker: "w1" })]))).replace(/&#x27;/g, "'");
  expect(without).not.toContain("What a request carries");
  expect(without).toContain("This record has no sizes for a request's parts. OmniWarrant counts them unless you turn that off in Settings, under Workspace.");
  expect(sizesNote(null)).toContain("Settings, under Workspace");
});

test("the Cost tab says Unknown for a model with no price, and not zero", () => {
  const html = render(view([record({ costUsd: undefined }), record({ costUsd: undefined })]));
  // A cost is always called an estimate (L4).
  expect(text(html)).toContain("Estimated cost Unknown");
  expect(text(html)).toContain("No price is known for gpt-test");
  expect(text(html)).not.toContain("$0.00");
});

test("the Cost tab says what it could not show", () => {
  expect(text(render(undefined))).toContain("Loading");
  expect(text(render({ available: false, live: false, skipped: 0, truncated: false }))).toContain("no record of its model requests");
  expect(text(render({ available: false, live: true, skipped: 0, truncated: false }, { live: true }))).toContain("Nothing is recorded yet");
  expect(text(render(undefined, { error: "The local dashboard did not respond." }))).toContain("did not respond");
  const damaged = text(render(view([record()], { skipped: 3, truncated: true })));
  expect(damaged).toContain("3 lines of it could not be read and are left out");
  expect(damaged).toContain("longer than what is read here");
  expect(text(render(view([record()], { live: true }), { live: true }))).toContain("this updates while the run works");
});

test("nothing on the Cost tab or the usage page can send, approve or change anything", () => {
  const html = render(view(busy)) + renderToStaticMarkup(createElement(UsageOverviewView, { usage: overviewOf([busy], { days: 30, now: NOON + 1000, dayOf: () => "2026-12-20" }) }));
  for (const control of ["<button", "<form", "<input", "<select", "<textarea", "<a ", "onClick", "href="]) expect(html, control).not.toContain(control);
  for (const file of ["web/src/pages/pentests/RunCost.tsx", "web/src/pages/pentests/PentestUsage.tsx", "web/src/pages/pentests/run-cost.ts"]) {
    const code = source(file);
    // They read the record and say nothing back: no request but the two reads, and no way to start, resume, approve or change a run.
    expect(code, file).not.toMatch(/method:\s*["'](?:POST|PATCH|PUT|DELETE)["']/);
    expect(code, file).not.toMatch(/\b(?:fetch|XMLHttpRequest|sendBeacon|localStorage|sessionStorage)\b/);
    expect(code, file).not.toMatch(/consent|authoriz|approval/i);
  }
});

test("the tab is one of the run's tabs, between the trace and the safeguards, and reads the run's usage route", () => {
  const keys = RUN_TABS.map(([key]) => key);
  expect(keys).toContain("cost");
  expect(keys.indexOf("cost")).toBe(keys.indexOf("trace") + 1);
  expect(keys.indexOf("safeguards")).toBe(keys.indexOf("cost") + 1);
  expect(RUN_TABS.find(([key]) => key === "cost")![1]).toBe("Cost");
  const page = source("web/src/pages/pentests/PentestRunPage.tsx");
  expect(page).toContain("/usage` : null");
  expect(page).toContain('tab === "cost" && <CostTab');
});

// --- the usage page ---------------------------------------------------------------------------------------------------------------

test("the usage page shows today's spend, the last days, each model as a card and each part of the run", () => {
  const now = NOON + 3_600_000;
  const priced = record({ at: now - 60_000, inputTokens: 100_000, cachedTokens: 80_000, outputTokens: 4000, costUsd: 0.5 });
  const unpriced = record({ at: now - 120_000, model: "local-model", costUsd: undefined, inputTokens: 2000, cachedTokens: 0, outputTokens: 100 });
  const earlier = record({ at: now - 86_400_000 * 2, costUsd: 0.25 });
  const overview = overviewOf([[priced, unpriced, earlier], undefined], { days: 7, now, dayOf: at => new Date(at).toISOString().slice(0, 10) });
  const html = renderToStaticMarkup(createElement(UsageOverviewView, { usage: overview }));
  const words = text(html);
  expect(words).toContain("Spent today $0.50+");
  expect(words).toContain("2 requests, 106K tokens");
  expect(words).toContain("Last 7 days");
  expect(words).toContain("Model requests 3");
  expect(words).toContain("By day");
  expect(words).toContain("By model");
  // The model with no price is a card that says Unknown, and what that means for the limit.
  expect(html).toMatch(/data-state="unknown"/);
  expect(words).toContain("local-model");
  expect(words).toContain("No price is known for local-model. Only the time limit protects a run on this model.");
  expect(words).toContain("By part of the run");
  expect(words).toContain("1 run in this period has no such record (made before OmniWarrant kept one) and is not counted");
});

test("the usage page's reads are local, and it is reached from the Pentests page", () => {
  const page = source("web/src/pages/pentests/PentestUsage.tsx");
  expect(page).toContain("`/usage?days=${days}`");
  expect(source("web/src/pages/pentests/PentestsPage.tsx")).toContain('id === "usage"');
  expect(source("web/src/pages/pentests/PentestList.tsx")).toContain('pentestHash("usage")');
  expect(typeof PentestUsage).toBe("function");
});
