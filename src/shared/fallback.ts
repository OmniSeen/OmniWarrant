import { z } from "zod";
import { formatNumber, msg, say } from "./i18n-mark";

/**
 * A pentest's fallback model endpoint: a second provider that answers when the first cannot, so that a run that lasts for hours
 * is not lost to a key without credit, a revoked key or a provider outage. The engine does the switching (its providers.py:
 * each endpoint has a circuit breaker, and a refusal of content is never a reason to switch); this is the contract around it:
 * what the engagement stores, what the consent dialog names, and what the run's report says about each endpoint.
 *
 * The fallback sees the target's data as well as the first provider does, so every consent names both (see consentProviders).
 */

/** The provider (a provider ref) and the model the fallback runs. */
export const fallbackChoiceSchema = z.object({ provider: z.string().trim().min(1).max(200), name: z.string().trim().min(1).max(200) }).strict();
export type FallbackChoice = z.infer<typeof fallbackChoiceSchema>;

/** What a pentest says when its fallback is the first endpoint's own provider: it would guard against nothing. */
export const SAME_PROVIDER = msg("The fallback has to be another provider than the model's own: the same key would fail the same way.");

/** Why a fallback cannot stand beside a model, or undefined. `model` is null when the pentest uses the default model, whose provider is not known here. */
export function fallbackProblem(model: { provider: string } | null, fallback: { provider: string } | null): string | undefined {
  return model && fallback && model.provider === fallback.provider ? SAME_PROVIDER : undefined;
}

/* ---------- the health of an endpoint ---------- */

export const endpointStates = ["healthy", "degraded", "tripped"] as const;
/** Healthy: answering. Degraded: failing, but still tried first. Tripped: set aside after repeated failures, and tried again after a pause. */
export type EndpointState = (typeof endpointStates)[number];

export const stateLabels: Record<EndpointState, string> = { healthy: msg("Healthy"), degraded: msg("Degraded"), tripped: msg("Tripped") };

export const stateNotes: Record<EndpointState, string> = {
  healthy: msg("Answered every request it was asked."),
  degraded: msg("Failed lately, but the run still tried it first."),
  tripped: msg("Set aside after repeated failures. The engine asks it again once its pause is over, and a pause grows from one minute to thirty."),
};

/** One endpoint of a run, as the engine's report records it (its `model_endpoints`). Counts and the engine's own words, never a provider's text. */
export interface EndpointRecord {
  role: "primary" | "fallback";
  label: string;
  model: string;
  state: EndpointState;
  /** How many requests it answered, how many it failed, and how many times it was set aside. */
  served: number;
  failures: number;
  trips: number;
  /** What the latest failure was, in the engine's words ("no credit left"). */
  lastFailure?: string;
  tokens: { input: number; cachedInput: number; output: number };
  windowTokens?: number;
  /** What the tokens it answered cost at its own prices, when they are known. */
  costUsd?: number;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
const plain = (value: unknown, limit: number): string => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit) : "");

/**
 * The endpoints a run's report names, read defensively: a report from before there was a fallback has none, and one that was damaged
 * or written by another version gives what can be read and nothing else.
 */
export function readEndpoints(value: unknown): EndpointRecord[] {
  if (!Array.isArray(value)) return [];
  const read: EndpointRecord[] = [];
  for (const item of value.slice(0, 8)) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const role = entry.role === "primary" || entry.role === "fallback" ? entry.role : undefined;
    const state = (endpointStates as readonly unknown[]).includes(entry.state) ? entry.state as EndpointState : undefined;
    if (!role || !state) continue;
    const tokens = (entry.tokens && typeof entry.tokens === "object" ? entry.tokens : {}) as Record<string, unknown>;
    const failure = plain(entry.last_failure, 200);
    read.push({
      role, state, label: plain(entry.label, 80) || (role === "primary" ? "Model" : "Fallback"), model: plain(entry.model, 200),
      served: count(entry.served), failures: count(entry.failures), trips: count(entry.trips),
      ...(failure ? { lastFailure: failure } : {}),
      tokens: { input: count(tokens.input), cachedInput: count(tokens.cached_input), output: count(tokens.output) },
      ...(count(entry.window_tokens) ? { windowTokens: count(entry.window_tokens) } : {}),
      ...(typeof entry.cost_usd === "number" && Number.isFinite(entry.cost_usd) && entry.cost_usd >= 0 ? { costUsd: entry.cost_usd } : {}),
    });
  }
  return read;
}

/**
 * The endpoints of a run that was resumed, as the merged report keeps them: what each endpoint answered, failed and cost in both parts
 * added up, and the state and the latest failure of the part that ran last (it is how the run ended). Works on the engine's own lists
 * (the report's `model_endpoints`), and returns nothing when neither part had a fallback.
 */
export function mergeModelEndpoints(earlier: unknown, later: unknown): Record<string, unknown>[] | undefined {
  const lists = [earlier, later].map(list => (Array.isArray(list) ? list.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item)) : []));
  if (!lists[0]!.length && !lists[1]!.length) return undefined;
  const sum = (a: unknown, b: unknown): number => count(a) + count(b);
  const merged = new Map<string, Record<string, unknown>>();
  for (const entry of lists.flat()) {
    const role = entry.role === "primary" || entry.role === "fallback" ? entry.role : undefined;
    if (!role) continue;
    const before = merged.get(role);
    if (!before) { merged.set(role, { ...entry }); continue; }
    const tokens = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});
    const next: Record<string, unknown> = {
      ...before, ...entry, role,
      served: sum(before.served, entry.served), failures: sum(before.failures, entry.failures), trips: sum(before.trips, entry.trips),
      tokens: { input: sum(tokens(before.tokens).input, tokens(entry.tokens).input), cached_input: sum(tokens(before.tokens).cached_input, tokens(entry.tokens).cached_input), output: sum(tokens(before.tokens).output, tokens(entry.tokens).output) },
    };
    if (typeof before.cost_usd === "number" && typeof entry.cost_usd === "number") next.cost_usd = Math.round((before.cost_usd + entry.cost_usd) * 10_000) / 10_000;
    else delete next.cost_usd;
    // A part that ended with the endpoint answering has no failure to name, whatever the part before it had.
    if (typeof entry.last_failure !== "string" || !entry.last_failure) { delete next.last_failure; delete next.last_failure_kind; }
    merged.set(role, next);
  }
  return ["primary", "fallback"].flatMap(role => (merged.has(role) ? [merged.get(role)!] : []));
}

/** What an endpoint did in a run, in order: "answered 412 requests", "failed 3 times", "set aside once", and what its latest failure was while it is not healthy. */
export function endpointFacts(record: EndpointRecord): string[] {
  const facts = [record.served === 1 ? say("answered 1 request") : say("answered {count} requests", { count: formatNumber(record.served) })];
  if (record.failures) facts.push(record.failures === 1 ? say("failed once") : say("failed {count} times", { count: formatNumber(record.failures) }));
  if (record.trips) facts.push(record.trips === 1 ? say("set aside once") : say("set aside {count} times", { count: record.trips }));
  if (record.lastFailure && record.state !== "healthy") facts.push(record.lastFailure);
  return facts;
}

/** One line for an endpoint: "Morph · Healthy · answered 412 requests". */
export function describeEndpoint(record: EndpointRecord): string {
  return [record.label, say(stateLabels[record.state]), ...endpointFacts(record)].join(" · ");
}

/**
 * The health a provider was last seen with, kept on this machine after each run that used it (src/core/provider-health.ts) and shown
 * on the provider's row in Settings. It is what the engine's breaker said when that run ended; the breaker itself lives only in a run.
 */
export interface ProviderHealth {
  state: EndpointState;
  /** When that run ended (ISO 8601), and which run it was. */
  at: string;
  runId: string;
  served: number;
  failures: number;
  lastFailure?: string;
}
export type ProviderHealthMap = Record<string, ProviderHealth>;
export interface ProviderHealthResponse { health: ProviderHealthMap }

/** The health map as the screen shows it, read defensively from what was saved. */
export function readProviderHealth(value: unknown): ProviderHealthMap {
  const map: ProviderHealthMap = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return map;
  for (const [ref, item] of Object.entries(value as Record<string, unknown>).slice(0, 64)) {
    if (!item || typeof item !== "object" || !/^[a-z][a-z0-9-]*(:[A-Za-z0-9-]{1,64})?$/.test(ref)) continue;
    const entry = item as Record<string, unknown>;
    if (!(endpointStates as readonly unknown[]).includes(entry.state) || typeof entry.at !== "string" || typeof entry.runId !== "string") continue;
    const failure = plain(entry.lastFailure, 200);
    map[ref] = { state: entry.state as EndpointState, at: plain(entry.at, 40), runId: plain(entry.runId, 64), served: count(entry.served), failures: count(entry.failures), ...(failure ? { lastFailure: failure } : {}) };
  }
  return map;
}

/**
 * What a finished run changes about the health of the providers it used. An endpoint that answered nothing and failed nothing (a fallback
 * that was never needed) says nothing about its provider, so it leaves what was recorded as it was.
 */
export function healthAfterRun(records: readonly EndpointRecord[], refs: Partial<Record<EndpointRecord["role"], string>>, run: { id: string; at: string }): ProviderHealthMap {
  const updates: ProviderHealthMap = {};
  for (const record of records) {
    const ref = refs[record.role];
    if (!ref || (record.served === 0 && record.failures === 0)) continue;
    updates[ref] = { state: record.state, at: run.at, runId: run.id, served: record.served, failures: record.failures, ...(record.lastFailure ? { lastFailure: record.lastFailure } : {}) };
  }
  return updates;
}

/* ---------- what the person is told ---------- */

/** The mark that tells the consent list which provider is the fallback. */
export const FALLBACK_MARK = " (fallback)";

/** What a fallback is called in the list when its provider has no name to show. It is still named, as a fallback. */
const UNNAMED_FALLBACK = "Second provider";

/**
 * The providers that will see a pentest's target data, as the consent dialog lists them and the run's record keeps them: the model's
 * own provider first, then the fallback's with its mark, when there is a fallback.
 *
 * A fallback is always listed, with its mark, whatever it is called. Display names are not unique: the names of custom endpoints may repeat
 * (only their ids are unique), and one may be called "Morph" or "OpenAI API" like a built-in provider. Leaving the second provider out because
 * its name equals the first's would hide a second host that receives the target's data, and the server, seeing no mark in the list, would not
 * hold the dialog to naming it. The mark is what tells the server that a fallback exists (`namesFallback`).
 */
export function consentProviders(primary: string, fallback?: string | null): string[] {
  const first = primary.trim();
  if (fallback === undefined || fallback === null) return [first];
  return [first, `${fallback.trim() || UNNAMED_FALLBACK}${FALLBACK_MARK}`];
}

/** Whether a list of provider names (as the dialog listed them) names a fallback. */
export const namesFallback = (providers: readonly string[] | undefined): boolean => !!providers?.some(name => name.endsWith(FALLBACK_MARK));

/** The sentence under the providers in the consent dialog. */
export function consentProvidersNote(providers: readonly string[]): string {
  return namesFallback(providers)
    ? msg("These providers receive what the tester sends and reads: requests, responses and command output from the target. The fallback receives it only when the first provider cannot answer (a refused key, no credit, an outage), never after a refusal.")
    : msg("This provider receives what the tester sends and reads: requests, responses and command output from the target.");
}

/** "OpenAI API · gpt-5-mini, then Morph · glm-5 if it cannot answer": the chain a run will use, for the Model step. */
export function chainLine(first: { label: string; model: string }, second?: { label: string; model: string } | null): string {
  const one = `${first.label} · ${first.model}`;
  return second ? say("{first}, then {second} if it cannot answer", { first: one, second: `${second.label} · ${second.model}` }) : one;
}
