import type { PentestFindingRecord } from "./pentest";
import { latestRetest, retestVerdictLabel, retestsSince } from "./retests";

/**
 * What a screen says about an issue: one flaw followed from run to run (the ledger is src/harnesses/pentest/issues.ts). The numbers
 * come from the record the server builds; this file only words them, so the dashboard and its tests say the same thing.
 */

export interface IssuePill {
  text: string;
  hint: string;
  tone: "muted" | "warn";
}

const day = (iso: string | undefined): string => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "");

/** "Seen in 2 earlier runs" on a finding that earlier runs of the same pentest reported too; nothing on one that is new. */
export function seenPill(finding: Pick<PentestFindingRecord, "earlierRuns" | "firstSeenAt">): IssuePill | undefined {
  const runs = finding.earlierRuns;
  if (!runs || !Number.isInteger(runs) || runs < 1) return undefined;
  const first = day(finding.firstSeenAt);
  return {
    text: `Seen in ${runs} earlier ${runs === 1 ? "run" : "runs"}`,
    hint: `Reported in ${runs} earlier ${runs === 1 ? "run" : "runs"} of this pentest${first ? `, the first on ${first}` : ""}. What you decided about it carries over to this run.`,
    tone: "muted",
  };
}

/** "Found again after a fix" on a finding the owner marked fixed before this run, which found it once more. */
export function reopenedPill(finding: Pick<PentestFindingRecord, "reopened">): IssuePill | undefined {
  const reopened = finding.reopened;
  if (!reopened) return undefined;
  const decided = day(reopened.at);
  return {
    text: "Found again after a fix",
    hint: `You marked this ${reopened.from === "fixed" ? "fixed" : "resolved"}${decided ? ` on ${decided}` : ""}. This run found it again, so it is open.`,
    tone: "warn",
  };
}

/**
 * What the latest retest of the issue said (the Retest button, src/shared/retests.ts): "Retest: reproduced", "Retest: not reproduced" or
 * "Retest: inconclusive". Nothing for a finding that was never retested, nor one that a run found again after the last retest. Not reproduced
 * is not warned about and not praised: it is no proof of a fix.
 */
export function retestPill(finding: { retests?: PentestFindingRecord["retests"]; foundAt?: string }): IssuePill | undefined {
  const latest = latestRetest(retestsSince(finding.retests, finding.foundAt));
  if (!latest) return undefined;
  const on = day(latest.at);
  const when = `The latest retest${on ? ` (${on})` : ""}`;
  switch (latest.verdict) {
    case "reproduced":
      return { text: `Retest: ${retestVerdictLabel("reproduced").toLowerCase()}`, hint: `${when} replayed this finding's proof of concept and it showed the effect again.`, tone: "warn" };
    case "not_reproduced":
      return { text: `Retest: ${retestVerdictLabel("not_reproduced").toLowerCase()}`, hint: `${when} replayed this finding's proof of concept and it no longer showed the effect. That is not proof of a fix: open the finding to read the output.`, tone: "muted" };
    default:
      return { text: `Retest: ${retestVerdictLabel("inconclusive").toLowerCase()}`, hint: `${when} could not reach a verdict. Open the finding to see why.`, tone: "muted" };
  }
}

/** How the engine words the result of replaying an earlier issue's proof of concept (engine/src/ph4/issues.py). */
export const RETEST_LABEL: Readonly<Record<string, string>> = {
  reproduced: "still present", not_reproduced: "no longer reproduces", inconclusive: "inconclusive",
};

/** The line the run's progress shows for one retest event, or null for an event that is not one. */
export function retestLine(event: { event?: unknown; result?: unknown; title?: unknown; issue_id?: unknown }): string | null {
  if (event.event !== "retest") return null;
  const result = typeof event.result === "string" ? event.result : "inconclusive";
  const name = typeof event.title === "string" && event.title ? event.title : typeof event.issue_id === "string" ? event.issue_id : "an earlier issue";
  return `Retest, ${RETEST_LABEL[result] ?? result}: ${name}`;
}
