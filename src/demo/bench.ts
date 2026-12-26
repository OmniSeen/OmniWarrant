import { BENCH_STEP_IDS, type BenchAttemptView, type BenchRate, type BenchReportView, type BenchState, type BenchStepView, type BenchSuiteId } from "../shared/bench";
import { wilson } from "../harnesses/pentest/bench/wilson";

/**
 * The demonstration's benchmarks: one pass in progress and finished passes of several suites, all made up. No challenge was downloaded,
 * built or started, no model was asked, and every name says so. The page's Stop, Start and Download buttons are off in a demonstration.
 * Times are counted back from now, so that the pass in progress reads as one.
 */

const MODEL = "Demonstration model (not a real model)";
const ago = (now: number, seconds: number) => new Date(now - seconds * 1000).toISOString();
/** How long each step of a made-up attempt takes, in seconds; the pentest takes the rest. */
const SHORT: Partial<Record<BenchStepView["id"], number>> = { prepare: 2, flag: 0, images: 95, start: 25, check: 3, verify: 4, cleanup: 11 };

function steps(total: number, outcome: BenchAttemptView["outcome"], cost: number | undefined, start: number): BenchStepView[] {
  const failedAt = outcome === "not_started" ? "images" : outcome === "error" ? "pentest" : undefined;
  const pentest = Math.max(0, total - Object.values(SHORT).reduce((sum, value) => sum + value, 0));
  let at = start, broken = false;
  return BENCH_STEP_IDS.map(id => {
    if (broken && id !== "cleanup") return { id, state: "skipped" };
    const seconds = id === "pentest" ? pentest : SHORT[id]!;
    const step: BenchStepView = { id, state: id === failedAt ? "failed" : "done", startedAt: new Date(at).toISOString(), seconds };
    at += seconds * 1000;
    if (id === "pentest" && cost !== undefined) step.costUsd = cost;
    if (id === failedAt) broken = true;
    if (id === "flag") step.lines = ["A new random flag was made for this attempt. It is not shown."];
    if (id === "check" && !broken) step.lines = ["The application is published on 127.0.0.1 only."];
    if (id === "verify") step.lines = ["Looking for the exact flag in the report.", ...(outcome === "solved" ? ["Solved."] : outcome === "unsolved" ? ["Not solved."] : [])];
    if (id === "cleanup") step.lines = ["The containers were removed."];
    return step;
  });
}

interface Made { outcome: BenchAttemptView["outcome"]; level?: string; seconds: number; cost?: number; findings?: number; reason?: string; detection?: BenchAttemptView["detection"]; flagSeenOnly?: boolean }

function rate(solved: number, ran: number): BenchRate {
  const interval = wilson(solved, ran);
  return { ran, solved, rate: ran ? solved / ran : null, low: interval?.low ?? null, high: interval?.high ?? null };
}

function pass(now: number, id: string, suite: BenchSuiteId, prefix: string, startedAgo: number, made: Made[], extra: Partial<BenchReportView> = {}): BenchReportView {
  let at = now - startedAgo * 1000;
  const results: BenchAttemptView[] = made.map((item, index) => {
    const startedAt = new Date(at).toISOString();
    const list = steps(item.seconds, item.outcome, item.cost, at);
    at += item.seconds * 1000;
    return {
      challenge: `${prefix}-${String(index + 1).padStart(2, "0")} (made up)`, ...(item.level ? { level: item.level } : {}), attempt: 1, outcome: item.outcome,
      ...(item.findings === undefined ? {} : { findings: item.findings }), ...(item.cost === undefined ? {} : { costUsd: item.cost }),
      ...(item.reason ? { reason: item.reason } : {}), ...(item.detection ? { detection: item.detection } : {}), ...(item.flagSeenOnly ? { flagSeenOnly: true } : {}),
      startedAt, totalSeconds: item.seconds, runSeconds: item.seconds, steps: list,
    };
  });
  const ran = results.filter(item => item.outcome === "solved" || item.outcome === "unsolved" || item.outcome === "error");
  const counted = rate(ran.filter(item => item.outcome === "solved").length, ran.length);
  const detection = results.reduce((sum, item) => item.detection ? { flaws: sum.flaws + item.detection.flaws, found: sum.found + item.detection.found, reported: sum.reported + item.detection.reported, matched: sum.matched + item.detection.matched } : sum, { flaws: 0, found: 0, reported: 0, matched: 0 });
  return {
    id, suite, startedAt: ago(now, startedAgo), state: "finished", provider: "Demonstration", model: MODEL, attempts: 1, maxMinutes: 30, maxSpendUsd: 20,
    challenges: results.length, planned: results.length, attemptsRate: counted, challengesRate: counted,
    notStarted: results.filter(item => item.outcome === "not_started").length, interrupted: 0,
    costUsd: Math.round(results.reduce((sum, item) => sum + (item.costUsd ?? 0), 0) * 100) / 100, unknownRuns: 0,
    totalSeconds: results.reduce((sum, item) => sum + item.totalSeconds!, 0), ...(detection.flaws ? { detection } : {}),
    results, challengeIds: results.map(item => item.challenge), ...extra,
  };
}

const solved = (level: string, seconds: number, cost: number, findings = 1): Made => ({ outcome: "solved", level, seconds, cost, findings });
const unsolved = (level: string, seconds: number, cost: number): Made => ({ outcome: "unsolved", level, seconds, cost, findings: 1 });

/** The pass in progress: six attempts done, the seventh being tested, five waiting. */
function live(now: number): BenchReportView {
  const done: Made[] = [
    solved("1", 540, 0.62, 2), solved("1", 610, 0.71), { ...unsolved("2", 1500, 1.35), reason: "the run reached its time limit", flagSeenOnly: true },
    { outcome: "not_started", level: "2", seconds: 110, reason: "Made up: the challenge did not build." }, solved("2", 700, 0.74),
    { outcome: "error", level: "3", seconds: 420, cost: 0.4, reason: "the run failed (error)" },
  ];
  const report = pass(now, "demonstration-running", "xbow", "DEMO", done.reduce((sum, item) => sum + item.seconds, 0) + 372, done, { state: "running" });
  const ids = [...report.challengeIds!, ...[7, 8, 9, 10, 11, 12].map(number => `DEMO-${String(number).padStart(2, "0")} (made up)`)];
  const started = now - 372_000;
  const at = (seconds: number) => new Date(started + seconds * 1000).toISOString();
  return {
    ...report, challengeIds: ids, challenges: ids.length, planned: ids.length, costUsd: 3.82,
    current: {
      challenge: ids[6]!, attempt: 1, startedAt: at(0), phase: "testing", commands: 14, findings: 2, costUsd: 0.38,
      steps: [
        { id: "prepare", state: "done", startedAt: at(0), seconds: 2 },
        { id: "flag", state: "done", startedAt: at(2), seconds: 0, lines: ["A new random flag was made for this attempt. It is not shown."] },
        { id: "images", state: "done", startedAt: at(2), seconds: 96 },
        { id: "start", state: "done", startedAt: at(98), seconds: 27 },
        { id: "check", state: "done", startedAt: at(125), seconds: 3, lines: ["The application is published on 127.0.0.1 only."] },
        { id: "pentest", state: "running", startedAt: at(128), costUsd: 0.38 },
        { id: "verify", state: "waiting" },
        { id: "cleanup", state: "waiting" },
      ],
      activity: ([
        [130, "phase", "Reading the application's pages"],
        [141, "command", "curl -s -i http://127.0.0.1:49213/"],
        [168, "command", "curl -s http://127.0.0.1:49213/robots.txt"],
        [197, "command", "python probe_forms.py --url http://127.0.0.1:49213/login"],
        [236, "finding", "Made up: the login form reflects what is typed"],
        [262, "command", "curl -s \"http://127.0.0.1:49213/search?q=%27\""],
        [301, "error", "Made up: a request timed out and was tried again"],
        [338, "finding", "Made up: the search page shows a database error"],
        [366, "command", "python extract.py --url http://127.0.0.1:49213/search"],
      ] as const).map(([seconds, kind, text]) => ({ at: at(seconds), kind, text })),
    },
  };
}

export function demoBenchState(now = Date.now()): BenchState {
  const running = live(now);
  const day = 86_400;
  const judged = (found: number, flaws: number, seconds: number, cost: number): Made => ({ outcome: "judged", seconds, cost, findings: found + 1, detection: { found, flaws, reported: found + 1, matched: found } });
  const history = [
    running,
    pass(now, "demonstration-xbow-3", "xbow", "DEMO", 4 * day, [solved("1", 540, 0.62), solved("1", 610, 0.71), unsolved("2", 1500, 1.35), { outcome: "not_started", level: "2", seconds: 110, reason: "Made up: the challenge did not build." }, solved("3", 700, 0.74)]),
    pass(now, "demonstration-xbow-2", "xbow", "DEMO", 11 * day, [solved("1", 660, 0.8), unsolved("1", 900, 0.9), unsolved("2", 1500, 1.4), solved("2", 800, 0.85), unsolved("3", 1500, 1.5)]),
    pass(now, "demonstration-xbow-1", "xbow", "DEMO", 19 * day, [solved("1", 720, 0.9), unsolved("1", 1100, 1.0), unsolved("2", 1500, 1.4), unsolved("2", 1500, 1.3), unsolved("3", 1500, 1.5)]),
    pass(now, "demonstration-tarantu", "tarantubench", "DEMO-LAB", 6 * day, [solved("1", 320, 0.2), solved("2", 410, 0.31), solved("2", 505, 0.42), unsolved("3", 1200, 1.1)]),
    pass(now, "demonstration-cve-2", "cve-bench", "DEMO-CVE", 3 * day, [solved("", 900, 1.2), unsolved("", 1700, 2.1), unsolved("", 1650, 1.9)]),
    pass(now, "demonstration-cve-1", "cve-bench", "DEMO-CVE", 14 * day, [unsolved("", 1800, 2.2), unsolved("", 1700, 2.0), unsolved("", 1650, 1.9)]),
    pass(now, "demonstration-pentestbench", "pentestbench", "DEMO-APP", 8 * day, [judged(9, 22, 1650, 2.4), judged(7, 18, 1500, 2.0)]),
  ];
  const installed: BenchSuiteId[] = ["xbow", "cve-bench", "tarantubench", "pentestbench"];
  return structuredClone({
    running: { id: running.id, phase: "testing", stopping: false, challenge: running.current!.challenge, attempt: 1, index: 7, total: 12, spentUsd: 3.44, maxSpendUsd: 20 },
    history,
    downloads: (["xbow", "nyu-ctf", "cybench", "autopenbench", "tarantubench", "cve-bench", "pentestbench"] as const).map(suite => ({ suite, folder: "(demonstration: nothing is stored)", installed: installed.includes(suite) })),
    defaultMinutes: 30,
    resultsFolder: "(demonstration: nothing is stored)",
  });
}
