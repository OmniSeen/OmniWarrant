import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STEPS, repository } from "../scripts/verify";

// scripts/verify.ts is only worth running if it does what CI does. These tests read .github/workflows/tests.yml and
// package.json and fail when a command CI runs is missing from the script, when the script runs something CI does not,
// or when the Biome setup that both rely on has been undone. They run no command themselves.

const read = (path: string) => readFileSync(join(repository, path), "utf8").replace(/\r\n?/g, "\n");

interface WorkflowStep { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown>; "working-directory"?: string }
interface WorkflowJob {
  name?: string; "continue-on-error"?: unknown; defaults?: { run?: { "working-directory"?: string } }; steps?: WorkflowStep[];
}
const jobs = (Bun.YAML.parse(read(".github/workflows/tests.yml")) as { jobs: Record<string, WorkflowJob> }).jobs;
const packageJson = JSON.parse(read("package.json")) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
const scripts = packageJson.scripts;

interface CiCommand { command: string; folder: string; env: Record<string, string> }

/** A package.json script that is only a chain of `bun run <script>` stands for those scripts, run one after the other. */
function expand(command: string): string[] {
  const name = /^bun run (\S+)$/.exec(command)?.[1];
  const parts = (name ? scripts[name] : undefined)?.split("&&").map(part => part.trim());
  return parts && parts.length > 1 && parts.every(part => /^bun run \S+$/.test(part)) ? parts.flatMap(expand) : [command];
}

/** The commands a job runs, in order, with the folder and environment each runs in. */
function commandsOf(job: WorkflowJob): CiCommand[] {
  return (job.steps ?? []).flatMap(step =>
    (step.run ?? "").split("\n").map(line => line.trim()).filter(Boolean).flatMap(line =>
      line.split("&&").map(part => part.trim()).flatMap(expand).map(command => ({
        command,
        folder: step["working-directory"] ?? job.defaults?.run?.["working-directory"] ?? ".",
        env: step.env ?? {},
      }))));
}

/** Every job that can fail the build. A job marked continue-on-error is advisory and is not replayed. */
const requiredJobs = Object.entries(jobs).filter(([, job]) => job["continue-on-error"] !== true);
const requiredCommands = requiredJobs.flatMap(([name, job]) => commandsOf(job).map(command => ({ job: name, ...command })));

/** What verify.ts does not replay, and why. Each entry must still be a command CI runs. */
const NOT_REPLAYED: Record<string, string> = {
  'python -m pip install -e ".[test]"': "it changes the Python environment; the engine's .venv is set up once by hand (docs/TESTING.md)",
};

test("the workflow has the two jobs the replay is built from, and every job that can fail the build is replayed", () => {
  expect(requiredJobs.map(([name]) => name).sort()).toEqual(["check", "engine"]);
});

test("every command CI runs has a step in scripts/verify.ts, in the same folder and with the same environment", () => {
  const problems: string[] = [];
  for (const { job, command, folder, env } of requiredCommands) {
    if (command in NOT_REPLAYED) continue;
    const step = STEPS.find(candidate => candidate.command.join(" ") === command);
    if (!step) {
      problems.push(`the ${job} job runs \`${command}\`, and scripts/verify.ts has no step for it`);
      continue;
    }
    if ((step.cwd ?? ".") !== folder) problems.push(`\`${command}\` runs in ${folder} in CI and in ${step.cwd ?? "."} in scripts/verify.ts`);
    for (const [name, value] of Object.entries(env)) {
      if (step.env?.[name] !== value) problems.push(`\`${command}\` has ${name}=${value} in CI and ${name}=${step.env?.[name]} in scripts/verify.ts`);
    }
  }
  expect(problems).toEqual([]);
});

test("every step of scripts/verify.ts is a command CI runs: the replay adds no check of its own", () => {
  const inCi = new Set(requiredCommands.map(entry => entry.command));
  expect(STEPS.map(step => step.command.join(" ")).filter(command => !inCi.has(command))).toEqual([]);
  expect(new Set(STEPS.map(step => step.id)).size).toBe(STEPS.length);
});

test("what the replay leaves out is a command CI still runs", () => {
  const inCi = new Set(requiredCommands.map(entry => entry.command));
  expect(Object.keys(NOT_REPLAYED).filter(command => !inCi.has(command))).toEqual([]);
});

test("the steps keep the order CI uses, so the tests run before the build exactly as `bun run check` does", () => {
  const check = commandsOf(jobs.check!).map(entry => entry.command);
  expect(expand("bun run check")).toEqual(["bun run typecheck", "bun run test", "bun run build"]);
  const positions = check.map(command => STEPS.findIndex(step => step.command.join(" ") === command));
  expect(positions.every(position => position >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
});

test("only the install and the audit are left out of a default run, and CI runs both in its check job", () => {
  const optIn = STEPS.filter(step => step.optIn !== undefined);
  expect(optIn.map(step => step.id)).toEqual(["install", "audit"]);
  const check = new Set(commandsOf(jobs.check!).map(entry => entry.command));
  for (const step of optIn) expect(check.has(step.command.join(" "))).toBe(true);
});

test("the package check needs the build, as it does in CI where the build comes first", () => {
  const packageStep = STEPS.find(step => step.id === "package")!;
  expect(packageStep.after).toContain("build");
  expect(STEPS.findIndex(step => step.id === "build")).toBeLessThan(STEPS.findIndex(step => step.id === "package"));
});

test("the advisory Bun job cannot block a merge and runs only what the check job runs", () => {
  const advisory = jobs["bun-latest"];
  expect(advisory).toBeDefined();
  expect(advisory!["continue-on-error"]).toBe(true);
  const setup = advisory!.steps?.find(step => /^oven-sh\/setup-bun@/.test(step.uses ?? ""));
  expect(setup?.with?.["bun-version"]).toBe("latest");
  const check = new Set(commandsOf(jobs.check!).map(entry => entry.command));
  expect(commandsOf(advisory!).map(entry => entry.command).filter(command => !check.has(command))).toEqual([]);
  // The check job itself is not advisory: nothing can make it optional by accident.
  expect(jobs.check!["continue-on-error"]).toBeUndefined();
});

/* ── Biome ── */

test("CI lints with the same command the replay and the developers use", () => {
  expect(scripts.lint).toBe("biome ci .");
  const lint = jobs.check!.steps?.find(step => step.run === "bun run lint");
  expect(lint?.name).toBe("Lint");
  const names = (jobs.check!.steps ?? []).map(step => step.name);
  // It runs once the dependencies are installed, and before the slow checks, so a style mistake fails fast.
  expect(names.indexOf("Lint")).toBeGreaterThan(names.indexOf("Install dependencies"));
  expect(names.indexOf("Lint")).toBeLessThan(names.indexOf("Check types, tests, and production build"));
});

test("Biome is a development dependency at an exact version that the lockfile pins", () => {
  const version = packageJson.devDependencies["@biomejs/biome"];
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(read("bun.lock")).toContain(`"@biomejs/biome@${version}"`);
  expect("@biomejs/biome" in (JSON.parse(read("package.json")) as { dependencies: Record<string, string> }).dependencies).toBe(false);
});

test("the Biome setup keeps the linter on for the whole repository and only switches individual rules off", () => {
  // biome.jsonc allows comments; this one has them on lines of their own.
  const config = JSON.parse(read("biome.jsonc").replace(/^\s*\/\/.*$/gm, "")) as {
    vcs?: { enabled?: boolean; useIgnoreFile?: boolean };
    files?: { includes?: unknown; ignoreUnknown?: boolean };
    linter?: { enabled?: boolean; rules?: Record<string, unknown> };
  };
  expect(config.linter?.enabled).toBe(true);
  expect(config.linter?.rules?.preset).toBe("recommended");
  // Biome follows .gitignore, so build output and node_modules are skipped, and nothing else is: no folder is hidden from the linter.
  expect(config.vcs).toMatchObject({ enabled: true, useIgnoreFile: true });
  expect(config.files?.includes).toBeUndefined();
  // The rules listed are switched off, never turned into warnings that would bury a real problem, and never changed to "on" options.
  const listed = Object.entries(config.linter?.rules ?? {}).filter(([key]) => key !== "preset");
  expect(listed.length).toBeGreaterThan(0);
  for (const [group, rules] of listed) {
    expect(["a11y", "complexity", "correctness", "performance", "security", "style", "suspicious"]).toContain(group);
    for (const [rule, level] of Object.entries(rules as Record<string, unknown>)) expect(`${group}/${rule}: ${String(level)}`).toBe(`${group}/${rule}: off`);
  }
});

test("the optional pre-commit hook lints what is staged, changes nothing and contacts nothing", () => {
  // Read as it is on disk: a script with Windows line endings does not run under sh. .gitattributes keeps it LF on every platform.
  const hook = readFileSync(join(repository, "scripts/git-hooks/pre-commit"), "utf8");
  expect(hook.startsWith("#!/bin/sh\n")).toBe(true);
  expect(hook).not.toContain("\r");
  const commands = hook.split("\n").filter(line => line.trim() !== "" && !line.trim().startsWith("#")).join("\n");
  expect(commands).toContain("bun run lint:staged");
  expect(commands).not.toMatch(/\bgit\b|--write|--fix|--unsafe|\bcurl\b|\bwget\b|bun install|bun add|bun x\b|bunx/);
  expect(scripts["lint:staged"]).toMatch(/^biome check --staged\b/);
  expect(scripts["lint:staged"]).not.toMatch(/--write|--fix|--unsafe/);
  // Nothing turns it on for anyone: it takes `git config core.hooksPath scripts/git-hooks`, and the documents say so.
  for (const path of ["CONTRIBUTING.md", "docs/TESTING.md"]) expect(read(path)).toContain("git config core.hooksPath scripts/git-hooks");
  expect(JSON.stringify(scripts)).not.toMatch(/hooksPath/);
});

test("the documents name the replay command", () => {
  for (const path of ["CONTRIBUTING.md", "docs/TESTING.md"]) expect(read(path)).toContain("bun run verify");
  expect(scripts.verify).toBe("bun scripts/verify.ts");
});
