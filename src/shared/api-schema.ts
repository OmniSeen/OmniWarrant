import type { PentestEvent } from "./pentest";

/*
 * The graphql schema a run's mapping read (see recon_probe.py and recon.py in the engine). Mapping asks a graphql endpoint for its
 * schema with introspection queries, which only read it: no mutation is ever sent, so a mutation listed here is something the
 * schema offers and not something that was tried. The engine reports each schema as one "graphql" event.
 *
 * A run's events are files on disk and what is in them comes from the target, so nothing is trusted: every field is typed and cut,
 * and an event that is not a schema gives nothing. These functions only read; the Assets tab draws what they return.
 */

export type PentestGraphqlIntrospection = "full" | "trimmed" | "minimal" | "off";

export interface PentestGraphqlArgument {
  name: string;
  /** The type as the schema language writes it: "ID!", "[User!]!". */
  type: string;
}

export interface PentestGraphqlOperation {
  name: string;
  args: PentestGraphqlArgument[];
  returns: string;
  /** Arguments the engine left out of `args`, when the operation has more than it keeps. */
  more?: number;
}

/** One graphql endpoint and what it said about itself. */
export interface PentestGraphqlSchema {
  /** The address the endpoint answered at, and its path. */
  url: string;
  path: string;
  /**
   * How much the endpoint described: the whole schema ("full"), the types with their fields ("trimmed"), only the names of its types
   * ("minimal"), or nothing ("off": introspection is disabled, or it asks for a login first).
   */
  introspection: PentestGraphqlIntrospection;
  /** How many types the schema has. */
  types: number;
  queries: PentestGraphqlOperation[];
  mutations: PentestGraphqlOperation[];
  subscriptions: PentestGraphqlOperation[];
  /** Operations the mapping left out of the three lists because there were too many to keep. */
  omitted: number;
  /** The names of the types, when that is all the endpoint gave. */
  typeNames: string[];
}

export const GRAPHQL_INTROSPECTION: readonly PentestGraphqlIntrospection[] = ["full", "trimmed", "minimal", "off"];

/** What is kept of one schema. The engine keeps less; these are the limits of a reader that does not trust its file. */
const MAX_OPERATIONS = 200;
const MAX_ARGUMENTS = 24;
const MAX_TYPE_NAMES = 200;
const MAX_NUMBER = 1_000_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit) : "";

const isUrl = (value: string): boolean => {
  try { return /^https?:$/.test(new URL(value).protocol); } catch { return false; }
};

/** A whole number from zero to a billion, or zero. */
const count = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? Math.min(value, MAX_NUMBER) : 0;

function operations(value: unknown): PentestGraphqlOperation[] {
  if (!Array.isArray(value)) return [];
  const kept: PentestGraphqlOperation[] = [];
  for (const item of value) {
    if (kept.length >= MAX_OPERATIONS) break;
    if (!isRecord(item)) continue;
    const name = text(item.name, 120);
    if (!name) continue;
    const args = (Array.isArray(item.args) ? item.args : []).slice(0, MAX_ARGUMENTS).flatMap((arg): PentestGraphqlArgument[] => {
      const argName = isRecord(arg) ? text(arg.name, 120) : "";
      return argName ? [{ name: argName, type: text((arg as Record<string, unknown>).type, 120) }] : [];
    });
    const more = count(item.more);
    kept.push({ name, args, returns: text(item.returns, 120), ...(more ? { more } : {}) });
  }
  return kept;
}

/** The schema a "graphql" event holds, or undefined when the event is not one or does not say where the endpoint is. */
export function parseGraphqlEvent(event: PentestEvent): PentestGraphqlSchema | undefined {
  if (event.event !== "graphql") return undefined;
  const introspection = GRAPHQL_INTROSPECTION.find(tier => tier === event.introspection);
  const path = text(event.path, 300);
  const url = text(event.url, 500);
  if (!introspection || !path.startsWith("/") || !isUrl(url)) return undefined;
  const typeNames = (Array.isArray(event.type_names) ? event.type_names : []).slice(0, MAX_TYPE_NAMES).map(name => text(name, 120)).filter(Boolean);
  return {
    url, path, introspection, types: count(event.types),
    queries: operations(event.queries), mutations: operations(event.mutations), subscriptions: operations(event.subscriptions),
    omitted: count(event.omitted), typeNames,
  };
}

/** The operations a schema lists, in the order a reader looks for them: queries, mutations, subscriptions. */
export function schemaOperations(schema: PentestGraphqlSchema): { kind: "query" | "mutation" | "subscription"; operation: PentestGraphqlOperation }[] {
  return [
    ...schema.queries.map(operation => ({ kind: "query" as const, operation })),
    ...schema.mutations.map(operation => ({ kind: "mutation" as const, operation })),
    ...schema.subscriptions.map(operation => ({ kind: "subscription" as const, operation })),
  ];
}
