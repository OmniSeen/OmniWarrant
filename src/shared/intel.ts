import { z } from "zod";

/*
 * Vulnerability lookups: what may be asked, and what an answer looks like. The service that asks (src/core/intel.ts) runs on the
 * person's computer, never in the pentest sandbox, and only talks to the fixed public sources named there.
 *
 * What leaves the machine is an identifier and nothing else: a CVE or GHSA identifier, a product name and version, or a package
 * name and version. The patterns below are what enforces that. A sentence, a URL, an address, a path or a piece of source
 * does not fit them, so it cannot be sent by a model that was steered into trying.
 */

export const intelKinds = ["cve", "product", "package"] as const;
export type IntelKind = typeof intelKinds[number];

/** The ecosystems OSV and GitHub both know, as OSV spells them. */
export const intelEcosystems = ["npm", "PyPI", "Maven", "Go", "crates.io", "RubyGems", "Packagist", "NuGet"] as const;
export type IntelEcosystem = typeof intelEcosystems[number];

export interface IntelQuery { kind: IntelKind; name: string; version: string; ecosystem: IntelEcosystem | "" }

/** The arguments a model gives: every one is a string, "" for one that does not apply. */
export const intelArgumentSchema = z.object({
  kind: z.enum(intelKinds).describe("cve: one CVE or GHSA identifier. product: a server, framework or application by name. package: a library in a package ecosystem."),
  name: z.string().max(200).describe("The CVE or GHSA identifier, the product name (nginx, wordpress, apache http server) or the package name (lodash, org.apache.logging.log4j:log4j-core). Never a URL, a host, an address or any text from the target or the project other than the name."),
  version: z.string().max(100).describe("The version, such as 2.14.1; empty when unknown or for a cve lookup"),
  ecosystem: z.enum(["", ...intelEcosystems]).describe("For a package lookup, its ecosystem; empty otherwise"),
});

const CVE = /^CVE-\d{4}-\d{4,7}$/i;
const GHSA = /^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/i;
const PRODUCT = /^[A-Za-z0-9](?:[A-Za-z0-9._+-]|(?<! ) ){0,63}$/;
const VERSION = /^(?=.*\d)[0-9A-Za-z][0-9A-Za-z._+~:-]{0,39}$/;
const PACKAGES: Record<IntelEcosystem, RegExp> = {
  npm: /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i,
  PyPI: /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/,
  Maven: /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+$/,
  Go: /^[A-Za-z0-9][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9._~-]+)*$/,
  "crates.io": /^[A-Za-z0-9][A-Za-z0-9_-]*$/,
  RubyGems: /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
  Packagist: /^[a-z0-9](?:[a-z0-9_.-]*)\/[a-z0-9](?:[a-z0-9_.-]*)$/i,
  NuGet: /^[A-Za-z0-9_][A-Za-z0-9._-]*$/,
};
const IPV4 = /(?:^|[^0-9.])(?:\d{1,3}\.){3}\d{1,3}(?:$|[^0-9.])/;
const MAX_PRODUCT_WORDS = 5;
const MAX_PACKAGE = 100;

/** A lookup, checked. The message of a refusal says what to send instead, and never repeats what was sent. */
export function parseIntelQuery(input: { kind?: unknown; name?: unknown; version?: unknown; ecosystem?: unknown }): IntelQuery {
  const kind = String(input.kind ?? "") as IntelKind;
  if (!intelKinds.includes(kind)) throw new Error("A lookup is of kind cve, product or package.");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const version = typeof input.version === "string" ? input.version.trim() : "";
  const asked = typeof input.ecosystem === "string" ? input.ecosystem.trim() : "";
  if (!name) throw new Error("Give the name or identifier to look up.");
  if (kind === "cve") {
    if (CVE.test(name)) return { kind, name: name.toUpperCase(), version: "", ecosystem: "" };
    if (GHSA.test(name)) return { kind, name: `GHSA${name.slice(4).toLowerCase()}`, version: "", ecosystem: "" };
    throw new Error("A cve lookup takes one identifier, such as CVE-2021-44228 or GHSA-jfh8-c2jp-5v3q.");
  }
  if (version && !VERSION.test(version)) throw new Error("A version is a short version number such as 2.14.1, without spaces.");
  if (kind === "product") {
    if (!PRODUCT.test(name) || name.split(" ").length > MAX_PRODUCT_WORDS || IPV4.test(name)) throw new Error("A product is a name of up to five words, such as nginx or apache http server; never a URL, an address or a sentence.");
    return { kind, name, version, ecosystem: "" };
  }
  const ecosystem = intelEcosystems.find(item => item.toLowerCase() === asked.toLowerCase());
  if (!ecosystem) throw new Error(`A package lookup needs its ecosystem: ${intelEcosystems.join(", ")}.`);
  if (name.length > MAX_PACKAGE || !PACKAGES[ecosystem].test(name) || IPV4.test(name)) throw new Error(`That is not a ${ecosystem} package name.`);
  return { kind, name, version, ecosystem };
}

/** A lookup in a few words, for a step list or a record: only what was sent. */
export function describeIntelQuery(query: IntelQuery): string {
  return [query.ecosystem, query.name, query.version].filter(Boolean).join(" ");
}

/** One known vulnerability, as the sources describe it. Every text in it was written by someone else. */
export interface IntelVulnerability {
  id: string;
  aliases: string[];
  summary: string;
  severity?: string;
  cvss?: number;
  vector?: string;
  published?: string;
  /** Listed by CISA as exploited in the wild. */
  exploited?: { added: string; due?: string; ransomware: boolean; action?: string };
  /** FIRST's estimate of the chance of exploitation in the next 30 days, and the share of CVEs that score lower. */
  epss?: number;
  percentile?: number;
  affected: string[];
  fixed: string[];
  references: string[];
  sources: string[];
}

export interface IntelAnswer {
  query: IntelQuery;
  vulnerabilities: IntelVulnerability[];
  /** How many matched; `vulnerabilities` holds the most pressing ones. */
  total: number;
  /** The sources that answered, and what could not be asked or checked. */
  asked: string[];
  notes: string[];
}

/** The most vulnerabilities one answer carries. */
export const MAX_INTEL_RESULTS = 15;

/** A package at an exact version, as a code audit reads it from a lockfile. */
export interface PackageVersion { ecosystem: IntelEcosystem; name: string; version: string }
export interface PackagesAnswer {
  /** One entry per package asked about, in the same order; undefined when it could not be checked, empty when nothing is known. */
  found: ({ vulnerabilities: IntelVulnerability[]; total: number } | undefined)[];
  /** Whether the CISA list of exploited vulnerabilities could be read. */
  kev: boolean;
  notes: string[];
}
