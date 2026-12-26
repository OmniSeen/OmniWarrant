import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { executableName, releaseTargets } from "../scripts/targets";

// The release workflow publishes what people install and update to, with a key that must never leak. These tests keep
// its shape from drifting: what starts it, who can reach the signing key, what is signed before anything is
// published, and that every action in every workflow is pinned to a commit. They read the workflow files; nothing
// here runs a workflow or calls GitHub.

const ROOT = resolve(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");

type Permissions = string | Record<string, string> | undefined;
interface Step {
  name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown>; if?: string;
  "working-directory"?: string;
}
interface Job {
  name?: string; if?: string; needs?: string | string[]; uses?: string; environment?: unknown; permissions?: Permissions;
  "runs-on"?: string; "timeout-minutes"?: number; steps?: Step[];
  strategy?: { "fail-fast"?: boolean; matrix?: { include?: { os: string; target: string; platform: string; binary: string }[] } };
}
interface Workflow {
  name?: string; on?: Record<string, { branches?: string[]; tags?: string[] } | null>; permissions?: Permissions;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean }; jobs?: Record<string, Job>;
}

const names = () => readdirSync(WORKFLOWS).filter(name => name.endsWith(".yml")).sort();
const textOf = (name: string) => readFileSync(join(WORKFLOWS, name), "utf8").replace(/\r\n?/g, "\n");
const parse = (text: string) => Bun.YAML.parse(text) as Workflow;
const workflow = (name: string) => parse(textOf(name));
const jobsOf = (name: string) => Object.entries(workflow(name).jobs ?? {});
const stepsOf = (job: Job) => job.steps ?? [];
const needsOf = (job: Job) => [job.needs ?? []].flat();

/* ── Every action is pinned to a commit ── */

const USES = /^\s*(?:-\s+)?uses:\s*(.*?)\s*$/;
const PINNED = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@([0-9a-f]{40})$/;

/** The `uses:` lines of a workflow that do not name a full commit, or that do not say which version the commit is. */
function pinProblems(text: string, from: string): string[] {
  const problems: string[] = [];
  text.split("\n").forEach((line, index) => {
    const found = USES.exec(line);
    if (!found) return;
    const at = `${from}:${index + 1}`;
    const [, reference = "", comment] = /^(\S+)(?:\s+#\s*(.*))?$/.exec(found[1]!) ?? [];
    if (reference.startsWith("./")) {
      if (!existsSync(join(ROOT, reference.slice(2)))) problems.push(`${at}: ${reference} is not a file of this repository`);
      return;
    }
    if (reference.startsWith("docker://")) {
      if (!/@sha256:[0-9a-f]{64}$/.test(reference)) problems.push(`${at}: ${reference} is a container image with no digest`);
      return;
    }
    if (!PINNED.test(reference)) problems.push(`${at}: ${reference || line.trim()} is not pinned to a full commit`);
    else if (!/^v\d+\.\d+\.\d+(?:\s|$)/.test(comment ?? "")) problems.push(`${at}: ${reference} has no "# vX.Y.Z" comment saying which release the commit is`);
  });
  return problems;
}

/** Every action and the commits it is pinned to, across all workflows. */
function pins(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const name of names()) for (const line of textOf(name).split("\n")) {
    const match = USES.exec(line);
    const pinned = match ? /^(\S+)@([0-9a-f]{40})/.exec(match[1]!) : null;
    if (pinned) found.set(pinned[1]!, (found.get(pinned[1]!) ?? new Set()).add(pinned[2]!));
  }
  return found;
}

describe("every action in every workflow is pinned to a commit", () => {
  test("each `uses:` names a full commit and, beside it, the release that commit is", () => {
    expect(names().flatMap(name => pinProblems(textOf(name), name))).toEqual([]);
  });

  test("the check is not looking at nothing: the workflows use many actions, and every `uses:` line was read", () => {
    let lines = 0;
    for (const name of names()) lines += textOf(name).split("\n").filter(line => USES.test(line)).length;
    expect(lines).toBeGreaterThan(20);
    expect(pins().size).toBeGreaterThanOrEqual(8);
  });

  test("one action is pinned to one commit everywhere, so no workflow runs an older copy than another", () => {
    const split = [...pins()].filter(([, shas]) => shas.size > 1).map(([action]) => action);
    expect(split).toEqual([]);
  });

  test("the check refuses a version tag, a branch, a short commit, a pin with no version comment and an image with no digest", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const refused = (line: string) => pinProblems(`      ${line}\n`, "x.yml");
    expect(refused("- uses: actions/checkout@v4")).toHaveLength(1);
    expect(refused("- uses: actions/checkout@main")).toHaveLength(1);
    expect(refused("- uses: actions/checkout@0123456")).toHaveLength(1);
    expect(refused(`- uses: actions/checkout@${sha}`)).toHaveLength(1);
    expect(refused(`uses: actions/checkout@${sha} # latest`)).toHaveLength(1);
    expect(refused("uses: docker://alpine:3.20")).toHaveLength(1);
    expect(refused("uses: ./.github/workflows/nowhere.yml")).toHaveLength(1);
    expect(refused(`- uses: actions/checkout@${sha} # v4.4.0`)).toEqual([]);
    expect(refused(`uses: github/codeql-action/analyze@${sha} # v3.1.0`)).toEqual([]);
    expect(refused("uses: ./.github/workflows/tests.yml")).toEqual([]);
    expect(refused(`uses: docker://alpine:3.20@sha256:${"a".repeat(64)}`)).toEqual([]);
  });

  test("a job that can write, hold a secret or wait for an environment leaves no credential behind after its checkout", () => {
    // Without this, the token that checked the code out stays in .git/config for every later step, third-party code included.
    const sensitive: string[] = [];
    for (const name of names()) for (const [id, job] of jobsOf(name)) {
      if (!writes(job.permissions).length && !/secrets\./.test(JSON.stringify(job)) && !job.environment) continue;
      sensitive.push(`${name}/${id}`);
      for (const step of stepsOf(job).filter(step => step.uses?.startsWith("actions/checkout@"))) {
        expect({ at: `${name}/${id}`, persist: step.with?.["persist-credentials"] }).toEqual({ at: `${name}/${id}`, persist: false });
      }
    }
    // The jobs that sign, publish or notarize are all looked at, so the loop above is not looking at nothing.
    expect(sensitive).toEqual(expect.arrayContaining(["macos-signed.yml/sign", "pentest-images.yml/publish", "release.yml/release"]));
  });
});

/* ── Nothing that has not been merged can write ── */

const writes = (permissions: Permissions): string[] => typeof permissions === "string"
  ? (permissions === "write-all" ? ["everything"] : [])
  : Object.entries(permissions ?? {}).filter(([, level]) => level === "write").map(([scope]) => scope);

/** Write access that a pull request could reach: the workflow's own, or a job's that does not turn pull requests away. */
function writeAccessForPullRequests(flow: Workflow, from: string): string[] {
  const problems: string[] = [];
  if (!flow.on || !("pull_request" in flow.on)) return problems;
  if (flow.permissions === undefined) problems.push(`${from}: no workflow-level permissions, so a pull request gets the repository's default token`);
  if (writes(flow.permissions).length) problems.push(`${from}: the workflow grants write access (${writes(flow.permissions).join(", ")}) to pull requests`);
  for (const [id, job] of Object.entries(flow.jobs ?? {})) {
    if (writes(job.permissions).length && !/github\.event_name\s*!=\s*'pull_request'/.test(job.if ?? "")) {
      problems.push(`${from}: job ${id} can write ${writes(job.permissions).join(", ")} and runs for pull requests`);
    }
  }
  return problems;
}

describe("a pull request never holds a token that can write", () => {
  test("no workflow that runs for a pull request grants write access to it, and none uses pull_request_target", () => {
    expect(names().flatMap(name => writeAccessForPullRequests(workflow(name), name))).toEqual([]);
    for (const name of names()) expect(Object.keys(workflow(name).on ?? {})).not.toContain("pull_request_target");
  });

  test("the check catches the shape pentest-images.yml had: packages: write for the whole workflow, pull requests included", () => {
    const before = parse([
      "on:", "  pull_request:", "    branches: [main]", "permissions:", "  contents: read", "  packages: write", "jobs:", "  images:", "    runs-on: ubuntu-24.04",
    ].join("\n"));
    expect(writeAccessForPullRequests(before, "old.yml")).toEqual(["old.yml: the workflow grants write access (packages) to pull requests"]);
    const job = parse(["on:", "  pull_request:", "permissions:", "  contents: read", "jobs:", "  publish:", "    permissions:", "      packages: write", "    runs-on: x"].join("\n"));
    expect(writeAccessForPullRequests(job, "job.yml")).toEqual(["job.yml: job publish can write packages and runs for pull requests"]);
    const none = parse(["on:", "  pull_request:", "jobs:", "  build:", "    runs-on: x"].join("\n"));
    expect(writeAccessForPullRequests(none, "none.yml")).toHaveLength(1);
    const gated = parse(["on:", "  pull_request:", "permissions:", "  contents: read", "jobs:", "  publish:", "    if: github.event_name != 'pull_request'", "    permissions:", "      packages: write", "    runs-on: x"].join("\n"));
    expect(writeAccessForPullRequests(gated, "gated.yml")).toEqual([]);
  });

  test("the sandbox images are published by one job that is the only one able to write packages, and only from main", () => {
    const jobs = jobsOf("pentest-images.yml");
    expect(workflow("pentest-images.yml").permissions).toEqual({ contents: "read" });
    const writers = jobs.filter(([, job]) => writes(job.permissions).includes("packages"));
    expect(writers.map(([id]) => id)).toEqual(["publish"]);
    const publish = writers[0]![1];
    expect(publish.permissions).toEqual({ contents: "read", packages: "write" });
    expect(publish.if).toContain("github.event_name != 'pull_request'");
    expect(publish.if).toContain("github.ref == 'refs/heads/main'");
    // The job a pull request runs builds only: no registry login, no push, no secret.
    const build = jobs.find(([id]) => id === "build")![1];
    expect(build.if).toBe("github.event_name == 'pull_request'");
    expect(build.permissions).toBeUndefined();
    const text = JSON.stringify(build);
    expect(text).not.toMatch(/login-action|secrets\.|packages|push=true/);
    expect(text).toContain("push=false");
  });
});

/* ── The release workflow ── */

const release = () => workflow("release.yml");
const releaseJob = () => release().jobs!.release!;
const stepIndex = (job: Job, predicate: (step: Step) => boolean) => stepsOf(job).findIndex(predicate);
const runs = (needle: string) => (step: Step) => (step.run ?? "").includes(needle);

describe(".github/workflows/release.yml: what starts it", () => {
  test("a version tag starts it, or a person by hand; a pull request, a branch push or a schedule never does", () => {
    const { on } = release();
    expect(Object.keys(on ?? {}).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(on?.push?.branches).toBeUndefined();
    // The tag filter is a glob: v, three numbers, nothing after, so v2.2.0-rc.1 or release-2 do not release.
    expect(on?.push?.tags).toEqual(["v[0-9]+.[0-9]+.[0-9]+"]);
  });

  test("it can read the repository and nothing else unless a job asks for more, and two releases never run side by side", () => {
    expect(release().permissions).toEqual({ contents: "read" });
    expect(release().concurrency?.["cancel-in-progress"]).toBe(false);
    expect(release().concurrency?.group).toContain("github.ref");
  });

  test("the jobs this file describes are all there, in the order that decides what waits for what", () => {
    expect(Object.keys(release().jobs ?? {})).toEqual(expect.arrayContaining(["check", "tests", "build", "sbom", "release"]));
    for (const id of ["tests", "build", "sbom"]) expect(needsOf(release().jobs![id]!)).toContain("check");
  });
});

describe(".github/workflows/release.yml: before anything is built", () => {
  const check = () => release().jobs!.check!;

  test("the tag, package.json, CHANGELOG.md, the release keys and the release repository are checked first, by the same command as bun run release:check", () => {
    const step = stepsOf(check()).find(runs("scripts/release.ts check"));
    expect(step).toBeDefined();
    expect(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts["release:check"]).toBe("bun scripts/release.ts check");
    // A dry run has no tag: the empty value makes the script check the tag package.json would get.
    expect(step!.env?.RELEASE_TAG).toBe("${{ github.ref_type == 'tag' && github.ref_name || '' }}");
    expect(step!.run).toContain('"$RELEASE_TAG"');
    expect(check().steps![0]!.with?.["fetch-depth"]).toBe(0);
  });

  test("a tag on a commit that is not on main is refused", () => {
    const step = stepsOf(check()).find(runs("git merge-base --is-ancestor"));
    expect(step?.run).toContain('"$GITHUB_SHA" origin/main');
    expect(step?.run).toContain("exit 1");
    expect(step?.if).toBe("github.ref_type == 'tag'");
  });

  test("the tests, the executables and the component list all wait for it, and the tests are the ones every pull request runs", () => {
    for (const id of ["tests", "build", "sbom"]) expect(needsOf(release().jobs![id]!)).toEqual(["check"]);
    expect(release().jobs!.tests!.uses).toBe("./.github/workflows/tests.yml");
    expect(Object.keys(workflow("tests.yml").on ?? {})).toContain("workflow_call");
    // They are called with no secret: the engine's job must need none.
    expect(JSON.stringify(release().jobs!.tests)).not.toMatch(/secrets/);
  });
});

describe(".github/workflows/release.yml: the executables", () => {
  const build = () => release().jobs!.build!;

  test("there is one build for each of the six targets, on the same kind of machine the build workflow uses", () => {
    const matrix = build().strategy!.matrix!.include!;
    expect(matrix.map(entry => entry.target).sort()).toEqual([...releaseTargets].sort());
    for (const entry of matrix) {
      expect(entry.platform).toBe(entry.target.replace("bun-", ""));
      expect(entry.binary).toBe(executableName(entry.target));
    }
    expect(matrix).toEqual(workflow("standalone.yml").jobs!.standalone!.strategy!.matrix!.include!);
  });

  test("each is built, then run with no runtime on PATH, then packed, and its archive is uploaded where the release job looks", () => {
    const steps = stepsOf(build());
    const at = (needle: string) => steps.findIndex(step => (step.run ?? "").includes(needle));
    expect(at("bun install --frozen-lockfile")).toBeGreaterThan(-1);
    expect(at("build:standalone --target=${{ matrix.target }}")).toBeGreaterThan(at("bun install"));
    expect(at("test:standalone --binary=dist/standalone/${{ matrix.platform }}/${{ matrix.binary }}")).toBeGreaterThan(at("build:standalone"));
    expect(at("package:standalone ${{ matrix.target }}")).toBeGreaterThan(at("test:standalone"));
    const upload = steps.find(step => step.uses?.startsWith("actions/upload-artifact@"))!;
    expect(steps.indexOf(upload)).toBeGreaterThan(at("package:standalone"));
    expect(upload.with).toMatchObject({ name: "omniwarrant-${{ matrix.platform }}", path: "dist/releases/*", "if-no-files-found": "error" });
    // One failing target must not hide the others' failures.
    expect(build().strategy?.["fail-fast"]).toBe(false);
  });

  test("the component list is uploaded under a name the release job's download pattern matches", () => {
    const upload = stepsOf(release().jobs!.sbom!).find(step => step.uses?.startsWith("actions/upload-artifact@"))!;
    expect(upload.with?.name).toBe("omniwarrant-sbom");
    const download = stepsOf(releaseJob()).find(step => step.uses?.startsWith("actions/download-artifact@"))!;
    expect(download.with).toMatchObject({ pattern: "omniwarrant-*", "merge-multiple": true, path: "dist/releases" });
    // The pattern is a glob: every artifact the build jobs and the component list upload must match it.
    const pattern = new RegExp(`^${String(download.with?.pattern).replace(/\*/g, ".*")}$`);
    for (const entry of build().strategy!.matrix!.include!) expect(`omniwarrant-${entry.platform}`).toMatch(pattern);
    expect(String(upload.with?.name)).toMatch(pattern);
  });

  test("no job but the one that publishes has an environment, a secret or write access", () => {
    const others = Object.entries(release().jobs ?? {}).filter(([id]) => id !== "release");
    expect(others.length).toBeGreaterThanOrEqual(4);
    for (const [, job] of others) {
      expect(job.environment).toBeUndefined();
      expect(writes(job.permissions)).toEqual([]);
      expect(JSON.stringify(job)).not.toMatch(/secrets\./);
    }
  });
});

describe(".github/workflows/release.yml: the signing key", () => {
  test("only the job that publishes can read the key, it is a secret of the protected release environment, and nothing else is read from secrets", () => {
    const readers = Object.entries(release().jobs ?? {}).filter(([, job]) => /secrets\./.test(JSON.stringify(job))).map(([id]) => id);
    expect(readers).toEqual(["release"]);
    expect(releaseJob().environment).toBe("release");
    const mentions = JSON.stringify(releaseJob()).match(/secrets\.[A-Z0-9_]+/g);
    expect(mentions).toEqual(["secrets.OMNIWARRANT_RELEASE_KEY"]);
  });

  test("the publishing job runs for the push of a tag only, never for a run started by hand, even on a tag", () => {
    expect(releaseJob().if).toBe("github.event_name == 'push' && github.ref_type == 'tag'");
    expect(needsOf(releaseJob()).sort()).toEqual(["build", "check", "sbom", "tests"]);
  });

  test("it is the only job that can write the repository, attest provenance or ask for an identity token", () => {
    expect(releaseJob().permissions).toEqual({ contents: "write", "id-token": "write", attestations: "write" });
    for (const [id, job] of Object.entries(release().jobs ?? {})) if (id !== "release") expect(writes(job.permissions)).toEqual([]);
  });

  test("the key is in the environment of one step only, is written to a file only its owner can read, and is gone from the environment before bun starts", () => {
    const steps = stepsOf(releaseJob());
    const withKey = steps.filter(step => JSON.stringify(step.env ?? {}).includes("secrets.OMNIWARRANT_RELEASE_KEY"));
    expect(withKey).toHaveLength(1);
    const run = withKey[0]!.run!;
    expect(run.indexOf("umask 077")).toBeGreaterThan(-1);
    expect(run.indexOf("umask 077")).toBeLessThan(run.indexOf('> "$key"'));
    expect(run.indexOf("unset OMNIWARRANT_RELEASE_KEY")).toBeGreaterThan(run.indexOf('> "$key"'));
    expect(run.indexOf("unset OMNIWARRANT_RELEASE_KEY")).toBeLessThan(run.indexOf("bun run sign:release"));
    expect(run).toContain('key="$RUNNER_TEMP/');
    expect(run).toContain('OMNIWARRANT_RELEASE_KEY_FILE="$key" bun run sign:release');
    // A missing secret stops the job instead of leaving the archives unsigned.
    expect(run).toContain('[ -z "$OMNIWARRANT_RELEASE_KEY" ]');
    expect(run).toContain("exit 1");
    // The key never goes on a command line or into a log.
    expect(run).not.toMatch(/echo[^\n]*\$OMNIWARRANT_RELEASE_KEY(?!_FILE)|set -x|--key/);
  });

  test("the file is deleted right after signing, whether signing worked or not", () => {
    const steps = stepsOf(releaseJob());
    const signing = steps.findIndex(step => JSON.stringify(step.env ?? {}).includes("secrets.OMNIWARRANT_RELEASE_KEY"));
    const removal = steps[signing + 1]!;
    expect(removal.if).toBe("always()");
    const path = /key="(\$RUNNER_TEMP\/[^"]+)"/.exec(steps[signing]!.run!)![1]!;
    expect(removal.run).toBe(`rm -f "${path}"`);
  });

  test("dependencies are installed with no install script, and the lockfile is not allowed to change", () => {
    expect(stepsOf(releaseJob()).some(step => step.run === "bun install --frozen-lockfile --ignore-scripts")).toBe(true);
    for (const [, job] of Object.entries(release().jobs ?? {})) for (const step of stepsOf(job)) {
      if ((step.run ?? "").includes("bun install")) expect(step.run).toContain("--frozen-lockfile");
    }
  });
});

describe(".github/workflows/release.yml: what is published", () => {
  const order = () => {
    const job = releaseJob();
    return {
      download: stepIndex(job, step => step.uses?.startsWith("actions/download-artifact@") ?? false),
      sign: stepIndex(job, runs("sign:release")),
      remove: stepIndex(job, step => step.if === "always()"),
      verify: stepIndex(job, runs("scripts/release.ts verify")),
      checksums: stepIndex(job, runs("scripts/release.ts checksums")),
      verifyAgain: stepsOf(job).findLastIndex(runs("scripts/release.ts verify")),
      attest: stepIndex(job, step => step.uses?.startsWith("actions/attest-build-provenance@") ?? false),
      notes: stepIndex(job, runs("scripts/release.ts notes")),
      publish: stepIndex(job, runs("gh release create")),
    };
  };

  test("the steps come in this order: download, sign, forget the key, check, write SHA256SUMS, check again, attest, notes, publish", () => {
    const at = order();
    for (const [name, index] of Object.entries(at)) expect({ name, found: index >= 0 }).toEqual({ name, found: true });
    expect(at.download).toBeLessThan(at.sign);
    expect(at.sign).toBeLessThan(at.remove);
    expect(at.remove).toBeLessThan(at.verify);
    expect(at.verify).toBeLessThan(at.checksums);
    expect(at.checksums).toBeLessThan(at.verifyAgain);
    expect(at.verifyAgain).toBeLessThan(at.attest);
    expect(at.attest).toBeLessThan(at.publish);
    expect(at.notes).toBeLessThan(at.publish);
    expect(at.verify).not.toBe(at.verifyAgain);
  });

  test("provenance is attested for every archive, the checksum list and the component list", () => {
    const attest = stepsOf(releaseJob())[order().attest]!;
    expect(String(attest.with?.["subject-path"]).split("\n").filter(Boolean)).toEqual([
      "dist/releases/*.tar.gz", "dist/releases/*.zip", "dist/releases/*.cdx.json", "dist/releases/SHA256SUMS",
    ]);
  });

  test("the release is created as a draft with every file, checked against the tag, and published only after the upload", () => {
    const publish = stepsOf(releaseJob())[order().publish]!;
    const run = publish.run!;
    expect(run).toContain('gh release create "$GITHUB_REF_NAME" dist/releases/*');
    expect(run).toContain("--verify-tag");
    expect(run).toContain("--draft");
    expect(run).toContain('--notes-file "$RUNNER_TEMP/release-notes.md"');
    expect(run.indexOf("gh release edit")).toBeGreaterThan(run.indexOf("gh release create"));
    expect(run).toContain("--draft=false");
    // The only token is the one GitHub gives the job.
    expect(publish.env).toEqual({ GH_TOKEN: "${{ github.token }}" });
  });

  test("the notes come from the changelog section of the tagged version, and the job fails if there is none", () => {
    const notes = stepsOf(releaseJob())[order().notes]!;
    expect(notes.run).toBe('bun scripts/release.ts notes "${GITHUB_REF_NAME#v}" > "$RUNNER_TEMP/release-notes.md"');
  });

  test("the signing step signs with the repository's own script, which refuses a key the app does not know", () => {
    const sign = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts["sign:release"];
    expect(sign).toBe("bun scripts/sign-release.ts");
    expect(readFileSync(join(ROOT, "scripts/sign-release.ts"), "utf8")).toContain("OMNIWARRANT_RELEASE_KEY_FILE");
  });
});

/* ── Dependabot ── */

interface Update {
  "package-ecosystem": string; directory: string; schedule?: { interval?: string }; cooldown?: { "default-days"?: number };
  "commit-message"?: { prefix?: string }; ignore?: { "dependency-name": string; "update-types"?: string[] }[];
}
const dependabot = () => (Bun.YAML.parse(readFileSync(join(ROOT, ".github/dependabot.yml"), "utf8")) as { version: number; updates: Update[] });

/** Repository files whose name matches, below the root, except where dependencies are installed. */
function tracked(pattern: RegExp): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(join(ROOT, directory), { withFileTypes: true })) {
      if (["node_modules", ".git", "dist", ".venv", "__pycache__"].includes(entry.name)) continue;
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else if (pattern.test(entry.name)) found.push(path);
    }
  };
  walk("");
  return found.sort();
}
const directoryOf = (path: string) => `/${path.split("/").slice(0, -1).join("/")}`.replace(/\/$/, "") || "/";

describe(".github/dependabot.yml", () => {
  const updates = (ecosystem: string) => dependabot().updates.filter(update => update["package-ecosystem"] === ecosystem);

  test("it watches the actions, the npm packages of each bun.lock, the sandbox images and the engine's Python packages, once each", () => {
    expect(dependabot().version).toBe(2);
    expect(dependabot().updates.map(update => `${update["package-ecosystem"]} ${update.directory}`).sort()).toEqual([
      "bun /", "bun /desktop", "docker /src/harnesses/pentest/engine/docker", "github-actions /", "pip /src/harnesses/pentest/engine",
    ]);
  });

  test("each entry looks at a folder that exists and holds what that ecosystem reads", () => {
    expect(updates("github-actions")[0]!.directory).toBe("/");
    expect(existsSync(join(ROOT, ".github/workflows"))).toBe(true);
    expect(updates("bun")[0]!.directory).toBe("/");
    expect(existsSync(join(ROOT, "package.json")) && existsSync(join(ROOT, "bun.lock"))).toBe(true);
    expect(existsSync(join(ROOT, "desktop/package.json")) && existsSync(join(ROOT, "desktop/bun.lock"))).toBe(true);
    expect(existsSync(join(ROOT, updates("pip")[0]!.directory.slice(1), "pyproject.toml"))).toBe(true);
    expect(readdirSync(join(ROOT, updates("docker")[0]!.directory.slice(1))).some(name => /dockerfile/i.test(name))).toBe(true);
  });

  test("every Dockerfile, pyproject.toml and package.json in the repository is in a folder Dependabot watches", () => {
    const folders = (ecosystem: string) => updates(ecosystem).map(update => update.directory);
    expect(tracked(/dockerfile/i).length).toBeGreaterThanOrEqual(3);
    for (const path of tracked(/dockerfile/i)) expect(folders("docker")).toContain(directoryOf(path));
    for (const path of tracked(/^pyproject\.toml$/)) expect(folders("pip")).toContain(directoryOf(path));
    for (const path of tracked(/^package\.json$/)) expect(folders("bun")).toContain(directoryOf(path));
  });

  test("updates are weekly, wait a week after a release, and are labelled the way the history is", () => {
    for (const update of dependabot().updates) {
      expect(update.schedule?.interval).toBe("weekly");
      expect(update.cooldown?.["default-days"]).toBeGreaterThanOrEqual(7);
      expect(update["commit-message"]?.prefix).toMatch(/^deps\([a-z]+\)$/);
    }
  });

  test("the base image of the engine stays on the Python line the engine is tested on", () => {
    const rule = updates("docker")[0]!.ignore?.find(item => item["dependency-name"] === "python");
    expect(rule?.["update-types"]?.sort()).toEqual(["version-update:semver-major", "version-update:semver-minor"]);
  });
});
