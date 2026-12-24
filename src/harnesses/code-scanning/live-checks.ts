import { join } from "node:path";
import { z } from "zod";
import { atomicJson, isMissing, processLock, readRegular, regularDirectory } from "../../core/files";
import { liveResults, type LiveCheck } from "../../shared/scan-leads";
import type { Store } from "./store";

/**
 * What pentests found out about the findings of a code scan, kept beside the scan's own files (`projects/<id>/live-checks.json`): one
 * entry for each finding, under the finding's id, which is the same flaw in the same place from one scan to the next, as the triage's
 * is. It is a record of what a pentest run said; the scan's report and the owner's triage are never changed by it.
 *
 * The latest run that learned something wins. A run that did not get to a finding ("not tested") says nothing about it, so it never
 * replaces what an earlier run found out, and is kept only where there is nothing else.
 */

const checkSchema = z.object({
  result: z.enum(liveResults), reason: z.string().max(300),
  scanId: z.string().max(100), pentestId: z.string().max(100), pentestName: z.string().max(200), runId: z.string().max(100), at: z.string().max(40),
  findings: z.array(z.object({ id: z.string().max(20), title: z.string().max(180) })).max(10),
});
const fileSchema = z.record(z.string(), z.unknown());
/** A finding's id, as the scan's triage keys it. */
const FINDING_ID = /^[a-zA-Z0-9-]+$/;

export type LiveChecks = Record<string, LiveCheck>;
const FILE = "live-checks.json";
const LOCK = "live-checks.lock";

/** The checks on file. A file that cannot be read, or an entry that is not one, reads as no check: it is a view of what pentests said, not what a scan relies on. */
export async function readLiveChecks(store: Pick<Store, "dir">): Promise<LiveChecks> {
  let parsed: Record<string, unknown>;
  try { parsed = fileSchema.parse(JSON.parse(await readRegular(join(store.dir, FILE), 4 * 1024 * 1024))); }
  catch { return {}; }
  const checks: LiveChecks = {};
  for (const [id, value] of Object.entries(parsed)) {
    const entry = FINDING_ID.test(id) ? checkSchema.safeParse(value) : undefined;
    if (entry?.success) checks[id] = entry.data;
  }
  return checks;
}

/** The check of one finding as a part of its record, or nothing. */
export const liveOf = (checks: LiveChecks, findingId: string): { live?: LiveCheck } => (checks[findingId] ? { live: checks[findingId] } : {});

/** Which check stays when a run reports one for a finding that already has one. */
export function keepNewer(existing: LiveCheck | undefined, incoming: LiveCheck): LiveCheck {
  return incoming.result === "not-tested" && existing && existing.result !== "not-tested" ? existing : incoming;
}

/** Two runs that end together write one after the other: the lock below is for other processes, and it refuses this one. */
const writing = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (writing.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
  writing.set(key, run);
  void run.finally(() => { if (writing.get(key) === run) writing.delete(key); }).catch(() => {});
  return run;
}

/**
 * Puts a run's checks on file, each under its finding's id. Only for a project whose folder exists: the checks of a scan that is gone
 * are not made up a place. It returns whether they were written; a caller that must not fail over it catches what it throws.
 */
export function recordLiveChecks(store: Pick<Store, "dir">, incoming: LiveChecks): Promise<boolean> {
  if (!Object.keys(incoming).length) return Promise.resolve(true);
  return oneAtATime(store.dir, async () => {
    try { await regularDirectory(store.dir); } catch (error) { if (isMissing(error)) return false; throw error; }
    const release = await processLock(join(store.dir, LOCK));
    try {
      const all = await readLiveChecks(store);
      for (const [id, check] of Object.entries(incoming)) all[id] = keepNewer(all[id], check);
      await atomicJson(join(store.dir, FILE), all, { durable: true });
      return true;
    } finally { await release(); }
  });
}
