import type { PentestFindingRecord } from "../../../src/shared/pentest";
import { reopenedPill, seenPill, type IssuePill } from "../../../src/shared/issues";

function Pill({ pill }: { pill: IssuePill }) {
  return <span className={`fd-badge fd-badge-${pill.tone}`} title={pill.hint}>{pill.text}</span>;
}

/**
 * What the issue behind a pentest finding says: how many earlier runs of the pentest reported the same flaw, and whether it is back after
 * a fix the owner had recorded. Nothing for a finding that is new. The words are src/shared/issues.ts's, shared with the tests.
 */
export function IssuePills({ finding }: { finding: Pick<PentestFindingRecord, "earlierRuns" | "firstSeenAt" | "reopened"> }) {
  const reopened = reopenedPill(finding), seen = seenPill(finding);
  return (
    <>
      {reopened && <Pill pill={reopened} />}
      {seen && <Pill pill={seen} />}
    </>
  );
}
