import { z } from "zod";
import { isNamedAuthorizer } from "./authorizer";
import { fill, msg, say } from "./i18n-mark";
import { MAX_DENY_RULES, MAX_DENY_RULE_LENGTH, denyMatch, parseDenyList, type DenyRule } from "./deny";
import { wildcardScopeError } from "./scope";

/**
 * The library of saved scopes and clients.
 *
 * A saved scope is a RECORD of what somebody agreed to have tested: a name, the person who authorized it, the day, a
 * reference and a note on where the written permission is kept, the hosts, domains and ranges it covers, and what is
 * excluded. A client is the company the scopes belong to. They are kept on this machine like pentests are
 * (src/core/scope-library.ts), and nothing is synchronized anywhere.
 *
 * A saved scope never stands for consent. Using one in the new pentest assistant fills in targets, excluded hosts and, where
 * they are still empty, the authorizer's name and the reference; it never ticks a box, never skips the dialog that asks
 * again, and never reaches the engine. The pentest keeps its own copy of what it was given, so editing or deleting a saved
 * scope later changes nothing about a pentest that exists. What a saved scope can do is NARROW what a pentest may be
 * created with: a pentest made from one must stay inside its hosts and ranges, and an expired scope cannot be used.
 *
 * The hosts are written the way excluded hosts are (src/shared/deny.ts), so one grammar serves both:
 *   host      app.example.com                  that name only
 *   suffix    *.example.com                    that name and everything under it
 *   address   203.0.113.5                      one address
 *   range     203.0.113.0/24                   every address in the range (a boundary: a range is not a target)
 * A host, a suffix or an address may end in :port, and then only that port is covered.
 */

/** The same shape as a pentest's id: what the files are named and what the routes accept. */
export const LIBRARY_ID = /^[a-f0-9-]{36}$/;
/** How many clients and how many scopes the library holds. */
export const MAX_LIBRARY_ITEMS = 500;
/** The widest range a saved scope may name: an authorization for more than this is not one a person can have given. */
export const WIDEST_V4_PREFIX = 8;
export const WIDEST_V6_PREFIX = 32;

/* ── Days ── */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether the text is a real calendar day written as YYYY-MM-DD (2026-02-30 is not). */
export function isDay(value: string): boolean {
  const match = DAY.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** The day on this computer's clock, as YYYY-MM-DD. */
export function localDay(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

const dayText = (message: string) => z.string().trim().refine(isDay, message);

/* ── What is stored and what a person fills in ── */

export const clientInputSchema = z.object({
  name: z.string().trim().min(1, msg("Name the client.")).max(120),
  /** A contact, a contract number, anything the tester should remember. */
  notes: z.string().trim().max(2000).default(""),
}).strict();
export type ClientInput = z.input<typeof clientInputSchema>;
export const clientPatchSchema = clientInputSchema.partial().strict();

const entries = z.array(z.string().max(MAX_DENY_RULE_LENGTH)).max(MAX_DENY_RULES, fill(msg("A scope can't list more than {count} entries."), { count: MAX_DENY_RULES }));

export const scopeInputSchema = z.object({
  name: z.string().trim().min(1, msg("Name the scope.")).max(120),
  /** The client the scope belongs to; null for a scope that belongs to none. */
  clientId: z.string().regex(LIBRARY_ID, msg("That client is not valid.")).nullable().default(null),
  /** Who gave permission. Required: a saved scope with nobody behind it is not a record of an authorization. */
  authorizedBy: z.string().trim().max(200).refine(isNamedAuthorizer, msg("Name who authorized this scope.")),
  /** The day the permission was given. */
  authorizedOn: dayText(msg("The date of the authorization must be a date written as YYYY-MM-DD.")),
  /** The last day the permission holds; none for a permission with no end. */
  validUntil: dayText(msg("The end date must be a date written as YYYY-MM-DD.")).nullable().default(null),
  /** A contract, a ticket or an email subject: how to find the permission again. */
  reference: z.string().trim().max(200).default(""),
  /** Where the written permission is kept, in words. OmniWarrant keeps no file: this is a note for people. */
  proof: z.string().trim().max(2000).default(""),
  /** The hosts, domains, addresses and ranges the permission covers. */
  include: entries.default([]),
  /** What must never be reached even inside the above: copied into a pentest's excluded hosts. */
  exclude: entries.default([]),
  notes: z.string().trim().max(2000).default(""),
}).strict().superRefine((value, context) => {
  const problem = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  if (value.validUntil !== null && isDay(value.validUntil) && isDay(value.authorizedOn) && value.validUntil < value.authorizedOn) {
    problem("validUntil", msg("The end date can't be before the day the permission was given."));
  }
  const included = value.include.length ? includeError(value.include) : msg("List at least one host, domain, address or range the permission covers.");
  if (included) problem("include", included);
  const parsed = parseDenyList(value.exclude);
  if (parsed.error !== undefined) problem("exclude", parsed.error);
});
export type ScopeInput = z.input<typeof scopeInputSchema>;
export const scopePatchSchema = z.object({
  name: z.string(), clientId: z.string().nullable(), authorizedBy: z.string(), authorizedOn: z.string(), validUntil: z.string().nullable(),
  reference: z.string(), proof: z.string(), include: z.array(z.string()), exclude: z.array(z.string()), notes: z.string(),
}).partial().strict();
export type ScopePatch = z.infer<typeof scopePatchSchema>;

/** A saved client, as it is kept and as the dashboard receives it. */
export interface Client {
  id: string;
  name: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

/** A saved scope, as it is kept and as the dashboard receives it. Its hosts are in the normalized form of src/shared/deny.ts. */
export interface Scope {
  id: string;
  name: string;
  clientId: string | null;
  authorizedBy: string;
  authorizedOn: string;
  validUntil: string | null;
  reference: string;
  proof: string;
  include: string[];
  exclude: string[];
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryResponse { clients: Client[]; scopes: Scope[] }
export interface ClientsResponse { clients: Client[] }

/** The client a pentest was set up for, as the pentest keeps it: the name is the one the library had at the time. */
export interface ClientRef { id: string; name: string }
/** The saved scope a pentest was set up from. Provenance only: the pentest's own scope and authorization are what count. */
export interface SavedScopeRef { id: string; name: string; authorizedOn: string }

/* ── The hosts of a scope ── */

/**
 * Why a list of hosts cannot stand as what a scope covers, or undefined. Each entry is read as an excluded host is, and then held to
 * what an authorization can reasonably be: no wildcard on a whole top-level domain or public suffix (*.com, *.co.uk), no range wider
 * than /8 (IPv4) or /32 (IPv6).
 */
export function includeError(list: readonly string[]): string | undefined {
  const parsed = parseDenyList(list);
  if (parsed.error !== undefined) return parsed.error;
  for (const entry of list) {
    const wildcard = wildcardScopeError(entry);
    if (wildcard) return wildcard;
  }
  for (const rule of parsed.rules) {
    const prefix = rangePrefix(rule);
    if (prefix === undefined) continue;
    if (prefix < (rule.version === 4 ? WIDEST_V4_PREFIX : WIDEST_V6_PREFIX)) {
      return fill(msg("\"{range}\" is too wide to be an authorized range, so it can't be used. A range must be /{v4} or narrower (IPv4), or /{v6} or narrower (IPv6). List the hosts you were given instead."), { range: rule.text, v4: WIDEST_V4_PREFIX, v6: WIDEST_V6_PREFIX });
    }
  }
  return undefined;
}

/** The length of a range's prefix (the 24 of 203.0.113.0/24), or undefined for anything that is not a range. */
function rangePrefix(rule: DenyRule): number | undefined {
  if (rule.kind !== "range") return undefined;
  const hostBits = (rule.last - rule.first + 1n).toString(2).length - 1;
  return (rule.version === 4 ? 32 : 128) - hostBits;
}

/** The entries of a list in the form that is stored: lower case, in their shortest written form, each once. Throws when one cannot be read. */
export function normalizeEntries(list: readonly string[]): string[] {
  const parsed = parseDenyList(list);
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return parsed.rules.map(rule => rule.text);
}

/** What a person typed or pasted into a list of hosts: separated by commas, spaces or line breaks. */
export const splitEntries = (text: string): string[] => text.split(/[\s,]+/).map(item => item.trim()).filter(Boolean);

/** The rules of a stored list. An entry that cannot be read covers nothing: for what a scope includes, skipping is the strict way. */
function rulesOf(list: readonly string[]): DenyRule[] {
  return list.flatMap(entry => {
    const parsed = parseDenyList([entry]);
    return parsed.error === undefined ? parsed.rules : [];
  });
}

/**
 * Whether a scope entry of a pentest (a host, host:port, *.domain or *.domain:port) is entirely inside what a saved scope covers.
 * A host is inside when a name, a suffix, an address or a range of the scope covers it on that port. A wildcard is inside only when a
 * suffix of the scope covers the whole domain (a host entry of the scope does not cover the domain's subdomains). An entry with no
 * port means every port, and only an entry of the scope with no port covers that. Names are never resolved: a name is inside because
 * the scope names it, never because of the address it points to.
 */
export function entryInside(entry: string, covered: readonly DenyRule[]): boolean {
  const text = entry.trim().toLowerCase();
  const wildcard = text.startsWith("*.");
  const body = wildcard ? text.slice(2) : text;
  const colon = body.lastIndexOf(":");
  const hasPort = colon !== -1 && /^\d{1,5}$/.test(body.slice(colon + 1));
  const name = (hasPort ? body.slice(0, colon) : body).replace(/\.+$/, "");
  const port = hasPort ? Number(body.slice(colon + 1)) : null;
  if (!name) return false;
  if (!wildcard) return denyMatch(name, port, covered) !== undefined;
  return covered.some(rule => rule.kind === "suffix" && (rule.port === null || rule.port === port) && (name === rule.name || name.endsWith(`.${rule.name}`)));
}

/** The entries of a pentest's scope that a saved scope's hosts do not cover, in the order given. */
export function entriesOutside(include: readonly string[], scopeEntries: readonly string[]): string[] {
  const covered = rulesOf(include);
  return scopeEntries.filter(entry => !entryInside(entry, covered));
}

/* ── Using a scope ── */

export type ScopeStatus = "current" | "expired";

/** A scope is expired once its end date is before today. One with no end date never expires. */
export function scopeStatus(scope: Pick<Scope, "validUntil">, today: string): ScopeStatus {
  return scope.validUntil !== null && scope.validUntil < today ? "expired" : "current";
}

const quoted = (items: readonly string[]) => {
  const list = items.slice(0, 4).map(item => `"${item.slice(0, 80)}"`).join(", ");
  return items.length > 4 ? say("{list} and {count} more", { list, count: items.length - 4 }) : list;
};

/**
 * Why a pentest cannot be set up from this saved scope, as a sentence for the person, or undefined: the scope has expired, or an
 * entry of the pentest's scope lies outside what the scope covers. The wording keeps "can't": the dashboard server turns messages like
 * this into a 400. Nothing here is consent, and nothing here can widen a pentest: it only ever refuses.
 */
export function scopeUseProblem(scope: Pick<Scope, "name" | "validUntil" | "include">, scopeEntries: readonly string[], today: string): string | undefined {
  if (scopeStatus(scope, today) === "expired") {
    return say("The saved scope \"{name}\" expired on {date}, so it can't be used. Renew its date in Scope after checking that the permission still holds.", { name: scope.name, date: String(scope.validUntil) });
  }
  const outside = entriesOutside(scope.include, scopeEntries);
  if (outside.length) {
    return outside.length === 1
      ? say("{list} is outside the saved scope \"{name}\", so a pentest can't be set up from it with that host. Remove it, or start without the saved scope.", { list: quoted(outside), name: scope.name })
      : say("{list} are outside the saved scope \"{name}\", so a pentest can't be set up from it with those hosts. Remove them, or start without the saved scope.", { list: quoted(outside), name: scope.name });
  }
  return undefined;
}

/* ── Finding one ── */

/** The name of a scope's client, or undefined for a scope with none (or one that was deleted). */
export function clientNameOf(scope: Pick<Scope, "clientId">, clients: readonly Pick<Client, "id" | "name">[]): string | undefined {
  return scope.clientId === null ? undefined : clients.find(client => client.id === scope.clientId)?.name;
}

/** "all" shows every scope, "none" the ones without a client, anything else is a client's id. */
export type ClientFilter = "all" | "none" | (string & {});

/**
 * The scopes that match a search and a client filter. The search looks in the name, the client, who authorized it, the reference, the hosts and the
 * notes, every word of it, in any order. Newest authorization first, then by name, so that the same library always reads the same.
 */
export function filterScopes(scopes: readonly Scope[], clients: readonly Pick<Client, "id" | "name">[], filter: { query?: string; client?: ClientFilter } = {}): Scope[] {
  const words = (filter.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const client = filter.client ?? "all";
  return scopes
    .filter(scope => client === "all" || (client === "none" ? clientNameOf(scope, clients) === undefined : scope.clientId === client))
    .filter(scope => {
      if (!words.length) return true;
      const text = [scope.name, clientNameOf(scope, clients) ?? "", scope.authorizedBy, scope.reference, scope.notes, ...scope.include].join("\n").toLowerCase();
      return words.every(word => text.includes(word));
    })
    .sort((a, b) => b.authorizedOn.localeCompare(a.authorizedOn) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
