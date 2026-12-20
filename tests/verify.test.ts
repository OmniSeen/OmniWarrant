import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ENGINE, STEPS, UsageError, bunNote, describeStep, findPython, main, parseArguments, pythonCandidates, pythonProbe,
  readEngineRequirements, realRunner, repository, runSteps, selectSteps, summarize, usage,
  type Deps, type EngineRequirements, type Runner, type RunResult, type Step, type StepId,
} from "../scripts/verify";
import { findCli, needsCli, pythonCandidates as pythonCommands } from "./platform";

// scripts/verify.ts replays CI on a developer's machine. These tests give it fake steps and a fake runner, so none of them
// runs a type check, the test suite, pytest or a build (that would run this test again); the few that start a real process
// start only Bun, on a one-line program, and a Python, for the one-line probe. tests/verify-ci.test.ts checks the step list
// against .github/workflows/tests.yml.

const ids = (steps: readonly Step[]) => steps.map(step => step.id);
const selected = (...args: string[]) => ids(selectSteps(parseArguments(args)));

/** A clock that moves 1.5 seconds each time it is read, so every step "takes" 1.5 seconds. */
function clock() {
  let milliseconds = 0;
  return () => (milliseconds += 1500);
}

/** A runner that records which steps it was asked to run and answers with the given results (an Error is thrown). */
function fakeRunner(results: Partial<Record<StepId, RunResult | Error>> = {}) {
  const ran: StepId[] = [];
  const run: Runner = async step => {
    ran.push(step.id);
    const result = results[step.id];
    if (result instanceof Error) throw result;
    return result ?? { exitCode: 0 };
  };
  return { run, ran };
}

/** Runs `main` with a fake runner and collects what it prints. */
async function runMain(args: string[], results: Parameters<typeof fakeRunner>[0] = {}, overrides: Partial<Deps> = {}) {
  const { run, ran } = fakeRunner(results);
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, {
    runner: () => run, log: line => out.push(line), error: line => err.push(line), now: clock(),
    installed: () => true, bun: "1.4.5", pinnedBun: () => "1.4.5", ...overrides,
  });
  return { code, ran, out: out.join("\n"), err: err.join("\n") };
}

async function verifyCli(...args: string[]) {
  const child = Bun.spawn([process.execPath, join(repository, "scripts/verify.ts"), ...args], { cwd: tmpdir(), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, out, err };
}

/* ── Choosing the steps ── */

test("a default run covers lint, types, tests, the engine tests, the build and the package check, and leaves install and audit out", () => {
  expect(selected()).toEqual(["lint", "types", "tests", "engine", "build", "package"]);
});

test("--install and --audit add their steps, the install first and the audit last", () => {
  expect(selected("--install")).toEqual(["install", "lint", "types", "tests", "engine", "build", "package"]);
  expect(selected("--audit")).toEqual(["lint", "types", "tests", "engine", "build", "package", "audit"]);
  expect(selected("--audit", "--install")[0]).toBe("install");
});

test("--only runs just the steps named, in the table's order, and --skip takes steps out", () => {
  expect(selected("--only", "tests,types")).toEqual(["types", "tests"]);
  expect(selected("--only=types", "--only", "lint")).toEqual(["lint", "types"]);
  expect(selected("--skip", "engine,package")).toEqual(["lint", "types", "tests", "build"]);
  expect(selected("--only", "lint,types,tests", "--skip", "tests")).toEqual(["lint", "types"]);
  // An opt-in step named by --only runs without its flag; the flags still add theirs to what --only chose.
  expect(selected("--only", "audit")).toEqual(["audit"]);
  expect(selected("--only", "types", "--install")).toEqual(["install", "types"]);
});

test("the options are read: --keep-going, -k, --dry-run, --python and --help", () => {
  const options = parseArguments(["-k", "--dry-run", "--python", "py/bin/python", "-h"]);
  expect(options).toMatchObject({ keepGoing: true, dryRun: true, python: "py/bin/python", help: true });
  expect(parseArguments(["--keep-going", "--python=python3.12"])).toMatchObject({ keepGoing: true, python: "python3.12" });
  expect(parseArguments([])).toMatchObject({ keepGoing: false, dryRun: false, help: false, install: false, audit: false, only: undefined, skip: [], python: undefined });
});

test("a mistake in the command line is refused with a message that says what to fix", () => {
  const refusal = (...args: string[]) => {
    try { selectSteps(parseArguments(args)); } catch (error) { return error instanceof UsageError ? error.message : `not a usage error: ${String(error)}`; }
    return "accepted";
  };
  expect(refusal("--bogus")).toContain("Unknown option: --bogus");
  expect(refusal("lint")).toContain("Unknown option: lint");
  // The message names the steps that exist, so the typo is easy to fix.
  expect(refusal("--only", "typecheck")).toMatch(/Unknown step: typecheck\. The steps are install, lint, types, tests, engine, build, package, audit/);
  expect(refusal("--skip", "lint,nothing")).toContain("Unknown step: nothing");
  expect(refusal("--only")).toContain("--only needs a value");
  expect(refusal("--only", "--keep-going")).toContain("--only needs a value");
  expect(refusal("--only", " , ")).toContain("--only needs step names");
  expect(refusal("--python")).toContain("--python needs a value");
  expect(refusal("--keep-going=yes")).toContain("--keep-going takes no value");
  expect(refusal("--only", "lint", "--skip", "lint")).toContain("No step is left to run");
});

/* ── Running them ── */

test("every step runs, in order, when all pass, and each one is announced before it starts", async () => {
  const { run, ran } = fakeRunner();
  const lines: string[] = [];
  const steps = selectSteps(parseArguments([]));
  const outcomes = await runSteps(steps, run, { keepGoing: false, log: line => lines.push(line), now: clock() });
  expect(ran).toEqual(["lint", "types", "tests", "engine", "build", "package"]);
  expect(outcomes.map(outcome => outcome.status)).toEqual(Array(6).fill("passed"));
  expect(outcomes.every(outcome => outcome.seconds === 1.5)).toBe(true);
  const announced = lines.filter(line => line.startsWith("\n==> "));
  expect(announced).toHaveLength(6);
  expect(announced[0]).toContain("[1/6]");
  expect(announced[5]).toContain("[6/6]");
  expect(lines[0]).toContain("bun run lint");
});

test("a failed step stops the run: the steps after it are reported as not run and never started", async () => {
  const { run, ran } = fakeRunner({ types: { exitCode: 2 } });
  const outcomes = await runSteps(selectSteps(parseArguments([])), run, { keepGoing: false, log: () => {}, now: clock() });
  expect(ran).toEqual(["lint", "types"]);
  expect(outcomes.map(outcome => [outcome.step.id, outcome.status])).toEqual([
    ["lint", "passed"], ["types", "failed"], ["tests", "not run"], ["engine", "not run"], ["build", "not run"], ["package", "not run"],
  ]);
  expect(outcomes[1]?.detail).toBe("exit 2");
  expect(outcomes[2]?.detail).toContain("--keep-going");
});

test("with --keep-going every step runs and every failure is reported", async () => {
  const { run, ran } = fakeRunner({ lint: { exitCode: 1 }, engine: { exitCode: 5 } });
  const outcomes = await runSteps(selectSteps(parseArguments([])), run, { keepGoing: true, log: () => {}, now: clock() });
  expect(ran).toEqual(["lint", "types", "tests", "engine", "build", "package"]);
  expect(outcomes.filter(outcome => outcome.status === "failed").map(outcome => [outcome.step.id, outcome.detail])).toEqual([["lint", "exit 1"], ["engine", "exit 5"]]);
});

test("a step that needs another is skipped when that one did not pass, and the skip passes on to what needs it", async () => {
  // The package check needs the build. The other steps do not, so they still run.
  const { run, ran } = fakeRunner({ build: { exitCode: 1 } });
  const outcomes = await runSteps(selectSteps(parseArguments([])), run, { keepGoing: true, log: () => {}, now: clock() });
  expect(ran).toEqual(["lint", "types", "tests", "engine", "build"]);
  const package_ = outcomes.find(outcome => outcome.step.id === "package");
  expect(package_).toMatchObject({ status: "skipped", detail: "build did not pass" });
  // When the install fails, everything that needs the dependencies is skipped, and the engine tests, which do not, still run.
  const installFails = fakeRunner({ install: { exitCode: 1 } });
  const skipped = await runSteps(selectSteps(parseArguments(["--install"])), installFails.run, { keepGoing: true, log: () => {}, now: clock() });
  expect(installFails.ran).toEqual(["install", "engine"]);
  expect(skipped.map(outcome => outcome.status)).toEqual(["failed", "skipped", "skipped", "skipped", "passed", "skipped", "skipped"]);
  expect(skipped.find(outcome => outcome.step.id === "package")?.detail).toBe("install did not pass");
});

test("the package check still runs when the build was left out of the run on purpose", async () => {
  const { run, ran } = fakeRunner();
  await runSteps(selectSteps(parseArguments(["--skip", "build"])), run, { keepGoing: false, log: () => {}, now: clock() });
  expect(ran).toContain("package");
});

test("a command that cannot start is a failed step, described by the first line of the error only", async () => {
  const { run } = fakeRunner({ types: new Error("spawn failed\nsecond line holding sk-test-private-value") });
  const lines: string[] = [];
  const outcomes = await runSteps(selectSteps(parseArguments(["--only", "types"])), run, { keepGoing: false, log: line => lines.push(line), now: clock() });
  expect(outcomes[0]).toMatchObject({ status: "failed", detail: "spawn failed" });
  expect(JSON.stringify(outcomes) + lines.join("\n") + summarize(outcomes, 1).lines.join("\n")).not.toContain("sk-test-private-value");
});

test("when the person stops the run, nothing after the interrupted step runs, even with --keep-going", async () => {
  const { run, ran } = fakeRunner({ types: { exitCode: 130, detail: "interrupted", interrupted: true } });
  const outcomes = await runSteps(selectSteps(parseArguments([])), run, { keepGoing: true, log: () => {}, now: clock() });
  expect(ran).toEqual(["lint", "types"]);
  expect(outcomes.slice(2).map(outcome => [outcome.status, outcome.detail])).toEqual(Array(4).fill(["not run", "interrupted"]));
});

/* ── The summary ── */

test("the summary names every step with what happened to it, and gives the command to rerun a failure", async () => {
  const { run } = fakeRunner({ engine: { exitCode: 1 } });
  const outcomes = await runSteps(selectSteps(parseArguments([])), run, { keepGoing: false, log: () => {}, now: clock() });
  const { lines, passed } = summarize(outcomes, 100);
  const text = lines.join("\n");
  expect(passed).toBe(false);
  expect(text).toMatch(/passed\s+lint\s+1\.5s/);
  expect(text).toMatch(/FAILED\s+engine\s+1\.5s\s+exit 1/);
  // The rerun line carries the environment and the folder the engine tests need.
  expect(text).toContain(`rerun: PYTHONPATH=src PYTHONUTF8=1 python -m pytest -ra --durations=10  (in ${ENGINE})`);
  expect(text).toMatch(/not run\s+build/);
  expect(text.trimEnd().split("\n").at(-1)).toBe("verification FAILED: 1 failed, 2 not run");
});

test("the summary of a clean run says so, with the number of steps and the time it took", async () => {
  const { run } = fakeRunner();
  const outcomes = await runSteps(selectSteps(parseArguments(["--only", "lint,types"])), run, { keepGoing: false, log: () => {}, now: clock() });
  const { lines, passed } = summarize(outcomes, 125);
  expect(passed).toBe(true);
  expect(lines.at(-1)).toBe("verification passed (2 steps, 2m 05s)");
  expect(summarize(outcomes, 4.04).lines.at(-1)).toBe("verification passed (2 steps, 4.0s)");
});

test("a skipped step counts against the run even though only the step before it failed", async () => {
  const { run } = fakeRunner({ build: { exitCode: 3 } });
  const outcomes = await runSteps(selectSteps(parseArguments(["--only", "build,package"])), run, { keepGoing: true, log: () => {}, now: clock() });
  expect(summarize(outcomes, 1).lines.at(-1)).toBe("verification FAILED: 1 failed, 1 skipped");
});

test("a run is a pass only when every step passed: one that was skipped or never run is not", () => {
  const [lint, types] = STEPS.filter(step => step.id === "lint" || step.id === "types");
  const outcome = (step: Step | undefined, status: "passed" | "skipped" | "not run") => ({ step: step!, status, seconds: 0 });
  expect(summarize([outcome(lint, "passed"), outcome(types, "passed")], 1).passed).toBe(true);
  expect(summarize([outcome(lint, "passed"), outcome(types, "skipped")], 1)).toMatchObject({ passed: false, lines: expect.arrayContaining(["verification FAILED: 1 skipped"]) });
  expect(summarize([outcome(lint, "passed"), outcome(types, "not run")], 1).passed).toBe(false);
  expect(summarize([], 1).passed).toBe(false);
});

test("a step is shown the way a person would type it: environment first, then the command, then where it runs", () => {
  const engine = STEPS.find(step => step.id === "engine")!;
  expect(describeStep(engine)).toBe(`PYTHONPATH=src PYTHONUTF8=1 python -m pytest -ra --durations=10  (in ${ENGINE})`);
  expect(describeStep({ id: "lint", label: "x", command: ["bun", "run", "a b", "c\"d"] })).toBe('bun run "a b" "c\\"d"');
});

test("the help names every step, says which ones are opt-in and lists every option", () => {
  const text = usage();
  for (const step of STEPS) expect(text).toContain(step.id);
  expect(text).toMatch(/install\s+Install the dependencies\s+\[only with --install\]/);
  expect(text).toMatch(/audit\s+Dependency audit.*\[only with --audit\]/);
  for (const option of ["--keep-going", "--only", "--skip", "--install", "--audit", "--python", "--dry-run", "--help"]) expect(text).toContain(option);
});

/* ── The command as a whole ── */

test("the command exits 0 and prints the summary when every step passes", async () => {
  const result = await runMain([]);
  expect(result.code).toBe(0);
  expect(result.ran).toEqual(["lint", "types", "tests", "engine", "build", "package"]);
  expect(result.out).toContain("verify: lint, types, tests, engine, build, package");
  expect(result.out).toContain("verification passed (6 steps");
  expect(result.err).toBe("");
});

test("the command exits 1 at the first failed step, or after every step with --keep-going", async () => {
  const stopped = await runMain([], { tests: { exitCode: 1 } });
  expect(stopped.code).toBe(1);
  expect(stopped.ran).toEqual(["lint", "types", "tests"]);
  const all = await runMain(["--keep-going"], { tests: { exitCode: 1 }, build: { exitCode: 1 } });
  expect(all.code).toBe(1);
  expect(all.ran).toEqual(["lint", "types", "tests", "engine", "build"]);
  expect(all.out).toContain("verification FAILED: 2 failed, 1 skipped");
  expect(all.out).toContain("(going on after a failure)");
});

test("the command exits 2 on a mistake in the command line, says what is wrong, and runs nothing", async () => {
  const result = await runMain(["--only", "nothing"]);
  expect(result.code).toBe(2);
  expect(result.ran).toEqual([]);
  expect(result.err).toContain("Unknown step: nothing");
  expect(result.err).toContain("--help");
});

test("--help prints the usage and runs nothing", async () => {
  const result = await runMain(["--help"]);
  expect(result.code).toBe(0);
  expect(result.ran).toEqual([]);
  expect(result.out).toContain("Usage: bun scripts/verify.ts");
});

test("--dry-run lists the steps with their commands and starts nothing", async () => {
  const result = await runMain(["--dry-run", "--audit"], {}, { runner: () => { throw new Error("a dry run must not make a runner"); } });
  expect(result.code).toBe(0);
  expect(result.out).toMatch(/1\. lint\s+bun run lint/);
  expect(result.out).toMatch(/4\. engine\s+PYTHONPATH=src PYTHONUTF8=1 python -m pytest -ra --durations=10/);
  expect(result.out).toMatch(/7\. audit\s+bun audit/);
  expect(result.out).not.toContain("verification");
});

test("without node_modules it stops before running anything and says how to install, unless it installs them itself", async () => {
  const missing = await runMain([], {}, { installed: () => false });
  expect(missing.code).toBe(1);
  expect(missing.ran).toEqual([]);
  expect(missing.err).toContain("bun install --frozen-lockfile");
  expect(missing.err).toContain("--install");
  // --install brings the dependencies in, and the engine tests do not use them.
  expect((await runMain(["--install"], {}, { installed: () => false })).ran).toContain("install");
  expect((await runMain(["--only", "engine"], {}, { installed: () => false })).ran).toEqual(["engine"]);
});

test("it says when this Bun is not the one CI pins, and stays quiet when it is", async () => {
  expect((await runMain([], {}, { bun: "1.9.0", pinnedBun: () => "1.4.5" })).out).toContain("note: CI runs Bun 1.4.5; this is Bun 1.9.0.");
  expect((await runMain([])).out).not.toContain("note:");
  expect(bunNote("1.4.5", "1.4.5")).toBeUndefined();
  expect(bunNote("1.4.5", undefined)).toBeUndefined();
  expect(bunNote("1.4.6", "1.4.5")).toContain("1.4.5");
});

test("run as a program, it lists its plan from any folder, prints its help, and refuses a bad option with status 2", async () => {
  const plan = await verifyCli("--dry-run");
  expect(plan.code).toBe(0);
  expect(plan.out).toMatch(/1\. lint\s+bun run lint/);
  expect(plan.out).toMatch(/6\. package\s+bun run test:package/);
  const help = await verifyCli("--help");
  expect(help.code).toBe(0);
  expect(help.out).toContain("Usage: bun scripts/verify.ts");
  const bad = await verifyCli("--bogus");
  expect(bad.code).toBe(2);
  expect(bad.err).toContain("Unknown option: --bogus");
  expect(bad.out).toBe("");
}, 30_000);

/* ── The Python for the engine tests ── */

const noWhich = () => null;
const whichIn = (...found: string[]) => (name: string) => (found.includes(name) ? `/usr/bin/${name}` : null);

test("the engine's own .venv comes before the Pythons on PATH, and python3 before python off Windows", () => {
  const venv = join(repository, ENGINE, ".venv", "bin", "python");
  expect(pythonCandidates(undefined, "linux", whichIn("python3", "python"), () => true)).toEqual([[venv], ["/usr/bin/python3"], ["/usr/bin/python"]]);
  expect(pythonCandidates(undefined, "darwin", whichIn("python3"), () => false)).toEqual([["/usr/bin/python3"]]);
  expect(pythonCandidates(undefined, "linux", noWhich, () => false)).toEqual([]);
});

test("on Windows the .venv is the Scripts folder, python comes before the python3 shortcut, and the py launcher is last", () => {
  const venv = join(repository, ENGINE, ".venv", "Scripts", "python.exe");
  expect(pythonCandidates(undefined, "win32", whichIn("python3", "python", "py"), () => true)).toEqual([
    [venv], ["/usr/bin/python"], ["/usr/bin/python3"], ["/usr/bin/py", "-3"],
  ]);
});

test("--python names the only Python to use: a path is resolved, a command name is looked up, and nothing else is tried", () => {
  const found = pythonCandidates("tools/python", "linux", whichIn("python3"), () => true);
  expect(found).toHaveLength(1);
  expect(found[0]![0]).toMatch(/tools[\\/]python$/);
  expect(pythonCandidates("python3.12", "linux", name => `/opt/${name}`, () => true)).toEqual([["/opt/python3.12"]]);
  expect(pythonCandidates("python3.12", "linux", noWhich, () => true)).toEqual([["python3.12"]]);
});

const REQUIRES: EngineRequirements = { minimum: [3, 11], packages: ["openai", "pytest", "requests"] };

test("the first Python the probe accepts is the one used, and the ones before it are passed over", () => {
  const probed: string[] = [];
  const reasons: Record<string, string | undefined> = { old: "older than Python 3.11", bare: "missing requests", broken: "did not start", good: undefined, spare: undefined };
  const choice = findPython([["old"], ["bare"], ["broken"], ["good"], ["spare"]], REQUIRES, command => {
    probed.push(command[0]!);
    return reasons[command[0]!];
  });
  expect(choice).toEqual({ command: ["good"] });
  expect(probed).toEqual(["old", "bare", "broken", "good"]);
  expect(findPython([["py", "-3"]], REQUIRES, () => undefined)).toEqual({ command: ["py", "-3"] });
});

test("when no Python qualifies the problem says why each was passed over, what the tests need and how to set one up", () => {
  const reasons: Record<string, string> = { old: "older than Python 3.11", bare: "missing requests", broken: "did not start" };
  const choice = findPython([["old"], ["bare"], ["broken"]], REQUIRES, command => reasons[command[0]!]);
  expect("problem" in choice).toBe(true);
  const problem = "problem" in choice ? choice.problem : "";
  expect(problem).toContain("old (older than Python 3.11)");
  expect(problem).toContain("bare (missing requests)");
  expect(problem).toContain("broken (did not start)");
  expect(problem).toContain("Python 3.11 or later with openai, pytest, requests installed");
  expect(problem).toContain("python -m venv .venv");
  expect(problem).toContain("--python");
  const none = findPython([], REQUIRES, () => undefined);
  expect("problem" in none ? none.problem : "").toContain("None was found");
});

test("what the engine asks for is read from its pyproject: the Python version and the packages its tests import", () => {
  const written = /requires-python\s*=\s*">=\s*(\d+)\.(\d+)"/.exec(readFileSync(join(repository, ENGINE, "pyproject.toml"), "utf8"));
  expect(written).not.toBeNull();
  const requirements = readEngineRequirements();
  expect(requirements.minimum).toEqual([Number(written![1]), Number(written![2])]);
  // Its dependencies and its test extra, under the names pip uses.
  expect(requirements.packages).toEqual(expect.arrayContaining(["openai", "pytest", "requests"]));
  expect(requirements.packages.every(name => name === name.toLowerCase() && !/[_.]/.test(name))).toBe(true);
});

test("the probe asks for exactly that Python and those packages, in quotes that survive a command line", () => {
  const probe = pythonProbe({ minimum: [3, 12], packages: ["pytest", "some-package"] });
  expect(probe).toContain("(3, 12)");
  expect(probe).toContain("['pytest', 'some-package']");
  expect(probe).not.toContain('"');
  expect(probe).not.toContain("\n");
});

/** Runs the probe on a real Python: its exit status and what it printed. */
async function runProbe(python: string, requirements: EngineRequirements) {
  const child = Bun.spawn([python, "-c", pythonProbe(requirements)], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [status, printed, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { status, printed: printed.trim(), error: error.trim() };
}

needsCli(...pythonCommands)("the probe is valid Python: it accepts an interpreter that has what is asked, and says what is missing or too old", async () => {
  const python = findCli(...pythonCommands)!;
  const [nothingAsked, missing, tooOld, installed] = await Promise.all([
    runProbe(python, { minimum: [3, 0], packages: [] }),
    runProbe(python, { minimum: [3, 0], packages: ["omniwarrant-no-such-package"] }),
    runProbe(python, { minimum: [99, 0], packages: [] }),
    runProbe(python, { minimum: [3, 0], packages: ["pip"] }),
  ]);
  // Nothing is asked: any Python passes, and the probe has nothing to say.
  expect(nothingAsked).toEqual({ status: 0, printed: "", error: "" });
  // A package that is not installed is named, with the status that says so.
  expect(missing).toEqual({ status: 4, printed: "omniwarrant-no-such-package", error: "" });
  // A Python older than the one asked is refused with its own status.
  expect(tooOld.status).toBe(3);
  expect(tooOld.error).toBe("");
  // A package that is installed is found by its pip name.
  expect(installed).toEqual({ status: 0, printed: "", error: "" });
}, 30_000);

/* ── Starting real commands (only Bun, on one-line programs) ── */

const bunStep = (id: StepId, program: string, extra: Partial<Step> = {}): Step => ({ id, label: id, command: ["bun", "-e", program], ...extra });

test("the real runner starts the command with the step's folder and environment and reports its exit status", async () => {
  const run = realRunner({ output: "ignore" });
  const probe = "process.exit((process.cwd().endsWith('scripts')?0:1)+(process.env.VERIFY_PROBE==='yes'?0:2)+(process.env.HOME||process.env.USERPROFILE?0:4))";
  expect(await run(bunStep("lint", probe, { cwd: "scripts", env: { VERIFY_PROBE: "yes" } }))).toEqual({ exitCode: 0 });
  expect((await run(bunStep("lint", probe, { cwd: "scripts" }))).exitCode).toBe(2);
  expect((await run(bunStep("lint", probe, { env: { VERIFY_PROBE: "yes" } }))).exitCode).toBe(1);
  expect((await run(bunStep("lint", "process.exit(7)"))).exitCode).toBe(7);
}, 30_000);

test("a command that does not exist is a failed step, not a crash of the run", async () => {
  const steps: Step[] = [{ id: "types", label: "missing", command: ["omniwarrant-no-such-command-xyz"] }, bunStep("tests", "process.exit(0)")];
  const outcomes = await runSteps(steps, realRunner({ output: "ignore" }), { keepGoing: true, log: () => {}, now: clock() });
  expect(outcomes.map(outcome => outcome.status)).toEqual(["failed", "passed"]);
  expect(outcomes[0]?.detail).toBeTruthy();
  expect(outcomes[0]?.detail).not.toContain("\n");
}, 30_000);

test("the engine step fails with a clear problem, and starts nothing, when the Python named with --python cannot run it", async () => {
  const errors: string[] = [];
  const run = realRunner({ python: "omniwarrant-no-such-python", output: "ignore", log: () => {}, error: line => errors.push(line) });
  const engine = STEPS.find(step => step.id === "engine")!;
  expect(await run(engine)).toEqual({ exitCode: 1, detail: "no usable Python" });
  expect(errors.join("\n")).toContain("omniwarrant-no-such-python (did not start)");
  expect(errors.join("\n")).toContain("--python");
});
