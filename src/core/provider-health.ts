import { join } from "node:path";
import { atomicJson, isMissing, privateDirectory, readRegular } from "./files";
import { readProviderHealth, type ProviderHealthMap } from "../shared/fallback";

/**
 * What the engine's circuit breaker said of each model provider when the last run that used it ended (src/shared/fallback.ts).
 * The breaker itself lives only inside a run; this is the trace it leaves, for the provider's row in Settings. It holds a state, a
 * date, a run's id and two counts per provider, and one of the engine's own short phrases ("no credit left"): never a key, never
 * a provider's text, never anything about a target. Losing it costs a badge.
 */
const FILE = "provider-health.json";
const MAX_BYTES = 256 * 1024;

/** Two runs ending at the same moment write one after the other, so neither loses the other's providers. */
const writing = new Map<string, Promise<unknown>>();

export async function readProviderHealthFile(home: string): Promise<ProviderHealthMap> {
  try { return readProviderHealth(JSON.parse(await readRegular(join(home, FILE), MAX_BYTES))); }
  catch (error) { if (isMissing(error) || error instanceof SyntaxError) return {}; throw error; }
}

/** Keeps the newest word on each provider named in `updates`, and every other provider as it was. */
export function recordProviderHealth(home: string, updates: ProviderHealthMap): Promise<void> {
  if (!Object.keys(updates).length) return Promise.resolve();
  const done = (writing.get(home) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const current = await readProviderHealthFile(home).catch(() => ({} as ProviderHealthMap));
    await privateDirectory(home);
    await atomicJson(join(home, FILE), { ...current, ...updates });
  });
  writing.set(home, done);
  return done;
}
