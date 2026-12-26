/*
 * The requests and responses a run keeps as evidence of its findings (the engine's exchanges.py), as the dashboard reads them.
 *
 * A proven finding links up to five exchanges of its proof-of-concept runs: what the script really sent and what the target
 * answered, as the egress proxy saw it, with the credentials masked and the SHA-256 of the two stored files. The files live in
 * the run's folder (evidence/<id>/request.http, response.http, manifest.json); the links live in the finding of report.json
 * (`linked_traffic`). Everything here is plain data and pure functions, so that the screen and the tests share them.
 *
 * Phase one captures plain-http requests only. An https request goes through the proxy as a tunnel whose content OmniWarrant
 * cannot read without breaking the encryption: the finding says how many there were (`traffic_note`) and links none of them.
 */

import { identityKindOf, type IdentityKind } from "./exchange-compare";
import { formatNumber, msg, say } from "./i18n-mark";

export const EXCHANGE_ROLES = ["baseline", "proof", "control"] as const;
export type ExchangeRole = (typeof EXCHANGE_ROLES)[number];

/** What each role means, in the words the screen and the report use. */
export const ROLE_MEANING: Record<ExchangeRole, string> = {
  baseline: msg("An earlier request of the attack run to the same route: how the target answers without the attack"),
  proof: msg("The request of the attack run that the script judged: the target's answer shows the effect"),
  control: msg("The nearest legitimate request, in the control run: the same check must fail on it"),
};

/** The engine's exchange identifiers: "x-" and ten hexadecimal digits. Nothing else is ever a folder name under evidence/. */
export const EXCHANGE_ID = /^x-[0-9a-f]{10}$/;
/** The most exchanges one finding links. */
export const MAX_LINKED = 5;

/** One link of a finding, as report.json writes it. */
export interface PentestLinkedExchange {
  exchange: string;
  role: ExchangeRole;
  /** Which run of the script sent it. */
  run: "attack" | "control" | "";
  method: string;
  url: string;
  status: number;
  request_sha256: string;
  response_sha256: string;
  /** Whose request it was, as the engine worked it out from the credentials it carried (absent from a report written before it did). */
  identity?: string;
  identity_kind?: IdentityKind;
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const text = (value: unknown, limit = 2000) => (typeof value === "string" ? value.slice(0, limit) : "");
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The links a finding carries, read defensively: report.json is a file on disk. A link whose exchange is not an exchange
 * identifier, or whose role is not one of the three, is dropped; no more than MAX_LINKED are kept, and an exchange only once.
 */
export function readLinkedTraffic(value: unknown): PentestLinkedExchange[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const links: PentestLinkedExchange[] = [];
  for (const item of value) {
    const entry = record(item);
    const exchange = text(entry.exchange, 20), role = entry.role;
    if (!EXCHANGE_ID.test(exchange) || !(EXCHANGE_ROLES as readonly unknown[]).includes(role) || seen.has(exchange)) continue;
    seen.add(exchange);
    links.push({
      exchange, role: role as ExchangeRole, run: entry.run === "attack" || entry.run === "control" ? entry.run : "",
      method: text(entry.method, 16), url: text(entry.url), status: typeof entry.status === "number" && Number.isFinite(entry.status) ? entry.status : 0,
      request_sha256: SHA256.test(text(entry.request_sha256, 64)) ? text(entry.request_sha256, 64) : "",
      response_sha256: SHA256.test(text(entry.response_sha256, 64)) ? text(entry.response_sha256, 64) : "",
      ...(text(entry.identity, 120) ? { identity: text(entry.identity, 120), identity_kind: identityKindOf(entry) } : {}),
    });
    if (links.length === MAX_LINKED) break;
  }
  return links;
}

/** A report finding with its links read defensively (and `traffic_note` kept only when it is text). */
export function withLinkedTraffic<T extends object>(finding: T): T & { linked_traffic?: PentestLinkedExchange[]; traffic_note?: string } {
  const { linked_traffic: links, traffic_note: note, ...rest } = finding as T & { linked_traffic?: unknown; traffic_note?: unknown };
  const kept = readLinkedTraffic(links);
  return { ...(rest as T), ...(kept.length ? { linked_traffic: kept } : {}), ...(typeof note === "string" && note ? { traffic_note: note.slice(0, 1000) } : {}) };
}

/** What a finding says about its linked traffic when it has none: why, or nothing when the run captured no traffic at all. */
export function linkedTrafficStatus(finding: { linked_traffic?: PentestLinkedExchange[]; traffic_note?: string; poc?: { status?: string } }): "linked" | "none-with-reason" | "none" {
  if (finding.linked_traffic?.length) return "linked";
  return finding.traffic_note ? "none-with-reason" : "none";
}

/** One exchange as the Traffic tab lists it. */
export interface PentestExchange {
  id: string;
  /** ISO time the proxy saw the request. */
  at: string;
  run: "attack" | "control";
  method: string;
  host: string;
  path: string;
  url: string;
  status: number;
  contentType: string;
  /** The size of the request's body and of the whole response, on the wire (the stored files may hold less). */
  requestBytes: number;
  responseBytes: number;
  /**
   * Whose request it was, from the credentials it carried: a test account's label, "Anonymous" (it carried none of an account's: the
   * headers the owner asked every request to carry do not count) or "Unknown" (one nobody owns).
   */
  identity: string;
  identityKind: IdentityKind;
  /** How the account was told: a credential the engagement holds, the session its login returned, or its password in the request. */
  identityVia?: "credential" | "login" | "password";
  /** False when a file of the exchange is missing or is not the one that was hashed when it was written. */
  verified: boolean;
  /** The findings of the run that link this exchange, and as which role. */
  links: { finding: string; role: ExchangeRole }[];
}

/** One side of an exchange for the viewer: the stored message, masked again, and what is known of it. */
export interface PentestExchangeMessage {
  /** The message as stored (head, blank line, body), with the credentials masked once more. Line breaks are as written (CRLF). */
  text: string;
  sha256: string;
  /** The size of the stored file. */
  bytes: number;
  /** The size of the body on the wire, whatever was stored of it. */
  bodyBytes: number;
  /** The body was cut when it was stored: what follows what is shown is unknown. */
  truncated: boolean;
  /** Places where a credential was masked when it was stored. */
  masked: number;
  /** What was done to the body to store it (decoded, joined from chunks, not text and not stored). */
  notes: string[];
}

export interface PentestExchangeDetail extends PentestExchange {
  request: PentestExchangeMessage;
  response: PentestExchangeMessage;
  /** What went wrong when the files were checked against the manifest. Empty when `verified`. */
  problems: string[];
  /** The request as a curl command. Text only: nothing runs it. */
  curl: string;
}

export interface PentestRunTraffic {
  exchanges: PentestExchange[];
  /** The run's own account of what it could not capture: the https connections it opened, from its findings' notes. */
  notes: string[];
}

// -------------------------------------------------------------------------------------------------- reading a message

export interface HttpMessage {
  startLine: string;
  headers: { name: string; value: string }[];
  body: string;
}

/** A stored request or response taken apart. Both CRLF and LF are read as a line break. A message with no blank line has no body. */
export function parseMessage(source: string): HttpMessage {
  const end = source.search(/\r?\n\r?\n/);
  const head = end === -1 ? source : source.slice(0, end);
  const body = end === -1 ? "" : source.slice(end).replace(/^\r?\n\r?\n/, "");
  const [startLine = "", ...lines] = head.split(/\r?\n/);
  const headers = lines.flatMap(line => {
    const colon = line.indexOf(":");
    return colon > 0 ? [{ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() }] : [];
  });
  return { startLine, headers, body };
}

/** The headers curl sets itself or that describe the connection and not the request. */
const NOT_ASKED = new Set(["host", "content-length", "connection", "proxy-connection", "transfer-encoding", "expect"]);

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * The request as a curl command, to read and to copy. This only builds text: nothing in OmniWarrant runs it. The headers are
 * the stored ones (the traffic marker included, which the target's owner uses to recognise the test), and the credentials are
 * the masked ones, so each `[redacted]` has to be filled in by whoever runs it. A body that was cut when it was stored is
 * sent as far as it goes, and the command says so.
 */
export function curlFor(request: HttpMessage, url: string, options: { truncated?: boolean } = {}): string {
  const method = (request.startLine.split(" ")[0] ?? "GET").toUpperCase();
  const parts = ["curl"];
  if (method === "HEAD") parts.push("-I");
  else if (method !== "GET") parts.push("-X", method.replace(/[^A-Z]/g, "") || "GET");
  for (const header of request.headers) if (!NOT_ASKED.has(header.name.toLowerCase())) parts.push("-H", quote(`${header.name}: ${header.value}`));
  if (request.body) parts.push("--data-raw", quote(request.body));
  parts.push(quote(url));
  const notes = [
    ...(`${request.headers.map(header => header.value).join("")}${request.body}${url}`.includes("[redacted]")
      ? ["# Credentials were masked when this request was stored: replace each [redacted] with a real value before running it."] : []),
    ...(options.truncated ? ["# The body was cut when it was stored: this sends only the part that was kept."] : []),
  ];
  return [...notes, parts.join(" ")].join("\n");
}

// -------------------------------------------------------------------------------------------------- the tab's list

export type StatusClass = "2xx" | "3xx" | "4xx" | "5xx" | "none";

export function statusClass(status: number): StatusClass {
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status >= 400 && status < 500) return "4xx";
  if (status >= 500 && status < 600) return "5xx";
  return "none";
}

export interface TrafficFilter {
  /** Words that must all be found in the row (its URL, method, status, identity, type, id, or the findings and roles that link it). */
  query: string;
  role: ExchangeRole | "all" | "unlinked";
  run: "all" | "attack" | "control";
  status: StatusClass | "all";
  method: string;
  /** Whose request: an account, nobody (no credential) or somebody unknown (a credential no account owns). */
  identity: IdentityKind | "all";
}

export const NO_FILTER: TrafficFilter = { query: "", role: "all", run: "all", status: "all", method: "all", identity: "all" };

const haystack = (row: PentestExchange) => [row.url, row.method, String(row.status), row.identity, row.contentType, row.id, row.run,
  ...row.links.flatMap(link => [link.finding, link.role])].join("\n").toLowerCase();

/** The rows that pass every filter, in the order they came. */
export function filterExchanges<T extends PentestExchange>(rows: readonly T[], filter: TrafficFilter): T[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (filter.run !== "all" && row.run !== filter.run) return false;
    if (filter.method !== "all" && row.method !== filter.method) return false;
    if (filter.identity !== "all" && row.identityKind !== filter.identity) return false;
    if (filter.status !== "all" && statusClass(row.status) !== filter.status) return false;
    if (filter.role === "unlinked" ? row.links.length > 0 : filter.role !== "all" && !row.links.some(link => link.role === filter.role)) return false;
    if (!words.length) return true;
    const text = haystack(row);
    return words.every(word => text.includes(word));
  });
}

/** One page of rows (counting pages from 1; a page past the end is the last one). */
export function pageOf<T>(rows: readonly T[], page: number, size: number): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / Math.max(1, size)));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { rows: rows.slice((current - 1) * size, current * size), page: current, pages };
}

/** The methods the rows use, for the filter's choices. */
export function methodsOf(rows: readonly PentestExchange[]): string[] {
  return [...new Set(rows.map(row => row.method))].sort();
}

/** A fixed number of decimals, as the page's language writes it. */
const decimals = (value: number, digits: number): string => formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });

/** A size as a person reads it. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return say("{size} B", { size: bytes });
  if (bytes < 1024 * 1024) return say("{size} KB", { size: decimals(bytes / 1024, bytes < 10 * 1024 ? 1 : 0) });
  return say("{size} MB", { size: decimals(bytes / (1024 * 1024), 1) });
}
