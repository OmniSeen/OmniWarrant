/*
 * Mapping quality: how deep the mapping behind a run went, as the engine measured it (see engine/src/ph4/mapping_gate.py).
 * Four checks (a wordlist run of at least 50 entries, entries tried under a directory, a method matrix, the application's
 * scripts read), each counted by the platform from the requests its mapping sent and the commands that ran, never from
 * what a tester said. It is advice: it never stopped a test. These functions only read and show what the engine wrote.
 *
 * A run's report and events are files on disk, so nothing in them is trusted: every field is typed and cut. A value that is
 * wrong is repaired toward showing a shortfall, never toward hiding one: a record never reads "sufficient" with a check missing.
 */

export type PentestMappingStatus = "met" | "missing" | "not_applicable" | "pending" | "unknown";
export type PentestMappingVerdict = "sufficient" | "thin" | "pending" | "not_measured";

export interface PentestMappingCheck {
  /** "wordlist", "nested", "methods" or "scripts". An id this app does not know is kept: the engine may be newer. */
  id: string;
  label: string;
  status: PentestMappingStatus;
  /** What was counted, or null when the mapping did not say. */
  measured: number | null;
  /** The floor the check asks for. */
  needed: number;
  /** One sentence the engine wrote, with numbers and fixed words only. */
  detail: string;
  /** Who can still change it: the platform's mapping, or a tester. */
  owner: "platform" | "tester";
}

export interface PentestMappingFacts {
  /** The mapping was made in this part of the run and reported. */
  mapped: boolean;
  requests: number | null;
  routes: number | null;
  words: number | null;
  directories: number | null;
  scriptsFound: number | null;
  scriptsRead: number | null;
  /** How many commands the testers ran that the gate read. */
  commands: number;
  /** The methods the testers' commands asked for. */
  methods: string[];
  /** How many of the application's scripts the testers fetched themselves. */
  testerScripts: number;
}

/** One tester that was advised, before closing an assignment with no findings, to cover what was missing. */
export interface PentestMappingTold {
  worker: string;
  assignment: string;
  missing: string[];
  at: string;
}

export interface PentestMappingQuality {
  verdict: PentestMappingVerdict;
  /** False while the run works: what is pending may still be met. */
  final: boolean;
  checks: PentestMappingCheck[];
  facts: PentestMappingFacts;
  toldCount: number;
  told: PentestMappingTold[];
  note: string;
  /** Why the mapping was not made in this part of the run, when it was not (a continued run, or mapping switched off). */
  skipped?: string;
}

const STATUSES: PentestMappingStatus[] = ["met", "missing", "not_applicable", "pending", "unknown"];
const VERDICTS: PentestMappingVerdict[] = ["sufficient", "thin", "pending", "not_measured"];
const MAX_CHECKS = 12;
const MAX_TOLD = 50;
const MAX_NUMBER = 1_000_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit) : "";

/** A whole number from zero to a billion, or null. */
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? Math.min(value, MAX_NUMBER) : null;

function parseCheck(value: unknown): PentestMappingCheck | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.id, 40), label = text(value.label, 120);
  if (!id || !label) return undefined;
  return {
    id, label,
    // A status that is not one of the five is not "met": it is shown as not measured.
    status: STATUSES.find(item => item === value.status) ?? "unknown",
    measured: count(value.measured),
    needed: count(value.needed) ?? 0,
    detail: text(value.detail, 300),
    owner: value.owner === "tester" ? "tester" : "platform",
  };
}

/** The verdict a list of checks comes to: thin if any is missing, pending while one waits, not measured if one could not be, else sufficient. */
export function verdictOf(checks: readonly Pick<PentestMappingCheck, "status">[]): PentestMappingVerdict {
  const states = new Set(checks.map(check => check.status));
  if (states.has("missing")) return "thin";
  if (states.has("pending")) return "pending";
  if (states.has("unknown") || [...states].every(state => state === "not_applicable")) return "not_measured";
  return "sufficient";
}

/** A report's `mapping_quality`, or an event of that name, or undefined when there is none worth showing (an older run, or one that failed early). */
export function parseMappingQuality(value: unknown): PentestMappingQuality | undefined {
  if (!isRecord(value)) return undefined;
  const checks = (Array.isArray(value.checks) ? value.checks : []).flatMap(item => parseCheck(item) ?? []).slice(0, MAX_CHECKS);
  if (!checks.length) return undefined;
  const facts = isRecord(value.facts) ? value.facts : {};
  const told = (Array.isArray(value.told) ? value.told : []).flatMap(item => {
    if (!isRecord(item)) return [];
    const missing = (Array.isArray(item.missing) ? item.missing : []).map(entry => text(entry, 40)).filter(Boolean).slice(0, 8);
    return [{ worker: text(item.worker, 40), assignment: text(item.assignment, 80), missing, at: text(item.at, 40) }];
  }).slice(0, MAX_TOLD);
  const skipped = text(value.skipped, 200);
  const claimed = VERDICTS.find(item => item === value.verdict);
  const derived = verdictOf(checks);
  // The engine's word, unless it contradicts the checks: a check that is missing never sits under "sufficient" or "pending". The engine
  // itself says "not_measured" when the mapping reported no count (a tester's short method matrix then stands on its own row).
  const verdict = derived === "thin" && (!claimed || claimed === "sufficient" || claimed === "pending") ? "thin" : claimed ?? derived;
  return {
    verdict,
    final: value.final === true,
    checks,
    facts: {
      mapped: facts.mapped === true,
      requests: count(facts.requests), routes: count(facts.routes), words: count(facts.words), directories: count(facts.directories),
      scriptsFound: count(facts.scripts_found ?? facts.scriptsFound), scriptsRead: count(facts.scripts_read ?? facts.scriptsRead),
      commands: count(facts.commands) ?? 0,
      methods: (Array.isArray(facts.methods) ? facts.methods : []).map(entry => text(entry, 12)).filter(Boolean).slice(0, 12),
      testerScripts: count(facts.tester_scripts ?? facts.testerScripts) ?? 0,
    },
    toldCount: Math.max(count(value.told_count ?? value.toldCount) ?? 0, told.length),
    told,
    note: text(value.note, 400),
    ...(skipped ? { skipped } : {}),
  };
}

/** Whether the record says how deep the mapping went (it was made in this part of the run and reported its counts). */
export function isMeasured(quality: PentestMappingQuality | undefined): boolean {
  return !!quality && quality.facts.mapped && quality.facts.words !== null;
}

/**
 * The report's `mapping_quality` for a run that was continued, in the report's own shape: the later part's when it measured
 * the mapping, otherwise the earlier part's (a continued part does not map again, and says so). Returns undefined when neither
 * part has one.
 */
export function mergeMappingQuality(earlier: unknown, later: unknown): unknown {
  const first = parseMappingQuality(earlier), second = parseMappingQuality(later);
  if (!first && !second) return undefined;
  if (isMeasured(second) || !first) return later;
  if (isMeasured(first)) return earlier;
  return second ? later : earlier;
}
