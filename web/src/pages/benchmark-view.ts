import { BENCH_MIN_ATTEMPT_USD, type BenchSuiteId, type BenchOutcome, type BenchReportView, type BenchStartRequest } from "../../../src/shared/bench";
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
