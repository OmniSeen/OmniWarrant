import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The pentest engine's Python tests guard the traffic marker, the destructive-command guard, the authorization
// checks and the mailbox. They protect anything only if CI runs all of them and a failure stops a merge, so these
// tests keep that job from being dropped, made optional, narrowed or pointed at the wrong folder.

const ROOT = join(import.meta.dir, "..");
const ENGINE = "src/harnesses/pentest/engine";

interface Step {
  name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown>;
  "continue-on-error"?: unknown; if?: unknown; "working-directory"?: string;
}
interface Job {
  name?: string; "runs-on"?: string; "continue-on-error"?: unknown; if?: unknown; services?: unknown; needs?: unknown;
  strategy?: { matrix?: { python?: string[]; [other: string]: unknown } };
  defaults?: { run?: { "working-directory"?: string } };
  steps?: Step[];
}
interface Trigger { branches?: string[]; paths?: string[]; "paths-ignore"?: string[] }
interface Workflow { on?: { push?: Trigger; pull_request?: Trigger }; jobs?: Record<string, Job> }

const workflowText = () => readFileSync(join(ROOT, ".github/workflows/tests.yml"), "utf8");
const workflow = () => Bun.YAML.parse(workflowText()) as Workflow;

function engineJob(): Job {
  const job = workflow().jobs?.engine;
  expect(job).toBeDefined();
  return job!;
}

const PYTEST = /\bpython -m pytest\b/;

/** The step that runs `python -m pytest`. */
function pytestStep(job: Job): Step {
  const step = job.steps?.find(candidate => PYTEST.test(candidate.run ?? ""));
  expect(step).toBeDefined();
  return step!;
}

const setupPython = (job: Job) => job.steps?.find(step => /^actions\/setup-python@/.test(step.uses ?? ""));
const parse = (text: string): [number, number] => { const [major = 0, minor = 0] = text.split(".").map(Number); return [major, minor]; };
const atLeast = (a: string, b: string) => { const [x, y] = [parse(a), parse(b)]; return x[0] > y[0] || (x[0] === y[0] && x[1] >= y[1]); };

/** The checks the repository settings must require: "Engine tests (Python X)", one per Python in the matrix. */
const requiredCheckNames = (job: Job) => (job.strategy?.matrix?.python ?? []).map(python => `Engine tests (Python ${python})`);
/** The names GitHub shows for the job's checks: its `name` with `${{ matrix.python }}` replaced by each Python. */
const shownCheckNames = (job: Job) =>
  (job.strategy?.matrix?.python ?? []).map(python => (job.name ?? "").replace(/\$\{\{\s*matrix\.python\s*\}\}/g, python));

test("the engine's Python tests run on every push and pull request to main, whatever files changed", () => {
  const { on } = workflow();
  for (const trigger of [on?.push, on?.pull_request]) {
    expect(trigger?.branches).toContain("main");
    // A path filter would skip the job on some changes, and a skipped required check blocks the merge or is bypassed.
    expect(trigger?.paths).toBeUndefined();
    expect(trigger?.["paths-ignore"]).toBeUndefined();
  }
});

test("the engine job installs the engine with its test extras and runs pytest from the engine folder on Linux", () => {
  const job = engineJob();
  expect(job["runs-on"]).toMatch(/ubuntu/);
  const folder = job.defaults?.run?.["working-directory"];
  expect(folder).toBe(ENGINE);
  expect(job.steps?.some(step => /^python -m pip install -e "\.\[test\]"$/.test(step.run ?? ""))).toBe(true);
  const step = pytestStep(job);
  expect(step["working-directory"] ?? folder).toBe(ENGINE);
  expect(step.env?.PYTHONPATH).toBe("src");
  expect(setupPython(job)).toBeDefined();
});

test("the engine is tested on the oldest Python it supports and on the one in its runner image, and on nothing older", () => {
  const pyproject = readFileSync(join(ROOT, ENGINE, "pyproject.toml"), "utf8");
  const oldest = /requires-python\s*=\s*">=\s*(\d+\.\d+)"/.exec(pyproject)?.[1];
  const shipped = /^FROM python:(\d+\.\d+)/m.exec(readFileSync(join(ROOT, ENGINE, "docker/runner.Dockerfile"), "utf8"))?.[1];
  expect(oldest).toBeDefined();
  expect(shipped).toBeDefined();
  const job = engineJob();
  const tested = job.strategy?.matrix?.python ?? [];
  expect(tested).toContain(oldest!);
  expect(tested).toContain(shipped!);
  for (const python of tested) expect(atLeast(python, oldest!)).toBe(true);
  // The Python that runs comes from that matrix, not from a fixed number that could drift away from it.
  expect(setupPython(job)?.with?.["python-version"]).toBe("${{ matrix.python }}");
});

test("the matrix is only the list of Pythons: no exclude, include or other dimension changes which jobs run", () => {
  // The list can look right while an exclude takes a version out of the run, an include adds a Python the list does not
  // show (an older one, say), or another dimension runs the same job name twice.
  expect(Object.keys(engineJob().strategy?.matrix ?? {})).toEqual(["python"]);
});

test("the engine checks keep the names the repository settings require: \"Engine tests (Python X)\" for each tested Python", () => {
  const job = engineJob();
  expect(job.strategy?.matrix?.python?.length).toBeGreaterThan(0);
  // Branch protection (or a ruleset) finds a check by its name. After a rename the required check never reports, so
  // every merge stays blocked, or the owner un-requires it to get out and the engine tests are optional without anyone seeing.
  expect(shownCheckNames(job)).toEqual(requiredCheckNames(job));
});

test("the comment above the engine job names every check to mark as required", () => {
  // The owner follows this comment when ticking the checks in the repository settings, so it must list each of them.
  const comment = workflowText().split("\n").filter(line => /^\s*#/.test(line)).map(line => line.replace(/^\s*#\s*/, "")).join(" ");
  expect(requiredCheckNames(engineJob()).filter(name => !comment.includes(name))).toEqual([]);
});

test("a failing engine test fails the job: nothing makes the job or its steps optional, skippable or narrowed", () => {
  const job = engineJob();
  expect(job["continue-on-error"]).toBeUndefined();
  expect(job.if).toBeUndefined();
  expect(job.needs).toBeUndefined();
  for (const step of job.steps ?? []) {
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.if).toBeUndefined();
  }
  const command = pytestStep(job).run ?? "";
  // Nothing swallows the exit code.
  expect(command).not.toMatch(/\|\||;\s*(true|exit\s+0)\b|&\s*$/);
  // Nothing leaves a test out (by name, mark, keyword, file or previous failure), and the run does not stop early.
  const options = (command.split(PYTEST)[1] ?? "").split(/\s+/).filter(Boolean);
  const narrowing = /^(-k.*|-m.*|-x|--exitfirst|--maxfail.*|--deselect.*|--ignore.*|--co|--collect-only|--lf|--last-failed|--ff|--failed-first|--sw|--stepwise|.*\.py|.*::.*)$/;
  expect(options.filter(option => narrowing.test(option))).toEqual([]);
});

test("the engine job needs no secret and no Docker: the tests use fakes", () => {
  const job = engineJob();
  expect(job.services).toBeUndefined();
  const text = JSON.stringify(job);
  expect(text).not.toMatch(/secrets\./);
  expect(text).not.toMatch(/docker|OPENAI|API_KEY/i);
});

test("the folder the job runs in exists and still holds the tests of the marker, the destructive guard and the mailbox", () => {
  expect(existsSync(join(ROOT, ENGINE, "pyproject.toml"))).toBe(true);
  const names = readdirSync(join(ROOT, ENGINE, "tests"));
  for (const name of ["test_marker.py", "test_guardrails.py", "test_mailbox.py"]) expect(names).toContain(name);
});
