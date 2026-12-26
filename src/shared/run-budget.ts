import { z } from "zod";
import { formatNumber, msg, say } from "./i18n-mark";
import type { RunPause } from "./pentest";
import { DEFAULT_TOKENS, DEFAULT_TURNS, MAX_TOKENS, MAX_TURNS, MIN_TOKENS, MIN_TURNS, type RunLimits } from "./pentest-limits";

/*
 * What a pentest run has used of its limits, and the one way a limit is raised.
 *
 * A run works under four limits: its time, its spend, and the optional caps on the model's tokens and turns (shared/pentest-limits.ts).
 * The engine counts each of them as it works and writes the numbers to the run's events as a `meter` event (engine/src/ph4/meter.py).
 * This module reads that event and works out the gauges the run's page shows: how much of each limit is used, when the page warns
 * (at 80% of the limit that stops the run next), which limit paused the run, and what cannot be measured and says so.
 *
 * An unknown stays unknown. A model with no price has no spend: its gauge reads "unmeasured", never 0%. A count the provider left out
 * of its answers makes the tokens a floor, and the page says that.
 *
 * Raising a limit ("extending") is only ever done for the limit that paused a run, once, for the continuation, to a value above the
 * current one and no higher than the largest the pentest form and Settings accept, and only through the consent dialog: the request is
 * checked here, by the server, and the page reads the same rules. The pentest's own saved budget is never changed by it.
 * Nothing in this module starts, resumes or stops a run, and nothing here touches the pentest safeguards.
 */

/** The page warns when a limit is this far used (a share of the limit that stops the run next). */
export const ALERT_AT = 0.8;

/** What a run part works under, as the host recorded it when it started the part: the budget the engine was given. */
export interface RunAllowance {
  minutes: number;
  usd: number;
  tokens?: number;
  turns?: number;
  /** When this part's engine was started (ISO); absent while the sandbox is still being prepared. A resumed run's own clock restarts with each part. */
  partStartedAt?: string;
  /** Set when the person raised a limit for this continuation (the consent dialog's answer is on the run's record). */
  extended?: BudgetExtension;
}

/** The numbers of one counted limit, as the engine's meter writes them. */
export interface MeterCount {
  used: number;
  /** The most the whole run may use of it; null when nothing limits it (a model with a price, and the owner set no cap). */
  cap: number | null;
  /** Where testing stops, because it keeps part of the cap back for checking its findings; null with no cap. */
  cut: number | null;
  /** Whether the cap is the engine's own default (the owner set none and the model has no price on file). */
  default: boolean;
}

/** The engine's `meter` event, read: what the run had used when it was written. */
export interface RunMeter {
  /** "testing" until testing ends; then "checking" the findings, when the whole caps apply. */
  stage: "testing" | "checking";
  elapsedSeconds: number;
  minutes: number;
  /** `used` is null when the model has no price: the spend cannot be measured. */
  spend: { used: number | null; cap: number | null; cut: number | null };
  tokens: MeterCount & { input: number; cached: number; output: number };
  turns: MeterCount;
  requests: number;
  /** Answers that reported no token counts: the tokens are then at least what is shown. */
  unreported: number;
}

const object = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
const number = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);
const whole = (value: unknown): number | undefined => {
  const read = number(value);
  return read !== undefined && Number.isInteger(read) ? read : undefined;
};
/** A cap: a number above zero, or null for none. Anything else is not a cap (undefined). */
function cap(value: unknown): number | null | undefined {
  if (value === null) return null;
  const read = number(value);
  return read !== undefined && read > 0 ? read : undefined;
}

function readCount(value: unknown): MeterCount | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const used = whole(raw.used), limit = cap(raw.cap), cut = cap(raw.cut);
  return used === undefined || limit === undefined || cut === undefined ? undefined : { used, cap: limit, cut, default: raw.default === true };
}

/**
 * The `meter` event as a record, or undefined when it is not one. The file is read as untrusted: it can be edited or come from another
 * version, so a value that is not a number, or is negative, makes the whole event unreadable rather than being guessed at.
 */
export function readMeter(event: unknown): RunMeter | undefined {
  const raw = object(event);
  if (!raw || raw.event !== "meter") return undefined;
  const stage = raw.stage === "testing" || raw.stage === "checking" ? raw.stage : undefined;
  const elapsedSeconds = number(raw.elapsed_seconds), minutes = number(raw.minutes);
  const spend = object(raw.spend), tokens = readCount(raw.tokens), turns = readCount(raw.turns);
  const input = whole(object(raw.tokens)?.input), cached = whole(object(raw.tokens)?.cached), output = whole(object(raw.tokens)?.output);
  const requests = whole(raw.requests), unreported = whole(raw.unreported);
  const spent = spend?.used === null ? null : number(spend?.used), spendCap = cap(spend?.cap), spendCut = cap(spend?.cut);
  if (!stage || elapsedSeconds === undefined || minutes === undefined || !tokens || !turns) return undefined;
  if (input === undefined || cached === undefined || output === undefined || requests === undefined || unreported === undefined) return undefined;
  if (spent === undefined || spendCap === undefined || spendCut === undefined) return undefined;
  return { stage, elapsedSeconds, minutes, spend: { used: spent, cap: spendCap, cut: spendCut }, tokens: { ...tokens, input, cached, output }, turns, requests, unreported };
}

/** The line a resumed run's events carry where each continued part begins (the host writes it, and keeps it when the parts are merged). */
export const RESUMED_MARKER = "resumed: continuing this run from where it stopped";

/**
 * The newest meter of a run's latest part, or undefined when that part has written none yet (a run made before the meter existed, a part
 * that has not started, or a resumed part whose engine has not reported). A resumed run's events are its parts one after the other, each
 * beginning with RESUMED_MARKER, and what an earlier part used is not what this one has: its allowance is a fresh one.
 */
export function latestMeter(events: readonly unknown[]): RunMeter | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const item = object(events[index]);
    if (item?.event === "phase" && item.text === RESUMED_MARKER) return undefined;
    if (item?.event === "meter") {
      const read = readMeter(item);
      if (read) return read;
    }
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Gauges                                                              */
/* ------------------------------------------------------------------ */

export type GaugeKey = "time" | "spend" | "tokens" | "turns";
/** ok: below the alert. warn: 80% or more of what stops the run next. reached: at it, or the limit that paused the run. unmeasured: no number can be given. */
export type GaugeLevel = "ok" | "warn" | "reached" | "unmeasured";

export interface Gauge {
  key: GaugeKey;
  /** In seconds for time, dollars for spend, and counts for tokens and turns. Null when it cannot be measured. */
  used: number | null;
  /** The limit of the whole run, in the same unit; null when none limits it. */
  cap: number | null;
  /** Where testing stops, when that is before `cap`. */
  cut: number | null;
  /** The share of `cap` used, 0 to 1, for the bar; null with no bar to draw. */
  fill: number | null;
  /** Where the testing cut is on the bar, 0 to 1; null when there is none. */
  tick: number | null;
  /** The share of the limit that stops the run next that is used: what the alert is raised against. Can pass 1. Null when it has no limit or no number. */
  ratio: number | null;
  level: GaugeLevel;
  /** The limit that paused this run. */
  cause: boolean;
  /** The cap is the engine's own default, not one the owner chose. */
  defaultCap: boolean;
  /** Tokens only: what went in, what of it came from the cache, and what came out. */
  split?: { input: number; cached: number; output: number };
}

export interface RunGauges {
  gauges: Gauge[];
  /** The model has no price, so the spend cannot be measured: the page says only the time bar is reliable. */
  priceUnknown: boolean;
  /** The owner set a cap on tokens or turns (not the engine's default), which then holds the run as time does. */
  ownerCaps: boolean;
  /** Some answers reported no token counts: the tokens are a floor. */
  unreported: boolean;
  /** Testing is still going, so the alert is raised against where testing stops. */
  testing: boolean;
}

export interface GaugeInput {
  live: boolean;
  /** Milliseconds since the epoch, the page's clock. */
  now: number;
  /** When the run began; used only for a run with no recorded part start that was never resumed. */
  startedAt?: string;
  finishedAt?: string;
  /** What this part of the run works under, as the host recorded it. */
  allowance?: RunAllowance | undefined;
  /** The pentest's budget, for a run made before allowances were recorded and never resumed. */
  fallbackBudget?: { minutes: number; usd: number; tokens?: number; turns?: number } | undefined;
  meter?: RunMeter | undefined;
  /** The report's own count of tokens and turns against their caps, once the run has ended. */
  limits?: RunLimits | undefined;
  /** The run's estimated cost so far. */
  costUsd?: number | undefined;
  costUnknown?: boolean | undefined;
  paused?: RunPause | undefined;
}

const PAUSE_KEY: Record<RunPause, GaugeKey> = { time: "time", spend: "spend", token: "tokens", turn: "turns" };

const clamp = (value: number) => Math.min(1, Math.max(0, value));

interface Draft { key: GaugeKey; used: number | null; cap: number | null; cut: number | null; defaultCap?: boolean; split?: Gauge["split"] }

function gaugeOf(draft: Draft, input: { live: boolean; testing: boolean; paused: RunPause | undefined }): Gauge {
  const { key, used, cap: limit, cut } = draft;
  const cause = input.paused !== undefined && PAUSE_KEY[input.paused] === key;
  // The limit that stops the run next: where testing stops while it goes on (when there is such a place), the whole cap after.
  const reference = input.testing && cut !== null && (limit === null || cut < limit) ? cut : limit;
  const ratio = used !== null && reference !== null && reference > 0 ? used / reference : null;
  const fill = used !== null && limit !== null && limit > 0 ? clamp(used / limit) : null;
  const tick = limit !== null && limit > 0 && cut !== null && cut < limit ? clamp(cut / limit) : null;
  const level: GaugeLevel = cause ? "reached" : used === null ? "unmeasured"
    : ratio !== null && ratio >= 1 ? "reached"
    // A finished run is not warned about: what it used is a record, and the limit it ended at is the cause.
    : ratio !== null && ratio >= ALERT_AT && input.live ? "warn" : "ok";
  return { key, used, cap: limit, cut, fill, tick, ratio, level, cause, defaultCap: draft.defaultCap === true, ...(draft.split ? { split: draft.split } : {}) };
}

/** Seconds a run part has used: its page clock while it works, and the engine's own count (or the part's end) once it is over. */
function elapsedSeconds(input: GaugeInput, start: string | undefined): number | null {
  if (!input.live && input.meter) return input.meter.elapsedSeconds;
  const from = start ? Date.parse(start) : NaN;
  if (!Number.isFinite(from)) return null;
  const to = !input.live && input.finishedAt ? Date.parse(input.finishedAt) : input.now;
  return Number.isFinite(to) ? Math.max(0, (to - from) / 1000) : null;
}

/**
 * The gauges of a run: time, spend, tokens and model turns, each with what it used and what it is held to. The engine's meter is what
 * tells them, when the run has written one; before that (and for a run made before the meter) the host's record of the part and the
 * report fill in what they can, and what nothing tells is left out rather than shown as nothing used.
 *
 * Only a run that works is warned about: at 80% of the limit that stops it next, which while testing goes on is where testing stops.
 */
export function runGauges(input: GaugeInput): RunGauges {
  const { meter, allowance, limits } = input;
  const budget = allowance ?? input.fallbackBudget;
  const testing = input.live && (meter ? meter.stage === "testing" : true);
  const context = { live: input.live, testing, paused: input.paused };
  const drafts: Draft[] = [];

  // Time. The part's own clock: a resumed run starts a fresh allowance, so what is counted is the latest part's.
  const minutes = meter?.minutes ?? budget?.minutes;
  const start = allowance ? allowance.partStartedAt : input.startedAt;
  const elapsed = minutes !== undefined ? elapsedSeconds(input, start) : null;
  if (minutes !== undefined && elapsed !== null) drafts.push({ key: "time", used: elapsed, cap: minutes * 60, cut: null });

  // Spend. Unknown when the model has no price, which no run of it can say otherwise.
  const priceUnknown = input.costUnknown === true || (meter !== undefined && meter.spend.used === null);
  const spendCap = meter?.spend.cap ?? budget?.usd ?? null;
  if (meter || budget || input.costUsd !== undefined) {
    drafts.push({
      key: "spend", used: priceUnknown ? null : meter?.spend.used ?? input.costUsd ?? 0, cap: spendCap, cut: meter?.spend.cut ?? null,
    });
  }

  // Tokens and turns: the meter's, else the report's own once the run has ended.
  if (meter) {
    drafts.push({ key: "tokens", used: meter.tokens.used, cap: meter.tokens.cap, cut: meter.tokens.cut, defaultCap: meter.tokens.default,
      split: { input: meter.tokens.input, cached: meter.tokens.cached, output: meter.tokens.output } });
    drafts.push({ key: "turns", used: meter.turns.used, cap: meter.turns.cap, cut: meter.turns.cut, defaultCap: meter.turns.default });
  } else if (limits) {
    drafts.push({ key: "tokens", used: limits.tokens.used, cap: limits.tokens.cap, cut: null, defaultCap: limits.tokens.default });
    drafts.push({ key: "turns", used: limits.turns.used, cap: limits.turns.cap, cut: null, defaultCap: limits.turns.default });
  }

  const gauges = drafts.map(draft => gaugeOf(draft, context));
  const capped = (key: GaugeKey) => gauges.some(gauge => gauge.key === key && gauge.cap !== null && !gauge.defaultCap);
  return {
    gauges, priceUnknown, ownerCaps: capped("tokens") || capped("turns"), unreported: (meter?.unreported ?? 0) > 0, testing,
  };
}

/** What a code scan has used, as its report records it. A scan has one limit, its spend, and that limit counts each run of it apart. */
export interface ScanGaugeInput {
  live: boolean;
  usage: { input: number; output: number; requests: number; costUsd?: number | undefined };
  /** The spend limit this run works under and what it has spent of it (the report's `budget`). */
  budget?: { spendUsd: number; spentUsd: number } | undefined;
  /** Set while the scan is paused at its spend limit. */
  paused?: { limitUsd: number } | undefined;
  /** Seconds the scan has worked, over every run of it. */
  elapsedSeconds?: number | undefined;
  /** Tokens served from the provider's cache, when the scan recorded them. */
  cachedTokens?: number | undefined;
}

/**
 * The gauges of a code scan: its spend against its limit, and what it has used of the rest (time, tokens, requests), which nothing
 * limits. A scan whose model has no price has no spend to measure and no limit that could stop it, and the page says that.
 */
export function scanGauges(input: ScanGaugeInput): RunGauges {
  const { usage, budget } = input;
  const context = { live: input.live, testing: false, paused: input.paused ? "spend" as const : undefined };
  const priceUnknown = usage.requests > 0 && usage.costUsd === undefined && !budget;
  const drafts: Draft[] = [];
  if (input.elapsedSeconds !== undefined) drafts.push({ key: "time", used: input.elapsedSeconds, cap: null, cut: null });
  if (budget) drafts.push({ key: "spend", used: budget.spentUsd, cap: budget.spendUsd, cut: null });
  else if (priceUnknown) drafts.push({ key: "spend", used: null, cap: null, cut: null });
  else if (usage.costUsd !== undefined) drafts.push({ key: "spend", used: usage.costUsd, cap: null, cut: null });
  if (usage.requests > 0 || input.live) {
    drafts.push({
      key: "tokens", used: usage.input + usage.output, cap: null, cut: null,
      split: { input: usage.input, cached: Math.min(input.cachedTokens ?? 0, usage.input), output: usage.output },
    });
    drafts.push({ key: "turns", used: usage.requests, cap: null, cut: null });
  }
  return { gauges: drafts.map(draft => gaugeOf(draft, context)), priceUnknown, ownerCaps: false, unreported: false, testing: false };
}

/** The limit that paused a run, as its gauge: what it used against what it was held to. Undefined when the run has none or no number is known for it. */
export function pausedGauge(gauges: readonly Gauge[], paused: RunPause | undefined): Gauge | undefined {
  return paused ? gauges.find(gauge => gauge.key === PAUSE_KEY[paused]) : undefined;
}

/* ------------------------------------------------------------------ */
/* Extending a limit                                                   */
/* ------------------------------------------------------------------ */

/**
 * The largest value of each limit the pentest form and Settings accept (budget.minutes, budget.usd, and the caps on tokens and turns).
 * An extension can reach it and never pass it; tests/shared/run-budget.test.ts fails when these stop being the numbers the schemas hold.
 */
export const EXTENSION_CEILING = { minutes: 480, usd: 1000, tokens: MAX_TOKENS, turns: MAX_TURNS } as const;

export type ExtensionKey = keyof typeof EXTENSION_CEILING;
const EXTENSION_KEY: Record<RunPause, ExtensionKey> = { time: "minutes", spend: "usd", token: "tokens", turn: "turns" };

/** What the consent dialog's second step asks for: the limit that paused the run, and the new value for the continuation. */
export const budgetExtensionRequestSchema = z.object({
  limit: z.enum(["time", "spend", "token", "turn"]),
  to: z.number({ error: msg("Give the new limit as a number.") }).finite(msg("Give the new limit as a number.")),
}).strict();
export type BudgetExtensionRequest = z.infer<typeof budgetExtensionRequestSchema>;

/** What a continuation was given, on the run's record: which limit, from what and to what. The pentest's own budget is not changed. */
export interface BudgetExtension { limit: RunPause; from: number; to: number }

/** The budget a run works under, as the pentest records it. */
export interface BudgetNumbers { minutes: number; usd: number; tokens?: number; turns?: number }

const group = (value: number) => formatNumber(value);

/* The refusals of an extension, one whole sentence each: English from the server (which the dashboard finds again), the page's language in the dashboard. */
const WRONG_LIMIT: Record<RunPause, () => string> = {
  time: () => say("This run paused at its time limit, so that is the limit to raise."),
  spend: () => say("This run paused at its spend limit, so that is the limit to raise."),
  token: () => say("This run paused at its token limit, so that is the limit to raise."),
  turn: () => say("This run paused at its turn limit, so that is the limit to raise."),
};
const WHOLE_NUMBER: Record<Exclude<ExtensionKey, "usd">, () => string> = {
  minutes: () => say("The new limit is a whole number of minutes."),
  tokens: () => say("The new limit is a whole number of tokens."),
  turns: () => say("The new limit is a whole number of model turns."),
};
const NOT_ABOVE: Record<ExtensionKey, (vars: { to: string; from: string }) => string> = {
  minutes: vars => say("An extension raises the limit: {to} is not above the current {from} minutes.", vars),
  usd: vars => say("An extension raises the limit: {to} is not above the current {from} dollars.", vars),
  tokens: vars => say("An extension raises the limit: {to} is not above the current {from} tokens.", vars),
  turns: vars => say("An extension raises the limit: {to} is not above the current {from} model turns.", vars),
};
const OVER_CEILING: Record<ExtensionKey, (vars: { ceiling: string }) => string> = {
  minutes: vars => say("The most this pentest's limits and Settings allow is {ceiling} minutes.", vars),
  usd: vars => say("The most this pentest's limits and Settings allow is {ceiling} dollars.", vars),
  tokens: vars => say("The most this pentest's limits and Settings allow is {ceiling} tokens.", vars),
  turns: vars => say("The most this pentest's limits and Settings allow is {ceiling} model turns.", vars),
};

/** The limit now, as the engine would hold the run to it: the pentest's, else for tokens and turns the cap the run's report records, else the engine's default. */
export function currentLimit(limit: RunPause, budget: BudgetNumbers, limits?: RunLimits): number {
  switch (limit) {
    case "time": return budget.minutes;
    case "spend": return budget.usd;
    case "token": return budget.tokens ?? limits?.tokens.cap ?? DEFAULT_TOKENS;
    case "turn": return budget.turns ?? limits?.turns.cap ?? DEFAULT_TURNS;
  }
}

/** A request to raise a limit that cannot be granted, with the reason in words. The server answers it as a bad request. */
export class ExtensionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtensionRefused";
  }
}

export type ExtensionPlan = { ok: true; extension: BudgetExtension } | { ok: false; message: string };

/** A copy of a budget with one limit set: what a continuation is given when that limit was raised, the others being the pentest's own. */
export function withLimit(budget: BudgetNumbers, limit: RunPause, to: number): BudgetNumbers {
  return { ...budget, [EXTENSION_KEY[limit]]: to };
}

/**
 * Whether a limit can be raised, and what the raise is, or why not. `budget` is what the paused part worked under (its own record of
 * it, else the pentest's). The rules: only a run paused at a limit; only that limit; a whole number (cents for dollars); above the
 * limit the part worked under; no higher than the largest the pentest form and Settings accept. It reads nothing else and changes nothing.
 */
export function extensionPlan(budget: BudgetNumbers, paused: RunPause | undefined, request: BudgetExtensionRequest, limits?: RunLimits): ExtensionPlan {
  if (!paused) return { ok: false, message: say("Only a run that paused at a limit can be extended. Resume it as it is, or raise the limit in the pentest's settings.") };
  if (request.limit !== paused) return { ok: false, message: WRONG_LIMIT[paused]() };
  const key = EXTENSION_KEY[paused];
  const from = currentLimit(paused, budget, limits), ceiling = EXTENSION_CEILING[key], to = request.to;
  const exact = key === "usd" ? Math.abs(to * 100 - Math.round(to * 100)) < 1e-6 : Number.isInteger(to);
  if (!exact) return { ok: false, message: key === "usd" ? say("The new spend limit is in dollars and cents.") : WHOLE_NUMBER[key]() };
  if (to <= from) return { ok: false, message: NOT_ABOVE[key]({ to: group(to), from: group(from) }) };
  if (to > ceiling) return { ok: false, message: OVER_CEILING[key]({ ceiling: group(ceiling) }) };
  if ((key === "tokens" && to < MIN_TOKENS) || (key === "turns" && to < MIN_TURNS)) return { ok: false, message: say("That is below the smallest limit that can be set.") };
  return { ok: true, extension: { limit: paused, from, to } };
}

/** Rounds up to two significant figures: 2,000,000,000 stays, 2,300,001 becomes 2,400,000. */
function roundUp(value: number): number {
  const scale = 10 ** Math.max(0, Math.floor(Math.log10(value)) - 1);
  return Math.ceil(value / scale) * scale;
}

/**
 * What the dialog offers first: half as much again, rounded up to something easy to read, never past the ceiling. Undefined when the
 * limit is already at the ceiling, so there is nothing to offer.
 */
export function suggestedExtension(limit: RunPause, from: number): number | undefined {
  const key = EXTENSION_KEY[limit], ceiling = EXTENSION_CEILING[key];
  if (from >= ceiling) return undefined;
  const raised = from * 1.5;
  const nice = key === "minutes" ? Math.ceil(raised / 10) * 10 : key === "usd" ? Math.ceil(raised) : roundUp(raised);
  return Math.min(ceiling, Math.max(nice, key === "usd" ? from + 1 : Math.floor(from) + 1));
}

/** One extension in words, for the run's record: "Raised the spend limit from $200.00 to $300.00 for this continuation." */
export function extensionSentence(extension: BudgetExtension): string {
  const text = (value: number) => {
    switch (extension.limit) {
      case "time": return say("{count} minutes", { count: group(value) });
      case "spend": return `$${value.toFixed(2)}`;
      case "token": return say("{count} tokens", { count: group(value) });
      case "turn": return say("{count} model turns", { count: group(value) });
    }
  };
  const vars = { from: text(extension.from), to: text(extension.to) };
  switch (extension.limit) {
    case "time": return say("Raised the time limit from {from} to {to} for this continuation.", vars);
    case "spend": return say("Raised the spend limit from {from} to {to} for this continuation.", vars);
    case "token": return say("Raised the token limit from {from} to {to} for this continuation.", vars);
    case "turn": return say("Raised the model turn limit from {from} to {to} for this continuation.", vars);
  }
}

/** Reads an extension off a stored record; anything that is not one reads as none. */
export function readExtension(value: unknown): BudgetExtension | undefined {
  const raw = object(value);
  if (!raw || (raw.limit !== "time" && raw.limit !== "spend" && raw.limit !== "token" && raw.limit !== "turn")) return undefined;
  const from = number(raw.from), to = number(raw.to);
  return from !== undefined && to !== undefined && to > from ? { limit: raw.limit, from, to } : undefined;
}
