/*
 * What a pentest run's usage record says, and how it is added up.
 *
 * The engine writes usage.jsonl beside a run's report, one line for every request it made to a model (engine/src/ph4/usage_log.py).
 * A line holds counts and labels only: tokens in, from the cache and out, how long the request took, how it ended, which part of the
 * run asked, which model, what it cost when the model's price is known, and how many bytes each part of the request was. It never
 * holds what was said. These functions read those lines and add them up: for one run (the Cost tab) and across runs and days
 * (GET /api/usage). They are shared by the server and the dashboard and do no input or output of their own.
 *
 * A file is read as untrusted: it sits on disk and can be edited, or be from another version. A line that does not fit the format is
 * skipped and counted, never shown, and a value outside what a request can be is dropped rather than added in.
 *
 * An unknown stays unknown. A request whose model has no price carries no cost, and a total that includes one says so: it is never
 * added up as if the price were zero.
 */

/** The parts of a run that ask a model something, as the engine names them (usage_log.py LANES), then "other" for a request nothing named. */
export const USAGE_LANES = ["tester", "coverage", "planner", "dedupe", "review", "issues", "validate", "poc", "compaction", "other"] as const;
export type UsageLane = (typeof USAGE_LANES)[number];
export const USAGE_STATUSES = ["ok", "incomplete", "failed", "error"] as const;
export type UsageStatus = (typeof USAGE_STATUSES)[number];
export const USAGE_ERROR_KINDS = ["rate_limit", "timeout", "connection", "server", "auth", "rejected", "refused", "other"] as const;
export type UsageErrorKind = (typeof USAGE_ERROR_KINDS)[number];

/** The bytes of each part of one request (engine section_sizes). `full` says the request carried the whole conversation. */
export interface UsageSections { instructions: number; tools: number; toolCount: number; history: number; outputs: number; full: boolean }

/** One model request. A token count that is missing is unknown (the provider reported none), which is not the same as zero. */
export interface UsageRecord {
  /** Milliseconds since the epoch, when the request ended. */
  at: number;
  lane: UsageLane;
  /** The worker that asked ("w1", "w2"...), for a tester in a run with several. */
  worker?: string;
  /** The assignment that worker was on, as the platform named it. */
  assignment?: string;
  model: string;
  status: UsageStatus;
  errorKind?: UsageErrorKind;
  latencyMs: number;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  /** USD, at the price the run knew for the model; absent when the price is not known. */
  costUsd?: number;
  sections?: UsageSections;
}

/** The most lines read from one file; a run makes some thousands. */
export const MAX_USAGE_RECORDS = 200_000;
// No request is larger than this many tokens, or costs this many dollars; anything bigger is a damaged line.
const MAX_TOKENS = 1e10;
const MAX_COST = 1e6;
const MAX_BYTES = 1e10;
const WORKER = /^w\d{1,2}$/;
const LABEL_OUT = /[^A-Za-z0-9 ._:/@+-]/g;

const isLane = (value: unknown): value is UsageLane => (USAGE_LANES as readonly unknown[]).includes(value);
const isStatus = (value: unknown): value is UsageStatus => (USAGE_STATUSES as readonly unknown[]).includes(value);
const isErrorKind = (value: unknown): value is UsageErrorKind => (USAGE_ERROR_KINDS as readonly unknown[]).includes(value);
const object = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
const whole = (value: unknown, max: number): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : undefined);
const label = (value: unknown, limit: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = value.replace(LABEL_OUT, "").trim().slice(0, limit).trim();
  return text || undefined;
};

function readSections(value: unknown): UsageSections | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const instructions = whole(raw.instructions, MAX_BYTES), tools = whole(raw.tools, MAX_BYTES), history = whole(raw.history, MAX_BYTES), outputs = whole(raw.outputs, MAX_BYTES);
  if (instructions === undefined || tools === undefined || history === undefined || outputs === undefined) return undefined;
  return { instructions, tools, toolCount: whole(raw.tool_count, 10_000) ?? 0, history, outputs, full: raw.full === true };
}

/** One line of usage.jsonl as a record, or undefined when it is not one. Only the fields below are read, whatever else the line holds. */
export function readUsageLine(line: string): UsageRecord | undefined {
  let raw: Record<string, unknown> | undefined;
  try { raw = object(JSON.parse(line)); } catch { return undefined; }
  if (!raw || raw.v !== 1 || !isStatus(raw.status) || typeof raw.at !== "string") return undefined;
  const at = Date.parse(raw.at);
  if (!Number.isFinite(at)) return undefined;
  const input = whole(raw.input_tokens, MAX_TOKENS);
  const cached = whole(raw.cached_tokens, MAX_TOKENS);
  const cost = typeof raw.cost_usd === "number" && Number.isFinite(raw.cost_usd) && raw.cost_usd >= 0 && raw.cost_usd <= MAX_COST ? raw.cost_usd : undefined;
  const worker = typeof raw.worker === "string" && WORKER.test(raw.worker) ? raw.worker : undefined;
  const sections = readSections(raw.sections);
  const assignment = label(raw.assignment, 60);
  const output = whole(raw.output_tokens, MAX_TOKENS);
  return {
    at, lane: isLane(raw.lane) ? raw.lane : "other", model: label(raw.model, 120) ?? "", status: raw.status,
    latencyMs: whole(typeof raw.latency_ms === "number" ? Math.round(raw.latency_ms) : undefined, 1e9) ?? 0,
    ...(worker ? { worker } : {}), ...(assignment ? { assignment } : {}),
    ...(isErrorKind(raw.error_kind) ? { errorKind: raw.error_kind } : raw.status === "error" ? { errorKind: "other" as const } : {}),
    // The provider cannot serve more from its cache than it was sent.
    ...(input !== undefined ? { inputTokens: input, cachedTokens: Math.min(cached ?? 0, input) } : {}),
    ...(output !== undefined ? { outputTokens: output } : {}),
    ...(cost !== undefined ? { costUsd: cost } : {}),
    ...(sections ? { sections } : {}),
  };
}

/** A run's usage.jsonl as records. `skipped` counts the lines that were not records; `truncated` says there were more than MAX_USAGE_RECORDS. */
export function parseUsage(text: string): { records: UsageRecord[]; skipped: number; truncated: boolean } {
  const records: UsageRecord[] = [];
  let skipped = 0, truncated = false;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (records.length >= MAX_USAGE_RECORDS) { truncated = true; break; }
    const record = readUsageLine(line);
    if (record) records.push(record); else skipped++;
  }
  return { records, skipped, truncated };
}

/** What a set of requests added up to. */
export interface UsageTotals {
  /** Every request, those that failed included. */
  calls: number;
  /** Requests that ended in an error or a failed answer: they cost nothing and are counted apart. */
  failed: number;
  /** Requests whose answer reported its tokens. */
  measured: number;
  /** Requests that were answered without reporting any tokens: counted, but nothing can be added for them. */
  unmeasured: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  /** The cost of the requests whose price is known. */
  costUsd: number;
  /** Requests that reported tokens at a model with no known price: their cost is unknown. */
  unpriced: number;
  /** The time the requests took, added up (testers work at the same time, so this can be longer than the run). */
  seconds: number;
}

const emptyTotals = (): UsageTotals => ({ calls: 0, failed: 0, measured: 0, unmeasured: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, unpriced: 0, seconds: 0 });

export function totalsOf(records: readonly UsageRecord[]): UsageTotals {
  const totals = emptyTotals();
  for (const record of records) {
    totals.calls += 1;
    totals.seconds += record.latencyMs / 1000;
    if (record.status === "error" || record.status === "failed") { totals.failed += 1; continue; }
    if (record.inputTokens === undefined && record.outputTokens === undefined) { totals.unmeasured += 1; continue; }
    totals.measured += 1;
    totals.inputTokens += record.inputTokens ?? 0;
    totals.cachedTokens += record.cachedTokens ?? 0;
    totals.outputTokens += record.outputTokens ?? 0;
    if (record.costUsd === undefined) totals.unpriced += 1; else totals.costUsd += record.costUsd;
  }
  return totals;
}

/** Whether a total's cost is all known, partly known, not known at all, or there was nothing to price. */
export type CostState = "none" | "unknown" | "partial" | "known";
export function costState(totals: Pick<UsageTotals, "measured" | "unpriced">): CostState {
  if (totals.measured === 0) return "none";
  if (totals.unpriced === 0) return "known";
  return totals.unpriced === totals.measured ? "unknown" : "partial";
}

/** The share of the input that the provider served from its cache, or null when no input was counted. */
export const cacheRate = (totals: Pick<UsageTotals, "inputTokens" | "cachedTokens">): number | null =>
  totals.inputTokens > 0 ? Math.min(1, totals.cachedTokens / totals.inputTokens) : null;

export interface Spread { p50: number; p90: number; max: number }

/** Nearest-rank percentiles: the value below which that share of the requests fall. Null when there is nothing to measure. */
export function spread(values: readonly number[]): Spread | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))]!;
  return { p50: at(0.5), p90: at(0.9), max: sorted[sorted.length - 1]! };
}

/** A part of a run (a lane), a worker or a model, with what its requests added up to. */
export interface UsageGroup extends UsageTotals {
  key: string;
  cacheRate: number | null;
  /** How long its answered requests took, in seconds. */
  latency: Spread | null;
  /** The assignments a worker was on, in the order it took them. */
  assignments?: string[];
}

const answered = (records: readonly UsageRecord[]) => records.filter(record => record.status === "ok" || record.status === "incomplete");

/** Adds a value to the list kept under a key. (Copying the list for each one would make a long run's file quadratic to read.) */
function add<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

function groupOf(key: string, records: readonly UsageRecord[], withAssignments: boolean): UsageGroup {
  const totals = totalsOf(records);
  const assignments = withAssignments ? [...new Set(records.flatMap(record => (record.assignment ? [record.assignment] : [])))] : [];
  return {
    key, ...totals, cacheRate: cacheRate(totals), latency: spread(answered(records).map(record => record.latencyMs / 1000)),
    ...(assignments.length ? { assignments } : {}),
  };
}

function groups(records: readonly UsageRecord[], keyOf: (record: UsageRecord) => string | undefined, withAssignments = false): UsageGroup[] {
  const byKey = new Map<string, UsageRecord[]>();
  for (const record of records) {
    const key = keyOf(record);
    if (key !== undefined) add(byKey, key, record);
  }
  return [...byKey].map(([key, items]) => groupOf(key, items, withAssignments));
}

/** The average size of each part of a request, over the requests that measured them. */
export interface UsageContext {
  /** Requests that carry the byte counts. */
  measured: number;
  /** Of those, the requests that carried the whole conversation. Where the provider keeps it, a request holds only the newest turn. */
  full: number;
  average: { instructions: number; tools: number; history: number; outputs: number };
  /** The most tools any request offered. */
  tools: number;
}

export function contextOf(records: readonly UsageRecord[]): UsageContext | null {
  const measured = records.flatMap(record => (record.sections ? [record.sections] : []));
  if (!measured.length) return null;
  const mean = (pick: (sections: UsageSections) => number) => Math.round(measured.reduce((sum, item) => sum + pick(item), 0) / measured.length);
  return {
    measured: measured.length, full: measured.filter(item => item.full).length,
    average: { instructions: mean(item => item.instructions), tools: mean(item => item.tools), history: mean(item => item.history), outputs: mean(item => item.outputs) },
    tools: measured.reduce((most, item) => Math.max(most, item.toolCount), 0),
  };
}

/** One run's usage, added up (the Cost tab). */
export interface UsageSummary extends UsageTotals {
  cacheRate: number | null;
  /** How long the answered requests took, in seconds. */
  latency: Spread | null;
  /** How many tokens each request that reported them sent in: how big the context was. */
  inputPerRequest: Spread | null;
  /** In the order the engine runs them: testing first. Only the parts that made a request. */
  lanes: UsageGroup[];
  /** The testers of a run with several workers, the busiest first, each with the assignments it took. Empty for a single tester. */
  workers: UsageGroup[];
  models: UsageGroup[];
  context: UsageContext | null;
  /** When the first and the last request ended (milliseconds since the epoch). */
  firstAt?: number;
  lastAt?: number;
}

const busiest = (a: UsageGroup, b: UsageGroup) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) || b.calls - a.calls || a.key.localeCompare(b.key);

export function summarizeUsage(records: readonly UsageRecord[]): UsageSummary {
  const totals = totalsOf(records);
  const order = (key: string) => USAGE_LANES.indexOf(key as UsageLane);
  return {
    ...totals, cacheRate: cacheRate(totals),
    latency: spread(answered(records).map(record => record.latencyMs / 1000)),
    inputPerRequest: spread(records.flatMap(record => (record.inputTokens !== undefined ? [record.inputTokens] : []))),
    lanes: groups(records, record => record.lane).sort((a, b) => order(a.key) - order(b.key)),
    workers: groups(records, record => record.worker, true).sort(busiest),
    models: groups(records, record => record.model || "unknown").sort(busiest),
    context: contextOf(records),
    ...(records.length ? { firstAt: records.reduce((first, record) => Math.min(first, record.at), Infinity), lastAt: records.reduce((last, record) => Math.max(last, record.at), -Infinity) } : {}),
  };
}

/** What a run's Cost tab is given (GET /api/pentests/<id>/runs/<runId>/usage). */
export interface PentestRunUsage {
  /** False for a run that has no usage record: it was made before the engine kept one, or its files are not there. */
  available: boolean;
  /** The run is still working, so these are the requests made so far. */
  live: boolean;
  summary?: UsageSummary;
  /** Lines of the file that were not records. */
  skipped: number;
  /** The file held more lines than are read. */
  truncated: boolean;
}
export interface PentestRunUsageResponse { usage: PentestRunUsage }

/** One day's requests (the day is the one on this machine's clock, "2026-12-20"). */
export interface UsageDay extends UsageTotals { day: string }

/** What the usage page is given (GET /api/usage?days=). */
export interface UsageOverview {
  /** How many days back this looks, today included. */
  days: number;
  generatedAt: string;
  /** Everything in the window. */
  total: UsageTotals;
  /** Today's requests: all zero when there were none. */
  today: UsageDay;
  /** Days that had requests, oldest first. */
  byDay: UsageDay[];
  /** In the window, the models that made requests, the busiest first. */
  models: UsageGroup[];
  lanes: UsageGroup[];
  /** Runs that have a usage record and made a request in the window, and runs in the window that have none. */
  runs: { withRecords: number; withoutRecords: number };
}
export interface UsageOverviewResponse { usage: UsageOverview }

export const USAGE_DAYS = { min: 1, max: 365, default: 30 } as const;

/** `days` from a query string: a whole number from 1 to 365; anything else is the default. */
export function usageDays(value: string | null | undefined): number {
  if (typeof value !== "string" || !/^\d{1,3}$/.test(value)) return USAGE_DAYS.default;
  const days = Number(value);
  return days >= USAGE_DAYS.min && days <= USAGE_DAYS.max ? days : USAGE_DAYS.default;
}

/** The day, on this machine's clock, that a moment falls on. */
export function localDay(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * Adds up the requests of every run, as the usage page shows them. `runs` holds each run's records, or undefined for a run that
 * has no record. Only requests that ended within the last `days` days count; a run that spans midnight is split between its days.
 */
export function overviewOf(runs: readonly (readonly UsageRecord[] | undefined)[], options: { days: number; now: number; dayOf?: (at: number) => string }): UsageOverview {
  const dayOf = options.dayOf ?? localDay;
  const since = options.now - options.days * 86_400_000;
  const inWindow = runs.map(records => records?.filter(record => record.at >= since && record.at <= options.now));
  const all = inWindow.flatMap(records => records ?? []);
  const byDay = new Map<string, UsageRecord[]>();
  for (const record of all) add(byDay, dayOf(record.at), record);
  const today = dayOf(options.now);
  const days: UsageDay[] = [...byDay].map(([day, records]) => ({ day, ...totalsOf(records) })).sort((a, b) => a.day.localeCompare(b.day));
  return {
    days: options.days, generatedAt: new Date(options.now).toISOString(), total: totalsOf(all),
    today: days.find(item => item.day === today) ?? { day: today, ...emptyTotals() },
    byDay: days,
    models: groups(all, record => record.model || "unknown").sort(busiest),
    lanes: groups(all, record => record.lane).sort((a, b) => USAGE_LANES.indexOf(a.key as UsageLane) - USAGE_LANES.indexOf(b.key as UsageLane)),
    runs: {
      withRecords: inWindow.filter(records => records && records.length > 0).length,
      withoutRecords: runs.filter(records => records === undefined).length,
    },
  };
}
