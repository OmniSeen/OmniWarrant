import type { ReactNode } from "react";
import { t } from "../i18n";
import type { GaugeNote, GaugeRow } from "../pages/pentests/run-gauges";
import "./budget-gauges.css";

/**
 * The gauges of a run or a scan: what it has used of each limit, with a bar where there is a limit, an alert when a limit is close, and what
 * cannot be measured said in words. It only shows numbers worked out elsewhere (pages/pentests/run-gauges.ts); it sends nothing and starts nothing.
 * `action` is a button the page puts beside the notes, such as the one that raises a limit.
 */
export function BudgetGauges({ rows, notes = [], action, label = t("Limits") }: { rows: GaugeRow[]; notes?: GaugeNote[]; action?: ReactNode; label?: string }) {
  if (!rows.length) return null;
  return (
    <div className="budget-gauges" role="group" aria-label={label}>
      <ul className="budget-gauge-list">
        {rows.map((row) => (
          <li key={row.key} className="budget-gauge" data-level={row.level} data-cause={row.cause ? "true" : undefined} title={row.title}>
            <span className="budget-gauge-head">
              <span className="budget-gauge-label">{row.label}</span>
              <span className="budget-gauge-value">{row.value}</span>
              {row.limit && <span className="budget-gauge-limit">{row.limit}</span>}
            </span>
            {row.fill !== null ? (
              <span className="budget-gauge-bar" role="meter" aria-label={row.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(row.fill)} aria-valuetext={`${row.value} ${row.limit}`.trim()}>
                <span className="budget-gauge-fill" style={{ width: `${row.fill}%` }} />
                {row.tick !== null && <span className="budget-gauge-tick" style={{ left: `${row.tick}%` }} aria-hidden="true" />}
              </span>
            ) : (
              <span className="budget-gauge-bar budget-gauge-empty" aria-hidden="true" />
            )}
            {row.detail && <span className="budget-gauge-detail">{row.detail}</span>}
          </li>
        ))}
      </ul>
      {(notes.length > 0 || action) && (
        <div className="budget-gauge-notes">
          {notes.map((note) => (
            <p key={note.text} className="budget-gauge-note" data-tone={note.tone} role="status">{note.text}</p>
          ))}
          {action}
        </div>
      )}
    </div>
  );
}
