import { isOutboundRefusal } from "../shared/outbound";
import type { PracticeSiteState, PracticeSiteStatus } from "../shared/practice-status";
import { HOSTED_PRACTICE_TARGETS } from "../shared/practice-targets";
import type { Fetcher } from "./outbound";

/**
 * The live check of the hosted practice sites. It asks only the addresses written in the list, never one a browser or a file gives it,
 * sends a generic User-Agent and nothing else, follows no redirect and reads no page.
 */

/** Below the ten seconds a request to the dashboard may stay silent. */
const TIMEOUT_MS = 6_000;
/** A little under the dashboard's pace, so that each of its asks gets a new look. */
const CACHE_MS = 55_000;
const WORST: Record<PracticeSiteState, number> = { available: 0, error: 1, down: 2 };

type Probe = { state: PracticeSiteState; status?: number };

async function probe(send: Fetcher, url: string): Promise<Probe | undefined> {
  try {
    const response = await send(url, { method: "GET", redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (compatible)" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    await response.body?.cancel().catch(() => {});
    return { state: response.status >= 500 || response.status === 404 ? "error" : "available", status: response.status };
  } catch (error) {
    // A refusal by strict offline mode says nothing about the site.
    return isOutboundRefusal(error) ? undefined : { state: "down" };
  }
}

/** One answer per site: an entry with several addresses is as bad as its worst one, since picking it adds them all. */
async function checkAll(send: Fetcher, checkedAt: string): Promise<PracticeSiteStatus[]> {
  const sites = await Promise.all(HOSTED_PRACTICE_TARGETS.map(async (entry) => {
    const probes = (await Promise.all(entry.urls.map((url) => probe(send, url)))).filter((result) => result !== undefined);
    const worst = probes.sort((a, b) => WORST[b.state] - WORST[a.state])[0];
    return worst ? { id: entry.id, ...worst, checkedAt } : undefined;
  }));
  return sites.filter((site) => site !== undefined);
}

/** A checker that keeps its last answer for about a minute, so that several pages open at once cost one round of requests. */
export function practiceChecker(send: Fetcher, now: () => number = Date.now): () => Promise<PracticeSiteStatus[]> {
  let last: { at: number; sites: Promise<PracticeSiteStatus[]> } | undefined;
  return () => {
    const at = now();
    if (!last || at - last.at >= CACHE_MS) last = { at, sites: checkAll(send, new Date(at).toISOString()) };
    return last.sites;
  };
}
