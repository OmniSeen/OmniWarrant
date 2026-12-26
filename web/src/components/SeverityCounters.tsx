import { SEVERITIES, countsLabel, type SeverityCounts } from "../findings-view";
import { t } from "../i18n";
import { severityWord } from "../i18n/words";

/** The first letter of each severity, as the page's language names it. */
const LETTER = { critical: t("C@@severity-letter"), high: t("H@@severity-letter"), medium: t("M@@severity-letter"), low: t("L@@severity-letter") } as const;

/**
 * How many findings of each severity, as C, H, M and L with the severity's colour. `compact` leaves out the severities with none (a group
 * header in the findings list); without it all four show and the empty ones are dimmed, so that rows of a table line up.
 */
export function SeverityCounters({ counts, compact = false }: { counts: SeverityCounts; compact?: boolean }) {
  const shown = compact ? SEVERITIES.filter((severity) => counts[severity] > 0) : SEVERITIES;
  if (!shown.length) return null;
  return (
    <span className="severity-counters" role="img" aria-label={countsLabel(counts)}>
      {shown.map((severity) => (
        <span key={severity} className="severity-counter" data-empty={counts[severity] === 0 ? "true" : undefined} title={`${counts[severity]} ${severityWord(severity).toLowerCase()}`}>
          <i className={`severity-square ${severity}`} aria-hidden="true" />
          <span aria-hidden="true">{LETTER[severity]}</span>
          <span aria-hidden="true">{counts[severity]}</span>
        </span>
      ))}
    </span>
  );
}
