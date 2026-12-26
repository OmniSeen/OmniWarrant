import type { ReactNode } from "react";
import type { FindingRecord, Report } from "../../../src/shared/contracts";
import type { Sweep, SweepDisposition } from "../../../src/harnesses/code-scanning/types";
import { DISPOSITION_LABELS, occurrenceLocation, occurrencePill, scanTally, sweepRows, sweepSentence, sweepTotals, tallyLine, totalsLine } from "../../../src/shared/sweep";
import { GATE_LABELS } from "../review-gates";
import { CodeSnippet, FindingMarkdown } from "./FindingContent";
import { t } from "../i18n";
import { tRich } from "../i18n/rich";

/**
 * What a scan shows of its sweeps: the pill on a confirmed finding, the places the sweep settled in the
 * finding's own view, and the block on the scan's page with the count that checks them. Every number
 * comes from `src/shared/sweep.ts`, which the command line uses too, so the two never disagree.
 */

// A place that is a finding wants a look (amber); one that code stops is settled (green); a downgraded one is a note (grey).
const TONES = { finding: "warn", eliminated: "good", downgraded: "muted" } as const satisfies Record<SweepDisposition, string>;

/** "3 occurrences" on a confirmed finding that was swept; nothing for one that was not. */
export function OccurrencePill({ sweep }: { sweep: Sweep | undefined }) {
  const pill = occurrencePill(sweep);
  if (!pill) return null;
  return <span className={`fd-badge fd-badge-${pill.tone}`} title={pill.hint}>{pill.text}</span>;
}

/** The count of a scan's candidates, as one line. It says so when the three outcomes do not add up. */
export function CountCheck({ scan, action }: { scan: Pick<Report, "findings" | "execution">; action?: ReactNode }) {
  const tally = scanTally(scan);
  if (!tally.candidates) return null;
  return (
    <div className={`scan-running-notice scan-count${tally.balanced ? "" : " is-open"}`} role="status">
      <span>
        <strong>{t("Count check")}</strong> · {tallyLine(tally)}.
        {tally.merged > 0 && ` ${tally.merged === 1 ? t("1 is held inside another finding as a duplicate report.") : t("{count} are held inside another finding as a duplicate report.", { count: tally.merged })}`}
      </span>
      {action}
    </div>
  );
}

function Occurrences({ sweep, scanId, hrefFor }: { sweep: Sweep; scanId: string; hrefFor?: (key: string) => string }) {
  return (
    <ul className="fd-occurrences">
      {sweep.occurrences.map((occurrence) => (
        <li key={`${occurrence.file}:${occurrence.line}:${occurrence.endLine}`} className="fd-occurrence">
          <div className="fd-occurrence-head">
            <span className={`fd-badge fd-badge-${TONES[occurrence.disposition]}`}>{t(DISPOSITION_LABELS[occurrence.disposition])}</span>
            <code>{occurrenceLocation(occurrence)}</code>
            {occurrence.disposition === "finding" && occurrence.findingId && hrefFor && (
              <a href={hrefFor(`${scanId}:${occurrence.findingId}`)}>{t("Open the finding")}</a>
            )}
          </div>
          <FindingMarkdown file={occurrence.file}>{occurrence.reason}</FindingMarkdown>
          {occurrence.defense && (
            <CodeSnippet
              title={t("Code that stops it · {gate}", { gate: GATE_LABELS[occurrence.defense.gate] })}
              location={occurrenceLocation(occurrence.defense)}
              language={occurrence.defense.file}
              source={occurrence.defense.code}
              startLine={occurrence.defense.line}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

/** A finding's own view of its sweep: what was searched for, and what became of each place. */
export function SweepSection({ finding, hrefFor }: { finding: FindingRecord; hrefFor?: (key: string) => string }) {
  const sweep = finding.sweep;
  if (!sweep || finding.validation !== "validated") return null;
  return (
    <section className="fd-section fd-sweep">
      <h3>{t("Sweep")}</h3>
      <p className="fd-sweep-summary">{sweepSentence(sweep)}</p>
      {sweep.status === "swept" && (
        <p className="fd-sweep-pattern muted">
          {t("Looked for: {pattern}", { pattern: sweep.pattern })}
          {sweep.queries.length > 0 && <> · {tRich("searched for {queries}", { queries: <>{sweep.queries.map((query) => <code key={query}>{query}</code>)}</> })}</>}
        </p>
      )}
      {sweep.occurrences.length > 0 && <Occurrences sweep={sweep} scanId={finding.scanId} hrefFor={hrefFor} />}
    </section>
  );
}

/**
 * The block on a scan's page. It explains what a sweep is, states the count that checks the scan, and lists
 * the confirmed findings that were swept with what each sweep found.
 */
export function SweepBlock({ scan, hrefFor }: { scan: Report; hrefFor?: (key: string) => string }) {
  const rows = sweepRows(scan.findings);
  if (!rows.length && !scanTally(scan).candidates) return null;
  return (
    <section className="card sweep-block" aria-label={t("Sweep")}>
      <header className="card-header">
        <h3>{t("Sweep")}</h3>
        <span className="muted truncate">{totalsLine(sweepTotals(rows))}</span>
      </header>
      <p className="card-note">
        {t("When a finding is confirmed, the scan searches the code for other places with the same pattern and settles each one: a finding, eliminated by code it cites, or downgraded. The code is read, never run.")}
      </p>
      <CountCheck scan={scan} />
      {rows.length > 0 && (
        <ul className="sweep-list">
          {rows.map(({ finding, sweep }) => (
            <li key={finding.id} className="sweep-row">
              <div className="sweep-row-head">
                {hrefFor ? <a className="truncate" href={hrefFor(`${scan.id}:${finding.id}`)}>{finding.title}</a> : <span className="truncate">{finding.title}</span>}
                <OccurrencePill sweep={sweep} />
              </div>
              <p className="muted">{sweepSentence(sweep)}</p>
              {sweep.occurrences.length > 0 && <Occurrences sweep={sweep} scanId={scan.id} hrefFor={hrefFor} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
