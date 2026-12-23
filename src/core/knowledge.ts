import cweFile from "../harnesses/pentest/engine/src/ph4/assets/knowledge/cwe.json";
import wstgFile from "../harnesses/pentest/engine/src/ph4/assets/knowledge/wstg.json";
import extraFile from "../harnesses/pentest/engine/src/ph4/assets/knowledge/cwe-extra-ids.json";
import aliasFile from "../harnesses/pentest/engine/src/ph4/assets/knowledge/cwe-aliases.json";
import { cweUrl, type CweInfo } from "../shared/knowledge";

/**
 * The embedded CWE and OWASP WSTG catalogues, as the pentest engine reads them (the engine's own reader is
 * src/harnesses/pentest/engine/src/ph4/knowledge.py; both read the same files and run the same cases, in
 * src/harnesses/pentest/engine/tests/cwe_cases.json). Where the files come from and their licences are in the README
 * beside them. Nothing here reads the network or sends anything: the data is part of the program.
 *
 * It does three things: check the CWE a model wrote in a finding (`vetCwe`), say what to show beside a finding's CWE
 * (`cweInfo`), and answer the Assistant's read-only knowledge_lookup tool (`lookupKnowledge`).
 */

export const knowledgeSources = ["cwe", "wstg"] as const;
export type KnowledgeSource = typeof knowledgeSources[number];
export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 20;
export const MAX_QUERY = 200;

export interface KnowledgeEntry {
  id: string;
  name: string;
  category?: string[];
  status?: string;
  description?: string;
  truncated?: boolean;
  url: string;
}
/** The answer to one lookup. The names are the engine's, so the tester and the Assistant read the same shape. */
export interface KnowledgeAnswer {
  source: KnowledgeSource;
  query: string;
  total: number;
  matches: KnowledgeEntry[];
  source_info: { title: string; license: string; retrieved_at: string };
  /** For a real CWE the snapshot leaves out: it has no name here, and this gives its page. */
  note?: string;
}

/** A lookup that cannot be answered, or a catalogue file that cannot be read. The message says why. */
export class KnowledgeError extends Error {}

interface RawSource { source: string; title: string; license: string; retrieved_at: string; entries: KnowledgeEntry[] }
/** The four files of the pack, as parsed. Tests pass damaged ones. */
export interface KnowledgeFiles { cwe: unknown; wstg: unknown; extra: unknown; aliases: unknown }

interface Source { title: string; license: string; retrievedAt: string; entries: KnowledgeEntry[]; byId: Map<string, number> }
export interface Catalogue {
  sources: Record<KnowledgeSource, Source>;
  /** Real CWE numbers the snapshot leaves out (categories, a few weaknesses): accepted and linked, with no name. */
  extraIds: ReadonlySet<number>;
  /** Common names for CWE entries, by their words. */
  aliases: ReadonlyMap<string, readonly number[]>;
}

// "CWE-79", "cwe 79", "CWE:079", "CWE_79", "cwe79", "CWE\u201379". The first such number in the text counts, so "CWE-79 / CWE-80" is
// CWE-79 and not a number made of both. Seven digits or more is not a CWE number.
const PREFIXED = /cwe[ \t_:#.\-\u2010-\u2015]*([0-9]{1,6})(?![0-9])/i;
const BARE = /^[ \t\r\n]*([0-9]{1,6})[ \t\r\n]*$/;
// A whole query that is only an id, with or without the prefix.
const ID_ONLY = /^[ \t\r\n]*(?:cwe[ \t_:#.\-\u2010-\u2015]*)?([0-9]{1,6})[ \t\r\n]*$/i;

/** The CWE number written in `text`, or undefined when it holds none. 0 is returned as 0: it means "no CWE". */
export function normalizeCwe(text: unknown): number | undefined {
  const value = text === null || text === undefined ? "" : String(text);
  const found = PREFIXED.exec(value) ?? BARE.exec(value);
  return found ? Number.parseInt(found[1]!, 10) : undefined;
}

/** Lower case, with every run of anything but letters and digits turned into one space. */
const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function entriesOf(raw: unknown, name: KnowledgeSource): RawSource {
  const file = raw as Partial<RawSource> | null;
  if (!file || typeof file !== "object" || file.source !== name) throw new KnowledgeError(`${name}.json does not declare source '${name}'`);
  if (!Array.isArray(file.entries) || !file.entries.length) throw new KnowledgeError(`${name}.json has no entries`);
  return file as RawSource;
}

/** Read and check the pack. A malformed file is a build error, so it throws. */
export function loadCatalogue(files: KnowledgeFiles): Catalogue {
  const sources = {} as Record<KnowledgeSource, Source>;
  for (const name of knowledgeSources) {
    const file = entriesOf(files[name], name);
    const byId = new Map<string, number>();
    file.entries.forEach((entry, index) => {
      if (!entry || typeof entry !== "object" || !String(entry.id ?? "").trim() || !String(entry.name ?? "").trim()) throw new KnowledgeError(`${name}.json has an entry without an id or a name`);
      const id = String(entry.id).trim().toUpperCase();
      if (byId.has(id)) throw new KnowledgeError(`${name}.json lists ${id} twice`);
      if (name === "cwe" && !/^CWE-[0-9]{1,6}$/.test(id)) throw new KnowledgeError(`${name}.json has ${id}, which is not a CWE id`);
      byId.set(id, index);
    });
    sources[name] = { title: String(file.title || name), license: String(file.license || ""), retrievedAt: String(file.retrieved_at || ""), entries: file.entries, byId };
  }
  const ids = (files.extra as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || !ids.every(item => Number.isInteger(item) && item > 0)) throw new KnowledgeError("cwe-extra-ids.json must hold a list of positive numbers");
  const table = (files.aliases as { aliases?: unknown } | null)?.aliases;
  if (!table || typeof table !== "object" || !Object.keys(table).length) throw new KnowledgeError("cwe-aliases.json must hold a table of aliases");
  const aliases = new Map<string, readonly number[]>();
  for (const [name, numbers] of Object.entries(table as Record<string, unknown>)) {
    if (!name || name !== words(name)) throw new KnowledgeError(`cwe-aliases.json has '${name}', which is not written in lower case words`);
    if (!Array.isArray(numbers) || !numbers.length || !numbers.every(item => Number.isInteger(item))) throw new KnowledgeError(`cwe-aliases.json: '${name}' must point at a list of CWE numbers`);
    for (const number of numbers as number[]) if (!sources.cwe.byId.has(`CWE-${number}`)) throw new KnowledgeError(`cwe-aliases.json: '${name}' points at CWE-${number}, which cwe.json does not have`);
    aliases.set(name, numbers as number[]);
  }
  return { sources, extraIds: new Set(ids as number[]), aliases };
}

let loaded: Catalogue | undefined;
/** The embedded catalogue, read once. */
export function catalogue(): Catalogue {
  return loaded ??= loadCatalogue({ cwe: cweFile, wstg: wstgFile, extra: extraFile, aliases: aliasFile });
}

/* ── Checking the CWE a model wrote ─────────────────────────────────────── */

/** What the catalogue says about a CWE a model gave. See CweInfo for the four statuses. */
export interface CweVetting { cwe: string; status: CweInfo["status"]; name?: string; url?: string; claimed?: string }

/** Check a CWE the way a model wrote it. Never throws and never rejects a finding: it only says what it can name. */
export function vetCwe(text: unknown, book: Catalogue = catalogue()): CweVetting {
  const number = normalizeCwe(text);
  if (!number) return { cwe: "CWE-0", status: "none" };
  const entry = book.sources.cwe.entries[book.sources.cwe.byId.get(`CWE-${number}`) ?? -1];
  if (entry) return { cwe: `CWE-${number}`, status: "known", name: entry.name, url: cweUrl(number) };
  if (book.extraIds.has(number)) return { cwe: `CWE-${number}`, status: "listed", url: cweUrl(number) };
  return { cwe: "CWE-0", status: "unrecognised", claimed: `CWE-${number}` };
}

/**
 * What to show beside a finding's CWE, from what it records. `claimed` is the number a finding kept when it was not a CWE
 * (its `cwe` is then CWE-0). A finding saved before the check can still hold such a number as its `cwe`: that shows as
 * unrecognised too, and is not changed.
 */
export function cweInfo(cwe: string, claimed?: string, book: Catalogue = catalogue()): CweInfo {
  const vetting = vetCwe(cwe, book);
  if (vetting.status === "known") return { id: vetting.cwe, status: "known", name: vetting.name, url: vetting.url };
  if (vetting.status === "listed") return { id: vetting.cwe, status: "listed", url: vetting.url };
  if (vetting.status === "unrecognised") return { id: vetting.claimed!, status: "unrecognised", claimed: vetting.claimed };
  const kept = claimed && /^CWE-[0-9]{1,6}$/.test(claimed) ? claimed : undefined;
  return kept ? { id: "CWE-0", status: "unrecognised", claimed: kept } : { id: "CWE-0", status: "none" };
}

/* ── Looking things up ──────────────────────────────────────────────────── */

/** CWE-79 before CWE-1004: by the number in the id, then by the id. */
function order(id: string): [number, string] {
  const digits = /([0-9]+)$/.exec(id);
  return [digits && id.toUpperCase().startsWith("CWE-") ? Number.parseInt(digits[1]!, 10) : 0, id];
}
const compare = (a: [number, string], b: [number, string]) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

/** An entry as the tool shows it: the fields that have something in them. */
function shown(entry: KnowledgeEntry): KnowledgeEntry {
  return Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== null && value !== undefined && value !== "" && value !== false && !(Array.isArray(value) && !value.length))) as unknown as KnowledgeEntry;
}

/** The CWE numbers whose common name is the query (score 10) or is inside it (8): "blind sql injection" is CWE-89. */
function named(book: Catalogue, text: string): Map<number, number> {
  const query = words(text), found = new Map<number, number>();
  for (const [name, numbers] of book.aliases) {
    const score = name === query ? 10 : ` ${query} `.includes(` ${name} `) ? 8 : 0;
    for (const number of numbers) if (score > (found.get(number) ?? 0)) found.set(number, score);
  }
  return found;
}

/**
 * Search one catalogue. `query` is an id (CWE-639, WSTG-ATHZ-04, or just 639) or keywords that must all appear; an id
 * answers with that entry alone. `limit` is 5 unless given, and never more than 20. Throws a KnowledgeError that says what
 * is wrong with the call.
 */
export function lookupKnowledge(source: string, query: string, limit?: number, book: Catalogue = catalogue()): KnowledgeAnswer {
  const key = String(source ?? "").trim().toLowerCase();
  if (!(knowledgeSources as readonly string[]).includes(key)) throw new KnowledgeError(`unknown source '${String(source).slice(0, 40)}'; use one of: ${knowledgeSources.join(", ")}`);
  const kind = key as KnowledgeSource, found = book.sources[kind];
  const text = String(query ?? "").split(/\s+/).filter(Boolean).join(" ");
  if (!text) throw new KnowledgeError("query is required");
  if (text.length > MAX_QUERY) throw new KnowledgeError(`query is too long: ${MAX_QUERY} characters at most`);
  const size = !Number.isInteger(limit) || limit! <= 0 ? DEFAULT_LIMIT : Math.min(limit!, MAX_LIMIT);
  const answer: KnowledgeAnswer = { source: kind, query: text, total: 0, matches: [], source_info: { title: found.title, license: found.license, retrieved_at: found.retrievedAt } };
  // An id, written any way ("CWE-79", "cwe 79", "79"), is looked up by number; anything else is searched as words.
  const idNumber = kind === "cwe" ? ID_ONLY.exec(text) : null;
  const number = idNumber ? Number.parseInt(idNumber[1]!, 10) : undefined;
  const index = found.byId.get(number !== undefined ? `CWE-${number}` : text.toUpperCase());
  if (index !== undefined) return { ...answer, total: 1, matches: [shown(found.entries[index]!)] };
  if (number !== undefined && book.extraIds.has(number)) {
    return { ...answer, note: `CWE-${number} is a real CWE that the embedded snapshot leaves out, so it has no name here. Its page is ${cweUrl(number)}` };
  }
  const tokens = text.toLowerCase().split(" "), lowered = text.toLowerCase();
  const scored = new Map<string, { score: number; entry: KnowledgeEntry }>();
  for (const entry of found.entries) {
    const haystack = [entry.id, entry.name, (entry.category ?? []).join(" "), entry.status ?? "", entry.description ?? ""].join(" ").toLowerCase();
    if (!tokens.every(token => haystack.includes(token))) continue;
    let score = 1;
    const name = entry.name.toLowerCase(), id = entry.id.toLowerCase();
    if (name.startsWith(lowered)) score += 4;
    else if (name.includes(lowered)) score += 3;
    if (id.startsWith(lowered)) score += 2;
    scored.set(entry.id, { score, entry });
  }
  if (kind === "cwe") {
    // A name people use for a weakness ("sql injection", "idor") ranks first, even when the entry's own words differ.
    for (const [alias, score] of named(book, text)) {
      const entry = found.entries[found.byId.get(`CWE-${alias}`)!]!;
      scored.set(entry.id, { score: Math.max(score, scored.get(entry.id)?.score ?? 0), entry });
    }
  }
  const hits = [...scored.values()].sort((a, b) => b.score - a.score || compare(order(a.entry.id), order(b.entry.id)));
  return { ...answer, total: hits.length, matches: hits.slice(0, size).map(hit => shown(hit.entry)) };
}
