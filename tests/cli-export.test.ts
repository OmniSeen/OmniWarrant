import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { help, helpFor, parseCli, validateCli } from "../src/cli/args";
import { outputFormat, sarifTarget } from "../src/cli/export";
import { runCli } from "../src/cli/run";
import { LocalWorkspace } from "../src/core/workspace";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store } from "../src/harnesses/code-scanning/store";
import type { Finding } from "../src/harnesses/code-scanning/types";
import type { SarifLog } from "../src/core/sarif";

/**
 * `omniwarrant findings --format` and `--sarif FILE`, and `scan --sarif FILE`: what each prints and writes, what it refuses, and what
 * the file never holds. The findings commands run in this process on a temporary data folder; the scan runs in a child process
 * with a fake model, as tests/cli-scan.test.ts does.
 */

const dirs: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const KEY = "sk-live-NEVER-IN-THE-FILE-0123456789";
const SCRIPT = "POC-SCRIPT-THAT-MUST-STAY-OUT";

const finding = (id: string, change: Partial<Finding> = {}): Finding => ({
  id, title: `Finding ${id}`, severity: "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, summary: "Missing ownership scope",
  evidence: `const key = "${KEY}"; // ${id}`, dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant",
  validation: "validated", validationReason: "Read the source", ...change,
});

/** One project with a scan of four findings: two confirmed (one with a proof of concept), one rejected, one uncertain. */
async function folder(findings: Finding[] = [
  finding("f1", { severity: "critical", poc: { status: "written", language: "bash", script: `curl -s "$TARGET/x" # ${SCRIPT}`, prerequisites: "A user account", expected: "HTTP 200" } }),
  finding("f2"), finding("f3", { validation: "rejected" }), finding("f4", { validation: "uncertain" }),
], state: string | null = "complete") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-cli-export-"))); dirs.push(dir);
  const home = join(dir, "home"), project = join(dir, "project");
  await mkdir(project);
  // A project nobody scanned has no report at all.
  if (state !== null) {
    const report = newReport(project, "test-model");
    Object.assign(report, { id: "scan-1", state, phase: "Source assignments complete", findings });
    await new Store(project, home).save(report);
  }
  const workspace = new LocalWorkspace({ home }); workspaces.push(workspace);
  return { dir, home, project, workspace };
}

/** Runs a command and returns what it printed and what it said on the error stream. */
async function run(args: string[], workspace: LocalWorkspace) {
  const out: string[] = [], err: string[] = [], log = console.log, error = console.error;
  console.log = (...parts: unknown[]) => { out.push(parts.join(" ")); };
  console.error = (...parts: unknown[]) => { err.push(parts.join(" ")); };
  try { await runCli(args, workspace); return { out: out.join("\n"), err: err.join("\n") }; }
  finally { console.log = log; console.error = error; }
}
const failure = (args: string[], workspace: LocalWorkspace) => run(args, workspace).then(() => undefined, (error: Error) => error.message);
const sarif = (text: string) => JSON.parse(text) as SarifLog;
const resultIds = (log: SarifLog) => log.runs.flatMap(one => one.results.map(item => item.properties.findingId)).sort();

describe("omniwarrant findings --format", () => {
  test("sarif prints the SARIF log of the confirmed findings alone, clean on the output stream, and says what it left out on the error stream", async () => {
    const { workspace, project } = await folder();
    const { out, err } = await run(["findings", project, "--format", "sarif"], workspace);
    const log = sarif(out);
    expect(log.version).toBe("2.1.0");
    expect(resultIds(log)).toEqual(["f1", "f2"]);
    expect(log.runs[0]!.results[0]).toMatchObject({ ruleId: "CWE-862", level: "error", properties: { findingId: "f1", severity: "critical" } });
    expect(log.runs[0]!.properties).toMatchObject({ results: 2, notConfirmed: 2 });
    expect(err).toBe("2 findings were left out because the review did not confirm them.");
    expect(out.endsWith("\n")).toBe(false);
  });

  test("sarif holds no source code, no proof of concept and no path of this machine, whatever the findings hold", async () => {
    const { workspace, project, dir } = await folder();
    const { out } = await run(["findings", project, "--format", "sarif"], workspace);
    for (const forbidden of [KEY, SCRIPT, "curl -s", "A user account", dir, "omniwarrant-cli-export-"]) expect(out.includes(forbidden), forbidden).toBe(false);
    const written = sarif(out).runs[0]!.results.find(item => item.properties.findingId === "f1")!.properties.proofOfConcept;
    expect(written).toMatchObject({ status: "written", executed: false });
  });

  test("json is the same as --json: every finding, as it has always been printed", async () => {
    const { workspace, project } = await folder();
    const plain = (await run(["findings", project, "--json"], workspace)).out;
    const named = await run(["findings", project, "--format", "json"], workspace);
    expect(named.out).toBe(plain);
    expect(named.err).toBe("");
    expect((JSON.parse(plain) as { id: string }[]).map(item => item.id).sort()).toEqual(["f1", "f2", "f3", "f4"]);
    // The fields the export documents (docs/EXPORT.md) are on every record.
    for (const record of JSON.parse(plain) as Record<string, unknown>[]) {
      for (const name of ["key", "scanId", "project", "root", "id", "title", "severity", "cwe", "file", "line", "endLine", "summary", "evidence", "dataFlow", "impact", "remediation", "validation", "validationReason", "status", "note"]) {
        expect(name in record, name).toBe(true);
      }
    }
    expect(await run(["findings", project, "--format", "json", "--json"], workspace)).toMatchObject({ out: plain });
  });

  test("markdown is the dashboard's text for a coding agent, for the confirmed findings, and says the proof of concept was not run", async () => {
    const { workspace, project } = await folder();
    const { out, err } = await run(["findings", project, "--format", "markdown"], workspace);
    expect(out).toContain("# Fix 2 security findings in `project`");
    expect(out).toContain("## 1. Finding f1");
    expect(out).toContain("## 2. Finding f2");
    expect(out).not.toContain("Finding f3");
    expect(out).not.toContain("Finding f4");
    expect(out).toContain("**Proof basis:** Static (read from the source; nothing was run)");
    expect(out).toContain("### Proof of Concept (not run)");
    expect(out).toContain("Written by a model from the scanned code. Read it before running it.");
    expect(out).toContain("**File:** `");
    expect(err).toContain("2 findings were left out");
    // One confirmed finding is a single section, not a task list.
    const one = (await run(["findings", project, "--severity", "critical", "--format", "markdown"], workspace)).out;
    expect(one.startsWith("## Finding f1")).toBe(true);
    expect(one).not.toContain("Fix 1 security");
  });

  test("the filters of the command choose what is exported, and a finding a person closed keeps its place with a suppression", async () => {
    const { workspace, project } = await folder();
    await run(["status", "scan-1:f2", "risk_accepted", "--reason", "Behind the VPN"], workspace);
    expect(resultIds(sarif((await run(["findings", project, "--format", "sarif", "--severity", "critical"], workspace)).out))).toEqual(["f1"]);
    expect(resultIds(sarif((await run(["findings", project, "--format", "sarif", "--state", "open"], workspace)).out))).toEqual(["f1"]);
    const closed = sarif((await run(["findings", project, "--format", "sarif", "--state", "risk_accepted"], workspace)).out);
    expect(closed.runs[0]!.results).toHaveLength(1);
    expect(closed.runs[0]!.results[0]).toMatchObject({
      properties: { findingId: "f2", triageStatus: "risk_accepted" },
      suppressions: [{ kind: "external", status: "accepted", justification: "Risk accepted in OmniWarrant: Behind the VPN" }],
    });
    // The owner's rating is the finding's rating in the file.
    await run(["status", "scan-1:f2", "--severity", "low"], workspace);
    expect((await run(["findings", project, "--format", "sarif", "--severity", "low"], workspace)).out).toContain('"originalSeverity": "high"');
  });

  test("a project with nothing to report still gets a valid, empty log, an empty list and a sentence", async () => {
    const { workspace, project } = await folder([finding("f3", { validation: "rejected" })]);
    const log = sarif((await run(["findings", project, "--format", "sarif"], workspace)).out);
    expect(log.runs).toHaveLength(1);
    expect(log.runs[0]!.results).toEqual([]);
    expect(log.runs[0]!.properties).toMatchObject({ results: 0, notConfirmed: 1 });
    expect((await run(["findings", project, "--format", "markdown"], workspace)).out).toBe("No confirmed findings match.");
    const empty = await folder([]);
    expect(sarif((await run(["findings", empty.project, "--format", "sarif"], empty.workspace)).out).runs[0]!.results).toEqual([]);
    expect((await run(["findings", empty.project, "--format", "json"], empty.workspace)).out).toBe("[]");
    expect((await run(["findings", empty.project, "--format", "text"], empty.workspace)).out).toBe("No findings match.");
  });

  test("refuses a SARIF file for a project nobody scanned, which would tell GitHub that everything is fixed, and prints the other formats as it did", async () => {
    const { workspace, project, dir } = await folder([], null);
    expect(await failure(["findings", project, "--format", "sarif"], workspace)).toBe("No scan has been run for this directory. Run omniwarrant scan here first, or name the project: omniwarrant findings DIRECTORY.");
    const file = join(dir, "results.sarif");
    expect(await failure(["findings", project, "--sarif", file], workspace)).toContain("No scan has been run for this directory");
    expect(await stat(file).catch(() => undefined)).toBeUndefined();
    expect(await failure(["findings", "--all", "--format", "sarif"], workspace)).toBe("No scan has been run yet. Run omniwarrant scan first.");
    expect((await run(["findings", project, "--format", "json"], workspace)).out).toBe("[]");
    expect((await run(["findings", project, "--format", "markdown"], workspace)).out).toBe("No confirmed findings match.");
    expect((await run(["findings", project], workspace)).out).toBe("No findings match.");
  });

  test("says on the error stream when the project's latest scan did not complete, and still gives the file", async () => {
    const { workspace, project } = await folder(undefined, "cancelled");
    const { out, err } = await run(["findings", project, "--format", "sarif"], workspace);
    expect(err).toContain("The latest scan of project did not complete (cancelled): the file holds only what it found");
    expect(resultIds(sarif(out))).toEqual(["f1", "f2"]);
    const complete = await folder();
    expect((await run(["findings", complete.project, "--format", "sarif"], complete.workspace)).err).not.toContain("did not complete");
    // The other formats are not a file for a tool that closes alerts: they say nothing of it.
    expect((await run(["findings", project, "--format", "json"], workspace)).err).toBe("");
  });

  test("text is the listing it always was, and a format that does not exist is refused with the ones that do", async () => {
    const { workspace, project } = await folder();
    const listing = (await run(["findings", project], workspace)).out;
    expect(listing).toContain("scan-1:f1  CRITICAL  open  validated");
    expect((await run(["findings", project, "--format", "text"], workspace)).out).toBe(listing);
    expect(await failure(["findings", project, "--format", "yaml"], workspace)).toBe("Unknown format: yaml. Use text, json, markdown or sarif.");
    expect(await failure(["findings", project, "--json", "--format", "sarif"], workspace)).toBe("Use --json or --format, not both.");
    expect(await failure(["findings", project, "--format", "SARIF"], workspace)).toContain("Unknown format: SARIF");
  });
});

describe("omniwarrant findings --sarif FILE", () => {
  test("writes the same file whatever is printed, and leaves the output as it was", async () => {
    const { workspace, project, dir } = await folder();
    const file = join(dir, "results.sarif");
    const listing = (await run(["findings", project], workspace)).out;
    const { out, err } = await run(["findings", project, "--sarif", file], workspace);
    expect(out).toBe(listing);
    expect(err).toContain(`SARIF written to ${file}: 2 results.`);
    const written = await readFile(file, "utf8");
    expect(written.endsWith("}\n")).toBe(true);
    expect(sarif(written)).toEqual(sarif((await run(["findings", project, "--format", "sarif"], workspace)).out));
    // Printed as JSON, the output is still clean, and the file is the same.
    const json = await run(["findings", project, "--json", "--sarif", file], workspace);
    expect(JSON.parse(json.out)).toHaveLength(4);
    expect(json.err).toContain("SARIF written to");
    expect(await readFile(file, "utf8")).toBe(written);
  });

  test("a relative name goes to the working folder, an old file is replaced, and one result is said in the singular", async () => {
    const { workspace, project, dir } = await folder();
    const file = join(dir, "again.sarif");
    await writeFile(file, "old");
    const { err } = await run(["findings", project, "--severity", "critical", "--sarif", file], workspace);
    expect(err).toContain("1 result.");
    expect(resultIds(sarif(await readFile(file, "utf8")))).toEqual(["f1"]);
    const relative = `omniwarrant-test-${process.pid}-${Date.now()}.sarif`;
    try {
      await run(["findings", project, "--sarif", relative], workspace);
      expect((await stat(resolve(relative))).isFile()).toBe(true);
    } finally { await rm(resolve(relative), { force: true }); }
  });

  test("refuses a file it cannot write before it reads anything, and says why", async () => {
    const { workspace, project, dir } = await folder();
    expect(await failure(["findings", project, "--sarif", join(dir, "missing", "results.sarif")], workspace)).toContain("its folder does not exist");
    expect(await failure(["findings", project, "--sarif", dir], workspace)).toContain("it is a folder");
    expect(await failure(["findings", project, "--sarif", "-"], workspace)).toBe("--sarif writes a file. To print the SARIF file instead, use omniwarrant findings --format sarif.");
    expect(await failure(["findings", project, "--sarif", "  "], workspace)).toBe("--sarif needs a file name.");
    expect(await stat(join(dir, "missing")).catch(() => undefined)).toBeUndefined();
  });
});

describe("the words the commands take", () => {
  const check = (args: string[]) => { const { positionals, values } = parseCli(args); validateCli(positionals, values); };

  test("--format belongs to findings, and --sarif to findings, scan and resume", () => {
    expect(() => check(["findings", "--format", "sarif", "--sarif", "out.sarif"])).not.toThrow();
    expect(() => check(["list", "--format", "markdown"])).not.toThrow();
    expect(() => check(["scan", "--sarif", "out.sarif", "--fail-on", "high", "--json"])).not.toThrow();
    expect(() => check(["resume", "scan-1", "--sarif", "out.sarif"])).not.toThrow();
    for (const args of [["scans", "--format", "json"], ["show", "scan-1", "--format", "sarif"], ["scan", "--format", "sarif"], ["status", "a:b", "fixed", "--sarif", "x"], ["scans", "--sarif", "x"]]) {
      expect(() => check(args), args.join(" ")).toThrow("is not supported here");
    }
  });

  test("a format is one of four, --json is json, and a file name is not a dash", () => {
    expect(outputFormat({})).toBe("text");
    expect(outputFormat({ json: true })).toBe("json");
    expect(outputFormat({ format: "sarif" })).toBe("sarif");
    expect(outputFormat({ format: "json", json: true })).toBe("json");
    expect(() => outputFormat({ format: "html" })).toThrow("Unknown format: html");
    expect(() => outputFormat({ format: "text", json: true })).toThrow("not both");
    expect(sarifTarget({})).toBeUndefined();
    expect(sarifTarget({ sarif: "out.sarif" })).toBe("out.sarif");
    expect(() => sarifTarget({ sarif: "-" })).toThrow("writes a file");
    expect(() => sarifTarget({ sarif: "" })).toThrow("needs a file name");
  });

  test("a format typed with a control character cannot draw on the terminal", () => {
    expect(() => outputFormat({ format: "\u001b[2Jred" })).toThrow(/^Unknown format:[^\u001b]*$/);
  });

  test("the help says how to get each format, what the SARIF file holds and leaves out, and the exit codes are as they were", () => {
    const findings = helpFor("findings");
    for (const word of ["--format FORMAT", "--sarif FILE", "text (the default)", "json (the same as --json)", "markdown", "sarif (SARIF 2.1.0", "omniwarrant findings --format sarif > results.sarif", "no quoted code, no data flow and no proof of concept", "masks the credentials it can recognize", "read the file before you share it", "Nothing is uploaded"]) expect(findings).toContain(word);
    const scan = helpFor("scan");
    expect(scan).toContain("--sarif FILE");
    // The help promises what the file does: it does not say that no secret can be in it, because the descriptions are the model's own words.
    for (const word of ["no quoted code, no data flow and no proof of concept", "masks the credentials it can recognize", "read the file before you share it"]) expect(scan).toContain(word);
    for (const text of [findings, scan]) expect(text).not.toContain("no secret");
    expect(scan).toContain("Exit codes: 0 complete, 1 failed/partial, 2 fail-on threshold, 130 cancelled.");
    expect(helpFor("resume")).toContain("--sarif FILE");
    expect(help).toContain("omniwarrant findings --format sarif > results.sarif");
    expect(help).toContain("Source excerpts are sent to the selected provider. OmniWarrant has no account, no telemetry and no automatic update check unless you turn on the optional one (it is off by default).");
  });
});

describe("omniwarrant scan --sarif FILE", () => {
  /** A fake model that finds one flaw in app.ts and confirms it; with `fail`, one whose first request fails. */
  async function scanFixture(fail = false) {
    const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-scan-sarif-"))); dirs.push(root);
    const project = join(root, "project"), home = join(root, "home");
    await mkdir(project);
    await writeFile(join(project, "app.ts"), "export function query(id) {\n  return db.find(id);\n}\n");
    const script = join(root, "run.ts");
    await writeFile(script, `
import { LocalWorkspace } from ${JSON.stringify(resolve("src/core/workspace.ts"))};
import { runCli } from ${JSON.stringify(resolve("src/cli/run.ts"))};
import { withReviews } from ${JSON.stringify(resolve("tests/harnesses/code-scanning/review-fixture.ts"))};
const candidate = {title: "Unscoped lookup", severity: "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, evidence: "return db.find(id);", summary: "Missing ownership scope", dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant"};
const workspace = new LocalWorkspace({home: ${JSON.stringify(home)}, clientFactory: () => ({
  async run(options) {
    await options.beforeRequest?.(); options.signal.throwIfAborted();
    ${fail ? 'throw new Error("the model is unavailable");' : ""}
    options.onTool("read_file", {path: "app.ts", start: 1}); options.onUsage(10, 5); options.onFinish?.("completed");
    const value = options.name === "Recon" ? {overview: "Fixture", stack: ["TypeScript"], entryPoints: ["app.ts"], trustBoundaries: ["Tenant"], risks: []}
      : ["Validation", "Advocacy", "Judgment"].includes(options.name) ? {verdict: "validated", severity: "high", reason: "Read fixture source"}
      : options.name === "Sweep search" ? {pattern: "Fixture", queries: ["no other place has this text"]}
      : {findings: [candidate]};
    return options.schema.parse(withReviews(value, options.prompt));
  }
})});
await runCli(process.argv.slice(2), workspace);
`);
    const invoke = async (args: string[]) => {
      const child = Bun.spawn([process.execPath, script, ...args], { cwd: project, env: { ...process.env, PATH: root, OPENAI_MODEL: "gpt-5-mini" }, stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { out, err, code };
    };
    return { root, project, home, invoke };
  }

  test("a scan that completes writes its confirmed findings, and its report and exit code are what they were", async () => {
    const { root, invoke } = await scanFixture();
    const file = join(root, "results.sarif");
    const { out, err, code } = await invoke(["scan", "--sarif", file]);
    expect(code).toBe(0);
    expect(out).toContain("Findings: 1");
    expect(err).toContain(`SARIF written to ${file}: 1 result.`);
    const log = sarif(await readFile(file, "utf8"));
    expect(log.runs).toHaveLength(1);
    expect(log.runs[0]!.results).toHaveLength(1);
    expect(log.runs[0]!.results[0]).toMatchObject({
      ruleId: "CWE-862", level: "error", locations: [{ physicalLocation: { artifactLocation: { uri: "app.ts" }, region: { startLine: 2, endLine: 2 } } }],
      properties: { validation: "validated", triageStatus: "open", proofBasis: "static" },
    });
    expect(JSON.stringify(log)).not.toContain("return db.find(id)");
    expect(JSON.stringify(log)).not.toContain(root);
  }, 60_000);

  test("with --json the report on the output is still clean, and with --fail-on the exit code is 2 and the file is written", async () => {
    const { root, invoke } = await scanFixture();
    const file = join(root, "results.sarif");
    const { out, err, code } = await invoke(["scan", "--json", "--fail-on", "high", "--sarif", file]);
    expect(code).toBe(2);
    expect(JSON.parse(out)).toMatchObject({ state: "complete" });
    expect(err).toContain("SARIF written to");
    expect(resultIds(sarif(await readFile(file, "utf8")))).toHaveLength(1);
  }, 60_000);

  test("a scan that does not complete writes no file, says why, and exits as it did", async () => {
    const { root, invoke } = await scanFixture(true);
    const file = join(root, "results.sarif");
    const { err, code } = await invoke(["scan", "--json", "--sarif", file]);
    expect(code).toBe(1);
    expect(err).toContain("No SARIF file was written: the scan did not complete (");
    expect(await stat(file).catch(() => undefined)).toBeUndefined();
  }, 60_000);

  test("a file that cannot be written is refused before the scan starts, so nothing is spent", async () => {
    const { root, home, invoke } = await scanFixture();
    const { out, err, code } = await invoke(["scan", "--sarif", join(root, "missing", "results.sarif")]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("its folder does not exist");
    expect(await new LocalWorkspace({ home }).listScans()).toEqual([]);
    const dash = await invoke(["scan", "--sarif", "-"]);
    expect(dash.code).toBe(1);
    expect(dash.err).toContain("--sarif writes a file");
    expect(await new LocalWorkspace({ home }).listScans()).toEqual([]);
  }, 60_000);
});
