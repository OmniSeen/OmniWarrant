import { useState } from "react";
import { BENCH_SUITE_LIST, type BenchReportView, type BenchSuiteId } from "../../../src/shared/bench";
import { PUBLISHED_ELSEWHERE, PUBLISHED_RESULTS, type PublishedResult } from "../../../src/shared/published-results";
import { Button } from "../components/controls/Button";
import { msg, t } from "../i18n";
import { passes } from "./benchmark-view";
import { percentText } from "./BenchmarkCards";

const BOX_TEXT: Record<PublishedResult["box"], string> = { black: msg("Black box"), white: msg("White box"), unstated: msg("Box type not stated") };

/** A suite's published scores, highest first, with what OmniWarrant measured in `report` placed among them. */
export function PublishedResults({ suite, report }: { suite: BenchSuiteId; report?: BenchReportView }) {
  const counted = report?.detection
    ? { done: report.detection.found, of: report.detection.flaws }
    : report ? { done: report.challengesRate.solved, of: report.challengesRate.ran } : undefined;
  const mine = report && counted && counted.of ? { report, ...counted, percent: (counted.done / counted.of) * 100 } : undefined;
  const rows = [...PUBLISHED_RESULTS[suite]].sort((a, b) => b.percent - a.percent);
  const place = mine ? rows.filter((row) => row.percent >= mine.percent).length : 0;
  const elsewhere = PUBLISHED_ELSEWHERE[suite];
  const bar = (percent: number) => <div className="progress-track"><div className="progress-fill" style={{ width: `${percent}%` }} /></div>;
  const own = (
    <tr key="mine" data-mine="true">
      <td><strong>OmniWarrant</strong><small>{t("You")}</small></td>
      {mine ? (
        <>
          <td><strong>{mine.done}/{mine.of} ({percentText(mine.percent / 100)})</strong>{bar(mine.percent)}</td>
          <td>
            {t("Tested on the running application only.")} {t("Model: {model}", { model: mine.report.model })}.{" "}
            {mine.report.detection ? t("Known flaws found") : t("Challenges tried: {count}. Attempts for each: {attempts}.", { count: mine.of, attempts: mine.report.attempts })}
          </td>
          <td>{mine.report.startedAt.slice(0, 10)}</td>
          <td>{t("This computer")}</td>
        </>
      ) : <td colSpan={4}>{t("not measured yet")}</td>}
    </tr>
  );
  const lines = rows.map((row, index) => (
    <tr key={index}>
      <td>{t(row.who)}{row.selfReported && <small>{t("Self-reported")}</small>}</td>
      <td><strong>{row.score}</strong>{bar(row.percent)}</td>
      <td>
        {row.allCategories && <strong>{t("All categories, not a web score.")} </strong>}
        {t(BOX_TEXT[row.box])}. {row.model ? t("Model: {model}", { model: row.model }) : t("Model not stated")}.{" "}
        {row.notes.map((item) => t(item.text, item.values)).join(" ")}
      </td>
      <td>{row.date ?? t("Not stated")}</td>
      <td>{row.url ? <a href={row.url} target="_blank" rel="noreferrer">{row.source}</a> : t(row.source)}</td>
    </tr>
  ));
  lines.splice(place, 0, own);
  return (
    <>
      {rows.length === 0 && <p className="bench-note">{t("No published result found.")}</p>}
      <div className="bench-scroll">
        <table className="bench-table bench-published">
          <thead><tr><th>{t("Who")}</th><th>{t("Score")}</th><th>{t("Conditions")}</th><th>{t("Date")}</th><th>{t("Source")}</th></tr></thead>
          <tbody>{lines}</tbody>
        </table>
      </div>
      {elsewhere && <p className="bench-note">{t(elsewhere.text)} <a href={elsewhere.url} target="_blank" rel="noreferrer">{elsewhere.source}</a></p>}
      {rows.length > 0 && <p className="bench-note">{t("Conditions differ from one row to the next, and from yours: model, what the tool was given, challenges and attempts, limits and who scored. Read these as landmarks, not a ranking.")}</p>}
    </>
  );
}

/** The same table on the Benchmarks page, before and after any pass: one suite at a time, with its last scored pass. */
export function Standings({ history }: { history: readonly BenchReportView[] }) {
  const [suite, setSuite] = useState<BenchSuiteId>("xbow");
  return (
    <section className="bench-card" aria-label={t("Where you stand")}>
      <h2>{t("Where you stand")}</h2>
      <div className="bench-folder" role="group" aria-label={t("Published results by benchmark")}>
        {BENCH_SUITE_LIST.filter((item) => !item.unavailable).map((item) => (
          <Button key={item.id} className="button" aria-pressed={item.id === suite} data-chosen={item.id === suite ? "true" : undefined} onClick={() => setSuite(item.id as BenchSuiteId)}>{item.name}</Button>
        ))}
      </div>
      <PublishedResults suite={suite} report={passes(suite, history).at(-1)?.report} />
    </section>
  );
}
