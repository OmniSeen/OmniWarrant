import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_USAGE_RECORDS, USAGE_DAYS, USAGE_ERROR_KINDS, USAGE_LANES, USAGE_STATUSES, cacheRate, contextOf, costState, localDay, overviewOf, parseUsage,
  readUsageLine, spread, summarizeUsage, totalsOf, usageDays, type UsageRecord,
} from "../../src/shared/usage";

/*
 * A run's usage record, read and added up. The file is what the engine wrote (engine/src/ph4/usage_log.py): counts and labels,
 * read here as untrusted. The numbers on the Cost tab and the usage page come from these functions.
 */

const ENGINE = join(import.meta.dir, "../../src/harnesses/pentest/engine/src/ph4/usage_log.py");
const engineSource = () => readFileSync(ENGINE, "utf8").replace(/\r\n?/g, "\n");

const NOON = Date.parse("2026-12-20T12:00:00Z");
const line = (extra: Record<string, unknown> = {}) => JSON.stringify({
  v: 1, at: "2026-12-20T12:00:00Z", lane: "tester", worker: "w1", assignment: "access control", model: "gpt-test", status: "ok", error_kind: null,
  latency_ms: 2000, input_tokens: 1000, cached_tokens: 600, output_tokens: 50, cost_usd: 0.01, ...extra,
});
const sections = (extra: Record<string, unknown> = {}) => ({ instructions: 8000, tools: 400, tool_count: 1, history: 100, outputs: 5000, full: true, ...extra });

function record(extra: Partial<UsageRecord> = {}): UsageRecord {
  return { at: NOON, lane: "tester", model: "gpt-test", status: "ok", latencyMs: 2000, inputTokens: 1000, cachedTokens: 600, outputTokens: 50, costUsd: 0.01, ...extra };
}

// --- the engine and this reader agree on the words ---------------------------------------------------------------------------

test("the lanes, statuses and failure kinds are the ones the engine writes", () => {
  const source = engineSource();
  const tuple = (name: string) => {
    const match = source.match(new RegExp(`^${name} = \\(([^)]*)\\)`, "m"));
    expect(match, `${name} is in usage_log.py`).not.toBeNull();
    return [...match![1]!.matchAll(/"([a-z_]+)"/g)].map(item => item[1]!);
  };
  // The reader adds "other", for a request nothing named (the engine writes it too).
  expect([...tuple("LANES"), "other"]).toEqual([...USAGE_LANES]);
  expect(tuple("STATUSES")).toEqual([...USAGE_STATUSES]);
  expect(tuple("ERROR_KINDS")).toEqual([...USAGE_ERROR_KINDS]);
  expect(source).toContain('OTHER = "other"');
});

test("a line the engine writes is read in full, and its keys are the ones the reader knows", () => {
  const written = line({ sections: sections() });
  const read = readUsageLine(written)!;
  expect(read).toEqual({
    at: NOON, lane: "tester", worker: "w1", assignment: "access control", model: "gpt-test", status: "ok", latencyMs: 2000,
    inputTokens: 1000, cachedTokens: 600, outputTokens: 50, costUsd: 0.01,
    sections: { instructions: 8000, tools: 400, toolCount: 1, history: 100, outputs: 5000, full: true },
  });
  // The reader reads exactly the fields the engine lists, and no others.
  const fields = engineSource().match(/RECORD_FIELDS = \(([^)]*)\)/s)![1]!.match(/"[a-z_]+"/g)!.map(item => item.slice(1, -1));
  expect(Object.keys(JSON.parse(written) as object).every(key => fields.includes(key) || key === "sections")).toBe(true);
  for (const key of fields) expect(Object.keys(JSON.parse(line({ sections: sections() })) as object)).toContain(key);
});

// --- untrusted input -------------------------------------------------------------------------------------------------------

test("lines that are not records are skipped and counted, whatever they are", () => {
  const text = [
    line(),
    "not json", "[]", "null", "42", JSON.stringify({ v: 2, at: "2026-12-20T12:00:00Z", status: "ok" }),
    line({ status: "exploded" }), line({ at: "yesterday" }), line({ at: 12 }), "", "   ",
    line({ lane: "tester" }),
  ].join("\n");
  const { records, skipped, truncated } = parseUsage(text);
  expect(records).toHaveLength(2);
  expect(skipped).toBe(8);
  expect(truncated).toBe(false);
});

test("a value that cannot be a request's is dropped, not added in", () => {
  const read = readUsageLine(line({
    input_tokens: -5, output_tokens: 1.5, cached_tokens: "lots", cost_usd: -1, latency_ms: "slow", worker: "w1; rm -rf /", lane: "mystery",
    error_kind: "<script>", sections: { instructions: "big" },
  }))!;
  expect(read).toMatchObject({ lane: "other", latencyMs: 0 });
  for (const key of ["inputTokens", "cachedTokens", "outputTokens", "costUsd", "worker", "errorKind", "sections"]) expect(key in read, key).toBe(false);
  // An absurd number is no request's either.
  expect(readUsageLine(line({ input_tokens: 1e15 }))!.inputTokens).toBeUndefined();
  expect(readUsageLine(line({ cost_usd: 1e12 }))!.costUsd).toBeUndefined();
  expect(readUsageLine(line({ cost_usd: "0.5" }))!.costUsd).toBeUndefined();
});

test("a label is cut to letters and a few signs, and markup in one is not kept", () => {
  const read = readUsageLine(line({ assignment: `<img src=x onerror=alert(1)>${"x".repeat(200)}`, model: "gpt-6\n<b>bold</b>@route" }))!;
  expect(read.assignment).not.toMatch(/[<>=()]/);
  expect(read.assignment!.length).toBeLessThanOrEqual(60);
  expect(read.model).toBe("gpt-6bbold/b@route");
  expect(readUsageLine(line({ assignment: "<>" }))!.assignment).toBeUndefined();
  expect(readUsageLine(line({ model: null }))!.model).toBe("");
});

test("more is never counted from the cache than was sent in", () => {
  expect(readUsageLine(line({ input_tokens: 100, cached_tokens: 900 }))).toMatchObject({ inputTokens: 100, cachedTokens: 100 });
  expect(readUsageLine(line({ input_tokens: 100, cached_tokens: null }))).toMatchObject({ inputTokens: 100, cachedTokens: 0 });
});

test("a file with more lines than are read says so and keeps the first ones", () => {
  const text = `${line()}\n`.repeat(MAX_USAGE_RECORDS + 3);
  const { records, truncated } = parseUsage(text);
  expect(records).toHaveLength(MAX_USAGE_RECORDS);
  expect(truncated).toBe(true);
});

test("a failed request without a recognised kind is an error of some other kind", () => {
  expect(readUsageLine(line({ status: "error", error_kind: "gremlins", input_tokens: null, output_tokens: null }))).toMatchObject({ status: "error", errorKind: "other" });
  expect(readUsageLine(line({ status: "error", error_kind: "rate_limit", input_tokens: null }))).toMatchObject({ errorKind: "rate_limit" });
});

// --- adding up ----------------------------------------------------------------------------------------------------------------

test("a request that reported no tokens is counted but adds nothing, and is not a free one", () => {
  const unknown = readUsageLine(line({ input_tokens: null, cached_tokens: null, output_tokens: null, cost_usd: null }))!;
  expect(unknown.inputTokens).toBeUndefined();
  const totals = totalsOf([record(), unknown]);
  expect(totals).toMatchObject({ calls: 2, measured: 1, unmeasured: 1, inputTokens: 1000, outputTokens: 50, failed: 0, unpriced: 0 });
});

test("a failed request is counted apart and costs nothing", () => {
  const totals = totalsOf([record(), record({ status: "error", errorKind: "rate_limit", inputTokens: undefined, cachedTokens: undefined, outputTokens: undefined, costUsd: undefined })]);
  expect(totals).toMatchObject({ calls: 2, failed: 1, measured: 1, unpriced: 0, inputTokens: 1000 });
});

test("an unknown price stays unknown: a total with one says so, and nothing is added for it", () => {
  const priced = record(), unpriced = record({ costUsd: undefined, inputTokens: 5000, cachedTokens: 0, outputTokens: 100 });
  expect(costState(totalsOf([priced]))).toBe("known");
  expect(costState(totalsOf([unpriced]))).toBe("unknown");
  const mixed = totalsOf([priced, unpriced]);
  expect(costState(mixed)).toBe("partial");
  expect(mixed).toMatchObject({ costUsd: 0.01, unpriced: 1, measured: 2 });
  // Nothing to price is not the same as free either.
  expect(costState(totalsOf([]))).toBe("none");
  expect(costState(totalsOf([record({ status: "error", inputTokens: undefined, outputTokens: undefined, cachedTokens: undefined, costUsd: undefined })]))).toBe("none");
  // A request priced at exactly nothing is a known price.
  expect(costState(totalsOf([record({ costUsd: 0 })]))).toBe("known");
});

test("the cache rate is the share of the input served from the cache, and unknown with no input", () => {
  expect(cacheRate(totalsOf([record(), record({ inputTokens: 1000, cachedTokens: 200 })]))).toBeCloseTo(0.4);
  expect(cacheRate(totalsOf([]))).toBeNull();
  expect(cacheRate(totalsOf([record({ inputTokens: 0, cachedTokens: 0, outputTokens: 10 })]))).toBeNull();
});

test("percentiles are nearest-rank, over what was measured", () => {
  expect(spread([])).toBeNull();
  expect(spread([7])).toEqual({ p50: 7, p90: 7, max: 7 });
  expect(spread([5, 1, 3, 2, 4, 10, 9, 8, 7, 6])).toEqual({ p50: 5, p90: 9, max: 10 });
  expect(spread([1, 2, 3, 4])).toEqual({ p50: 2, p90: 4, max: 4 });
});

test("a run is summed by part, by worker and by model, with what each part's requests took", () => {
  const records = [
    record({ lane: "tester", worker: "w1", assignment: "injection", inputTokens: 4000, cachedTokens: 3000, outputTokens: 100, latencyMs: 4000 }),
    record({ lane: "tester", worker: "w1", assignment: "injection", inputTokens: 6000, cachedTokens: 5000, outputTokens: 100, latencyMs: 8000 }),
    record({ lane: "tester", worker: "w2", assignment: "access control", inputTokens: 1000, cachedTokens: 0, outputTokens: 50, latencyMs: 1000 }),
    record({ lane: "review", inputTokens: 2000, cachedTokens: 0, outputTokens: 400, latencyMs: 20000, model: "gpt-other", costUsd: undefined }),
    record({ lane: "validate", status: "error", errorKind: "timeout", inputTokens: undefined, cachedTokens: undefined, outputTokens: undefined, costUsd: undefined, latencyMs: 60000 }),
  ];
  const summary = summarizeUsage(records);
  expect(summary).toMatchObject({ calls: 5, failed: 1, inputTokens: 13000, cachedTokens: 8000, outputTokens: 650 });
  expect(summary.cacheRate).toBeCloseTo(8000 / 13000);
  // The parts, in the order the engine goes through them, only the ones that asked.
  expect(summary.lanes.map(lane => lane.key)).toEqual(["tester", "review", "validate"]);
  expect(summary.lanes[0]).toMatchObject({ calls: 3, inputTokens: 11000, cachedTokens: 8000 });
  expect(summary.lanes[0]!.latency).toEqual({ p50: 4, p90: 8, max: 8 });
  // A failed request has no answer time: the validation lane has no median.
  expect(summary.lanes[2]!.latency).toBeNull();
  // Workers, the busiest first, each with the assignments it took.
  expect(summary.workers.map(worker => [worker.key, worker.calls, worker.assignments])).toEqual([["w1", 2, ["injection"]], ["w2", 1, ["access control"]]]);
  // Models: the one with no known price is unknown, the other is known.
  expect(summary.models.map(model => [model.key, costState(model)])).toEqual([["gpt-test", "known"], ["gpt-other", "unknown"]]);
  expect(summary.inputPerRequest).toEqual({ p50: 2000, p90: 6000, max: 6000 });
  expect(summary.latency!.max).toBe(20);
  expect(summary.firstAt).toBe(NOON);
});

test("an empty record sums to nothing and says nothing is known", () => {
  const summary = summarizeUsage([]);
  expect(summary).toMatchObject({ calls: 0, cacheRate: null, latency: null, inputPerRequest: null, lanes: [], workers: [], models: [], context: null });
  expect("firstAt" in summary).toBe(false);
});

test("what a request carries is averaged over the requests that measured it, and says how many held the whole conversation", () => {
  expect(contextOf([record()])).toBeNull();
  const context = contextOf([
    record({ sections: { instructions: 8000, tools: 400, toolCount: 1, history: 100, outputs: 0, full: true } }),
    record({ sections: { instructions: 8000, tools: 400, toolCount: 3, history: 300, outputs: 4000, full: false } }),
    record(),
  ])!;
  expect(context).toEqual({ measured: 2, full: 1, average: { instructions: 8000, tools: 400, history: 200, outputs: 2000 }, tools: 3 });
});

test("a long run is read in time that does not grow with its square", () => {
  const records = Array.from({ length: 60_000 }, (_, index) => record({ at: NOON + index, worker: `w${(index % 8) + 1}`, lane: index % 7 === 0 ? "review" : "tester" }));
  const started = performance.now();
  const summary = summarizeUsage(records);
  overviewOf([records], { days: 30, now: NOON + 60_000, dayOf: () => "2026-12-20" });
  expect(summary.calls).toBe(60_000);
  expect(performance.now() - started).toBeLessThan(5000);
});

// --- the days --------------------------------------------------------------------------------------------------------------------

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

test("the usage page adds up today, each day and each model, and counts the runs that have no record", () => {
  const now = Date.parse("2026-12-20T18:00:00Z");
  const yesterday = Date.parse("2026-12-19T09:00:00Z");
  const old = Date.parse("2026-10-01T09:00:00Z");
  const runA = [record({ at: now - 3600_000 }), record({ at: now - 1800_000, inputTokens: 500, cachedTokens: 0, outputTokens: 10, costUsd: 0.005 }), record({ at: yesterday })];
  const runB = [record({ at: now - 60_000, model: "gpt-other", costUsd: undefined }), record({ at: old })];
  const overview = overviewOf([runA, runB, undefined], { days: 30, now, dayOf: day });
  expect(overview.days).toBe(30);
  expect(overview.today).toMatchObject({ day: "2026-12-20", calls: 3 });
  expect(overview.today.costUsd).toBeCloseTo(0.015);
  expect(overview.today.unpriced).toBe(1);
  expect(overview.byDay.map(item => [item.day, item.calls])).toEqual([["2026-12-19", 1], ["2026-12-20", 3]]);
  expect(overview.total.calls).toBe(4);
  expect(overview.models.map(model => [model.key, model.calls])).toEqual([["gpt-test", 3], ["gpt-other", 1]]);
  expect(overview.models.find(model => model.key === "gpt-other")).toMatchObject({ unpriced: 1, costUsd: 0 });
  expect(overview.runs).toEqual({ withRecords: 2, withoutRecords: 1 });
  expect(overview.generatedAt).toBe("2026-12-20T18:00:00.000Z");
  // A shorter window leaves out what is older, and a request made after "now" is not counted.
  expect(overviewOf([runA, runB], { days: 1, now, dayOf: day }).total.calls).toBe(3);
  expect(overviewOf([[record({ at: now + 5_000_000 })]], { days: 1, now, dayOf: day }).total.calls).toBe(0);
});

test("a day with no request reads as zero, not as unknown", () => {
  const overview = overviewOf([], { days: 7, now: NOON, dayOf: day });
  expect(overview.today).toMatchObject({ day: "2026-12-20", calls: 0, costUsd: 0, measured: 0 });
  expect(costState(overview.today)).toBe("none");
  expect(overview.byDay).toEqual([]);
  expect(overview.runs).toEqual({ withRecords: 0, withoutRecords: 0 });
});

test("a run that spans midnight is split between the two days", () => {
  const before = Date.parse("2026-12-19T23:50:00Z"), after = Date.parse("2026-12-20T00:10:00Z");
  const overview = overviewOf([[record({ at: before }), record({ at: after })]], { days: 7, now: after + 1000, dayOf: day });
  expect(overview.byDay.map(item => item.day)).toEqual(["2026-12-19", "2026-12-20"]);
});

test("the days are those of this machine's clock", () => {
  const at = new Date(2026, 11, 20, 23, 30).getTime();
  expect(localDay(at)).toBe("2026-12-20");
  expect(localDay(new Date(2026, 0, 5, 0, 5).getTime())).toBe("2026-01-05");
});

test("the number of days asked for is a whole number from 1 to 365, else the default", () => {
  expect(usageDays("7")).toBe(7);
  expect(usageDays("365")).toBe(365);
  expect(usageDays("1")).toBe(1);
  expect(usageDays("007")).toBe(7);
  for (const bad of [null, undefined, "", "0", "366", "-3", "7.5", "abc", "7days", "1e3", " 7", "0007", "1000"]) {
    expect(usageDays(bad), String(bad)).toBe(USAGE_DAYS.default);
  }
});
