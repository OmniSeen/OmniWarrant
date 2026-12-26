import { BENCH_SOURCES, BENCH_SUITE_LIST, type BenchDownloadView, type BenchReportView, type BenchSuiteId } from "../../../src/shared/bench";
import { Button } from "../components/controls/Button";
import { CheckCircle2, CircleSlash, Clock, Play, RefreshCw } from "../components/icons";
import { dateTime } from "../components/ui";
import { intlLocale, msg, t } from "../i18n";
import { cardState, passes, type CardState } from "./benchmark-view";

const STATE_LABEL: Record<CardState, string> = {
  unavailable: msg("Unavailable"),
  running: msg("Running"),
  downloading: msg("Downloading…"),
  ready: msg("Ready"),
  download: msg("To download"),
};
const STATE_ICON = { unavailable: CircleSlash, running: RefreshCw, downloading: RefreshCw, ready: CheckCircle2, download: Clock } as const;

export const percentText = (value: number): string => new Intl.NumberFormat(intlLocale, { style: "percent", maximumFractionDigits: 1 }).format(value);

/** The success rates of a suite's earlier passes, oldest first, on a scale fixed from 0 to 100 %. Each point says its date and rate. */
export function Sparkline({ points }: { points: { id: string; startedAt: string; rate: number }[] }) {
  const width = 160, height = 40, pad = 5;
  const x = (index: number) => (points.length === 1 ? width - pad : pad + (index * (width - 2 * pad)) / (points.length - 1));
  const y = (rate: number) => height - pad - rate * (height - 2 * pad);
  return (
    <svg className="bench-spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={t("Success rate of the earlier passes: {rates}", { rates: points.map((point) => percentText(point.rate)).join(", ") })}>
      <line x1={pad} x2={width - pad} y1={y(0)} y2={y(0)} className="bench-spark-base" />
      {points.length > 1 && <polyline points={points.map((point, index) => `${x(index)},${y(point.rate)}`).join(" ")} />}
      {points.map((point, index) => (
        <g key={point.id}>
          <circle cx={x(index)} cy={y(point.rate)} r={index === points.length - 1 ? 4 : 2.5} />
          <circle cx={x(index)} cy={y(point.rate)} r={9} className="bench-spark-hit"><title>{`${dateTime(point.startedAt)}: ${percentText(point.rate)}`}</title></circle>
        </g>
      ))}
    </svg>
  );
}

/** The Benchmarks home: one card for each suite, with its state, its last score and what can be done now. */
export function BenchmarkCards({ history, downloads, disabled, onDownload, onStart, onView }: {
  history: readonly BenchReportView[];
  downloads: readonly BenchDownloadView[];
  disabled: boolean;
  onDownload: (suite: BenchSuiteId) => void;
  onStart: (suite: BenchSuiteId) => void;
  onView: (run: string) => void;
}) {
  return (
    <ul className="bench-cards" aria-label={t("Benchmarks")}>
      {BENCH_SUITE_LIST.map((suite) => {
        const download = downloads.find((item) => item.suite === suite.id);
        const state = cardState(suite, download, history);
        const points = passes(suite.id, history);
        const last = history.find((item) => item.suite === suite.id);
        const score = points.at(-1);
        const Icon = STATE_ICON[state];
        return (
          <li key={suite.id} className="bench-suite-card" data-state={state}>
            <div className="bench-suite-head">
              <h3>{suite.name}</h3>
              <span className="bench-badge" data-state={state}><Icon size={12} />{t(STATE_LABEL[state])}{state === "downloading" && download?.downloading?.percent !== undefined ? ` ${percentText(download.downloading.percent / 100)}` : ""}</span>
            </div>
            <p className="bench-suite-about">{t(suite.about)}</p>
            {suite.unavailable ? <p className="bench-suite-about">{t(suite.unavailable)}</p> : (
              <>
                <div className="bench-suite-score">
                  <div>
                    <strong>{score ? percentText(score.rate) : "—"}</strong>
                    <span>{score ? t("Last score, {date}", { date: dateTime(score.startedAt) }) : t("No score yet")}</span>
                  </div>
                  {points.length > 0 && <Sparkline points={points} />}
                </div>
                <div className="bench-start">
                  {state === "download" && <Button className="button primary" disabled={disabled} onClick={() => onDownload(suite.id as BenchSuiteId)}>{t("Download")}</Button>}
                  {state === "ready" && <Button className="button primary" disabled={disabled} onClick={() => onStart(suite.id as BenchSuiteId)}><Play size={12} />{t("Start")}</Button>}
                  {last && <Button className="button" onClick={() => onView(last.id)}>{t("View")}</Button>}
                </div>
                {state === "download" && <small>{`${BENCH_SOURCES[suite.id as BenchSuiteId].host} · ${suite.licence}`}</small>}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
