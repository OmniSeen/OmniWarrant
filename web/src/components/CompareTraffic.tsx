import { useState } from "react";
import { COMPARISON_NOTE, type ExchangeComparison } from "../../../src/shared/exchange-compare";
import type { PentestFindingRecord } from "../../../src/shared/pentest";
import { msg } from "../../../src/shared/i18n-mark";
import { errorMessage, request } from "../api";
import { t, tServer } from "../i18n";
import { comparablePairs, comparisonFacts, type ComparePair } from "../pages/pentests/run-traffic";
import { ChevronRight } from "./icons";
import { Loading } from "./ui";
import "./exchange-viewer.css";

/*
 * The "Compare" card of a pentest finding: two of its linked requests set side by side by calculation, from what the engine stored when the
 * proof of concept ran. It reads, sends nothing and gives no verdict. It shows what the two requests carried (as accounts and as fingerprints,
 * never as credentials), how the target answered and which fields of the answers differ (by name, never by value).
 */

/**
 * What the server adds to a comparison's limitations (src/harnesses/pentest/exchanges.ts). Marked here so that the dictionaries hold
 * the sentences and `tServer` can say them in the page's language, like the ones the comparison itself words (exchange-compare.ts).
 */
export const UNSOUND_LIMITS: readonly string[] = [
  msg("first: its stored files are not the ones that were hashed when it was written, so what it shows may not be what was captured"),
  msg("second: its stored files are not the ones that were hashed when it was written, so what it shows may not be what was captured"),
];

function PairRow({ pair, engagementId, runId }: { pair: ComparePair; engagementId: string; runId: string }) {
  const [comparison, setComparison] = useState<ExchangeComparison>();
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  function opened() {
    if (asked) return;
    setAsked(true);
    const query = `first=${encodeURIComponent(pair.first.exchange)}&second=${encodeURIComponent(pair.second.exchange)}`;
    request<{ comparison: ExchangeComparison }>(`/pentests/${encodeURIComponent(engagementId)}/runs/${encodeURIComponent(runId)}/traffic/compare?${query}`)
      .then(result => setComparison(result.comparison))
      .catch(failure => {
        // Read in the server's own words, before anything translates them.
        const missing = failure instanceof Error && /not found/i.test(failure.message);
        setError(missing ? t("The files of one of these exchanges are not in the run's evidence folder. A run that is still working copies them out of its sandbox when it ends.") : tServer(errorMessage(failure)));
        setAsked(false);
      });
  }

  return (
    <details className="run-details" onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) opened(); }}>
      <summary className="run-row">
        <ChevronRight size={10} className="run-chevron" />
        <span className="run-grow truncate">{pair.label}</span>
      </summary>
      <div className="run-expanded">
        {error && <p className="exchange-warning" role="status">{error}</p>}
        {!comparison && !error && <Loading />}
        {comparison && (
          <>
            <dl className="compare-facts">
              {comparisonFacts(comparison).map(fact => (
                <div key={fact.label}>
                  <dt>{fact.label}</dt>
                  <dd>{fact.value}</dd>
                </div>
              ))}
            </dl>
            {comparison.limitations.length > 0 && (
              <div className="compare-limits">
                <p>{t("What limits this comparison")}</p>
                <ul>{comparison.limitations.map(limit => <li key={limit}>{tServer(limit)}</li>)}</ul>
              </div>
            )}
          </>
        )}
      </div>
    </details>
  );
}

export function CompareTraffic({ finding }: { finding: PentestFindingRecord }) {
  const pairs = comparablePairs(finding.linked_traffic ?? []);
  if (!pairs.length) return null;
  return (
    <section className="fd-section" aria-label={t("Compare")}>
      <h3>{t("Compare")}</h3>
      <p className="helper">
        {t("Two of the requests above set side by side by calculation, from what the proxy captured when the proof of concept ran. Nothing is sent, and nothing here says whether the request was allowed.")}
      </p>
      <div className="linked-traffic-list">
        {pairs.map(pair => <PairRow key={`${pair.first.exchange}-${pair.second.exchange}`} pair={pair} engagementId={finding.engagementId} runId={finding.runId} />)}
      </div>
      <p className="linked-note">{t(COMPARISON_NOTE)}</p>
    </section>
  );
}
