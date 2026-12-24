import type { PentestFindingRecord } from "../../../src/shared/pentest";
import { reopenedPill, retestPill, seenPill, type IssuePill } from "../../../src/shared/issues";
import { StatusBadge } from "./StatusBadge";

function Pill({ pill }: { pill: IssuePill }) {
  return <StatusBadge tone={pill.tone} label={pill.text} title={pill.hint} />;
}

/**
 * What the issue behind a pentest finding says: how many earlier runs of the pentest reported the same flaw, whether it is back after
 * a fix the owner had recorded, and what its latest retest said. Nothing for a finding that is new and was never retested. The words are
 * src/shared/issues.ts's, shared with the tests.
 */
export function IssuePills({ finding }: { finding: Pick<PentestFindingRecord, "earlierRuns" | "firstSeenAt" | "reopened" | "retests" | "foundAt"> }) {
  const reopened = reopenedPill(finding), seen = seenPill(finding), retest = retestPill(finding);
  return (
    <>
      {reopened && <Pill pill={reopened} />}
      {seen && <Pill pill={seen} />}
      {retest && <Pill pill={retest} />}
    </>
  );
}
