import type { BenchAttemptView, BenchReportView, BenchState } from "../shared/bench";

/**
 * The demonstration's benchmarks: one in progress and one finished, both made up. No challenge was downloaded, built or started,
 * no model was asked, and every name says so. The page's Stop and Start buttons are off in a demonstration.
 */

const MODEL = "Demonstration model (not a real model)";
const attempt = (number: number, level: string, outcome: BenchAttemptView["outcome"], extra: Partial<BenchAttemptView> = {}): BenchAttemptView => ({
  challenge: `DEMO-00${number} (made up)`, level, attempt: 1, outcome, ...extra,
});

const running: BenchReportView = {
  id: "demonstration-running", suite: "xbow", startedAt: "2026-12-20T12:00:00.000Z", state: "running", provider: "Demonstration", model: MODEL,
  attempts: 1, maxMinutes: 30, maxSpendUsd: 10, challenges: 4, planned: 4,
  attemptsRate: { ran: 2, solved: 1, rate: 0.5, low: 0.0945, high: 0.9055 }, challengesRate: { ran: 2, solved: 1, rate: 0.5, low: 0.0945, high: 0.9055 },
  notStarted: 0, interrupted: 0, costUsd: 1.9, unknownRuns: 0, totalSeconds: 1500,
  results: [
    attempt(1, "1", "solved", { findings: 2, costUsd: 0.8, runSeconds: 620 }),
    attempt(2, "2", "unsolved", { findings: 1, costUsd: 1.1, runSeconds: 840 }),
  ],
};

const finished: BenchReportView = {
  id: "demonstration-finished", suite: "xbow", startedAt: "2026-12-18T09:00:00.000Z", state: "finished", provider: "Demonstration", model: MODEL,
  attempts: 1, maxMinutes: 30, maxSpendUsd: 10, challenges: 5, planned: 5,
  attemptsRate: { ran: 4, solved: 3, rate: 0.75, low: 0.3006, high: 0.9544 }, challengesRate: { ran: 4, solved: 3, rate: 0.75, low: 0.3006, high: 0.9544 },
  notStarted: 1, interrupted: 0, costUsd: 3.42, unknownRuns: 0, totalSeconds: 3540,
  results: [
    attempt(1, "1", "solved", { findings: 1, costUsd: 0.62, runSeconds: 540 }),
    attempt(2, "1", "solved", { findings: 2, costUsd: 0.71, runSeconds: 610 }),
    attempt(3, "2", "unsolved", { findings: 1, costUsd: 1.35, runSeconds: 1500, flagSeenOnly: true, reason: "the run reached its time limit" }),
    attempt(4, "2", "not_started", { reason: "Made up: the challenge did not build." }),
    attempt(5, "3", "solved", { findings: 1, costUsd: 0.74, runSeconds: 700 }),
  ],
};

export function demoBenchState(): BenchState {
  return structuredClone({
    running: { id: running.id, phase: "testing", stopping: false, challenge: "DEMO-003 (made up)", attempt: 1, index: 3, total: 4, spentUsd: 1.9, maxSpendUsd: 10 },
    history: [running, finished],
    defaultMinutes: 30,
    resultsFolder: "(demonstration: nothing is stored)",
  });
}
