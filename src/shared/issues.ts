import { say } from "./i18n-mark";
import type { PentestFindingRecord } from "./pentest";
import { latestRetest, retestsSince } from "./retests";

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
  const one = runs === 1;
  return {
    text: one ? say("Seen in 1 earlier run") : say("Seen in {count} earlier runs", { count: runs }),
    hint: first
      ? one
        ? say("Reported in 1 earlier run of this pentest, the first on {date}. What you decided about it carries over to this run.", { date: first })
        : say("Reported in {count} earlier runs of this pentest, the first on {date}. What you decided about it carries over to this run.", { count: runs, date: first })
      : one
        ? say("Reported in 1 earlier run of this pentest. What you decided about it carries over to this run.")
        : say("Reported in {count} earlier runs of this pentest. What you decided about it carries over to this run.", { count: runs }),
    tone: "muted",
  };
}

/** "Found again after a fix" on a finding the owner marked fixed before this run, which found it once more. */
export function reopenedPill(finding: Pick<PentestFindingRecord, "reopened">): IssuePill | undefined {
  const reopened = finding.reopened;
  if (!reopened) return undefined;
  const decided = day(reopened.at);
  const fixed = reopened.from === "fixed";
  return {
    text: say("Found again after a fix"),
    hint: decided
      ? fixed
        ? say("You marked this fixed on {date}. This run found it again, so it is open.", { date: decided })
        : say("You marked this resolved on {date}. This run found it again, so it is open.", { date: decided })
      : fixed
        ? say("You marked this fixed. This run found it again, so it is open.")
        : say("You marked this resolved. This run found it again, so it is open."),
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
  switch (latest.verdict) {
    case "reproduced":
      return {
        text: say("Retest: reproduced"),
        hint: on
          ? say("The latest retest ({date}) replayed this finding's proof of concept and it showed the effect again.", { date: on })
          : say("The latest retest replayed this finding's proof of concept and it showed the effect again."),
        tone: "warn",
      };
    case "not_reproduced":
      return {
        text: say("Retest: not reproduced"),
        hint: on
          ? say("The latest retest ({date}) replayed this finding's proof of concept and it no longer showed the effect. That is not proof of a fix: open the finding to read the output.", { date: on })
          : say("The latest retest replayed this finding's proof of concept and it no longer showed the effect. That is not proof of a fix: open the finding to read the output."),
        tone: "muted",
      };
    default:
      return {
        text: say("Retest: inconclusive"),
        hint: on
          ? say("The latest retest ({date}) could not reach a verdict. Open the finding to see why.", { date: on })
          : say("The latest retest could not reach a verdict. Open the finding to see why."),
        tone: "muted",
      };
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
  const name = typeof event.title === "string" && event.title ? event.title : typeof event.issue_id === "string" ? event.issue_id : say("an earlier issue");
  if (result === "reproduced") return say("Retest, still present: {name}", { name });
  if (result === "not_reproduced") return say("Retest, no longer reproduces: {name}", { name });
  if (result === "inconclusive") return say("Retest, inconclusive: {name}", { name });
  return say("Retest, {result}: {name}", { result: RETEST_LABEL[result] ?? result, name });
}
