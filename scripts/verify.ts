import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

// Replays on this machine what CI runs (.github/workflows/tests.yml) and ends with a summary of what passed and what did
// not: bun scripts/verify.ts [options]   or   bun run verify [options]   (--help lists the options).
//
// The steps below are the commands CI runs, spelled the same way. tests/verify-ci.test.ts fails when this list and the
// workflow drift apart, so a check added to one cannot be forgotten in the other. The checks use fakes (no model, no
// outside service, no container engine): nothing here needs a key or Docker.

export const repository = resolve(import.meta.dir, "..");
export const ENGINE = "src/harnesses/pentest/engine";

export type StepId = "install" | "lint" | "types" | "tests" | "engine" | "build" | "package" | "audit";

export interface Step {
  id: StepId;
  /** What the step checks, as the plan and the summary say it. */
  label: string;
  /** The command as CI spells it. `bun` and `python` are replaced by the Bun that runs this script and the Python found for the engine. */
  command: readonly string[];
  /** The folder the command runs in, relative to the repository. */
  cwd?: string;
  /** Environment CI sets for the command (the replay may add harmless extras). */
  env?: Readonly<Record<string, string>>;
  /** Steps that must have passed first when they are part of the run: one that did not pass makes this step skipped. */
  after?: readonly StepId[];
  /** Left out of a default run: the flag (--install or --audit) that adds it. */
  optIn?: "install" | "audit";
}

// In the order CI runs them: the "check" job installs, then runs `bun run check` (types, tests, build) and the packed-CLI
// check; the "engine" job runs pytest from the engine's folder. Lint comes first because it is the quickest.
export const STEPS: readonly Step[] = [
  { id: "install", label: "Install the dependencies", command: ["bun", "install", "--frozen-lockfile"], optIn: "install" },
  { id: "lint", label: "Lint (Biome)", command: ["bun", "run", "lint"], after: ["install"] },
  { id: "types", label: "Types (tsc --noEmit)", command: ["bun", "run", "typecheck"], after: ["install"] },
  { id: "tests", label: "TypeScript tests", command: ["bun", "run", "test"], after: ["install"] },
  {
    id: "engine",
    label: "Pentest engine tests (pytest)",
    command: ["python", "-m", "pytest", "-ra", "--durations=10"],
    cwd: ENGINE,
    // PYTHONUTF8 keeps the output readable on a Windows console. CI runs on Linux, where UTF-8 is already the default.
    env: { PYTHONPATH: "src", PYTHONUTF8: "1" },
  },
  { id: "build", label: "Production build", command: ["bun", "run", "build"], after: ["install"] },
  { id: "package", label: "Packed CLI and dashboard (needs the build)", command: ["bun", "run", "test:package"], after: ["install", "build"] },
  { id: "audit", label: "Dependency audit (needs the network)", command: ["bun", "audit"], after: ["install"], optIn: "audit" },
];

/* ── The command line ── */

export interface Options {
  keepGoing: boolean;
  dryRun: boolean;
  help: boolean;
  install: boolean;
  audit: boolean;
  /** Only these steps (plus the ones --install and --audit add). */
  only: StepId[] | undefined;
  skip: StepId[];
  python: string | undefined;
}

/** A mistake in the command line: reported with the usage hint, exit status 2. */
export class UsageError extends Error {}

export function parseArguments(args: readonly string[], steps: readonly Step[] = STEPS): Options {
  const options: Options = { keepGoing: false, dryRun: false, help: false, install: false, audit: false, only: undefined, skip: [], python: undefined };
  const known: readonly string[] = steps.map(step => step.id);
  const stepNames = (option: string, text: string): StepId[] => {
    const wanted = text.split(",").map(name => name.trim()).filter(Boolean);
    if (wanted.length === 0) throw new UsageError(`${option} needs step names, for example ${option} ${known.slice(0, 2).join(",")}.`);
    const unknown = wanted.filter(name => !known.includes(name));
    if (unknown.length > 0) throw new UsageError(`Unknown step: ${unknown.join(", ")}. The steps are ${known.join(", ")}.`);
    return wanted as StepId[];
  };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    const equals = argument.startsWith("--") ? argument.indexOf("=") : -1;
    const option = equals > 0 ? argument.slice(0, equals) : argument;
    const inline = equals > 0 ? argument.slice(equals + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = args[index + 1];
      if (next === undefined || next.startsWith("-")) throw new UsageError(`${option} needs a value.`);
      index++;
      return next;
    };
    const flag = (): true => {
      if (inline !== undefined) throw new UsageError(`${option} takes no value.`);
      return true;
    };
    switch (option) {
      case "-h": case "--help": options.help = flag(); break;
      case "-k": case "--keep-going": options.keepGoing = flag(); break;
      case "--dry-run": options.dryRun = flag(); break;
      case "--install": options.install = flag(); break;
      case "--audit": options.audit = flag(); break;
      case "--only": options.only = [...(options.only ?? []), ...stepNames(option, value())]; break;
      case "--skip": options.skip.push(...stepNames(option, value())); break;
      case "--python": options.python = value(); break;
      default: throw new UsageError(`Unknown option: ${argument}.`);
    }
  }
  return options;
}

/** The steps this run covers, in the table's order: the default ones (or --only's), plus the opt-in ones asked for, minus --skip's. */
export function selectSteps(options: Options, steps: readonly Step[] = STEPS): Step[] {
  const chosen = steps.filter(step => {
    const asked = step.optIn !== undefined && options[step.optIn];
    const listed = options.only ? options.only.includes(step.id) : step.optIn === undefined;
    return (listed || asked) && !options.skip.includes(step.id);
  });
  if (chosen.length === 0) throw new UsageError("No step is left to run.");
  return chosen;
}

export function usage(steps: readonly Step[] = STEPS): string {
  const width = Math.max(...steps.map(step => step.id.length));
  return [
    "Replays on this machine the checks CI runs (.github/workflows/tests.yml), then prints a summary.",
    "",
    "Usage: bun scripts/verify.ts [options]     (or: bun run verify [options])",
    "",
    "Options:",
    "  -k, --keep-going    Go on after a failed step and list every failure at the end (default: stop at the first one)",
    "      --only <steps>  Run only these steps, comma-separated (may be repeated)",
    "      --skip <steps>  Leave these steps out",
    "      --install       Add the install step, first (bun install --frozen-lockfile)",
    "      --audit         Add the dependency audit, last (it contacts the npm registry)",
    "      --python <cmd>  The Python for the engine tests (default: the engine's .venv, then python on PATH)",
    "      --dry-run       Print the steps and their commands without running anything",
    "  -h, --help          Show this help",
    "",
    "Steps, in the order they run:",
    ...steps.map(step => `  ${step.id.padEnd(width)}  ${step.label}${step.optIn ? `  [only with --${step.optIn}]` : ""}`),
    "",
    "Exit status: 0 when every step passed, 1 when a step did not, 2 for a mistake in the command line.",
  ].join("\n");
}

/* ── Running the steps ── */

const quote = (word: string) => (/^[\w@%+=:,./\\-]+$/.test(word) ? word : JSON.stringify(word));

/** A step as a person would type it: its environment, its command and where it runs. */
export function describeStep(step: Step): string {
  const environment = Object.entries(step.env ?? {}).map(([name, value]) => `${name}=${quote(value)}`);
  const line = [...environment, ...step.command.map(quote)].join(" ");
  return step.cwd ? `${line}  (in ${step.cwd})` : line;
}

export interface RunResult {
  exitCode: number;
  /** A short reason, shown instead of "exit N" (the step's own output is never kept). */
  detail?: string;
  /** The person stopped the run: nothing after this step runs, even with --keep-going. */
  interrupted?: boolean;
}
export type Runner = (step: Step) => Promise<RunResult>;

export type Status = "passed" | "failed" | "skipped" | "not run";
export interface Outcome {
  step: Step;
  status: Status;
  seconds: number;
  detail?: string;
}

const oneLine = (error: unknown) => (String(error instanceof Error ? error.message : error).split(/\r?\n/)[0] ?? "").slice(0, 200) || "the step could not start";

export async function runSteps(
  steps: readonly Step[],
  run: Runner,
  settings: { keepGoing: boolean; log: (line: string) => void; now: () => number },
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  /** Steps that failed or were skipped: the ones that come after them are skipped. */
  const unmet = new Set<StepId>();
  let stopped: string | undefined;
  for (const [index, step] of steps.entries()) {
    if (stopped) {
      outcomes.push({ step, status: "not run", seconds: 0, detail: stopped });
      continue;
    }
    const blocker = step.after?.find(id => unmet.has(id));
    if (blocker) {
      unmet.add(step.id);
      outcomes.push({ step, status: "skipped", seconds: 0, detail: `${blocker} did not pass` });
      continue;
    }
    settings.log(`\n==> [${index + 1}/${steps.length}] ${step.label}\n    ${describeStep(step)}`);
    const started = settings.now();
    let result: RunResult;
    try {
      result = await run(step);
    } catch (error) {
      result = { exitCode: 1, detail: oneLine(error) };
    }
    const seconds = (settings.now() - started) / 1000;
    if (result.exitCode === 0) {
      outcomes.push({ step, status: "passed", seconds });
      continue;
    }
    unmet.add(step.id);
    const detail = result.detail ?? `exit ${result.exitCode}`;
    outcomes.push({ step, status: "failed", seconds, detail });
    settings.log(`FAILED: ${step.label} (${detail})`);
    if (result.interrupted) stopped = "interrupted";
    else if (!settings.keepGoing) stopped = "stopped after the first failure (--keep-going runs every step)";
  }
  return outcomes;
}

const duration = (seconds: number) => {
  if (seconds < 59.95) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
};

/**
 * What the run ends with. It names each step and what happened to it, and for a failure the command to rerun. It never
 * repeats what a step printed or the environment it ran with: that may hold something private.
 */
export function summarize(outcomes: readonly Outcome[], seconds: number): { lines: string[]; passed: boolean } {
  const width = Math.max(0, ...outcomes.map(outcome => outcome.step.id.length));
  const lines = ["", "Summary"];
  for (const { step, status, seconds: took, detail } of outcomes) {
    const timed = status === "passed" || status === "failed" ? `  ${duration(took)}` : "";
    lines.push(`  ${(status === "failed" ? "FAILED" : status).padEnd(8)}  ${step.id.padEnd(width)}${timed}${detail ? `  ${detail}` : ""}`);
    if (status === "failed") lines.push(`  ${" ".repeat(8)}  ${" ".repeat(width)}  rerun: ${describeStep(step)}`);
  }
  const count = (status: Status) => outcomes.filter(outcome => outcome.status === status).length;
  const passed = outcomes.length > 0 && count("passed") === outcomes.length;
  const problems = (["failed", "skipped", "not run"] as const).filter(status => count(status) > 0).map(status => `${count(status)} ${status}`);
  lines.push("", passed ? `verification passed (${outcomes.length} steps, ${duration(seconds)})` : `verification FAILED: ${problems.join(", ")}`);
  return { lines, passed };
}

/* ── Finding a Python for the engine's tests ── */

export type PythonChoice = { command: string[] } | { problem: string };

export interface EngineRequirements {
  /** The oldest Python the engine supports: the requires-python of its pyproject. */
  minimum: [number, number];
  /** What its tests import: the project's dependencies and its test extra, by the names pip knows them. */
  packages: string[];
}

const pipName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

/** What the engine's pyproject asks for, read each time so that the replay stays right when the pyproject changes. */
export function readEngineRequirements(): EngineRequirements {
  const found: EngineRequirements = { minimum: [3, 11], packages: ["pytest"] };
  try {
    const { project } = Bun.TOML.parse(readFileSync(join(repository, ENGINE, "pyproject.toml"), "utf8")) as {
      project?: { "requires-python"?: string; dependencies?: string[]; "optional-dependencies"?: { test?: string[] } };
    };
    const minimum = /^>=\s*(\d+)\.(\d+)/.exec(project?.["requires-python"] ?? "");
    if (minimum) found.minimum = [Number(minimum[1]), Number(minimum[2])];
    const names = [...(project?.dependencies ?? []), ...(project?.["optional-dependencies"]?.test ?? [])]
      .map(requirement => /^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(requirement)?.[0])
      .filter((name): name is string => name !== undefined)
      .map(pipName);
    if (names.length > 0) found.packages = [...new Set(names)];
  } catch { /* the defaults above apply */ }
  return found;
}

/**
 * The Pythons to try, best first: the one asked for with --python (alone: a named Python is never swapped for another), the
 * engine's own .venv (where docs/TESTING.md tells you to install it), then the ones on PATH.
 */
export function pythonCandidates(
  explicit: string | undefined,
  platform: NodeJS.Platform = process.platform,
  which: (name: string) => string | null = name => Bun.which(name),
  exists: (path: string) => boolean = existsSync,
): string[][] {
  if (explicit) return [[/[\\/]/.test(explicit) || isAbsolute(explicit) ? resolve(explicit) : (which(explicit) ?? explicit)]];
  const windows = platform === "win32";
  const candidates: string[][] = [];
  const venv = join(repository, ENGINE, ".venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python");
  if (exists(venv)) candidates.push([venv]);
  // On Windows `python3` is often a Store shortcut that does not run, so `python` goes first there.
  for (const name of windows ? ["python", "python3"] : ["python3", "python"]) {
    const path = which(name);
    if (path) candidates.push([path]);
  }
  const launcher = windows ? which("py") : null;
  if (launcher) candidates.push([launcher, "-3"]);
  return candidates;
}

/**
 * What `python -c` runs to judge an interpreter. It prints the packages the engine needs that are not installed and exits 0
 * when the Python is new enough and nothing is missing, 3 when it is too old, 4 when a package is missing.
 */
export const pythonProbe = ({ minimum: [major, minor], packages }: EngineRequirements) =>
  [
    "import sys, importlib.metadata as m",
    // Asks for each package by name, so that a Python with many packages installed answers at once.
    `missing = [name for name in [${packages.map(name => `'${name}'`).join(", ")}] if not list(m.distributions(name=name))]`,
    "print(','.join(missing))",
    `sys.exit(3 if sys.version_info < (${major}, ${minor}) else 4 if missing else 0)`,
  ].join("; ");

/**
 * The first candidate the probe accepts; otherwise why each one was passed over. `probe` returns undefined to accept a
 * candidate, or the reason to pass it over.
 */
export function findPython(
  candidates: readonly (readonly string[])[],
  requirements: EngineRequirements,
  probe: (command: readonly string[]) => string | undefined,
): PythonChoice {
  const reasons: string[] = [];
  for (const candidate of candidates) {
    const reason = probe(candidate);
    if (reason === undefined) return { command: [...candidate] };
    reasons.push(`${candidate.join(" ")} (${reason})`);
  }
  return {
    problem: [
      `No Python can run the engine's tests: it must be Python ${requirements.minimum.join(".")} or later with ${requirements.packages.join(", ")} installed. ${reasons.length > 0 ? `Tried: ${reasons.join("; ")}.` : "None was found."}`,
      `Set one up once, from ${ENGINE}: python -m venv .venv, then .venv/bin/pip install -e ".[test]" (on Windows .venv\\Scripts\\pip),`,
      "or name an interpreter with --python <path>. See docs/TESTING.md.",
    ].join("\n"),
  };
}

function probePython(command: readonly string[], requirements: EngineRequirements): string | undefined {
  try {
    const result = Bun.spawnSync([...command, "-c", pythonProbe(requirements)], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 30_000 });
    if (result.exitCode === 0) return undefined;
    if (result.exitCode === 3) return `older than Python ${requirements.minimum.join(".")}`;
    if (result.exitCode === 4) return `missing ${result.stdout.toString().trim().split(",").join(", ") || "a package the tests need"}`;
  } catch { /* it did not start */ }
  return "did not start";
}

/* ── Starting the commands ── */

/**
 * The runner that starts each step's command as a child process. The child's output goes straight to the terminal, as if
 * the command had been typed there, and is not kept. Ctrl+C stops the child and the whole run.
 */
export function realRunner(
  settings: { python?: string; output?: "inherit" | "ignore"; log?: (line: string) => void; error?: (line: string) => void } = {},
): Runner {
  const output = settings.output ?? "inherit";
  const { log = (line: string) => console.log(line), error = (line: string) => console.error(line) } = settings;
  let python: PythonChoice | undefined;
  return async step => {
    let command = [...step.command];
    if (command[0] === "bun") command[0] = process.execPath;
    if (command[0] === "python") {
      const requirements = readEngineRequirements();
      python ??= findPython(pythonCandidates(settings.python), requirements, candidate => probePython(candidate, requirements));
      if (!("command" in python)) {
        error(python.problem);
        return { exitCode: 1, detail: "no usable Python" };
      }
      log(`    python: ${python.command.join(" ")}`);
      command = [...python.command, ...command.slice(1)];
    }
    const child = Bun.spawn(command, {
      cwd: join(repository, step.cwd ?? ""),
      env: { ...process.env, ...step.env },
      stdin: "ignore",
      stdout: output,
      stderr: output,
    });
    let interrupted = false;
    const stop = () => { interrupted = true; child.kill(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      const exitCode = await child.exited;
      if (interrupted) return { exitCode: exitCode || 130, detail: "interrupted", interrupted };
      return { exitCode };
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  };
}

/* ── The command ── */

export interface Deps {
  steps: readonly Step[];
  /** The runner for these options. The real one starts the commands. */
  runner: (options: Options) => Runner;
  log: (line: string) => void;
  error: (line: string) => void;
  now: () => number;
  /** Whether the dependencies are installed (a node_modules folder). */
  installed: () => boolean;
  /** The Bun version running this script, and the one CI pins in .bun-version. */
  bun: string;
  pinnedBun: () => string | undefined;
}

const real: Deps = {
  steps: STEPS,
  runner: options => realRunner({ python: options.python }),
  log: line => console.log(line),
  error: line => console.error(line),
  now: () => performance.now(),
  installed: () => existsSync(join(repository, "node_modules")),
  bun: Bun.version,
  pinnedBun: () => {
    try { return readFileSync(join(repository, ".bun-version"), "utf8").trim(); } catch { return undefined; }
  },
};

/** CI installs the Bun in .bun-version. A different one here can pass what CI fails, or the other way round. */
export function bunNote(running: string, pinned: string | undefined): string | undefined {
  return pinned && pinned !== running ? `note: CI runs Bun ${pinned}; this is Bun ${running}.` : undefined;
}

/** Runs the command and returns its exit status: 0 when every step passed, 1 when one did not, 2 for a mistake in the command line. */
export async function main(args: readonly string[], overrides: Partial<Deps> = {}): Promise<number> {
  const deps: Deps = { ...real, ...overrides };
  let options: Options;
  let steps: Step[];
  try {
    options = parseArguments(args, deps.steps);
    if (options.help) {
      deps.log(usage(deps.steps));
      return 0;
    }
    steps = selectSteps(options, deps.steps);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    deps.error(`verify: ${error.message}\nSee: bun scripts/verify.ts --help`);
    return 2;
  }
  if (options.dryRun) {
    deps.log(["Steps that would run, in order (nothing is run):", ...steps.map((step, index) => `  ${index + 1}. ${step.id.padEnd(8)} ${describeStep(step)}`)].join("\n"));
    return 0;
  }
  if (steps.some(step => step.after?.includes("install")) && !steps.some(step => step.id === "install") && !deps.installed()) {
    deps.error("verify: the dependencies are not installed (there is no node_modules folder). Run `bun install --frozen-lockfile`, or add --install.");
    return 1;
  }
  deps.log(`verify: ${steps.map(step => step.id).join(", ")}${options.keepGoing ? " (going on after a failure)" : ""}`);
  const note = bunNote(deps.bun, deps.pinnedBun());
  if (note) deps.log(note);
  const started = deps.now();
  const outcomes = await runSteps(steps, deps.runner(options), { keepGoing: options.keepGoing, log: deps.log, now: deps.now });
  const summary = summarize(outcomes, (deps.now() - started) / 1000);
  for (const line of summary.lines) deps.log(line);
  return summary.passed ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
