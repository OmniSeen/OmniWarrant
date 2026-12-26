/*
 * Parameters mapping asked about: after the routes were found, mapping asks each route that had answered a plain GET about common
 * parameter names (the engine's probe, engine/src/ph4/assets/recon_probe.py, stage "params") and keeps the names that made the answer
 * differ from its answer to names that mean nothing. Only GET is sent. A name here is a lead for the tester and not a finding.
 * The record also holds the stack the mapping read from the answers it received anyway (headers, cookies, pages).
 *
 * A run's report and events are files on disk, so nothing in them is trusted: every field is typed and cut, a parameter name has to
 * look like one, and an effect has to be the probe's fixed words and numbers. These functions only read and show what the engine wrote.
 */

import { msg } from "./i18n-mark";

/** One route and the parameter names it reacted to. */
export interface PentestParameterHit {
  path: string;
  names: string[];
  /** How each name showed, in the probe's fixed words ("status 200 to 302", "reflects the value"), in the order of `names`. */
  effects: string[];
}

export interface PentestMappingParameters {
  /** Routes that were asked (a route that could not be compared is not counted). */
  routes: number;
  /** Names sent: each name counts once for each route it was sent to. */
  tried: number;
  /** Names a route reacted to. */
  found: number;
  hits: PentestParameterHit[];
  /** What the application said about its own stack, in a few words each. */
  stack: string[];
  /** Why no name was asked, when none was. */
  skipped?: string;
  /** True for a record made from the run's events while it works: the counts of routes and names are not known yet. */
  live?: boolean;
}

const MAX_HITS = 60;
const MAX_NAMES = 12;
const MAX_STACK = 12;
const MAX_NUMBER = 1_000_000_000;
export const UNKNOWN_EFFECT = msg("changed the answer");
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,39}$/;
const EFFECT = /^[a-z][a-z0-9 +-]{0,59}$/;
/** A stack value is a product with its version, or up to four short words the probe chose itself ("nginx/1.18.0", "WordPress 6.4.2", "PHP session"): never a sentence. */
const STACK_VALUE = /^[A-Za-z][A-Za-z0-9_.+/~-]{0,29}(?: [A-Za-z0-9][A-Za-z0-9_.+/~-]{0,29}){0,3}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit) : "";

/** A whole number from zero to a billion, or null. */
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? Math.min(value, MAX_NUMBER) : null;

/** One route's hit as the engine wrote it, or undefined when it is not one (a path that is not a path, or no name that looks like one). */
function parseHit(value: unknown): PentestParameterHit | undefined {
  if (!isRecord(value)) return undefined;
  const path = text(value.path, 300);
  const names = Array.isArray(value.names) ? value.names : [];
  const effects = Array.isArray(value.effects) ? value.effects : [];
  const pairs = names.slice(0, MAX_NAMES * 4).flatMap((name, index) => {
    if (typeof name !== "string" || !NAME.test(name)) return [];
    const effect = effects[index];
    return [{ name, effect: typeof effect === "string" && EFFECT.test(effect) ? effect : UNKNOWN_EFFECT }];
  }).slice(0, MAX_NAMES);
  if (!path.startsWith("/") || !pairs.length) return undefined;
  return { path, names: pairs.map(pair => pair.name), effects: pairs.map(pair => pair.effect) };
}

/** The hits of a list, a route once with every name found on it (a later hit on the same route adds names, never replaces them). */
function parseHits(value: unknown): PentestParameterHit[] {
  const kept: PentestParameterHit[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    const hit = parseHit(item);
    if (!hit) continue;
    const known = kept.find(entry => entry.path === hit.path);
    if (!known) {
      if (kept.length < MAX_HITS) kept.push(hit);
      continue;
    }
    hit.names.forEach((name, index) => {
      if (!known.names.includes(name) && known.names.length < MAX_NAMES) { known.names.push(name); known.effects.push(hit.effects[index]!); }
    });
  }
  return kept;
}

const total = (hits: readonly PentestParameterHit[]): number => hits.reduce((sum, hit) => sum + hit.names.length, 0);

/**
 * A report's `parameters`, or undefined when there is none worth showing (a run made before mapping asked about parameters, or one that
 * did not map). A record that says why nothing was asked is shown for that.
 */
export function parseMappingParameters(value: unknown): PentestMappingParameters | undefined {
  if (!isRecord(value)) return undefined;
  const hits = parseHits(value.hits);
  const routes = count(value.routes), tried = count(value.tried), found = count(value.found);
  const skipped = text(value.skipped, 240);
  if (routes === null && tried === null && found === null && !hits.length && !skipped) return undefined;
  // What the application said about itself comes from the target: a value that is not shaped like a product is dropped, never repaired.
  const stack = (Array.isArray(value.stack) ? value.stack : []).flatMap(item => typeof item === "string" && STACK_VALUE.test(item.trim()) ? [item.trim()] : []).slice(0, MAX_STACK);
  return {
    routes: routes ?? 0, tried: tried ?? 0,
    // What the probe counted, and never fewer than the names the record lists: a count is not repaired downward.
    found: Math.max(found ?? 0, total(hits)),
    hits, stack, ...(skipped ? { skipped } : {}),
  };
}

/**
 * What a run's events say of its parameters while it works: the routes a name was found on so far (each "parameters" event is one
 * route), without the counts that only the finished report holds. Undefined when no route has had a name found on it yet.
 */
export function parametersFromEvents(events: readonly Record<string, unknown>[]): PentestMappingParameters | undefined {
  const hits = parseHits(events.filter(event => event.event === "parameters"));
  return hits.length ? { routes: 0, tried: 0, found: total(hits), hits, stack: [], live: true } : undefined;
}
