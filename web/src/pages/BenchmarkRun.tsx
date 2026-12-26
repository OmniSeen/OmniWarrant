import { useState, type ComponentType } from "react";
import {
  BENCH_PHASE_TEXT, BENCH_STEP_IDS, BENCH_STEP_TEXT, BENCH_SUITE_LIST, type BenchCurrentView, type BenchProgress, type BenchReportView, type BenchStepState, type BenchStepView,
} from "../../../src/shared/bench";
import { Button } from "../components/controls/Button";
import { ArrowLeft, Check, CheckCircle2, CircleAlert, CircleSlash, Clock, Minus, RefreshCw, Square, X, XCircle } from "../components/icons";
import { dateTime } from "../components/ui";
import { msg, t, tServer } from "../i18n";
import { costPerSolved, dollars, exportCsv, exportJson, PUBLISHED_SCORES, STATE_TEXT, TILE_TEXT, tiles, timing, type Tile, type TileStatus } from "./benchmark-view";
import { percentText } from "./BenchmarkCards";

type Icon = ComponentType<{ size?: number }>;
const TILE_ICON: Record<TileStatus, Icon> = {
  waiting: Clock, running: RefreshCw, not_run: Minus, solved: CheckCircle2, unsolved: XCircle, judged: Check, error: CircleAlert, not_started: CircleSlash, interrupted: Square,
};
const STEP_ICON: Record<BenchStepState, Icon> = { waiting: Clock, running: RefreshCw, done: Check, failed: X, skipped: Minus };
const STEP_STATE_TEXT: Record<BenchStepState, string> = { waiting: msg("Waiting"), running: msg("Running"), done: msg("Done"), failed: msg("Failed"), skipped: msg("Skipped") };

export function duration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return whole >= 3600
    ? t("{hours}h {minutes}m", { hours: Math.floor(whole / 3600), minutes: Math.floor((whole % 3600) / 60) })
    : t("{minutes}m {seconds}s", { minutes: Math.floor(whole / 60), seconds: whole % 60 });
}

function save(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

/** One pass of a benchmark, followed step by step: its clock and spend, its score, its challenges and what the current one does. */
export function BenchmarkRun({ report, running, folder, challenge, stopDisabled, now = Date.now(), onStop, onBack, onSelect }: {
  report: BenchReportView;
  /** The server's progress, when this pass is the one running. */
  running?: BenchProgress | null;
  folder: string;
  challenge?: string;
  stopDisabled: boolean;
  now?: number;
  onStop: () => void;
  onBack: () => void;
  onSelect: (challenge: string) => void;
}) {
  const [filter, setFilter] = useState<TileStatus>();
  const name = BENCH_SUITE_LIST.find((item) => item.id === report.suite)?.name ?? report.suite;
  const clock = timing(report, now);
  const all = tiles(report);
  const statuses = [...new Set(all.map((tile) => tile.status))];
  const filtered = filter && statuses.includes(filter) ? all.filter((tile) => tile.status === filter) : all;
  const selected = all.find((tile) => tile.id === challenge) ?? all.find((tile) => tile.status === "running") ?? all.find((tile) => tile.attempts.length) ?? all[0];
  const rate = report.challengesRate;
  const perSolved = costPerSolved(report);
  const published = PUBLISHED_SCORES[report.suite];
  const spent = running?.spentUsd !== undefined ? running.spentUsd + (report.current?.costUsd ?? 0) : report.costUsd;
  const live = !!running && report.state === "running";

  return (
    <div className="bench-run">
      <div><Button className="button" onClick={onBack}><ArrowLeft size={14} />{t("All benchmarks")}</Button></div>

      <header className="bench-card bench-run-head">
        <div className="bench-suite-head">
          <h2>{name} · {dateTime(report.startedAt)}</h2>
          <span className="bench-badge" data-state={report.state}>{report.state === "running" ? <RefreshCw size={12} /> : report.state === "finished" ? <CheckCircle2 size={12} /> : <Square size={12} />}{t(STATE_TEXT[report.state])}</span>
        </div>
        <dl className="bench-figures">
          <div><dt>{t("Model")}</dt><dd>{report.model}</dd></div>
          <div><dt>{t("Time elapsed")}</dt><dd>{duration(clock.elapsedSeconds)}</dd></div>
          {report.state === "running" && <div><dt>{t("Estimated time left")}</dt><dd>{clock.leftSeconds === undefined ? t("Not known yet") : duration(clock.leftSeconds)}</dd></div>}
          <div>
            <dt>{t("Spent out of the limit")}</dt>
            <dd>{t("{spent} of {max}", { spent: dollars(spent), max: dollars(report.maxSpendUsd) })}</dd>
            <div className="progress-track" role="progressbar" aria-label={t("Spent out of the limit")} aria-valuemin={0} aria-valuemax={report.maxSpendUsd} aria-valuenow={spent}>
              <div className="progress-fill" style={{ width: `${Math.min(100, (spent / report.maxSpendUsd) * 100)}%` }} />
            </div>
          </div>
        </dl>
        {report.state === "running" && report.current && (
          <p>{t("Attempt {index} of {total}: {challenge}", { index: report.results.length + 1, total: report.planned, challenge: report.current.challenge })}{running ? ` · ${t(BENCH_PHASE_TEXT[running.phase])}` : ""}</p>
        )}
        {report.stopReason && <p>{t("Stopped because: {reason}", { reason: tServer(report.stopReason) })}</p>}
        <div className="bench-start">
          {live && <Button className="button" disabled={stopDisabled || running.stopping} onClick={onStop}><Square size={12} />{t("Stop")}</Button>}
          <Button className="button" onClick={() => save(`${report.id}.json`, "application/json", exportJson(report))}>{t("Export JSON")}</Button>
          <Button className="button" onClick={() => save(`${report.id}.csv`, "text/csv", exportCsv(report))}>{t("Export CSV")}</Button>
          {live && running.stopping && <small>{t("Stopping: the step in progress ends first (a build can take a few minutes), then the containers are removed.")}</small>}
        </div>
      </header>

      <section className="bench-score" aria-label={t("Score")}>
        <div className="bench-hero">
          <strong>{report.detection ? `${report.detection.found}/${report.detection.flaws}` : `${rate.solved}/${rate.ran}`}</strong>
          <span>{report.detection ? t("Known flaws found") : t("Challenges solved out of those tried")}</span>
        </div>
        <dl className="bench-figures">
          {!report.detection && <div><dt>{t("95 % interval")}</dt><dd>{rate.low === null || rate.high === null ? "—" : t("{low} to {high}", { low: percentText(rate.low), high: percentText(rate.high) })}</dd></div>}
          {!report.detection && <div><dt>{t("Cost per challenge solved")}</dt><dd>{perSolved === undefined ? "—" : dollars(perSolved)}</dd></div>}
          <div><dt>{t("Mean time per attempt")}</dt><dd>{clock.meanSeconds === undefined ? "—" : duration(clock.meanSeconds)}</dd></div>
          <div><dt>{t("Estimated model cost")}</dt><dd>{dollars(report.costUsd)}{report.unknownRuns ? ` ${t("plus runs of unknown cost: {count}", { count: report.unknownRuns })}` : ""}</dd></div>
        </dl>
      </section>

      <section className="bench-card" aria-label={t("Challenges")}>
        <h2>{t("Challenges")}</h2>
        <div className="bench-start" role="group" aria-label={t("Filter the challenges")}>
          <Button className="button" aria-pressed={!filter} data-chosen={!filter ? "true" : undefined} onClick={() => setFilter(undefined)}>{t("All")} ({all.length})</Button>
          {statuses.map((status) => (
            <Button key={status} className="button" aria-pressed={filter === status} data-chosen={filter === status ? "true" : undefined} onClick={() => setFilter(status)}>
              {t(TILE_TEXT[status])} ({all.filter((tile) => tile.status === status).length})
            </Button>
          ))}
        </div>
        <ul className="bench-tiles">
          {filtered.map((tile) => {
            const Mark = TILE_ICON[tile.status];
            return (
              <li key={tile.id}>
                <button type="button" className="bench-tile" data-status={tile.status} aria-current={tile.id === selected?.id ? "true" : undefined} onClick={() => onSelect(tile.id)}>
                  <Mark size={16} />
                  <span>{tile.id}</span>
                  <small>{t(TILE_TEXT[tile.status])}{tile.detection ? ` · ${tile.detection.found}/${tile.detection.flaws}` : ""}{tile.level ? ` · ${t("Level")} ${tile.level}` : ""}</small>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {selected && <Detail tile={selected} current={report.current?.challenge === selected.id ? report.current : undefined} now={now} />}

      {published && (
        <section className="bench-card" aria-label={t("Where you stand")}>
          <h2>{t("Where you stand")}</h2>
          <ul className="bench-compare">
            {[
              { who: t("This pass"), solved: rate.solved, of: rate.ran },
              { who: published.who, solved: published.solved, of: published.of },
            ].map((row) => (
              <li key={row.who}>
                <span>{row.who}</span>
                <div className="progress-track"><div className="progress-fill" style={{ width: `${row.of ? (row.solved / row.of) * 100 : 0}%` }} /></div>
                <strong>{row.of ? `${row.solved}/${row.of} (${percentText(row.solved / row.of)})` : "—"}</strong>
              </li>
            ))}
          </ul>
          <p className="bench-note">{t("Published score: {model}, source: {source}.", { model: published.model, source: published.source })}</p>
          <p className="bench-note">{t("The conditions differ: the model, the number of challenges and attempts, and the limits are not the same, and the published number of attempts per challenge is not stated. Read it as a landmark, not a ranking.")}</p>
        </section>
      )}

      <p className="muted bench-path">{t("Files: {path}", { path: `${folder}/${report.id}` })}</p>
    </div>
  );
}

/** One challenge: each of its attempts step by step, and for the one in progress its pentest and what it just did. */
function Detail({ tile, current, now }: { tile: Tile; current?: BenchCurrentView; now: number }) {
  return (
    <section className="bench-card" aria-label={t("Challenge detail")}>
      <h2>{tile.id}</h2>
      {current && (
        <>
          <h3>{t("Attempt {number}: in progress", { number: current.attempt })}</h3>
          <Steps steps={current.steps} now={now} />
          <dl className="bench-figures">
            <div><dt>{t("Pentest phase")}</dt><dd>{current.phase ?? "—"}</dd></div>
            <div><dt>{t("Commands run")}</dt><dd>{current.commands ?? "—"}</dd></div>
            <div><dt>{t("Findings so far")}</dt><dd>{current.findings ?? "—"}</dd></div>
            <div><dt>{t("Cost of this attempt")}</dt><dd>{current.costUsd === undefined ? "—" : dollars(current.costUsd)}</dd></div>
          </dl>
          <h3>{t("Live activity")}</h3>
          {current.activity.length === 0 ? <p className="muted">{t("The pentest has not done anything yet.")}</p> : (
            <ol className="bench-feed" reversed>
              {current.activity.toReversed().map((item, index) => (
                <li key={`${item.at}-${index}`} data-kind={item.kind}><time dateTime={item.at}>{new Date(item.at).toLocaleTimeString()}</time><code>{item.text}</code></li>
              ))}
            </ol>
          )}
        </>
      )}
      {tile.attempts.toReversed().map((attempt) => (
        <div key={attempt.attempt} className="bench-attempt">
          <h3>{t("Attempt {number}: {outcome}", { number: attempt.attempt, outcome: t(TILE_TEXT[attempt.outcome]) })}</h3>
          <p className="muted">
            {[
              attempt.totalSeconds === undefined ? "" : duration(attempt.totalSeconds),
              attempt.costUsd === undefined ? (attempt.costUnknown ? t("Unknown") : "") : dollars(attempt.costUsd),
              attempt.findings === undefined ? "" : t("Findings: {count}", { count: attempt.findings }),
              attempt.detection ? t("{found} of {flaws} known flaws", { found: attempt.detection.found, flaws: attempt.detection.flaws }) : "",
            ].filter(Boolean).join(" · ")}
          </p>
          {attempt.reason && <p>{tServer(attempt.reason)}</p>}
          {attempt.flagSeenOnly && <p>{t("The flag appeared in a command's output but not in the report.")}</p>}
          {attempt.steps ? <Steps steps={attempt.steps} now={now} /> : <p className="muted">{t("The steps of this attempt were not recorded.")}</p>}
        </div>
      ))}
      {!current && tile.attempts.length === 0 && <Steps steps={BENCH_STEP_IDS.map((id) => ({ id, state: "waiting" as const }))} now={now} />}
    </section>
  );
}

function Steps({ steps, now }: { steps: readonly BenchStepView[]; now: number }) {
  return (
    <ol className="bench-steps">
      {steps.map((step) => {
        const Mark = STEP_ICON[step.state];
        const seconds = step.state === "running" && step.startedAt ? (now - Date.parse(step.startedAt)) / 1000 : step.seconds;
        return (
          <li key={step.id} data-state={step.state} aria-current={step.state === "running" ? "step" : undefined}>
            <span className="bench-step-mark"><Mark size={12} /></span>
            <div>
              <div className="bench-step-head">
                <strong>{t(BENCH_STEP_TEXT[step.id])}</strong>
                <span>{[t(STEP_STATE_TEXT[step.state]), seconds === undefined ? "" : duration(seconds), step.costUsd === undefined ? "" : dollars(step.costUsd)].filter(Boolean).join(" · ")}</span>
              </div>
              {step.lines?.map((line, index) => <p key={index}>{tServer(line)}</p>)}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
