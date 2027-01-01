import { z } from "zod";
import { msg } from "./i18n-mark";
import { MAX_DENY_RULES, MAX_DENY_RULE_LENGTH, denyMatch, parseDenyList, type DenyRule } from "./deny";

/**
 * Importing the output of a scan the owner already ran (nmap, httpx, ffuf, nuclei), or a file that describes an API (OpenAPI, Postman,
 * HAR), as leads for a pentest.
 *
 * The output is read by code on this machine, once, when the person imports it (src/harnesses/pentest/scan-import.ts). It is never put
 * in a model's context as it is, and nothing here starts a scanner: OmniWarrant runs no other scanning engine, it only reads what one
 * already wrote. What the code keeps is a short list of leads, each of one of three kinds:
 *
 *   url      a web address a scan reached (httpx, ffuf, or a web port that nmap found open)
 *   service  a port nmap found open that is not a web port (the sandbox reaches web services only, so this is information)
 *   match    something a nuclei template matched
 *
 * A lead is where to look and never a finding: it carries no proof, nothing in this feature can turn one into a finding, and the
 * severity a nuclei template claims stays a claim beside it. What the target or the scanner wrote in words (a banner, a title, a
 * template's name) is kept only in `text`, short, on one line, and is shown only inside quotes.
 *
 * A host that the engagement's scope does not cover, or that the owner excluded, is set aside when the file is read: it is counted,
 * a few of its names are kept to show, and it is never stored, never given to the engine and never tested. The scope check is the
 * egress proxy's own rule (engine/docker/egress_proxy.py `allowed`), written again; the cases both run are in
 * src/harnesses/pentest/engine/tests/lead_scope_cases.json. The proxy still refuses a request to such a host whatever a lead says.
 */

export const SCAN_FORMATS = ["nmap-xml", "httpx-jsonl", "ffuf-json", "nuclei-jsonl", "openapi", "postman-json", "har-json"] as const;
export type ScanFormat = (typeof SCAN_FORMATS)[number];

export const SCAN_FORMAT_LABELS: Record<ScanFormat, string> = {
  "nmap-xml": msg("nmap (XML, from -oX)"),
  "httpx-jsonl": msg("httpx (JSON lines, from -json)"),
  "ffuf-json": msg("ffuf (JSON, from -of json)"),
  "nuclei-jsonl": msg("nuclei (JSON lines, from -jsonl)"),
  openapi: msg("OpenAPI or Swagger (JSON or YAML)"),
  "postman-json": msg("Postman collection (JSON)"),
  "har-json": msg("HAR (requests saved from a browser)"),
};

/** The file: a bigger one is refused, and a file that grows while it is read is read no further than this. */
export const MAX_SCAN_FILE_BYTES = 256 * 1024 * 1024;
/** A file that describes an API is read whole, so it has a lower limit. */
export const MAX_API_FILE_BYTES = 32 * 1024 * 1024;
/** The records of a file that are read (a record is a host, a line or a result). The rest are counted and left unread. */
export const MAX_SCAN_RECORDS = 50_000;
/** A line of a JSON lines file, or a result of an ffuf file, that is longer is skipped and counted. */
export const MAX_SCAN_LINE_BYTES = 64 * 1024;
/** The leads one pentest keeps, over all its imports. */
export const MAX_KEPT_LEADS = 50_000;
/** The leads one run is given. The rest stay on record and are counted, with the reason. */
export const MAX_RUN_LEADS = 2_000;
/** The longest one piece of target-written text is kept, and the most pieces a lead holds. */
export const MAX_TEXT_CHARS = 200;
export const MAX_TEXT_FIELDS = 6;
/** The longest web address a lead keeps. */
export const MAX_LEAD_URL = 1024;
/** How many names of the hosts that were set aside are kept to be shown. */
export const MAX_DROPPED_SAMPLE = 8;

export type LeadKind = "url" | "service" | "match";
export const CLAIMED_SEVERITIES = ["info", "low", "medium", "high", "critical", "unknown"] as const;
export type ClaimedSeverity = (typeof CLAIMED_SEVERITIES)[number];

/** One lead, as it is kept and as the engine takes it (engine/src/ph4/imported_leads.py). */
export interface ImportedLead {
  /** What makes two sightings one lead: the kind, the tool, and the place. Importing a file again changes nothing. */
  key: string;
  kind: LeadKind;
  source: ScanFormat;
  /** Lower case: a host name, or an address without brackets. */
  host: string;
  port: number;
  /** The address to look at, without credentials, query or fragment. For kinds url and match when the scan gave one. */
  url?: string;
  protocol?: "tcp" | "udp" | "sctp";
  /** The status a request got when the scan sent it, or the length it answered with: what the scan saw, not what is true now. */
  status?: number;
  length?: number;
  /** The nuclei template that matched (a plain identifier), and the severity it claims, which nobody checked. */
  template?: string;
  severity?: ClaimedSeverity;
  /** Words the target or the scanner wrote, by name: title, server, product, version, service, name, matcher, extracted... Quoted whenever shown. */
  text?: Record<string, string>;
  /** The imports that saw it (their short ids): removing an import removes the leads that no other import saw. */
  from?: string[];
}

export interface ScanImportCounts {
  /** Records read, up to the cap. */
  records: number;
  /** Records that could not be read: not the format, no usable address, a field of the wrong kind. */
  unreadable: number;
  /** Lines (or results) longer than 64 KiB, skipped. */
  oversizedLines: number;
  /** Records past the cap of 50,000, counted and not read. */
  overCap: number;
  /** The file was cut short, or it ended in the middle of a record, or it had more than the cap. What was read before is kept. */
  truncated: boolean;
  /** Leads the file gave inside the scope, once each: the same lead twice in a file counts once and the second in `duplicates`. */
  kept: number;
  duplicates: number;
  /** Hosts the scope does not cover, and hosts the owner excluded: each counted once however many leads it had. */
  outOfScopeHosts: number;
  excludedHosts: number;
  /** The leads that were set aside with them. */
  droppedLeads: number;
  /** A few of their names, as the file wrote them (cleaned of control characters, short), only to be shown as text. */
  droppedSample: string[];
}

export const emptyCounts = (): ScanImportCounts => ({
  records: 0, unreadable: 0, oversizedLines: 0, overCap: 0, truncated: false, kept: 0, duplicates: 0,
  outOfScopeHosts: 0, excludedHosts: 0, droppedLeads: 0, droppedSample: [],
});

/** What reading a file said, for the dashboard. Nothing is stored by a check. */
export interface ScanImportSummary {
  format: ScanFormat;
  /** The file's name, not its folders. */
  fileName: string;
  bytes: number;
  counts: ScanImportCounts;
  byKind: Record<LeadKind, number>;
  /** The first few leads that were kept, for the person to see what the file gave. */
  sample: ImportedLead[];
}

/** One import kept for a pentest. */
export interface ScanImportRecord {
  /** Eight hexadecimal characters. */
  id: string;
  at: string;
  format: ScanFormat;
  fileName: string;
  bytes: number;
  /** SHA-256 of the file's bytes: the same file imported again is recognised and changes nothing. */
  sha256: string;
  counts: ScanImportCounts;
  /** Leads this import added to what the pentest held, and leads it shared with an earlier import. */
  added: number;
  existing: number;
  /** Leads of this import that the pentest could not keep because it holds the most it keeps. */
  notKept?: number;
}

export interface ScanImportList {
  imports: ScanImportRecord[];
  leads: number;
  byKind: Record<LeadKind, number>;
}

export interface ScanImportResult {
  record: ScanImportRecord;
  /** True when the same file (the same bytes) was imported before: nothing was added. */
  repeated: boolean;
  leads: number;
}

/** What a run is given of the imports, as the engine's engagement file carries it (engine/src/ph4/imported_leads.py). */
export interface RunLeads {
  leads: Omit<ImportedLead, "key" | "from">[];
  imports: { format: ScanFormat; file: string; kept: number }[];
  /** Leads this pentest holds that were left out of this run: outside the scope as it stands now, excluded, or past the most a run is given. */
  outOfScope: number;
  excluded: number;
  notSent: number;
}

/* ── The requests ── */

const absolutePath = (value: string) => /^(\/|[A-Za-z]:[\\/])/.test(value);
/**
 * A path that names another machine (\\host\share, //host/share) or a device (\\.\pipe): reading it would open a connection from this one.
 * Windows reads / and \ as the same separator, so any two of them in front count, in either order (/\host\share is \\host\share).
 */
export const isNetworkPath = (value: string): boolean => /^[\\/]{2}/.test(value);
const formatChoice = z.enum(["auto", ...SCAN_FORMATS]);
const scopeEntry = z.string().trim().min(1).max(253).regex(/^(\*\.)?[a-z0-9.-]+(:\d{1,5})?$/i, msg("Scope entries are host or host:port names."));

export const NETWORK_PATH = msg("Network paths are not read. Copy the file to this machine and give its local path.");

/** Importing into a pentest: the file's full path on this machine, and which tool wrote it ("auto" reads it from the file). */
export const scanImportSchema = z.object({
  path: z.string().trim().min(1, msg("Give the full path of the file.")).max(4096).refine(value => !isNetworkPath(value), NETWORK_PATH).refine(absolutePath, msg("Give the full path of the file.")).refine(value => !value.includes("\0"), msg("That path is not valid.")),
  format: formatChoice.default("auto"),
}).strict();
export type ScanImportRequest = z.input<typeof scanImportSchema>;

/** Checking a file against a scope that is not saved yet (the new pentest assistant): nothing is stored. */
export const scanImportCheckSchema = scanImportSchema.extend({
  scope: z.array(scopeEntry).min(1, msg("Add a target first: the scan is read against the scope.")).max(50),
  /** The target's address, for a file of an API that gives only paths. */
  base: z.string().max(MAX_LEAD_URL).optional(),
  deny: z.array(z.string().max(MAX_DENY_RULE_LENGTH)).max(MAX_DENY_RULES).default([]),
}).strict();
export type ScanImportCheckRequest = z.input<typeof scanImportCheckSchema>;

/* ── The scope, as the egress proxy reads it ── */

/**
 * Whether the proxy lets a request to this host and port through, by the scope alone (egress_proxy.py `allowed`, with `parse_allow`):
 * an entry is a name or `*.suffix`, with or without a port; an entry with a port covers that port only.
 */
export function scopeAllows(host: string, port: number, scope: readonly string[]): boolean {
  const name = host.trim().toLowerCase().replace(/\.+$/, "");
  for (const raw of scope) {
    const item = raw.trim().toLowerCase();
    if (!item) continue;
    let pattern = item;
    let entryPort: number | undefined;
    // One colon is "name:port"; more than one is an address written whole.
    if (item.split(":").length - 1 === 1) {
      const colon = item.lastIndexOf(":");
      const head = item.slice(0, colon), tail = item.slice(colon + 1);
      if (head) { pattern = head; entryPort = /^\d+$/.test(tail) ? Number(tail) : undefined; }
    }
    if (entryPort !== undefined && entryPort !== port) continue;
    if (pattern === name || (pattern.startsWith("*.") && name.endsWith(pattern.slice(1)))) return true;
  }
  return false;
}

export type HostVerdict = "inside" | "outside" | "excluded";

/** The scope first, then the owner's exclusions, which win: a host the scope covers and the owner excluded is "excluded". */
export function hostVerdict(host: string, port: number, scope: readonly string[], deny: readonly DenyRule[]): HostVerdict {
  if (!scopeAllows(host, port, scope)) return "outside";
  return denyMatch(host, port, deny) ? "excluded" : "inside";
}

/** The owner's exclusions as rules; an entry that cannot be read is an error, never skipped (src/shared/deny.ts). */
export function denyRules(entries: readonly string[]): DenyRule[] {
  const parsed = parseDenyList([...entries]);
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return parsed.rules;
}

/* ── Words a file wrote ── */

/** Control, format and separator characters: line breaks, zero-width marks, bidirectional overrides and the invisible "tag" characters. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u{E0000}-\u{E007F}]/gu;

/**
 * A word of the target's or the scanner's as one short line: invisible and control characters become a space, runs of spaces become one, and
 * the text is cut at `limit` characters. What is kept is still text another party wrote: it is shown inside quotes and never in a sentence.
 */
export function cleanText(value: unknown, limit = MAX_TEXT_CHARS): string {
  if (typeof value !== "string") return "";
  return value.replace(INVISIBLE, " ").replace(/\s+/g, " ").trim().slice(0, limit);
}

/** A name of a host or an address as the scope reads it, or undefined when it is neither. */
export function cleanHost(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!text || text.length > 253) return undefined;
  if (text.includes(":")) {
    // An address of the second kind: let the URL reader judge it, so what is kept is what a request would use.
    if (!/^[0-9a-f:.]+$/.test(text)) return undefined;
    try { return new URL(`http://[${text}]/`).hostname.replace(/^\[|\]$/g, ""); } catch { return undefined; }
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(text)) {
    const octets = text.split(".").map(Number);
    return octets.every(octet => octet <= 255) && text.split(".").every(part => part === String(Number(part))) ? text : undefined;
  }
  // A name, not a partly written address: tools read "127.1" and "1.2.3" in different ways (src/shared/deny.ts refuses them too).
  if (/^[0-9]+$/.test(text.slice(text.lastIndexOf(".") + 1))) return undefined;
  return /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/.test(text) && text.split(".").every(label => label.length <= 63) ? text : undefined;
}

export interface WebAddress {
  /** scheme://host[:port]/path with no credentials, query or fragment. */
  url: string;
  host: string;
  port: number;
  https: boolean;
}

/** An http or https address as a lead keeps it, or undefined for anything else (a file, a script, a broken address, one that is too long). */
export function webAddress(raw: unknown): WebAddress | undefined {
  if (typeof raw !== "string" || raw.length > MAX_LEAD_URL * 2) return undefined;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return undefined; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const host = cleanHost(url.hostname);
  if (!host) return undefined;
  const https = url.protocol === "https:";
  const port = url.port ? Number(url.port) : https ? 443 : 80;
  const shown = host.includes(":") ? `[${host}]` : host;
  // A part of an API's path that stands for a value ("/users/{id}") stays readable.
  const path = url.pathname.replace(/%7B/gi, "{").replace(/%7D/gi, "}");
  const text = `${url.protocol}//${shown}${url.port ? `:${url.port}` : ""}${path}`;
  return text.length > MAX_LEAD_URL ? undefined : { url: text, host, port, https };
}

/** What makes two sightings one lead. */
export function leadKey(lead: Pick<ImportedLead, "kind" | "source" | "host" | "port" | "url" | "protocol" | "template" | "text">): string {
  const where = lead.url ?? `${lead.host}:${lead.port}`;
  if (lead.kind === "service") return `service|${lead.source}|${lead.host}|${lead.protocol ?? "tcp"}|${lead.port}`;
  if (lead.kind === "match") return `match|${lead.source}|${lead.template ?? ""}|${where}|${lead.text?.matcher ?? ""}`;
  // One address of an API takes several methods, each its own place to test.
  return `url|${lead.source}|${where}${lead.text?.method ? `|${lead.text.method}` : ""}`;
}

export const LEAD_KINDS: readonly LeadKind[] = ["url", "service", "match"];
export const emptyByKind = (): Record<LeadKind, number> => ({ url: 0, service: 0, match: 0 });

/** Reads a lead back from a file this program wrote or from the request body of a hand-over: anything that is not a lead is left out. */
export function readLead(value: unknown): ImportedLead | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  const kind = LEAD_KINDS.find(candidate => candidate === item.kind);
  const source = SCAN_FORMATS.find(candidate => candidate === item.source);
  const host = cleanHost(item.host);
  const port = typeof item.port === "number" && Number.isInteger(item.port) && item.port >= 0 && item.port <= 65535 ? item.port : undefined;
  if (!kind || !source || !host || port === undefined) return undefined;
  const web = item.url === undefined ? undefined : webAddress(item.url);
  if (item.url !== undefined && !web) return undefined;
  const text: Record<string, string> = {};
  if (item.text && typeof item.text === "object" && !Array.isArray(item.text)) {
    for (const [name, word] of Object.entries(item.text as Record<string, unknown>).slice(0, MAX_TEXT_FIELDS)) {
      const clean = cleanText(word);
      if (clean && /^[a-z]{1,20}$/.test(name)) text[name] = clean;
    }
  }
  const count = (field: unknown) => (typeof field === "number" && Number.isInteger(field) && field >= 0 && field <= 2 ** 40 ? field : undefined);
  const protocol = (["tcp", "udp", "sctp"] as const).find(candidate => candidate === item.protocol);
  const severity = CLAIMED_SEVERITIES.find(candidate => candidate === item.severity);
  const template = typeof item.template === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(item.template) ? item.template : undefined;
  const status = count(item.status), length = count(item.length);
  const from = Array.isArray(item.from) ? item.from.filter((id): id is string => typeof id === "string" && /^[0-9a-f]{8}$/.test(id)).slice(0, 50) : undefined;
  const lead: ImportedLead = {
    key: "", kind, source, host, port,
    ...(web ? { url: web.url } : {}), ...(protocol ? { protocol } : {}),
    ...(status !== undefined && status <= 999 ? { status } : {}), ...(length !== undefined ? { length } : {}),
    ...(template ? { template } : {}), ...(severity && kind === "match" ? { severity } : {}),
    ...(Object.keys(text).length ? { text } : {}),
    ...(from?.length ? { from } : {}),
  };
  lead.key = leadKey(lead);
  return lead;
}
