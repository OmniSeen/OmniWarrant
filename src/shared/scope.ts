import publicSuffixes from "../harnesses/pentest/engine/src/ph4/assets/public_suffixes.json";
import { say } from "./i18n-mark";

/**
 * Wildcard scope entries that are too broad to authorize. The engine refuses the same entries
 * (src/harnesses/pentest/engine/src/ph4/scope.py), with the same list; the cases both suites
 * run are in src/harnesses/pentest/engine/tests/scope_cases.json.
 *
 * *.example.com lets a test reach every host under example.com. On a top-level domain (*.com) or a
 * public suffix (*.co.uk, *.github.io) it would reach sites whose owners never agreed to be tested.
 * For an entry that begins with "*." (a port after the name is ignored):
 *   - what follows must be a plain domain name, not an address
 *   - it must have two or more labels: a single label is a top-level domain
 *   - it must not be on the list in public_suffixes.json
 * The list is short and written by hand, so the check is partial: a public suffix that is not on
 * it is not caught. It carries the names every customer of a cloud region or of a blogging platform shares
 * (us-east-1.amazonaws.com, s3.us-east-1.amazonaws.com, blogspot.co.uk), not only the platform's own name.
 */
// A family is a few name patterns filled in with each of its values: "{}.amazonaws.com" and "us-east-1" make "us-east-1.amazonaws.com".
const FAMILIES = publicSuffixes.families.flatMap(family => family.patterns.flatMap(pattern => family.values.map(value => pattern.replace("{}", value))));
const SUFFIXES: ReadonlySet<string> = new Set([...publicSuffixes.registries, ...publicSuffixes.platforms, ...FAMILIES]);
const NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;

export type WildcardProblem = "malformed" | "address" | "tld" | "suffix";

/** The name a wildcard entry covers (no "*.", no port, no trailing dot); undefined for any other entry. */
export function wildcardBase(entry: string): string | undefined {
  const text = entry.trim().toLowerCase();
  if (!text.startsWith("*.")) return undefined;
  return text.slice(2).replace(/:\d{1,5}$/, "").replace(/\.+$/, "");
}

/** Why a wildcard entry is refused; undefined when it may stand or is not a wildcard. */
export function wildcardProblem(entry: string): WildcardProblem | undefined {
  const base = wildcardBase(entry);
  if (base === undefined) return undefined;
  if (!NAME.test(base)) return "malformed";
  if (/^\d+$/.test(base.slice(base.lastIndexOf(".") + 1))) return "address";
  if (!base.includes(".")) return "tld";
  return SUFFIXES.has(base) ? "suffix" : undefined;
}

/**
 * A sentence for the person typing the entry, saying why it is refused and what to write instead.
 * The wording keeps "can't" and "must": the dashboard server turns messages like these into a 400.
 */
export function wildcardScopeError(entry: string): string | undefined {
  const problem = wildcardProblem(entry);
  if (!problem) return undefined;
  const base = wildcardBase(entry) ?? "";
  const shown = entry.trim().toLowerCase().slice(0, 80);
  const vars = { entry: shown, base };
  if (problem === "tld") return say("\"{entry}\" would cover every site under .{base}, so it can't be used. A wildcard must be followed by a domain you own, such as *.example.{base}.", vars);
  if (problem === "suffix") return say("\"{entry}\" would cover every site under {base}, a name shared by many different owners, so it can't be used. A wildcard must be followed by a domain you own, such as *.example.{base}.", vars);
  if (problem === "address") return say("\"{entry}\" can't be used: a wildcard works on a domain name, not an address. List an address by itself, or use a domain such as *.example.com.", vars);
  return say("\"{entry}\" is not a valid wildcard. It must be *. followed by a domain you own, such as *.example.com.", vars);
}

/** The first scope entry that is a wildcard too broad to authorize, as a sentence; undefined when none is. */
export function broadWildcardError(scope: readonly string[]): string | undefined {
  for (const entry of scope) {
    const problem = wildcardScopeError(entry);
    if (problem) return problem;
  }
  return undefined;
}
