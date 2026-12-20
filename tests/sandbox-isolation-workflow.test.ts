import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The isolation check is judged by the ordinary suite against a fake docker. The one test that asks a real Docker lives
// outside that suite, in the engine's e2e folder, and runs from its own workflow. These tests keep that wiring from being
// dropped, made optional, pointed at the wrong folder, or folded into the ordinary suite (which must never start a container).

const ROOT = join(import.meta.dir, "..");
const ENGINE = "src/harnesses/pentest/engine";

interface Step { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown>; "continue-on-error"?: unknown; if?: unknown }
interface Job { name?: string; "runs-on"?: string; "continue-on-error"?: unknown; if?: unknown; needs?: unknown; services?: unknown; defaults?: { run?: { "working-directory"?: string } }; steps?: Step[] }
interface Trigger { branches?: string[]; paths?: string[] }
interface Workflow { on?: { push?: Trigger; pull_request?: Trigger; workflow_dispatch?: unknown; schedule?: unknown[] }; permissions?: Record<string, string>; jobs?: Record<string, Job> }

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const workflowText = () => read(".github/workflows/sandbox-isolation.yml");
const workflow = () => Bun.YAML.parse(workflowText()) as Workflow;
const isolationJob = () => {
  const job = workflow().jobs?.isolation;
  expect(job).toBeDefined();
  return job!;
};

/** What a change to the sandbox touches: its flags, its check, its images, the test, and the workflow itself. */
const WATCHED = [
  `${ENGINE}/src/ph4/sandbox.py`, `${ENGINE}/src/ph4/isolation.py`, `${ENGINE}/docker/**`, `${ENGINE}/e2e/**`,
  `${ENGINE}/scripts/build_images.sh`, ".github/workflows/sandbox-isolation.yml",
];

test("the real-Docker test exists in the engine's e2e folder, outside the folder the ordinary suite collects", () => {
  expect(existsSync(join(ROOT, ENGINE, "e2e/test_sandbox_isolation.py"))).toBe(true);
  expect(read(`${ENGINE}/pyproject.toml`)).toMatch(/testpaths\s*=\s*\["tests"\]/);
  // Nothing of it hides inside tests/, where the automatic suite (and its CI job) would pick it up and start containers.
  expect(existsSync(join(ROOT, ENGINE, "tests/e2e"))).toBe(false);
  expect(existsSync(join(ROOT, ENGINE, "tests/test_sandbox_isolation.py"))).toBe(false);
});

test("the ordinary engine job never runs it, and the package never ships it", () => {
  const ordinary = read(".github/workflows/tests.yml");
  expect(ordinary).not.toMatch(/e2e|sandbox_isolation/);
  expect(read("scripts/build.ts")).toMatch(/\(tests\|e2e\|/);
  expect(read("scripts/test-package.ts")).toMatch(/\(tests\|e2e\)/);
});

test("the isolation workflow runs on every change to the sandbox and its images, on demand and every week", () => {
  const { on } = workflow();
  for (const trigger of [on?.push, on?.pull_request]) {
    expect(trigger?.branches).toContain("main");
    for (const path of WATCHED) expect(trigger?.paths).toContain(path);
  }
  expect(on).toHaveProperty("workflow_dispatch");
  expect(Array.isArray(on?.schedule) && on!.schedule!.length > 0).toBe(true);
});

test("it builds the two images, then runs the e2e folder with the engine's source on the path", () => {
  const job = isolationJob();
  expect(job["runs-on"]).toMatch(/^ubuntu/);
  expect(job.defaults?.run?.["working-directory"]).toBe(ENGINE);
  const runs = (job.steps ?? []).map(step => step.run ?? "");
  const build = runs.findIndex(command => /scripts\/build_images\.sh/.test(command));
  const test_ = runs.findIndex(command => /\bpython -m pytest e2e\b/.test(command));
  expect(build).toBeGreaterThanOrEqual(0);
  expect(test_).toBeGreaterThan(build);
  expect(runs.some(command => /^docker version$/.test(command))).toBe(true);
  expect(runs.some(command => /^python -m pip install -e "\.\[test\]"$/.test(command))).toBe(true);
  expect(job.steps![test_]!.env?.PYTHONPATH).toBe("src");
  // The test asks for every result to be listed, so a skipped test is seen.
  expect(runs[test_]).toMatch(/\s-ra\b/);
});

test("nothing makes the isolation job optional, narrowed or able to do more than read the repository", () => {
  const job = isolationJob();
  expect(job["continue-on-error"]).toBeUndefined();
  expect(job.if).toBeUndefined();
  expect(job.needs).toBeUndefined();
  for (const step of job.steps ?? []) {
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.if).toBeUndefined();
  }
  const command = (job.steps ?? []).map(step => step.run ?? "").find(run => /\bpython -m pytest\b/.test(run)) ?? "";
  expect(command).not.toMatch(/\|\||;\s*(true|exit\s+0)\b|&\s*$/);
  // What follows `python -m pytest` leaves nothing out: no -k, -m, --deselect, --ignore, and no early stop.
  const options = (command.split(/\bpython -m pytest\b/)[1] ?? "").split(/\s+/).filter(Boolean);
  expect(options.filter(option => /^(-k.*|-m.*|-x|--exitfirst|--maxfail.*|--deselect.*|--ignore.*|--co|--collect-only|--lf|--last-failed)$/.test(option))).toEqual([]);
  expect(workflow().permissions).toEqual({ contents: "read" });
  expect(workflowText()).not.toMatch(/secrets\./);
  for (const step of (job.steps ?? []).filter(item => /^actions\/checkout@/.test(item.uses ?? ""))) expect(step.with?.["persist-credentials"]).toBe(false);
});

test("the end-to-end test asks a real Docker to refuse the weakened sandboxes the unit tests describe", () => {
  const text = read(`${ENGINE}/e2e/test_sandbox_isolation.py`);
  for (const weakened of ["--privileged", "--cap-add", "seccomp=unconfined", "/host:ro", "--internal"]) expect(text).toContain(weakened);
  for (const name of ["agent.not_privileged", "agent.no_capabilities", "agent.confined", "agent.no_host_mounts", "network.internal", "agent.no_default_route"]) expect(text).toContain(name);
  // It sends nothing outside: the only direct connection it tries goes to a documentation address (RFC 5737).
  expect(text).toContain("192.0.2.1");
  expect(text).not.toMatch(/\b(?:1\.1\.1\.1|8\.8\.8\.8)\b/);
});
