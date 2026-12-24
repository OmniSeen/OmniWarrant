/*
 * What a "nothing found" covers. The engine (ph4/observations.py) has each tester note what it tested (the route, the
 * method, who it sent the request as, the status, and what it did not try) and closes an assignment that found nothing
 * with a summary of those notes. This file words that summary for the dashboard, and sums the notes on each route of
 * the run's graph. It reads what the engine wrote and invents nothing: an assignment with no note is worded as
 * "scope not recorded", never as if it had been tested as someone.
 *
 * The notes are the testers' own account of their coverage, not a measurement: the dashboard says "tested as".
 */

/** The identities a note can name, in the order they are listed. The same words as the coverage matrix. */
export const IDENTITIES = ["anonymous", "user", "second_user", "privileged", "other"] as const;

const IDENTITY_WORDS: Readonly<Record<string, string>> = {
  anonymous: "anonymous", user: "an ordinary user", second_user: "a second user", privileged: "an administrator", other: "another identity",
};

/** How the summary on a closed work item reads: counts, identities and methods used, and what was left. */
export interface Observed {
  observations: number;
  routes: number;
  actors: string[];
  methods: string[];
  outcomes: { negative: number; positive: number; inconclusive: number };
  notTested: string[];
  /** The tester said, at the end, what it did not test (an empty list included). */
  notTestedDeclared: boolean;
  /** Why the assignment ended before its time: "time budget reached", "spend cap reached". */
  cutShort?: string;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0);
const words = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : []);

/** Where a person says who an identity is: its words, or the name as written for one this file does not know. */
export const identityWords = (identity: string): string => IDENTITY_WORDS[identity] ?? identity.replaceAll("_", " ");

const byIdentity = (actors: string[]): string[] =>
  [...new Set(actors)].sort((a, b) => {
    const rank = (identity: string) => { const at = IDENTITIES.indexOf(identity as (typeof IDENTITIES)[number]); return at < 0 ? IDENTITIES.length : at; };
    return rank(a) - rank(b) || a.localeCompare(b);
  });

/** The summary the engine keeps on a work item (`observed`), read defensively. Anything absent or malformed counts as no note. */
export function readObserved(value: unknown): Observed {
  const data = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const outcomes = data.outcomes && typeof data.outcomes === "object" ? (data.outcomes as Record<string, unknown>) : {};
  const cutShort = typeof data.cut_short === "string" && data.cut_short.trim() ? data.cut_short.trim() : undefined;
  return {
    observations: count(data.observations), routes: count(data.routes), actors: byIdentity(words(data.actors)), methods: words(data.methods),
    outcomes: { negative: count(outcomes.negative), positive: count(outcomes.positive), inconclusive: count(outcomes.inconclusive) },
    notTested: words(data.not_tested), notTestedDeclared: data.not_tested_declared === true, ...(cutShort ? { cutShort } : {}),
  };
}

/** The tester took at least one note, so the summary says something about what was tested. */
export const hasScope = (observed: Observed): boolean => observed.observations > 0;

/** "tested as anonymous only", "tested as anonymous and an ordinary user"; empty when no identity is known. */
export function testedAs(actors: readonly string[]): string {
  const names = actors.map(identityWords);
  if (!names.length) return "";
  if (names.length === 1) return `tested as ${names[0]} only`;
  return `tested as ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * "not tested: a second user, POST", with the rest counted: at most `most` are named. Empty when there is nothing to name.
 * An item that is exactly an identity's name is worded; any other phrase is shown as written, so that a route such as
 * /api/user_settings keeps its underscore.
 */
export function notTestedPhrase(items: readonly string[], most = 6): string {
  if (!items.length) return "";
  const shown = items.slice(0, most).map((item) => IDENTITY_WORDS[item] ?? item);
  return `not tested: ${shown.join(", ")}${items.length > most ? ` and ${items.length - most} more` : ""}`;
}

/**
 * The headline of a work item that ended with no finding: "No findings · tested as anonymous only". An item with
 * no note says so ("No findings · scope not recorded"): an absence of findings is never shown alone.
 */
export function noFindingsLine(observed: Observed): string {
  const tested = hasScope(observed) ? testedAs(observed.actors) : "scope not recorded";
  return `No findings · ${tested}${observed.cutShort ? ` · cut short: ${observed.cutShort}` : ""}`;
}

/**
 * What else to say about what a work item covered, one line each: who it tested as (unless the headline already said),
 * what it left untested, whether it said so. Empty when it kept no note and said nothing.
 */
export function coverageLines(observed: Observed, options: { withTested?: boolean } = {}): string[] {
  const lines: string[] = [];
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  if (hasScope(observed) && options.withTested) {
    const methods = observed.methods.length ? ` (${observed.methods.join(", ")})` : "";
    lines.push(`${capital(testedAs(observed.actors))}${methods}`);
  }
  if (observed.notTested.length) lines.push(capital(notTestedPhrase(observed.notTested)));
  else if (hasScope(observed) && !observed.notTestedDeclared) lines.push("The tester did not say what it left untested");
  if (!hasScope(observed) && options.withTested) lines.push("The tester did not record what it tested");
  return lines;
}

/**
 * The lines about coverage under a work item that has ended, by how it ended. One that found nothing already says who it
 * tested as in its headline ("No findings · tested as anonymous only"); one that found something, or stopped, says it here, and so
 * does one the owner cancelled (it ended at their word, so what it had covered is all it says). One still waiting or running has
 * nothing to say yet.
 */
export function itemCoverageLines(status: string, observed: Observed): string[] {
  if (status === "clean") return coverageLines(observed);
  if (status === "found" || status === "blocked" || status === "cancelled") return coverageLines(observed, { withTested: true });
  return [];
}

/** One sentence for a trace or a tooltip: "Tested as anonymous only · not tested: a second user". Empty with no note and no claim. */
export function coverageSentence(observed: Observed): string {
  const parts = [hasScope(observed) ? testedAs(observed.actors) : "scope not recorded", notTestedPhrase(observed.notTested)];
  if (observed.cutShort) parts.push(`cut short: ${observed.cutShort}`);
  const text = parts.filter(Boolean).join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * What the whole run's findings count rests on, for the line under "No findings" on its overview: who the testers
 * acted as, taken over every assignment that kept notes, and how many assignments kept none. Empty for a run that has
 * no assignments (a single tester, or a run that began before the notes existed).
 */
export function runCoverageNote(items: readonly Observed[]): string {
  if (!items.length) return "";
  const noted = items.filter(hasScope);
  const silent = items.length - noted.length;
  if (!noted.length) return "scope not recorded";
  const parts = [testedAs(byIdentity(noted.flatMap((item) => item.actors)))];
  if (silent) parts.push(`${silent} of ${items.length} assignments recorded nothing`);
  return parts.join(" · ");
}

/** What the notes on one route add up to, over every assignment that tested it. */
export interface RouteObservations {
  /** The routes' notes by identity: who it was tested as. */
  actors: string[];
  methods: string[];
  notTested: string[];
  notes: number;
}

/**
 * The notes on each route of the run's graph, keyed by route template. `facts` are the graph's fact nodes; any other
 * node, and any fact that is not a note, is ignored.
 */
export function observationsByRoute(facts: Iterable<{ kind: string; data: Record<string, unknown> }>): Map<string, RouteObservations> {
  const byPath = new Map<string, { actors: string[]; methods: Set<string>; notTested: Set<string>; notes: number }>();
  for (const fact of facts) {
    if (fact.kind !== "fact" || fact.data.record !== "observation" || typeof fact.data.path !== "string") continue;
    const entry = byPath.get(fact.data.path) ?? { actors: [], methods: new Set<string>(), notTested: new Set<string>(), notes: 0 };
    if (typeof fact.data.actor === "string") entry.actors.push(fact.data.actor);
    if (typeof fact.data.method === "string") entry.methods.add(fact.data.method);
    for (const item of words(fact.data.untested)) entry.notTested.add(item);
    entry.notes += 1;
    byPath.set(fact.data.path, entry);
  }
  return new Map([...byPath].map(([path, entry]) => [path, {
    actors: byIdentity(entry.actors), methods: [...entry.methods].sort(), notTested: [...entry.notTested], notes: entry.notes,
  }]));
}

/** The short tag on a route: "as anonymous only", "as 2 identities". Empty when the notes name no identity. */
export function routeTag(route: RouteObservations): string {
  if (!route.actors.length) return "";
  if (route.actors.length === 1) return `as ${identityWords(route.actors[0]!)} only`;
  return `as ${route.actors.length} identities`;
}

/** Tooltip lines for a route: who it was tested as and what was left. */
export function routeLines(route: RouteObservations): string[] {
  const tested = testedAs(route.actors);
  const lines = tested ? [tested + (route.methods.length ? ` (${route.methods.join(", ")})` : "")] : [];
  if (route.notTested.length) lines.push(notTestedPhrase(route.notTested));
  return lines;
}

/** How many routes were only ever tested as one identity: the number the run's graph header warns about. */
export function routesTestedAsOne(routes: Iterable<RouteObservations>): number {
  let total = 0;
  for (const route of routes) if (route.actors.length === 1) total += 1;
  return total;
}
