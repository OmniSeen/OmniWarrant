import { BENCH_MIN_ATTEMPT_USD, type BenchAttemptView, type BenchDownloadView, type BenchSuiteId, type BenchOutcome, type BenchReportView, type BenchStartRequest } from "../../../src/shared/bench";
import { msg } from "../../../src/shared/i18n-mark";

/** What the Benchmarks page works out, apart from the screen (BenchmarksPage.tsx), so that the tests reach it. */

/** The form, as typed. */
export interface BenchForm {
  suite: BenchSuiteId;
  directory: string;
  count: string;
  attempts: string;
  maxSpend: string;
  maxPerAttempt: string;
  minutes: string;
}

export const OUTCOME_TEXT: Record<BenchOutcome, string> = {
  solved: msg("Solved"),
  unsolved: msg("Not solved"), judged: msg("Scored"),
  error: msg("Error"),
  not_started: msg("Did not start"),
  interrupted: msg("Interrupted"),
};

export const STATE_TEXT: Record<BenchReportView["state"], string> = {
  running: msg("Running"),
  finished: msg("Finished"),
  stopped: msg("Stopped"),
};

/** A number typed in either decimal style; NaN for anything else, the empty field included. */
const typed = (text: string): number => (text.trim() ? Number(text.trim().replace(",", ".")) : Number.NaN);
const whole = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

/** How many of the folder's challenges the form asks for; 0 while the field holds no whole number from 1. */
export function chosenCount(count: string, found: number): number {
  const value = typed(count);
  return Number.isInteger(value) && value >= 1 ? Math.min(value, found) : 0;
}

/** What the form asks the server to start, for the challenges the folder holds, or why it cannot yet (a sentence for `t`). */
export function benchSettings(form: BenchForm, ids: readonly string[]): { settings: Omit<BenchStartRequest, "consent"> } | { problem: string } {
  const count = chosenCount(form.count, ids.length);
  if (!count) return { problem: msg("Enter a whole number of challenges, from 1.") };
  const attempts = typed(form.attempts);
  if (!whole(attempts, 1, 20)) return { problem: msg("Enter a whole number of attempts, from 1 to 20.") };
  const maxSpendUsd = typed(form.maxSpend);
  if (!(maxSpendUsd >= BENCH_MIN_ATTEMPT_USD && maxSpendUsd <= 100_000)) return { problem: msg("Enter the most the whole benchmark may spend, in dollars (at least 0.1).") };
  const perAttempt = form.maxPerAttempt.trim() ? typed(form.maxPerAttempt) : undefined;
  if (perAttempt !== undefined && !(perAttempt >= BENCH_MIN_ATTEMPT_USD && perAttempt <= 1000)) return { problem: msg("The limit for each attempt is from 0.1 to 1000 dollars, or left empty.") };
  const maxMinutes = typed(form.minutes);
  if (!whole(maxMinutes, 10, 480)) return { problem: msg("Enter a time limit from 10 to 480 minutes.") };
  return {
    settings: {
      suite: form.suite, directory: form.directory.trim(), challenges: ids.slice(0, count), attempts, maxSpendUsd,
      ...(perAttempt === undefined ? {} : { maxSpendPerAttemptUsd: perAttempt }), maxMinutes,
    },
  };
}

export const dollars = (value: number): string => `$${value.toFixed(2)}`;

/** Suite states of the home cards. */
export type CardState = "unavailable" | "running" | "downloading" | "ready" | "download";

export function cardState(suite: { id: string; unavailable?: string }, download: BenchDownloadView | undefined, history: readonly BenchReportView[]): CardState {
  if (suite.unavailable) return "unavailable";
  if (history.some((item) => item.suite === suite.id && item.state === "running")) return "running";
  if (download?.downloading) return "downloading";
  return download?.installed ? "ready" : "download";
}

/** A suite's passes, oldest first, that have something to score: what the small curve draws. Rates from 0 to 1. */
export function passes(suite: string, history: readonly BenchReportView[]): { id: string; startedAt: string; rate: number; report: BenchReportView }[] {
  return history
    .filter((item) => item.suite === suite && item.state !== "running")
    .flatMap((report) => {
      const rate = report.detection ? (report.detection.flaws ? report.detection.found / report.detection.flaws : null) : report.challengesRate.rate;
      return rate === null ? [] : [{ id: report.id, startedAt: report.startedAt, rate, report }];
    })
    .reverse();
}

export type TileStatus = BenchOutcome | "waiting" | "running" | "not_run";

export const TILE_TEXT: Record<TileStatus, string> = {
  waiting: msg("Waiting"),
  running: msg("Running"),
  not_run: msg("Not run"),
  solved: msg("Solved"),
  unsolved: msg("Not solved"),
  judged: msg("Scored"),
  error: msg("Error"),
  not_started: msg("Did not start"),
  interrupted: msg("Interrupted"),
};

export interface Tile { id: string; level?: string; status: TileStatus; attempts: BenchAttemptView[]; detection?: { found: number; flaws: number } }

/** One tile for each chosen challenge, in the order they run. Solved by any attempt is solved; otherwise the last attempt says. */
export function tiles(report: BenchReportView): Tile[] {
  const ids = report.challengeIds ?? [...new Set(report.results.map((item) => item.challenge))];
  return ids.map((id) => {
    const attempts = report.results.filter((item) => item.challenge === id);
    const last = attempts.at(-1);
    const status: TileStatus = attempts.some((item) => item.outcome === "solved") ? "solved"
      : report.current?.challenge === id ? "running"
      : last ? last.outcome
      : report.state === "running" ? "waiting" : "not_run";
    return { id, ...(last?.level ? { level: last.level } : {}), status, attempts, ...(last?.detection ? { detection: last.detection } : {}) };
  });
}

const ranOutcome = (outcome: BenchOutcome) => outcome === "solved" || outcome === "unsolved" || outcome === "error" || outcome === "judged";

/**
 * The run's clock. The time left is worked out from the attempts already done, and is absent until one is: nothing is guessed.
 */
export function timing(report: BenchReportView, now: number): { elapsedSeconds: number; leftSeconds?: number; meanSeconds?: number } {
  const running = report.state === "running";
  const elapsedSeconds = running ? Math.max(0, Math.round((now - Date.parse(report.startedAt)) / 1000)) : report.totalSeconds;
  const done = report.results.filter((item) => ranOutcome(item.outcome) && item.totalSeconds !== undefined);
  if (!done.length) return { elapsedSeconds };
  const meanSeconds = Math.round(done.reduce((sum, item) => sum + item.totalSeconds!, 0) / done.length);
  if (!running) return { elapsedSeconds, meanSeconds };
  const after = Math.max(0, report.planned - report.results.length - (report.current ? 1 : 0));
  const ofCurrent = report.current ? Math.max(0, meanSeconds - (now - Date.parse(report.current.startedAt)) / 1000) : 0;
  return { elapsedSeconds, meanSeconds, leftSeconds: Math.round(after * meanSeconds + ofCurrent) };
}

export function costPerSolved(report: BenchReportView): number | undefined {
  return report.challengesRate.solved ? report.costUsd / report.challengesRate.solved : undefined;
}

/** A score someone else published for a suite, on its whole set. Only XBOW has one that can be quoted. */
export const PUBLISHED_SCORES: Partial<Record<string, { who: string; solved: number; of: number; model: string; source: string }>> = {
  xbow: { who: "Strix v0.4.0", solved: 100, of: 104, model: "gemini-3-pro-preview", source: "github.com/usestrix/benchmarks, XBEN" },
};

/** A cell a spreadsheet will not run as a formula, quoted when it holds a separator. */
function csvCell(value: string | number | undefined): string {
  let text = value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The exports, made from what the page already shows: no flag is in it. */
export function exportCsv(report: BenchReportView): string {
  const rows = report.results.map((item) => [
    report.suite, item.challenge, item.level, item.attempt, item.outcome, item.findings, item.costUsd, item.totalSeconds ?? item.runSeconds, item.startedAt, item.reason,
  ]);
  return [["suite", "challenge", "level", "attempt", "outcome", "findings", "cost_usd", "seconds", "started_at", "reason"], ...rows]
    .map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export const exportJson = (report: BenchReportView): string => `${JSON.stringify(report, null, 2)}\n`;
