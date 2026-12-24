/**
 * The whole coverage matrix of a pentest run, as the dashboard reads it: each route the run knew, which attack classes were sent
 * to it and as whom, and what each family of weakness came to there (not tested, tested, vulnerable).
 *
 * The engine (ph4/frontier.py) writes it as coverage.json beside the report when the run ends, and a throttled copy of it
 * while the run works (marked `live`). The matrix is built from the commands the testers ran, as a model read them, and says
 * what was attacked, never that the rest is safe: a cell that is not tested was not attacked in those commands, and a class
 * no command sent to any route is "not examined". This file only reads and bounds the record; src/shared/pentest-coverage.ts
 * reads its summary and the Coverage tab (web/src/pages/pentests/run-coverage.ts) draws it. Nothing here sends anything,
 * starts anything or changes a run.
 *
 * Every name in the record is the target's or a model's word (a route name comes from what the target printed), so each one
 * is cut to a length, loses its control and direction-changing characters, and is shown as text, never as a link.
 */
import { readCoverage, type PentestCoverage } from "./pentest-coverage";

/** The record's schema name, as ph4/frontier.py writes it. A record of any other schema is not read. */
export const COVERAGE_SCHEMA = "ph4.coverage.v1";

/** Who a request was sent as, in the order the matrix lists them (ph4/coverage.py IDENTITIES). */
export const COVERAGE_IDENTITIES = ["anonymous", "user", "second_user", "privileged"] as const;
export type CoverageIdentity = (typeof COVERAGE_IDENTITIES)[number];

/** What a cell of the matrix can be. "not_applicable" is a person's waiver: the engine never sets it. */
export const CELL_STATES = ["not_tested", "tested", "vulnerable", "not_applicable"] as const;
export type CoverageCellState = (typeof CELL_STATES)[number];

/** The most the dashboard takes from a record: the engine keeps 2,000 routes at most (frontier.py MAX_RECORD_ROUTES). */
export const MAX_MATRIX_ROUTES = 2000;
const MAX_CLASSES = 64;
const MAX_FAMILIES = 32;
const MAX_NEXT = 50;
const MAX_FINDINGS_PER_ROUTE = 50;
const NAME_CHARS = 80;
const PATH_CHARS = 300;
const NOTE_CHARS = 600;
/** The largest record text that is parsed: 8 MiB, far above what 2,000 routes make. */
export const MAX_MATRIX_BYTES = 8 * 1024 * 1024;

export interface CoverageClass {
  name: string;
  family: string;
  /** "examined": some command sent this class to some route. "not_examined": none did, which is not the same as clean. */
  examined: boolean;
  /** How many routes it was sent to. */
  routes: number;
  /** The identities that sent it to some route. */
  identities: CoverageIdentity[];
}

export interface CoverageFamily {
  name: string;
  classes: string[];
  routesAttacked: number;
  /** The owner left this family out of the run (the engine's `skipped: true`): it is not a gap, and it is not counted in the share. Present only when true. */
  skipped?: true;
}

export interface CoverageRoute {
  /** The HTTP method; empty when the route is known and no request was seen on it (so its methods are not known). */
  method: string;
  path: string;
  /** Everyone a request on this route was seen to be sent as, attack or not. */
  identities: CoverageIdentity[];
  /** Each attack class sent to this route, with the identities that sent it. An empty list: tried, and the reading did not say as whom. */
  attacks: Record<string, CoverageIdentity[]>;
  /** What each family came to on this route. A family the record does not name is not tested. */
  cells: Record<string, CoverageCellState>;
  /** The families of this route that were handed to a tester as an assignment of their own. */
  assigned: string[];
  /** The findings that name this route, by id. */
  findings: string[];
}

export interface PentestCoverageMatrix {
  /** The run's numbers (the same ones the Overview and the report show), read from the record's own summary. */
  summary?: PentestCoverage;
  /** What the percentage is a share of, in the engine's words. */
  percentBasis: string;
  families: CoverageFamily[];
  classes: CoverageClass[];
  familiesNotExamined: string[];
  /**
   * The families the owner left out of the run, by name: the ones the record marks on its families and the ones its summary names (which can hold
   * a family the matrix has no column for). Present only when the owner left something out.
   */
  familiesSkipped?: string[];
  routes: CoverageRoute[];
  /** Routes the record left out because it holds at most 2,000. */
  routesOmitted: number;
  /** The engine's own short list of routes nothing was attacked on. */
  next: string[];
  /** Findings that could not be placed on a route and a family, so no cell shows them. */
  findingsNotPlaced: number;
  /** What a cell that is not tested means, in the engine's words. */
  note: string;
  /** Written while the run was still working: no cell is marked vulnerable in it, because the findings are placed when the run ends. */
  live: boolean;
}

/** Why a run has no matrix to draw, or that it has one. */
export type RunCoverageState = "ready" | "pending" | "none" | "unreadable";

/** What the run's coverage route answers (GET /api/pentests/:id/runs/:runId/coverage). */
export interface PentestRunCoverage {
  state: RunCoverageState;
  matrix?: PentestCoverageMatrix;
}

const asObject = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

// Controls, and the characters that reorder or hide text (direction marks and overrides, zero-width and invisible formatting).
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g;

/** Outside text as one short line of plain characters: what was cut or unsafe is replaced by one space, and the end is cut with three dots. */
export function cleanText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 3))}...`;
}

const identities = (value: unknown): CoverageIdentity[] => {
  const seen = new Set(Array.isArray(value) ? value : []);
  return COVERAGE_IDENTITIES.filter(name => seen.has(name));
};

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

const stateOf = (value: unknown): CoverageCellState => ((CELL_STATES as readonly unknown[]).includes(value) ? (value as CoverageCellState) : "not_tested");

const methodOf = (value: unknown): string => {
  const text = cleanText(value, 16).toUpperCase();
  return /^[A-Z]{1,16}$/.test(text) ? text : "";
};

const FINDING_ID = /^[A-Za-z0-9_-]{1,32}$/;

function readRoute(value: unknown): CoverageRoute | undefined {
  const item = asObject(value);
  if (!item || typeof item.path !== "string") return undefined;
  const path = cleanText(item.path, PATH_CHARS);
  if (!path.startsWith("/")) return undefined;
  // Names come from a file: "__proto__" is not a class or a family, and as a key it would change the object instead of being kept in it.
  const attacks: Record<string, CoverageIdentity[]> = {};
  for (const [name, who] of Object.entries(asObject(item.attacks) ?? {})) {
    const key = cleanText(name, NAME_CHARS);
    if (key && key !== "__proto__" && Object.keys(attacks).length < MAX_CLASSES) attacks[key] = identities(who);
  }
  const cells: Record<string, CoverageCellState> = {};
  for (const [name, state] of Object.entries(asObject(item.cells) ?? {})) {
    const key = cleanText(name, NAME_CHARS);
    if (key && key !== "__proto__" && Object.keys(cells).length < MAX_FAMILIES) cells[key] = stateOf(state);
  }
  const names = (list: unknown, limit: number, pattern?: RegExp) => (Array.isArray(list) ? list : []).slice(0, limit)
    .map(entry => cleanText(entry, NAME_CHARS)).filter(entry => entry !== "" && (!pattern || pattern.test(entry)));
  return {
    method: methodOf(item.method), path, identities: identities(item.identities), attacks, cells,
    assigned: names(item.assigned, MAX_FAMILIES), findings: names(item.findings, MAX_FINDINGS_PER_ROUTE, FINDING_ID),
  };
}

function readClass(value: unknown): CoverageClass | undefined {
  const item = asObject(value);
  const name = cleanText(item?.name, NAME_CHARS);
  if (!item || !name) return undefined;
  return { name, family: cleanText(item.family, NAME_CHARS), examined: item.state === "examined", routes: count(item.routes), identities: identities(item.identities) };
}

function readFamily(value: unknown): CoverageFamily | undefined {
  const item = asObject(value);
  const name = cleanText(item?.name, NAME_CHARS);
  if (!item || !name) return undefined;
  const classes = (Array.isArray(item.classes) ? item.classes : []).slice(0, MAX_CLASSES).map(entry => cleanText(entry, NAME_CHARS)).filter(Boolean);
  // Only the value true is a mark: the engine writes `skipped: true` on a family the owner left out, and nothing on the others.
  return { name, classes, routesAttacked: count(item.routes_attacked), ...(item.skipped === true ? { skipped: true as const } : {}) };
}

/**
 * A coverage record as the engine writes it (coverage.json), or undefined when `value` is not one: another schema, a record with no
 * routes list, anything damaged. A record with damaged parts keeps what is whole: a route that is not one is left out, an unknown
 * state reads as not tested, and a list that is not a list is empty. Never throws.
 */
export function readCoverageRecord(value: unknown): PentestCoverageMatrix | undefined {
  const record = asObject(value);
  if (!record || record.schema !== COVERAGE_SCHEMA || !Array.isArray(record.routes)) return undefined;
  const routes = record.routes.slice(0, MAX_MATRIX_ROUTES).map(readRoute).filter((route): route is CoverageRoute => route !== undefined);
  const classes = (Array.isArray(record.classes) ? record.classes : []).slice(0, MAX_CLASSES).map(readClass).filter((item): item is CoverageClass => item !== undefined);
  const summary = readCoverage(record.summary);
  // A family is left out when the record marks it or when the run's own summary names it: the engine writes both, and either one is enough
  // for the matrix to say so, so a family the owner left out is never drawn as one that nobody tested.
  const named = new Set((summary?.familiesSkipped ?? []).map(name => cleanText(name, NAME_CHARS)));
  const families = (Array.isArray(record.families) ? record.families : []).slice(0, MAX_FAMILIES).map(readFamily).filter((item): item is CoverageFamily => item !== undefined)
    .map((family): CoverageFamily => (family.skipped || !named.has(family.name) ? family : { ...family, skipped: true }));
  const skipped = [...new Set([...families.filter(family => family.skipped).map(family => family.name), ...named])].filter(Boolean).slice(0, MAX_FAMILIES);
  return {
    summary,
    percentBasis: cleanText(record.percent_basis, NOTE_CHARS),
    families, classes,
    ...(skipped.length ? { familiesSkipped: skipped } : {}),
    familiesNotExamined: (Array.isArray(record.families_not_examined) ? record.families_not_examined : []).slice(0, MAX_FAMILIES).map(entry => cleanText(entry, NAME_CHARS)).filter(Boolean),
    routes,
    // What the engine left out, and what this reader leaves out of a record that holds more than the engine ever writes.
    routesOmitted: count(record.routes_omitted) + Math.max(0, record.routes.length - MAX_MATRIX_ROUTES),
    next: (Array.isArray(record.next) ? record.next : []).slice(0, MAX_NEXT).map(entry => cleanText(entry, PATH_CHARS + 16)).filter(Boolean),
    findingsNotPlaced: count(record.findings_not_placed),
    note: cleanText(record.note, NOTE_CHARS),
    live: record.live === true,
  };
}

/** The text of a coverage.json file, read as a record; undefined for a file that is too big, is not JSON or is not a record. */
export function readCoverageFile(text: string | undefined): PentestCoverageMatrix | undefined {
  if (!text || text.length > MAX_MATRIX_BYTES) return undefined;
  try { return readCoverageRecord(JSON.parse(text) as unknown); } catch { return undefined; }
}
