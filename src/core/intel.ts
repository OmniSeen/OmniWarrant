import { createHash } from "node:crypto";
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { readJsonLimited } from "../providers/bounded-json";
import { spellHiddenCharacters } from "../shared/hidden-text";
import { MAX_INTEL_RESULTS, parseIntelQuery, type IntelAnswer, type IntelQuery, type IntelVulnerability, type PackagesAnswer, type PackageVersion } from "../shared/intel";
import { isOutboundRefusal } from "../shared/outbound";
import { atomicJson, privateDirectory, readRegular } from "./files";
import { maskShapes } from "./sarif-redaction";

/*
 * Vulnerability lookups, asked from the person's computer. The pentest sandbox never reaches these sources: it asks the host
 * through the run's own folder (src/harnesses/pentest/runner.ts), and nothing widens its scope or its proxy's list of hosts.
 *
 * The sources are fixed, public and need no account: the NVD CVE API, CISA's Known Exploited Vulnerabilities catalogue,
 * FIRST's EPSS, OSV and GitHub's advisory database. Lookups are off until the person switches them on in Settings. What
 * is sent is the identifier that parseIntelQuery accepts and nothing else (an optional NVD key goes to NVD only). Every
 * request goes through the gate under "vuln-lookup", so it is on the record and strict offline mode refuses it. Answers
 * are cached on this machine.
 */

export const INTEL_SOURCES = {
  nvd: "https://services.nvd.nist.gov/rest/json/cves/2.0",
  kev: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
  epss: "https://api.first.org/data/v1/epss",
  osv: "https://api.osv.dev/v1",
  github: "https://api.github.com/advisories",
} as const;

export const INTEL_OFF = "Vulnerability lookups are off. Turn them on in Settings, under Tools.";
export const INTEL_CACHE_FOLDER = "intel-cache";

const HOUR = 3_600_000;
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const CACHE_FILES = 300;
const CACHE_BYTES = 200 * 1024 * 1024;
const NVD_PAGE = 500;
/** OSV takes up to a thousand queries at once; and the most records an audit reads in full. */
const OSV_BATCH = 500, MAX_DETAILS = 250;
/** NVD allows 5 requests in 30 seconds without a key and 50 with one. */
const NVD_WINDOW_MS = 30_000;
const EPSS_BATCH = 80;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export interface IntelOptions {
  home: string;
  /** The gate's way out for "vuln-lookup" (src/core/outbound.ts). */
  send: Fetcher;
  /** Read at each lookup: lookups are off unless this says true. */
  enabled: () => Promise<boolean>;
  apiKey?: () => Promise<string | undefined>;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface LookupOptions {
  signal?: AbortSignal;
  /** Names of places that must not leave with a lookup, such as the hosts of a pentest's scope. */
  forbidden?: readonly string[];
  /** Exact secrets that must not leave with a lookup: account names, passwords, header values, keys. */
  secrets?: readonly string[];
}

class SourceError extends Error {}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** A source's text as one line, with anything invisible spelled out: advisory text is written by strangers. */
const word = (value: unknown, max = 200): string => typeof value === "string" ? spellHiddenCharacters(value.replace(/\s+/g, " ").trim()).slice(0, max) : "";
const link = (value: unknown): string => typeof value === "string" && /^https?:\/\/[^\s"'<>]{1,300}$/.test(value) ? value : "";
const CVE_ID = /^CVE-\d{4}-\d{4,7}$/;
const day = (value: unknown): string | undefined => /^\d{4}-\d{2}-\d{2}/.exec(word(value, 40))?.[0];

const PRERELEASE = new Set(["alpha", "beta", "rc", "pre", "preview", "dev", "snapshot", "milestone", "nightly"]);
/** Whether a version with more parts than the other is later than it (1), earlier (-1) or the same (0). */
const tail = (parts: string[], from: number): number => PRERELEASE.has(parts[from]!) ? -1 : /^\d+$/.test(parts[from]!) && parts.slice(from).every(part => /^0+$/.test(part)) ? 0 : 1;

/** Orders two version numbers as people write them: 2.4.9 < 2.4.10, 1.0.0-rc1 < 1.0.0 < 1.0.0a, 2.17 = 2.17.0. */
export function compareVersions(a: string, b: string): number {
  const split = (value: string) => value.toLowerCase().replace(/^v(?=\d)/, "").match(/\d+|[a-z]+/g) ?? [];
  const x = split(a), y = split(b);
  for (let index = 0; index < Math.max(x.length, y.length); index++) {
    const left = x[index], right = y[index];
    if (left === right) continue;
    if (left === undefined) return 0 - tail(y, index);
    if (right === undefined) return tail(x, index);
    const leftNumber = /^\d/.test(left), rightNumber = /^\d/.test(right);
    if (leftNumber && rightNumber) { const difference = Number(left) - Number(right); if (difference) return Math.sign(difference); continue; }
    if (leftNumber !== rightNumber) return leftNumber ? 1 : -1;
    if (PRERELEASE.has(left) !== PRERELEASE.has(right)) return PRERELEASE.has(left) ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

interface CpeMatch { vulnerable: boolean; vendor: string; product: string; version: string; from?: string; fromExcluded?: string; to?: string; toExcluded?: string }

function cpeMatches(cve: Record<string, unknown>): CpeMatch[] {
  return list(cve.configurations).flatMap(configuration => list(record(configuration).nodes)).flatMap(node => list(record(node).cpeMatch)).map(item => {
    const match = record(item);
    const parts = word(match.criteria, 400).split(":");
    const bound = (name: string) => word(match[name], 60) || undefined;
    return {
      vulnerable: match.vulnerable === true, vendor: parts[3] ?? "", product: parts[4] ?? "", version: parts[5] ?? "*",
      from: bound("versionStartIncluding"), fromExcluded: bound("versionStartExcluding"), to: bound("versionEndIncluding"), toExcluded: bound("versionEndExcluding"),
    };
  });
}

/** The ways a product name is spelled in a CPE: "apache http server" is vendor apache, product http_server. */
function sameProduct(match: CpeMatch, name: string): boolean {
  const plain = (value: string) => value.toLowerCase().replace(/[ _.\\-]/g, "");
  const wanted = plain(name);
  return plain(match.product) === wanted || plain(`${match.vendor}${match.product}`) === wanted;
}

function affects(match: CpeMatch, version: string): boolean {
  if (!match.vulnerable) return false;
  if (!version) return true;
  if (match.version !== "*" && match.version !== "-") return compareVersions(match.version, version) === 0;
  if (match.from && compareVersions(version, match.from) < 0) return false;
  if (match.fromExcluded && compareVersions(version, match.fromExcluded) <= 0) return false;
  if (match.to && compareVersions(version, match.to) > 0) return false;
  if (match.toExcluded && compareVersions(version, match.toExcluded) >= 0) return false;
  return match.version === "*" || !!(match.from || match.fromExcluded || match.to || match.toExcluded);
}

function range(match: CpeMatch): string {
  const bounds = [match.from && `>= ${match.from}`, match.fromExcluded && `> ${match.fromExcluded}`, match.to && `<= ${match.to}`, match.toExcluded && `< ${match.toExcluded}`].filter(Boolean);
  const versions = bounds.length ? bounds.join(", ") : match.version === "*" || match.version === "-" ? "all versions" : match.version;
  return `${match.product} ${versions}`;
}

const unique = <T>(values: T[]): T[] => [...new Set(values)];

function emptyVulnerability(id: string): IntelVulnerability {
  return { id, aliases: [], summary: "", affected: [], fixed: [], references: [], sources: [] };
}

/** An NVD record. `match` narrows the affected ranges to the product asked about. */
function fromNvd(cve: Record<string, unknown>, match?: { name: string; version: string }): IntelVulnerability {
  const metrics = record(cve.metrics);
  const scored = ["cvssMetricV40", "cvssMetricV31", "cvssMetricV30", "cvssMetricV2"].flatMap(key => list(metrics[key]).map(record));
  const best = scored.find(item => item.type === "Primary") ?? scored[0];
  const data = record(best?.cvssData);
  const matches = cpeMatches(cve).filter(item => item.vulnerable && (!match || (sameProduct(item, match.name) && affects(item, match.version))));
  const description = list(cve.descriptions).map(record).find(item => item.lang === "en");
  const score = typeof data.baseScore === "number" ? data.baseScore : undefined;
  const severity = word(data.baseSeverity ?? best?.baseSeverity, 20).toUpperCase();
  return {
    id: word(cve.id, 30), aliases: [], summary: word(description?.value, 400),
    ...(severity ? { severity } : {}), ...(score !== undefined ? { cvss: score } : {}), ...(word(data.vectorString) ? { vector: word(data.vectorString) } : {}),
    ...(day(cve.published) ? { published: day(cve.published)! } : {}),
    affected: unique(matches.map(range)).slice(0, 6),
    fixed: unique(matches.flatMap(item => item.toExcluded ? [item.toExcluded] : [])).slice(0, 6),
    references: unique(list(cve.references).map(item => link(record(item).url)).filter(Boolean)).slice(0, 3),
    sources: ["NVD"],
  };
}

function fromGitHub(advisory: Record<string, unknown>): IntelVulnerability {
  const cve = word(advisory.cve_id, 30), ghsa = word(advisory.ghsa_id, 30);
  const affected = list(advisory.vulnerabilities).map(record);
  const cvss = record(advisory.cvss);
  const score = typeof cvss.score === "number" && cvss.score > 0 ? cvss.score : undefined;
  const severity = word(advisory.severity, 20).toUpperCase();
  return {
    id: cve || ghsa, aliases: cve && ghsa ? [ghsa] : [], summary: word(advisory.summary, 400),
    ...(severity && severity !== "UNKNOWN" ? { severity } : {}), ...(score !== undefined ? { cvss: score } : {}), ...(word(cvss.vector_string) ? { vector: word(cvss.vector_string) } : {}),
    ...(day(advisory.published_at) ? { published: day(advisory.published_at)! } : {}),
    affected: unique(affected.map(item => [word(record(item.package).name, 100), word(item.vulnerable_version_range, 100)].filter(Boolean).join(" "))).filter(Boolean).slice(0, 6),
    fixed: unique(affected.map(item => word(item.first_patched_version, 60) || word(record(item.first_patched_version).identifier, 60)).filter(Boolean)).slice(0, 6),
    references: [link(advisory.html_url)].filter(Boolean),
    sources: ["GitHub advisories"],
  };
}

function fromOsv(entry: Record<string, unknown>): IntelVulnerability {
  const id = word(entry.id, 60);
  const names = [id, ...list(entry.aliases).map(item => word(item, 60))].filter(Boolean);
  const cve = names.find(name => CVE_ID.test(name));
  const primary = cve ?? id;
  const affected = list(entry.affected).map(record);
  const events = affected.flatMap(item => list(item.ranges).map(record)).filter(item => item.type !== "GIT").flatMap(item => list(item.events).map(record));
  const severity = word(record(entry.database_specific).severity, 20).toUpperCase();
  const vector = word(list(entry.severity).map(record)[0]?.score);
  return {
    id: primary, aliases: unique(names.filter(name => name !== primary)).slice(0, 6), summary: word(entry.summary, 400) || word(entry.details, 400),
    ...(severity ? { severity: severity === "MODERATE" ? "MEDIUM" : severity } : {}), ...(vector ? { vector } : {}),
    ...(day(entry.published) ? { published: day(entry.published)! } : {}),
    affected: unique(affected.map(item => word(record(item.package).name, 100)).filter(Boolean)).slice(0, 6),
    fixed: unique(events.map(event => word(event.fixed, 60)).filter(Boolean)).slice(0, 6),
    references: unique(list(entry.references).map(item => link(record(item).url)).filter(Boolean)).slice(0, 3),
    sources: ["OSV"],
  };
}

/** One entry per vulnerability: sources that call it by different names are joined by any name they share. */
function merge(entries: IntelVulnerability[]): IntelVulnerability[] {
  const merged: IntelVulnerability[] = [];
  const byName = new Map<string, IntelVulnerability>();
  for (const entry of entries) {
    const names = [entry.id, ...entry.aliases].filter(Boolean);
    if (!names.length) continue;
    const found = names.map(name => byName.get(name)).find(Boolean);
    if (!found) {
      merged.push(entry);
      for (const name of names) byName.set(name, entry);
      continue;
    }
    const all = unique([found.id, ...found.aliases, ...names]);
    found.id = all.find(name => CVE_ID.test(name)) ?? found.id;
    found.aliases = all.filter(name => name !== found.id).slice(0, 6);
    found.summary ||= entry.summary;
    found.severity ??= entry.severity;
    found.cvss ??= entry.cvss;
    found.vector ??= entry.vector;
    found.published ??= entry.published;
    found.affected = unique([...found.affected, ...entry.affected]).slice(0, 8);
    found.fixed = unique([...found.fixed, ...entry.fixed]).slice(0, 8);
    found.references = unique([...found.references, ...entry.references]).slice(0, 4);
    found.sources = unique([...found.sources, ...entry.sources]);
    for (const name of all) byName.set(name, found);
  }
  return merged;
}

const pressing = (a: IntelVulnerability, b: IntelVulnerability) =>
  Number(!!b.exploited) - Number(!!a.exploited) || (b.epss ?? 0) - (a.epss ?? 0) || (b.cvss ?? 0) - (a.cvss ?? 0) || (b.published ?? "").localeCompare(a.published ?? "");

const sleepFor = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const abort = () => { clearTimeout(timer); reject(signal!.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
  signal?.addEventListener("abort", abort, { once: true });
});

/** What one lookup has asked and could not ask. */
class Trail {
  readonly asked: string[] = [];
  readonly notes: string[] = [];
  answered(source: string): void { if (!this.asked.includes(source)) this.asked.push(source); }
  note(text: string): void { if (!this.notes.includes(text)) this.notes.push(text); }
}

export class IntelService {
  private readonly nvdSent: number[] = [];
  private kevCatalog?: { at: number; entries: Map<string, NonNullable<IntelVulnerability["exploited"]>> };

  constructor(private readonly options: IntelOptions) {}

  private now(): number { return (this.options.now ?? Date.now)(); }

  async lookup(input: { kind?: unknown; name?: unknown; version?: unknown; ecosystem?: unknown }, options: LookupOptions = {}): Promise<IntelAnswer> {
    if (!(await this.options.enabled())) throw new Error(INTEL_OFF);
    const query = parseIntelQuery(input);
    this.refuseForbidden(query, options.forbidden, options.secrets);
    options.signal?.throwIfAborted();
    const trail = new Trail();
    const found = query.kind === "cve" ? await this.identifier(query, trail, options.signal)
      : query.kind === "product" ? await this.product(query, trail, options.signal)
      : await this.package(query, trail, options.signal);
    options.signal?.throwIfAborted();
    return { query, vulnerabilities: found.vulnerabilities.sort(pressing).slice(0, MAX_INTEL_RESULTS), total: found.total, asked: trail.asked, notes: trail.notes };
  }

  /**
   * Many exact package versions at once, for a code audit: OSV's batch query, then each record it names, with the CISA list.
   * What leaves is the same as for one package lookup, its name, version and ecosystem; nothing else of the project.
   */
  async packages(list_: readonly PackageVersion[], options: LookupOptions = {}): Promise<PackagesAnswer> {
    if (!(await this.options.enabled())) throw new Error(INTEL_OFF);
    const trail = new Trail();
    const queries = list_.map(item => {
      try {
        const query = parseIntelQuery({ kind: "package", ...item });
        this.refuseForbidden(query, options.forbidden, options.secrets);
        return query.version ? query : undefined;
      } catch { return undefined; }
    });
    const asked = queries.flatMap((query, index) => query ? [{ query, index }] : []);
    const ids = new Map<number, string[]>();
    for (let start = 0; start < asked.length; start += OSV_BATCH) {
      options.signal?.throwIfAborted();
      const part = asked.slice(start, start + OSV_BATCH);
      const body = JSON.stringify({ queries: part.map(({ query }) => ({ package: { name: query.name, ecosystem: query.ecosystem }, version: query.version })) });
      const answer = await this.ask("OSV", `${INTEL_SOURCES.osv}/querybatch`, { method: "POST", headers: { "Content-Type": "application/json" }, body }, 12 * HOUR, trail, options.signal);
      const results = list(record(answer).results);
      // A source that did not answer is not asked again for the rest.
      if (results.length !== part.length) break;
      part.forEach(({ index }, at) => {
        const result = record(results[at]);
        if (result.next_page_token) trail.note("OSV has more records than were read for some packages.");
        ids.set(index, list(result.vulns).map(item => word(record(item).id, 60)).filter(Boolean));
      });
    }
    const wanted = unique([...ids.values()].flat());
    if (wanted.length > MAX_DETAILS) trail.note(`Only ${MAX_DETAILS} of ${wanted.length} vulnerability records were read in full; the others are named by identifier only.`);
    const details = new Map<string, Record<string, unknown>>();
    const queue = wanted.slice(0, MAX_DETAILS);
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const entry = await this.ask("OSV", `${INTEL_SOURCES.osv}/vulns/${encodeURIComponent(id)}`, {}, 12 * HOUR, trail, options.signal);
        if (entry) details.set(id, record(entry));
      }
    }));
    const found: PackagesAnswer["found"] = list_.map(() => undefined);
    for (const [index, names] of ids) {
      const name = queries[index]!.name;
      // Only what the record says about this package: one record can cover several.
      found[index] = { total: 0, vulnerabilities: merge(names.map(id => {
        const entry = details.get(id);
        return entry ? fromOsv({ ...entry, affected: list(entry.affected).filter(item => record(record(item).package).name === name) }) : { ...emptyVulnerability(id), sources: ["OSV"] };
      })) };
    }
    const every = found.flatMap(item => item?.vulnerabilities ?? []);
    await this.markExploited(every, trail, options.signal);
    const kev = !every.some(entry => CVE_ID.test(entry.id)) || trail.asked.includes("CISA KEV");
    for (const item of found) if (item) {
      item.total = item.vulnerabilities.length;
      item.vulnerabilities = item.vulnerabilities.sort(pressing).slice(0, 10);
    }
    options.signal?.throwIfAborted();
    return { found, kev, notes: trail.notes };
  }

  /** A name that holds a secret, or one of the strings that must stay here, is never sent. */
  private refuseForbidden(query: IntelQuery, forbidden: readonly string[] = [], secrets: readonly string[] = []): void {
    const sent = [query.name, query.version].filter(Boolean);
    // Short values are left out: a password of four letters is part of any long enough word.
    const held = secrets.filter(secret => secret.length >= 6);
    if (sent.some(value => maskShapes(value) !== value || held.some(secret => value.includes(secret)))) throw new Error("That looks like a secret, so it was not sent anywhere.");
    // Only names that identify somewhere: a bare word such as a container called wordpress is also a product's name.
    const private_ = forbidden.map(value => value.toLowerCase().trim()).filter(value => value.length > 3 && /[.:]/.test(value));
    if (sent.some(value => private_.some(secret => value.toLowerCase().includes(secret)))) throw new Error("A lookup never names a target. Ask about the product or package, not the host.");
  }

  private async identifier(query: IntelQuery, trail: Trail, signal?: AbortSignal): Promise<{ vulnerabilities: IntelVulnerability[]; total: number }> {
    const ghsa = query.name.startsWith("GHSA-");
    const [advisories, osv] = await Promise.all([
      this.github(new URLSearchParams(ghsa ? { ghsa_id: query.name } : { cve_id: query.name }), trail, signal),
      this.ask("OSV", `${INTEL_SOURCES.osv}/vulns/${encodeURIComponent(query.name)}`, {}, 12 * HOUR, trail, signal),
    ]);
    const entries = [...advisories, ...(osv ? [fromOsv(record(osv))] : [])];
    const cve = ghsa ? entries.flatMap(entry => [entry.id, ...entry.aliases]).find(name => CVE_ID.test(name)) : query.name;
    if (cve) {
      const nvd = await this.nvd(new URLSearchParams({ cveId: cve }), trail, signal);
      entries.unshift(...list(nvd?.vulnerabilities).map(item => fromNvd(record(record(item).cve))));
    }
    const vulnerabilities = await this.enrich(merge(entries).slice(0, 5), trail, signal);
    if (!vulnerabilities.length) trail.note("No source that answered knows this identifier.");
    return { vulnerabilities, total: vulnerabilities.length };
  }

  private async product(query: IntelQuery, trail: Trail, signal?: AbortSignal): Promise<{ vulnerabilities: IntelVulnerability[]; total: number }> {
    const search = (start: number) => {
      const params = new URLSearchParams({ keywordSearch: query.name, resultsPerPage: String(NVD_PAGE), startIndex: String(start) });
      return this.nvd(params, trail, signal);
    };
    let page = await search(0);
    const matched = typeof page?.totalResults === "number" ? page.totalResults : 0;
    // NVD lists the oldest first, so a long answer is read from its end.
    if (matched > NVD_PAGE) {
      const newest = await search(matched - NVD_PAGE);
      if (newest) page = newest;
      trail.note(`NVD has ${matched} records that mention this name: only the newest ${NVD_PAGE} were checked.`);
    }
    const records = list(page?.vulnerabilities).map(item => record(record(item).cve)).filter(cve => cve.vulnStatus !== "Rejected");
    const match = { name: query.name, version: query.version };
    const affected = records.filter(cve => cpeMatches(cve).some(item => sameProduct(item, query.name) && affects(item, query.version)));
    const unlisted = records.filter(cve => !cpeMatches(cve).length).length;
    if (unlisted) trail.note(`${unlisted} recent record${unlisted === 1 ? "" : "s"} about this name list no affected versions yet, and ${unlisted === 1 ? "is" : "are"} left out.`);
    const all = await this.markExploited(affected.map(cve => fromNvd(cve, match)), trail, signal);
    const vulnerabilities = await this.addEpss(all.sort(pressing).slice(0, EPSS_BATCH), trail, signal);
    if (page && !all.length) trail.note(`NVD lists no known vulnerability for this product${query.version ? " and version" : ""} under this name. The product may be listed under another name.`);
    return { vulnerabilities, total: all.length };
  }

  private async package(query: IntelQuery, trail: Trail, signal?: AbortSignal): Promise<{ vulnerabilities: IntelVulnerability[]; total: number }> {
    const ecosystem = query.ecosystem as string;
    const github = ({ PyPI: "pip", "crates.io": "rust", Packagist: "composer", RubyGems: "rubygems", NuGet: "nuget", Maven: "maven", Go: "go", npm: "npm" } as Record<string, string>)[ecosystem]!;
    const body = JSON.stringify({ package: { name: query.name, ecosystem }, ...(query.version ? { version: query.version } : {}) });
    const [osv, advisories] = await Promise.all([
      this.ask("OSV", `${INTEL_SOURCES.osv}/query`, { method: "POST", headers: { "Content-Type": "application/json" }, body }, 12 * HOUR, trail, signal),
      this.github(new URLSearchParams({ ecosystem: github, affects: query.version ? `${query.name}@${query.version}` : query.name, per_page: "100" }), trail, signal),
    ]);
    if (record(osv).next_page_token) trail.note("OSV has more records than were read.");
    const all = await this.markExploited(merge([...list(record(osv).vulns).map(item => fromOsv(record(item))), ...advisories]), trail, signal);
    const vulnerabilities = await this.addEpss(all.sort(pressing).slice(0, EPSS_BATCH), trail, signal);
    if ((osv || advisories.length) && !all.length) trail.note(`No known vulnerability for this package${query.version ? " and version" : ""} in the sources that answered.`);
    return { vulnerabilities, total: all.length };
  }

  private async enrich(entries: IntelVulnerability[], trail: Trail, signal?: AbortSignal): Promise<IntelVulnerability[]> {
    return this.addEpss(await this.markExploited(entries, trail, signal), trail, signal);
  }

  private async markExploited(entries: IntelVulnerability[], trail: Trail, signal?: AbortSignal): Promise<IntelVulnerability[]> {
    if (!entries.some(entry => CVE_ID.test(entry.id))) return entries;
    const catalog = await this.kev(trail, signal);
    for (const entry of entries) {
      const known = catalog?.get(entry.id);
      if (known) { entry.exploited = known; entry.sources = unique([...entry.sources, "CISA KEV"]); }
    }
    return entries;
  }

  private async addEpss(entries: IntelVulnerability[], trail: Trail, signal?: AbortSignal): Promise<IntelVulnerability[]> {
    const ids = unique(entries.map(entry => entry.id).filter(id => CVE_ID.test(id))).sort().slice(0, EPSS_BATCH);
    if (!ids.length) return entries;
    const answer = await this.ask("FIRST EPSS", `${INTEL_SOURCES.epss}?cve=${ids.join(",")}`, {}, 24 * HOUR, trail, signal);
    const scores = new Map(list(record(answer).data).map(item => [word(record(item).cve, 30), record(item)]));
    for (const entry of entries) {
      const score = scores.get(entry.id);
      if (!score) continue;
      const epss = Number(score.epss), percentile = Number(score.percentile);
      if (Number.isFinite(epss)) entry.epss = epss;
      if (Number.isFinite(percentile)) entry.percentile = percentile;
    }
    return entries;
  }

  private async kev(trail: Trail, signal?: AbortSignal): Promise<Map<string, NonNullable<IntelVulnerability["exploited"]>> | undefined> {
    if (this.kevCatalog && this.now() - this.kevCatalog.at < 24 * HOUR) { trail.answered("CISA KEV"); return this.kevCatalog.entries; }
    const answer = await this.ask("CISA KEV", INTEL_SOURCES.kev, {}, 24 * HOUR, trail, signal);
    if (!answer) return this.kevCatalog?.entries;
    const entries = new Map(list(record(answer).vulnerabilities).map(record).map(item => [word(item.cveID, 30), {
      added: word(item.dateAdded, 10), ...(word(item.dueDate, 10) ? { due: word(item.dueDate, 10) } : {}),
      ransomware: item.knownRansomwareCampaignUse === "Known", ...(word(item.requiredAction, 300) ? { action: word(item.requiredAction, 300) } : {}),
    }]));
    this.kevCatalog = { at: this.now(), entries };
    return entries;
  }

  private async github(params: URLSearchParams, trail: Trail, signal?: AbortSignal): Promise<IntelVulnerability[]> {
    const answer = await this.ask("GitHub advisories", `${INTEL_SOURCES.github}?${params}`, { headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } }, 12 * HOUR, trail, signal);
    return list(answer).map(record).filter(item => !item.withdrawn_at).map(fromGitHub);
  }

  private async nvd(params: URLSearchParams, trail: Trail, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    const answer = await this.ask("NVD", `${INTEL_SOURCES.nvd}?${params}`, {}, 24 * HOUR, trail, signal, async init => {
      const key = await this.options.apiKey?.();
      await this.nvdTurn(key ? 45 : 5, signal);
      return key ? { ...init, headers: { ...(init.headers as Record<string, string>), apiKey: key } } : init;
    });
    return answer === undefined || answer === null ? undefined : record(answer);
  }

  private async nvdTurn(limit: number, signal?: AbortSignal): Promise<void> {
    for (;;) {
      const now = this.now();
      while (this.nvdSent.length && now - this.nvdSent[0]! >= NVD_WINDOW_MS) this.nvdSent.shift();
      if (this.nvdSent.length < limit) { this.nvdSent.push(now); return; }
      await (this.options.sleep ?? sleepFor)(NVD_WINDOW_MS - (now - this.nvdSent[0]!) + 50, signal);
    }
  }

  /**
   * One source's answer: from the cache while it is fresh, else asked for. null is "the source has no such record". undefined is
   * "it could not be asked", noted on the trail; an older cached answer is then used and dated.
   */
  private async ask(source: string, url: string, init: RequestInit, ttl: number, trail: Trail, signal: AbortSignal | undefined, prepare?: (init: RequestInit) => Promise<RequestInit>): Promise<unknown> {
    const folder = join(this.options.home, INTEL_CACHE_FOLDER);
    const file = join(folder, `${createHash("sha256").update(`${url}\n${typeof init.body === "string" ? init.body : ""}`).digest("hex")}.json`);
    let cached: { at: number; value: unknown } | undefined;
    try {
      const stored = record(JSON.parse(await readRegular(file, MAX_BODY_BYTES + 1024)));
      if (typeof stored.at === "number" && "value" in stored) cached = { at: stored.at, value: stored.value };
    } catch { /* No answer kept, or one that cannot be read: it is asked for again. */ }
    if (cached && this.now() - cached.at < ttl) { trail.answered(source); return cached.value; }
    try {
      const headers = { "User-Agent": "OmniWarrant", Accept: "application/json", ...(init.headers as Record<string, string> | undefined) };
      let request: RequestInit = { ...init, headers, redirect: "error" };
      if (prepare) request = await prepare(request);
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const response = await this.options.send(url, { ...request, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      let value: unknown = null;
      if (response.ok) value = await readJsonLimited(response, MAX_BODY_BYTES, source);
      else {
        await response.body?.cancel().catch(() => {});
        if (response.status !== 404) throw new SourceError(response.status === 403 || response.status === 429 ? `${source} is limiting requests; try again later.` : `${source} did not answer (HTTP ${response.status}).`);
      }
      trail.answered(source);
      await this.keep(folder, file, value).catch(() => {});
      return value;
    } catch (error) {
      signal?.throwIfAborted();
      // The message of anything else (a network error, a broken body) is not passed on: only OmniWarrant's own words are.
      trail.note(isOutboundRefusal(error) ? "Strict offline mode is on, so nothing was asked." : error instanceof SourceError ? error.message : `${source} could not be reached.`);
      if (!cached) return undefined;
      trail.answered(source);
      trail.note(`${source}: an answer kept from ${new Date(cached.at).toISOString().slice(0, 10)} was used.`);
      return cached.value;
    }
  }

  private async keep(folder: string, file: string, value: unknown): Promise<void> {
    await privateDirectory(this.options.home);
    await privateDirectory(folder);
    await atomicJson(file, { at: this.now(), value });
    const names = (await readdir(folder)).filter(name => name.endsWith(".json"));
    const kept = await Promise.all(names.map(async name => {
      const info = await stat(join(folder, name)).catch(() => undefined);
      return { name, at: info?.mtimeMs ?? 0, size: info?.size ?? 0 };
    }));
    // The oldest answers go once there are too many of them or they take too much room.
    let count = kept.length, size = kept.reduce((total, item) => total + item.size, 0);
    for (const item of kept.sort((a, b) => a.at - b.at)) {
      if (count <= CACHE_FILES && size <= CACHE_BYTES) return;
      await unlink(join(folder, item.name)).catch(() => {});
      count -= 1; size -= item.size;
    }
  }
}
