/**
 * The access matrix of a pentest run: the requests that test accounts sent, replayed by the platform as every other identity
 * (the sessions the tester saved, and none), with what each one got back. The engine (ph4/access_matrix.py) writes it as
 * access-matrix.json beside the report; this file reads it defensively and words it for the run's Access tab.
 *
 * A cell is the answer one identity got. A row is rated by how much its cells look like broken access control (an answer with no
 * credentials that equals the one the original request got; two sessions getting the answer meant for one of them, on a route that
 * names an object or a function). The rating is a suspicion that ranks the rows, never a verdict: the platform does not know who owns
 * an object, and a public page answers everyone alike. What the engine handed to the independent validator is marked on its row.
 *
 * Nothing here sends a request, starts a run or changes one. The file holds no credential and no header: its cells are statuses, sizes
 * and a short preview that the engine masked, and the dashboard masks again when it reads it (pentests.ts).
 */

import { formatNumber, msg, say } from "./i18n-mark";

export const ACCESS_FILE = "access-matrix.json";
export const ACCESS_SCHEMA = "ph4.access-matrix.v1";

export const ACCESS_STATES = ["done", "partial", "skipped"] as const;
export type AccessState = (typeof ACCESS_STATES)[number];
export const ACCESS_LEVELS = ["high", "medium", "low", "none"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];
export const ACCESS_OUTCOMES = ["allowed", "denied", "missing", "rejected", "redirect", "login_redirect", "soft_denied", "refused", "error", "not_sent"] as const;
export type AccessOutcome = (typeof ACCESS_OUTCOMES)[number];
export const ACCESS_SAME = ["identical", "same_size", "different", "unknown"] as const;
export type AccessSame = (typeof ACCESS_SAME)[number];

/** The name the engine gives the replay with no credentials. */
export const ANONYMOUS = "anonymous";
const MAX_ROWS = 200;
const MAX_IDENTITIES = 12;

export interface AccessCell {
  outcome: AccessOutcome;
  status: number;
  bytes: number;
  /** How the answer compares with the one the original request got. */
  same: AccessSame;
  type: string;
  /** The start of the answer, masked by the engine; empty for an answer that was not a success. */
  preview: string;
  /** Why a request got no answer: timeout, tls, connection or protocol. */
  error?: string;
}

export interface AccessRow {
  id: string;
  method: string;
  /** The path with its identifiers replaced by {id}. */
  route: string;
  /** The address that was replayed, without the credentials the proxy hid. */
  url: string;
  object: boolean;
  admin: boolean;
  /** The tester also reached this route without credentials during testing. */
  publicSeen: boolean;
  original: { status: number; bytes: number; type: string; identity: string };
  cells: Record<string, AccessCell>;
  level: AccessLevel;
  score: number;
  reasons: string[];
  /** The identities whose answer is the one meant for the original request, or the same content as another session's. */
  readers: string[];
  handedOver: boolean;
  note: string;
}

/** Why access control could not be tested (engine, ph4/account_check.py). */
export const CONTROL_REASONS = {
  too_few_accounts: msg("Fewer than two different test accounts were given."),
  not_replayed: msg("The platform had no recorded request to check the sign-ins with (HTTPS is read only when the run records it)."),
  not_signed_in: msg("Fewer than two of the test accounts were seen to sign in."),
  same_session: msg("The sessions saved for the test accounts are one and the same."),
} as const;
export type ControlReason = keyof typeof CONTROL_REASONS;

export interface AccessControl {
  tested: boolean;
  reason: ControlReason;
  accounts: { label: string; role: string; organisation: string; signedIn: boolean }[];
}

export interface AccessMatrix {
  /** Whether the test accounts were checked well enough to test access control; null for a run made before the check. */
  control: AccessControl | null;
  state: AccessState;
  /** One sentence for the run's journal: what was replayed. Or why nothing was. */
  summary: string;
  /** What limits it: sessions that could not be used, a sweep the clock cut short. */
  note: string;
  at: string;
  engagementId: string;
  scope: string[];
  destructive: boolean;
  methods: string[];
  /** The columns: "anonymous" first, then the sessions the tester saved. */
  identities: string[];
  counts: { routes: number; requests: number; read: number; high: number; medium: number; low: number; none: number };
  /** Why requests of the run were not replayed, by reason, in numbers. */
  leftOut: Record<string, number>;
  problems: { label: string; why: string }[];
  rows: AccessRow[];
}

const text = (value: unknown, limit = 200): string => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, limit) : "");
const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0);
const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => (typeof value === "string" && (list as readonly string[]).includes(value) ? value as T : fallback);
const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined);

function readCell(value: unknown): AccessCell | undefined {
  const data = record(value);
  if (!data) return undefined;
  const error = text(data.error, 20);
  return {
    outcome: oneOf(ACCESS_OUTCOMES, data.outcome, "error"), status: Math.min(count(data.status), 999), bytes: count(data.bytes),
    same: oneOf(ACCESS_SAME, data.same, "unknown"), type: text(data.type, 80), preview: text(data.preview, 300), ...(error ? { error } : {}),
  };
}

function readControl(value: unknown): AccessControl | null {
  const data = record(value);
  if (!data || (data.state !== "tested" && data.state !== "not_tested")) return null;
  return {
    tested: data.state === "tested",
    reason: oneOf(Object.keys(CONTROL_REASONS) as ControlReason[], data.reason, "not_replayed"),
    accounts: (Array.isArray(data.accounts) ? data.accounts : []).slice(0, 10).flatMap(item => {
      const account = record(item);
      return account ? [{ label: text(account.label, 80), role: text(account.role, 80), organisation: text(account.organisation, 80), signedIn: account.signed_in === true }] : [];
    }),
  };
}

/** The columns as the file names them (`raw`), and how each is shown (`shown`, masked): the same positions in both. */
interface Columns { raw: readonly string[]; shown: readonly string[] }

function readRow(value: unknown, columns: Columns): AccessRow | undefined {
  const data = record(value);
  if (!data) return undefined;
  const route = text(data.route, 300);
  if (!route) return undefined;
  const cells: Record<string, AccessCell> = {};
  const given = record(data.cells) ?? {};
  // Only the columns the matrix names, in its order: a cell of an identity nobody listed has no column to stand in.
  columns.raw.forEach((who, position) => {
    const cell = readCell(given[who]);
    if (cell) cells[columns.shown[position]!] = cell;
  });
  const shownOf = (who: string): string => columns.shown[columns.raw.indexOf(who)] ?? who;
  const original = record(data.original) ?? {};
  const score = typeof data.score === "number" && Number.isFinite(data.score) ? Math.min(100, Math.max(0, Math.round(data.score))) : 0;
  return {
    id: text(data.id, 20), method: text(data.method, 12).toUpperCase(), route, url: text(data.url, 2000),
    object: data.object === true, admin: data.admin === true, publicSeen: data.public_seen === true,
    original: { status: Math.min(count(original.status), 999), bytes: count(original.bytes), type: text(original.type, 80), identity: text(original.identity, 40) },
    cells, level: oneOf(ACCESS_LEVELS, data.level, "none"), score,
    reasons: Array.isArray(data.reasons) ? data.reasons.map(item => text(item, 400)).filter(Boolean).slice(0, 6) : [],
    readers: Array.isArray(data.readers) ? data.readers.map(item => text(item, 40)).filter(Boolean).map(shownOf).slice(0, MAX_IDENTITIES) : [],
    handedOver: data.handed_over === true, note: text(data.note, 200),
  };
}

/**
 * The contents of access-matrix.json, or undefined when `value` is not one: a run from before the matrix existed, a file that is
 * damaged, or one written by a newer engine. The rows keep the order the engine ranked them in.
 *
 * The names of the identities (the tester's labels) are the keys of every row's cells, which a mask over the values would leave
 * alone, so they go through `redact` here, once, and the matrix is keyed by what is shown.
 */
export function readAccessMatrix(value: unknown, redact: (text: string) => string = item => item): AccessMatrix | undefined {
  const data = record(value);
  if (!data || data.schema !== ACCESS_SCHEMA) return undefined;
  const raw = Array.isArray(data.identities)
    ? [...new Set(data.identities.map(item => text(item, 40)).filter(Boolean))].slice(0, MAX_IDENTITIES) : [];
  const identities: string[] = [];
  for (const label of raw) {
    const name = redact(label);
    identities.push(identities.includes(name) ? `${name} #${identities.length + 1}` : name);
  }
  const columns: Columns = { raw, shown: identities };
  const counts = record(data.counts) ?? {};
  const left = record(data.left_out) ?? {};
  const rows = (Array.isArray(data.rows) ? data.rows : []).slice(0, MAX_ROWS).flatMap(item => { const row = readRow(item, columns); return row ? [row] : []; });
  return {
    control: readControl(data.access_control),
    state: oneOf(ACCESS_STATES, data.state, "skipped"), summary: text(data.summary, 400), note: text(data.note, 400), at: text(data.at, 40),
    engagementId: text(data.engagement_id, 64), scope: Array.isArray(data.scope) ? data.scope.map(item => text(item, 253)).filter(Boolean).slice(0, 50) : [],
    destructive: data.destructive === true, methods: Array.isArray(data.methods) ? data.methods.map(item => text(item, 12)).filter(Boolean).slice(0, 8) : [],
    identities,
    counts: { routes: count(counts.routes), requests: count(counts.requests), read: count(counts.read), high: count(counts.high), medium: count(counts.medium), low: count(counts.low), none: count(counts.none) },
    leftOut: Object.fromEntries(Object.entries(left).filter(([, number]) => count(number) > 0).slice(0, 20).map(([reason, number]) => [text(reason, 40), count(number)])),
    problems: (Array.isArray(data.problems) ? data.problems : []).slice(0, 12).flatMap(item => {
      const entry = record(item);
      return entry ? [{ label: text(entry.label, 40), why: text(entry.why, 160) }] : [];
    }),
    rows,
  };
}

// ---------------------------------------------------------------------------------------------- words

export const LEVEL_LABEL: Record<AccessLevel, string> = { high: msg("High"), medium: msg("Medium"), low: msg("Low"), none: msg("None") };
export const LEVEL_MEANING: Record<AccessLevel, string> = {
  high: msg("Answers look like a missing access check: it needs a look before anything else."),
  medium: msg("Some answers look like a missing access check, or like shared content."),
  low: msg("An identity got an answer of its own: usually how an application serves each account its data."),
  none: msg("Refused, redirected or answered differently everywhere: nothing suggests a missing check."),
};
export const OUTCOME_LABEL: Record<AccessOutcome, string> = {
  allowed: msg("Answered"), denied: msg("Refused"), missing: msg("Not found"), rejected: msg("Rejected"), redirect: msg("Redirected"), login_redirect: msg("Sent to login"),
  soft_denied: msg("Refusal in a 200"), refused: msg("Blocked by the platform"), error: msg("No answer"), not_sent: msg("Not replayed"),
};
export const SAME_LABEL: Record<AccessSame, string> = {
  identical: msg("same answer as the original"), same_size: msg("same size as the original"), different: msg("an answer of its own"), unknown: msg("not compared"),
};
/** What the colour of a cell stands for. */
export type CellTone = "same" | "own" | "refused" | "failed";
export const TONE_LABEL: Record<CellTone, string> = {
  same: msg("Received the answer meant for the original request"),
  own: msg("Received an answer of its own"),
  refused: msg("Refused, redirected or not found"),
  failed: msg("Failed, blocked by the platform or not replayed"),
};

/** The colour of a cell: what its answer amounts to, never whether it is a flaw (the session the request came from gets the same answer by design). */
export function cellTone(cell: AccessCell): CellTone {
  switch (cell.outcome) {
    case "allowed": return cell.same === "identical" || cell.same === "same_size" ? "same" : "own";
    case "denied": case "missing": case "rejected": case "redirect": case "login_redirect": case "soft_denied": return "refused";
    default: return "failed";
  }
}

/** One decimal, as the page's language writes it. */
const tenth = (value: number): string => formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });

/** A size in bytes as a person reads it: "412 B", "3.2 KB". */
export const byteText = (size: number): string => (size < 1024 ? say("{size} B", { size }) : size < 1024 * 1024 ? say("{size} KB", { size: tenth(size / 1024) }) : say("{size} MB", { size: tenth(size / 1024 / 1024) }));

/** The reasons a request got no answer, as the engine names them; any other word is shown as it came. */
const CELL_ERRORS: Readonly<Record<string, string>> = { timeout: msg("timeout"), tls: msg("tls"), connection: msg("connection"), protocol: msg("protocol") };
export const errorText = (error: string): string => (Object.hasOwn(CELL_ERRORS, error) ? say(CELL_ERRORS[error]!) : error);

/** What a cell says in a few words: "200 · 412 B", or why there is no status. */
export function cellText(cell: AccessCell): string {
  if (cell.outcome === "not_sent") return "—";
  if (cell.status === 0) return cell.error ? errorText(cell.error) : say("no answer");
  return cell.outcome === "allowed" || cell.outcome === "soft_denied" ? `${cell.status} · ${byteText(cell.bytes)}` : String(cell.status);
}

/** What a cell says in full, for its tooltip and for a screen reader. `outcome` is the screen's own word for the cell's outcome, where it has one. */
export function cellTitle(who: string, cell: AccessCell, outcome: string = say(OUTCOME_LABEL[cell.outcome])): string {
  const name = who === ANONYMOUS ? say("No credentials") : say("The session of {who}", { who });
  const parts = [outcome];
  if (cell.status) parts.push(`HTTP ${cell.status}`);
  if (cell.outcome === "allowed") parts.push(`${byteText(cell.bytes)}, ${say(SAME_LABEL[cell.same])}`);
  if (cell.error) parts.push(errorText(cell.error));
  return say("{name}: {details}", { name, details: parts.join(", ") });
}

/** The column's heading: the identity as the tester labelled it. */
export const identityLabel = (who: string): string => (who === ANONYMOUS ? say("No credentials") : who);

/** The original request's status and size, for the first column. */
export function originalText(row: AccessRow): string {
  return `${row.original.status} · ${byteText(row.original.bytes)}`;
}

export interface AccessFilter { level: "all" | "suspicious" | AccessLevel; handedOver: boolean; query: string }
export const NO_ACCESS_FILTER: AccessFilter = { level: "all", handedOver: false, query: "" };

/** The rows a filter keeps, in the order the engine ranked them. "Suspicious" is high and medium. */
export function filterRows(rows: readonly AccessRow[], filter: AccessFilter): AccessRow[] {
  const needle = filter.query.trim().toLowerCase();
  return rows.filter(row => {
    if (filter.level === "suspicious" ? row.level !== "high" && row.level !== "medium" : filter.level !== "all" && row.level !== filter.level) return false;
    if (filter.handedOver && !row.handedOver) return false;
    return !needle || `${row.method} ${row.route} ${row.url}`.toLowerCase().includes(needle);
  });
}

const routeCount = (n: number): string => (n === 1 ? say("1 route") : say("{count} routes", { count: formatNumber(n) }));
const identityCount = (n: number): string => (n === 1 ? say("1 identity") : say("{count} identities", { count: formatNumber(n) }));
const requestCount = (n: number): string => (n === 1 ? say("1 request") : say("{count} requests", { count: formatNumber(n) }));
const rowCount = (n: number): string => (n === 1 ? say("1 row") : say("{count} rows", { count: formatNumber(n) }));

/** The line above the table: how many routes were replayed, as how many identities, and how many rows look wrong. */
export function matrixSummary(matrix: AccessMatrix): string {
  const { routes, requests, high, medium } = matrix.counts;
  const handed = matrix.rows.filter(row => row.handedOver).length;
  const counts = {
    routes: routeCount(routes), identities: identityCount(matrix.identities.length), requests: requestCount(requests),
    high: formatNumber(high), medium: formatNumber(medium),
  };
  return handed
    ? say("{routes} replayed as {identities} ({requests}): {high} rated high, {medium} medium, {rows} handed to the validator.", { ...counts, rows: rowCount(handed) })
    : say("{routes} replayed as {identities} ({requests}): {high} rated high, {medium} medium.", counts);
}

/** What the tab says when there is no table to show. */
export function emptyAccessText(matrix: AccessMatrix | undefined, live: boolean): string {
  if (!matrix) {
    return live
      ? say("The platform replays the run's requests as the other identities when testing ends. Nothing is replayed while the run works.")
      : say("This run did not make an access matrix: it ran before the matrix existed, or it ended before testing finished.");
  }
  if (matrix.state === "skipped") return say("Nothing was replayed: {reason}.", { reason: matrix.summary || say("the matrix could not be made") });
  return say("The run's requests were read and none of them was fit to be replayed as another identity (see below for what was left out).");
}

/** Why requests of the run were not replayed: what they were, as a phrase that a count follows. */
export const LEFT_OUT_TEXT: Record<string, string> = {
  no_credential: msg("Sent with no credentials, so there is no identity to replay them as"),
  not_success: msg("Not answered with a success"),
  method: msg("A method the sweep does not replay (a write on an engagement that does not allow destructive tests, or a DELETE)"),
  static: msg("Files a browser loads (scripts, styles, images)"),
  public: msg("Pages that are public by nature (a login page, a health check, the documentation)"),
  action: msg("Looked like an action (a sign-out, a delete, a payment, a confirmation)"),
  payload: msg("Looked like an attack payload, not a request to replay"),
  address: msg("An address that could not be replayed"),
  write_body: msg("Writes whose body was cut, masked or too large to replay"),
  duplicate: msg("Another address of a route already in the matrix"),
  over_limit: msg("Beyond the number of rows one sweep replays"),
};

/** One line for each reason, the most numerous first: the phrase, a colon and how many requests of the run it was. */
export function leftOutLines(matrix: AccessMatrix): string[] {
  return Object.entries(matrix.leftOut).sort((a, b) => b[1] - a[1]).map(([reason, number]) => say("{text}: {count}", {
    text: Object.hasOwn(LEFT_OUT_TEXT, reason) ? say(LEFT_OUT_TEXT[reason]!) : say("Left out ({reason})", { reason }),
    count: formatNumber(number),
  }));
}

export const ACCESS_NOTES: readonly string[] = [
  msg("The platform replays a request a test account sent with the sessions the tester saved and with no credentials, through the same proxy as the rest of the run, so the scope, the pacing and the marker apply. Only GET, HEAD and OPTIONS are replayed unless the engagement allows destructive tests, and a DELETE never is."),
  msg("A rating is a suspicion that ranks the rows. It is not a verdict: the platform does not know who owns an object, a public page answers everyone alike, and a body that changes on every request never equals itself. Rows rated high or medium are handed to the independent validator, which replays them with fresh requests and decides."),
];

/** The path of the route that serves the matrix. */
export const accessPath = (engagementId: string, runId: string): string => `/api/pentests/${encodeURIComponent(engagementId)}/runs/${encodeURIComponent(runId)}/access-matrix`;
