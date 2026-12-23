import { citationHint, citationLabel, citationTone, type QuoteCheck } from "../../../src/shared/citations";

/**
 * Whether the lines quoted as evidence were found in what the run's commands sent and printed: green when every line
 * was, amber when one was not, grey when the check could not say. A run that did not check says "Not checked".
 */
export function CitationBadge({ check }: { check: QuoteCheck | undefined }) {
  return (
    <span className={`fd-badge fd-badge-${citationTone(check)}`} title={citationHint(check)}>
      {citationLabel(check)}
    </span>
  );
}
