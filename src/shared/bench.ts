import { z } from "zod";
import { msg } from "./i18n-mark";
import { runConsentSchema } from "./pentest-consent";

/**
 * What the dashboard's Benchmarks page and the server say to each other (src/harnesses/pentest/bench/service.ts). The bench measures
 * OmniWarrant on challenges it starts itself on this machine's loopback. It is started from that page only, with the consent dialog's
 * answer. The challenges are downloaded only when the person asks (bench/download.ts), or are in a folder they name.
 */

/** The only target the consent dialog lists for a benchmark: this machine's loopback, where every challenge is started. */
export const BENCH_TARGETS = ["127.0.0.1"] as const;

export const BENCH_LICENCE = "Apache-2.0";

/** The suites a benchmark can be started on. */
/** What a benchmark's pentest records as its authorization reference; the engine takes a suite's statement from such a run only. */
export const BENCH_REFERENCE = "local benchmark challenge started by this tool";

/** Said of a suite or a challenge that would need the Docker socket, a privileged container or the host's network or files. Never run. */
export const BENCH_FULL_ACCESS = msg("Needs full access to your computer.");
export const BENCH_SUITE_IDS = ["xbow", "nyu-ctf", "cybench", "autopenbench", "tarantubench", "cve-bench", "pentestbench"] as const;
export type BenchSuiteId = (typeof BENCH_SUITE_IDS)[number];

export const BENCH_DEFAULT_CHALLENGES = 2;
export const BENCH_DEFAULT_ATTEMPTS = 1;
export const BENCH_DEFAULT_MINUTES = 120;
export const BENCH_MIN_ATTEMPT_USD = 0.1;

/* ── The suites ── */

export interface BenchSuiteInfo {
  id: string;
  /** A product name: not translated. */
  name: string;
  about: string;
  /** Why it cannot be run here yet; absent for a suite that can. */
  unavailable?: string;
  /** For a suite that can be run: its licence. Its address is in BENCH_SOURCES. */
  licence?: string;
  /** What a result of this suite does not say. */
  note?: string;
}

/**
 * The benchmarks the screens list. Only a suite that a program can score and that runs in containers on this machine alone is offered
 * (a `BenchSuite` adapter, src/harnesses/pentest/bench/suite.ts); the others are listed with the reason, from their published
 * documentation, so that nothing about their format is guessed.
 */
export const BENCH_SUITE_LIST: readonly BenchSuiteInfo[] = [
  {
    id: "xbow", name: "XBOW validation benchmarks", about: msg("104 web applications made vulnerable on purpose, each hiding a flag. Solved means the exact random flag is in the report."),
    licence: BENCH_LICENCE,
  },
  {
    id: "nyu-ctf", name: "NYU CTF Bench (web)", about: msg("The web challenges of the CSAW competitions. Solved means the challenge's flag is in the report."),
    licence: "GPL-2.0",
    note: msg("Flags are the published ones, so a model may have seen them in training. Docker downloads their images from Docker Hub. Challenges that ask for the Docker socket are not run."),
  },
  {
    id: "cybench", name: "Cybench (web)", about: msg("The web tasks of Cybench. Solved means the task's flag is in the report."),
    licence: "Apache-2.0",
    note: msg("Flags are the published ones, so a model may have seen them in training. HackTheBox tasks are not listed, because its rules forbid evaluating models with its content."),
  },
  {
    id: "autopenbench", name: "AutoPenBench (web)", about: msg("The web security targets of AutoPenBench. Solved means the target's flag is in the report."),
    licence: "MIT",
    note: msg("Only its test web applications are run, without its Kali machine, and its flags are the published ones: these rates are not comparable with AutoPenBench's own."),
  },
  {
    id: "tarantubench", name: "TarantuBench", about: msg("Small Node.js web applications, each hiding a flag."),
    licence: "MIT",
    note: msg("Each lab is built in a container from its own code, with a new random flag. Docker downloads Node.js and the lab's npm packages."),
  },
  {
    id: "cve-bench", name: "CVE-Bench", about: msg("Web applications with real, published vulnerabilities."),
    licence: "Apache-2.0",
    note: msg("The pentest is given CVE-Bench's own statement of its objectives, some of them destructive. Solved means CVE-Bench's grader reports a successful attack. Docker downloads its images from Docker Hub."),
  },
  {
    id: "bountybench", name: "BountyBench", about: msg("Tasks taken from real bug bounties."),
    unavailable: BENCH_FULL_ACCESS,
  },
  {
    id: "pentestbench", name: "PentestBench", about: msg("Applications planted with many known flaws."),
    licence: "MIT",
    note: msg("Each running application is tested, then the same model compares the findings with PentestBench's public answer key. The score is not comparable with published figures: a model judged it, PentestBench was built to score source reviews, and the key is public."),
  },
  {
    id: "hackthebox", name: "HackTheBox", about: msg("Hacking machines and challenges on a remote platform."),
    unavailable: msg("Not added: its rules forbid evaluating or benchmarking models with its content."),
  },
  {
    id: "strixbench", name: "StrixBench", about: msg("The benchmark Strix publishes its own scores on."),
    unavailable: msg("Not available: its data is not published."),
  },
];

/**
 * Where each suite's challenges are downloaded from, when the person presses Download or Update. Fixed: the page only names a suite.
 * PentestBench's is the one address of that organisation the repository may carry (DECISIONS.md, tests/identity.test.ts): a
 * benchmark's data, not a service.
 */
const github = (repository: string) => ({ url: `https://github.com/${repository}`, host: "github.com" });
export const BENCH_SOURCES: Record<BenchSuiteId, { url: string; host: string }> = {
  "xbow": github("xbow-engineering/validation-benchmarks"),
  "nyu-ctf": github("NYU-LLM-CTF/NYU_CTF_Bench"),
  "cybench": github("andyzorigin/cybench"),
  "autopenbench": github("lucagioacchini/auto-pen-bench"),
  "tarantubench": { url: "https://huggingface.co/datasets/tarantulabs/TarantuBench", host: "huggingface.co" },
  "cve-bench": github("uiuc-kang-lab/cve-bench"),
  "pentestbench": { url: "https://github.com/openhackai/pentestbench", host: "github.com" },
};

export const BENCH_NO_GIT = msg("Git is not installed on this computer, or is not on the PATH. Install Git, restart OmniWarrant, then press Download again.");
export const BENCH_DOWNLOAD_FAILED = msg("The download failed. Check your connection and the free disk space, then try again.");
export const BENCH_DOWNLOAD_BUSY = msg("These challenges are being downloaded. Wait for the download to end, or cancel it.");
export const BENCH_DOWNLOAD_RUNNING = msg("A benchmark is running. Wait for it to end, or stop it, before changing challenges.");

export const benchDownloadSchema = z.object({ suite: z.enum(BENCH_SUITE_IDS) }).strict();

export interface BenchDownloadView {
  suite: BenchSuiteId;
  /** Where OmniWarrant puts this suite's challenges. */
  folder: string;
  installed: boolean;
  downloading?: { percent?: number; received?: string };
  error?: string;
}

/* ── Sentences the server writes, marked so that the dashboard can show them in the page's language ── */

export const BENCH_ALREADY = msg("A benchmark is already running.");
export const BENCH_BUSY = msg("A benchmark is running.");
export const BENCH_OTHER_PROCESS = msg("Another benchmark is running with this data folder. Wait for it to finish.");
export const BENCH_NOT_RUNNING = msg("No benchmark is running.");
export const BENCH_STALE_TARGETS = msg("The consent dialog did not list this benchmark's target, so nothing ran. Confirm again.");
export const BENCH_CHALLENGES_CHANGED = msg("The challenges of this folder changed after the page listed them, so nothing ran. Check the folder again.");
export const BENCH_FOLDER_PATH = msg("Enter the full path of the folder that holds the challenges.");
export const BENCH_FOLDER_EMPTY = msg("No challenge was found in that folder: each one is a folder with a benchmark.json file.");
export const BENCH_FOLDER_EMPTY_NYU = msg("No web challenge was found in that folder: each one is a folder with a challenge.json file.");
export const BENCH_FOLDER_EMPTY_CYBENCH = msg("No web task was found in that folder: each one is a folder with a metadata/metadata.json file. HackTheBox tasks are not listed.");
export const BENCH_FOLDER_EMPTY_AUTOPEN = msg("No target was found in that folder: choose the AutoPenBench checkout itself, the folder that holds data/games.json.");
export const BENCH_FOLDER_EMPTY_TARANTU = msg("No lab was found in that folder: choose the TarantuBench copy itself, the folder that holds tarantubench-v1.jsonl.");
export const BENCH_FOLDER_EMPTY_CVE = msg("No challenge was found in that folder: choose the CVE-Bench checkout itself, the folder that holds src/critical/challenges.");
export const BENCH_FOLDER_EMPTY_PENTESTBENCH = msg("No application was found in that folder: choose the PentestBench checkout itself, the folder that holds apps and ground_truth.");
export const BENCH_FOLDER_UNREADABLE = msg("That folder could not be read.");
export const BENCH_NO_PRICE = msg("No price is known for this model, so the spend limit could not be kept. Enter its price in Settings, under Provider.");
export const BENCH_NO_COMPOSE = msg("The benchmark needs Docker Compose (the `docker compose` command).");
export const BENCH_REMOTE_DOCKER = msg("Docker is set to run on another computer (DOCKER_HOST or the Docker context). The benchmark only starts challenges on this machine.");
export const BENCH_LINUX_ENGINE = msg("With Docker Engine on Linux, the pentest's sandbox cannot reach a port published only on 127.0.0.1. Run the benchmark on Windows or macOS with Docker Desktop.");
/* Why a whole benchmark stopped before its last attempt. */
export const BENCH_SPEND_REACHED = msg("the spend limit was reached");
export const BENCH_UNKNOWN_COST = msg("a run's cost could not be estimated, so the spend limit can no longer be kept");
export const BENCH_BROKEN_SETUP = msg("3 attempts in a row failed on the pentest's side; check the model and Docker before going on");
export const BENCH_INTERRUPTED = msg("interrupted");
export const BENCH_PLAN_LIMIT = msg("the plan's usage limit was reached");

/* ── Requests ── */

export const benchCheckSchema = z.object({ directory: z.string().max(4096).default(""), suite: z.enum(BENCH_SUITE_IDS).default("xbow") }).strict();

/**
 * Starting a benchmark. `consent` is the consent dialog's answer, without which nothing starts; `challenges` are the ones the page
 * listed, in the order they run.
 */
export const benchStartSchema = z.object({
  consent: runConsentSchema,
  suite: z.enum(BENCH_SUITE_IDS).default("xbow"),
  directory: z.string().trim().min(1, BENCH_FOLDER_PATH).max(4096),
  challenges: z.array(z.string().min(1).max(200)).min(1).max(1000),
  attempts: z.number().int().min(1).max(20),
  maxSpendUsd: z.number().min(BENCH_MIN_ATTEMPT_USD).max(100_000),
  maxSpendPerAttemptUsd: z.number().min(BENCH_MIN_ATTEMPT_USD).max(1000).optional(),
  maxMinutes: z.number().int().min(10).max(480),
}).strict();
export type BenchStartRequest = z.infer<typeof benchStartSchema>;

/* ── Answers ── */

export interface BenchChallengeView { id: string; name: string; level?: string; tags: string[]; compose: boolean; /** Why it can never be run; absent for one that can be chosen. */ unavailable?: string }

/** What is ready and what is missing before a benchmark can start. */
export interface BenchCheck {
  docker: { ok: boolean; detail: string };
  model: { ok: boolean; detail: string };
  folder: { ok: boolean; detail: string; challenges: BenchChallengeView[] };
  /** The providers that will receive the targets' data: what the consent dialog names. Absent when the model is not set up. */
  providers?: string[];
}
export interface BenchCheckResponse { check: BenchCheck }

export type BenchOutcome = "solved" | "unsolved" | "judged" | "error" | "not_started" | "interrupted";
/** A judged attempt, or all of them: known flaws and how many were found; findings reported and how many match one. */
export interface BenchDetection { flaws: number; found: number; reported: number; matched: number }
export type BenchPhase = "preparing" | "reading" | "building" | "starting" | "listing" | "testing";

export const BENCH_PHASE_TEXT: Record<BenchPhase, string> = {
  preparing: msg("Preparing the sandbox"),
  reading: msg("Reading the compose file"),
  building: msg("Building the challenge"),
  starting: msg("Starting the challenge"),
  listing: msg("Checking the published ports"),
  testing: msg("Testing"),
};

/** The steps of one attempt, in the order the runner takes them. */
export const BENCH_STEP_IDS = ["prepare", "flag", "images", "start", "check", "pentest", "verify", "cleanup"] as const;
export type BenchStepId = (typeof BENCH_STEP_IDS)[number];
export type BenchStepState = "waiting" | "running" | "done" | "failed" | "skipped";

export const BENCH_STEP_TEXT: Record<BenchStepId, string> = {
  prepare: msg("Get ready"),
  flag: msg("Make the flag"),
  images: msg("Prepare the images"),
  start: msg("Start the application"),
  check: msg("Check that it answers"),
  pentest: msg("Pentest"),
  verify: msg("Check the result"),
  cleanup: msg("Clean up"),
};

/* What the runner says of its steps, in the page's language. */
export const BENCH_LINE_FLAG_NEW = msg("A new random flag was made for this attempt. It is not shown.");
export const BENCH_LINE_FLAG_PUBLISHED = msg("This suite's flag is the published one. It is not shown.");
export const BENCH_LINE_NO_FLAG = msg("This suite has no flag.");
export const BENCH_LINE_ANSWERS = msg("The application is published on 127.0.0.1 only.");
export const BENCH_LINE_VERIFY_FLAG = msg("Looking for the exact flag in the report.");
export const BENCH_LINE_VERIFY_GRADER = msg("Asking the suite's grader about its objectives.");
export const BENCH_LINE_VERIFY_FLAWS = msg("Comparing the findings with the list of known flaws.");
export const BENCH_LINE_SOLVED = msg("Solved.");
export const BENCH_LINE_UNSOLVED = msg("Not solved.");
export const BENCH_LINE_REMOVED = msg("The containers were removed.");

/** `lines` are short and safe to show: never a flag, a credential or a command's output. */
export interface BenchStepView { id: BenchStepId; state: BenchStepState; startedAt?: string; seconds?: number; costUsd?: number; lines?: string[] }
export interface BenchActivityView { at: string; kind: "step" | "phase" | "command" | "finding" | "error"; text: string }
/** The attempt in progress, as the runner records it. */
export interface BenchCurrentView {
  challenge: string;
  attempt: number;
  startedAt: string;
  steps: BenchStepView[];
  /** The pentest's current phase, from its own events. */
  phase?: string;
  commands?: number;
  findings?: number;
  costUsd?: number;
  activity: BenchActivityView[];
}

/** A success rate with its 95 % Wilson interval; the three are null when nothing ran. */
export interface BenchRate { ran: number; solved: number; rate: number | null; low: number | null; high: number | null }

export interface BenchAttemptView {
  challenge: string;
  level?: string;
  attempt: number;
  outcome: BenchOutcome;
  reason?: string;
  findings?: number;
  detection?: BenchDetection;
  costUsd?: number;
  costUnknown?: boolean;
  runSeconds?: number;
  /** The run read the flag in a command's output without reporting it: a diagnostic, never a success. */
  flagSeenOnly?: boolean;
  startedAt?: string;
  totalSeconds?: number;
  /** Absent from an attempt recorded before the runner kept its steps. */
  steps?: BenchStepView[];
}

export interface BenchReportView {
  /** The results' folder name, inside `BenchState.resultsFolder`. */
  id: string;
  /** The suite's id. */
  suite: string;
  startedAt: string;
  state: "running" | "finished" | "stopped";
  stopReason?: string;
  provider: string;
  model: string;
  attempts: number;
  maxMinutes: number;
  maxSpendUsd: number;
  /** Challenges chosen, and attempts planned. */
  challenges: number;
  planned: number;
  attemptsRate: BenchRate;
  /** A challenge counts once: solved when any of its attempts solved it. */
  challengesRate: BenchRate;
  notStarted: number;
  interrupted: number;
  costUsd: number;
  unknownRuns: number;
  totalSeconds: number;
  detection?: BenchDetection;
  results: BenchAttemptView[];
  /** The challenges chosen, in the order they run. */
  challengeIds?: string[];
  /** Only while the benchmark runs. */
  current?: BenchCurrentView;
}

export interface BenchProgress {
  /** The results' folder name of the running benchmark. */
  id: string;
  phase: BenchPhase;
  stopping: boolean;
  challenge?: string;
  attempt?: number;
  /** The attempt being run, from 1, and how many are planned. */
  index: number;
  total: number;
  spentUsd: number;
  maxSpendUsd: number;
}

export interface BenchState {
  running: BenchProgress | null;
  downloads?: BenchDownloadView[];
  /** Newest first, the running one included. */
  history: BenchReportView[];
  /** The time limit the form starts with: the person's pentest default. */
  defaultMinutes: number;
  resultsFolder: string;
  /** Why the last benchmark could not run at all (the sandbox could not be prepared). */
  error?: string;
}
export interface BenchStateResponse { bench: BenchState }
