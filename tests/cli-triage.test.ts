import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helpFor, help, parseCli, parseDisclosure, parseState, statusChange, validateCli, withFlagHint } from "../src/cli/args";
import { runCli } from "../src/cli/run";
import { LocalWorkspace } from "../src/core/workspace";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store } from "../src/harnesses/code-scanning/store";
import type { Finding } from "../src/harnesses/code-scanning/types";
import { REASON_REQUIRED } from "../src/shared/triage";

/** `omniwarrant status`, `note` and `findings`, run in this process on a temporary data folder holding one scan of three findings. */

const dirs: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const finding = (id: string): Finding => ({
  id, title: `Finding ${id}`, severity: id === "f1" ? "critical" : "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, summary: "Missing ownership scope",
  evidence: "return db.find(id);", dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant", validation: "validated", validationReason: "Read the source",
});
async function folder() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-cli-triage-"))); dirs.push(dir);
  const home = join(dir, "home"), project = join(dir, "project");
  await mkdir(project);
  const report = newReport(project, "test-model");
  Object.assign(report, { id: "scan-1", state: "complete", phase: "Source assignments complete", findings: [finding("f1"), finding("f2"), finding("f3")] });
  await new Store(project, home).save(report);
  const workspace = new LocalWorkspace({ home }); workspaces.push(workspace);
  return { workspace, project };
}
/** Runs a command and returns what it printed. */
async function run(args: string[], workspace: LocalWorkspace) {
  const lines: string[] = [], log = console.log;
  console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
  try { await runCli(args, workspace); return lines.join("\n"); }
  finally { console.log = log; }
}
const failure = (args: string[], workspace: LocalWorkspace) => run(args, workspace).then(() => undefined, (error: Error) => error.message);
const listed = async (workspace: LocalWorkspace, ...flags: string[]) =>
  (JSON.parse(await run(["findings", "--all", "--json", ...flags], workspace)) as { id: string; status: string; reason?: string; disclosure?: string }[]).map(item => item.id).sort();

describe("omniwarrant status", () => {
  test("takes each of the new statuses", async () => {
    const { workspace } = await folder();
    for (const status of ["fixed", "false_positive", "duplicate", "open"] as const) {
      expect(await run(["status", "scan-1:f1", status], workspace)).toBe("Finding updated.");
      expect((await workspace.getFinding("scan-1", "f1")).status).toBe(status);
    }
  });

  test("still takes resolved and dismissed, the older names", async () => {
    const { workspace } = await folder();
    await run(["status", "scan-1:f1", "resolved"], workspace);
    await run(["status", "scan-1:f2", "dismissed"], workspace);
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("resolved");
    expect((await workspace.getFinding("scan-1", "f2")).status).toBe("dismissed");
  });

  test("a risk accepted needs --reason, and the refusal names it; with it, the reason is saved", async () => {
    const { workspace } = await folder();
    const message = await failure(["status", "scan-1:f1", "risk_accepted"], workspace);
    expect(message).toContain(REASON_REQUIRED);
    expect(message).toContain('Add --reason "why"');
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("open");
    const shown = JSON.parse(await run(["status", "scan-1:f1", "risk_accepted", "--reason", "Internal tool, behind the VPN", "--json"], workspace));
    expect(shown).toMatchObject({ key: "scan-1:f1", status: "risk_accepted", reason: "Internal tool, behind the VPN" });
  });

  test("sets the disclosure state with a status or alone, and takes it off with none", async () => {
    const { workspace } = await folder();
    await run(["status", "scan-1:f2", "fixed", "--disclosure", "submitted"], workspace);
    expect(await workspace.getFinding("scan-1", "f2")).toMatchObject({ status: "fixed", disclosure: "submitted" });
    await run(["status", "scan-1:f2", "--disclosure", "accepted"], workspace);
    expect(await workspace.getFinding("scan-1", "f2")).toMatchObject({ status: "fixed", disclosure: "accepted" });
    await run(["status", "scan-1:f2", "--disclosure", "none"], workspace);
    expect("disclosure" in (await workspace.getFinding("scan-1", "f2"))).toBe(false);
  });

  test("says what is wrong with a status, a disclosure state or a command with nothing to change", async () => {
    const { workspace } = await folder();
    expect(await failure(["status", "scan-1:f1", "ignored"], workspace)).toContain("Unknown status: ignored");
    expect(await failure(["status", "scan-1:f1", "closed"], workspace)).toContain("Unknown status: closed");
    expect(await failure(["status", "scan-1:f1", "fixed", "--disclosure", "pending"], workspace)).toContain("Unknown disclosure state: pending");
    expect(await failure(["status", "scan-1:f1"], workspace)).toContain("Give a status, --reason, --severity or --disclosure");
    expect(await failure(["status", "scan-1"], workspace)).toContain("scan-id:finding-id");
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("open");
  });

  test("rates the severity, with a status or alone, and the model's rating stays on the finding", async () => {
    const { workspace } = await folder();
    await run(["status", "scan-1:f2", "--severity", "low"], workspace);
    expect(await workspace.getFinding("scan-1", "f2")).toMatchObject({ status: "open", severity: "low", originalSeverity: "high" });
    const shown = JSON.parse(await run(["status", "scan-1:f2", "fixed", "--severity", "critical", "--json"], workspace));
    expect(shown).toMatchObject({ status: "fixed", severity: "critical", originalSeverity: "high" });
    // The model's own rating takes the owner's off.
    await run(["status", "scan-1:f2", "--severity", "high"], workspace);
    const back = await workspace.getFinding("scan-1", "f2");
    expect(back.severity).toBe("high");
    expect("originalSeverity" in back).toBe(false);
    expect(await failure(["status", "scan-1:f2", "--severity", "urgent"], workspace)).toContain("Unknown severity: urgent");
  });

  test("the note command is untouched and takes no reason", async () => {
    const { workspace } = await folder();
    await run(["note", "scan-1:f3", "Check with the team"], workspace);
    expect((await workspace.getFinding("scan-1", "f3")).note).toBe("Check with the team");
    expect(await failure(["note", "scan-1:f3", "text", "--reason", "why"], workspace)).toContain("--reason is not supported here");
  });
});

describe("omniwarrant findings", () => {
  test("filters by every status, by closed, and by disclosure state", async () => {
    const { workspace } = await folder();
    await run(["status", "scan-1:f1", "false_positive", "--reason", "Test fixture"], workspace);
    await run(["status", "scan-1:f2", "fixed", "--disclosure", "submitted"], workspace);
    expect(await listed(workspace, "--state", "false_positive")).toEqual(["f1"]);
    expect(await listed(workspace, "--state", "fixed")).toEqual(["f2"]);
    expect(await listed(workspace, "--state", "open")).toEqual(["f3"]);
    expect(await listed(workspace, "--state", "closed")).toEqual(["f1", "f2"]);
    expect(await listed(workspace, "--disclosure", "submitted")).toEqual(["f2"]);
    expect(await listed(workspace, "--disclosure", "none")).toEqual(["f1", "f3"]);
    expect(await listed(workspace, "--state", "closed", "--disclosure", "none")).toEqual(["f1"]);
    expect(await listed(workspace, "--severity", "critical", "--state", "closed")).toEqual(["f1"]);
  });

  test("a status set with the older names is found under them, and they count as closed", async () => {
    const { workspace } = await folder();
    await run(["status", "scan-1:f1", "resolved"], workspace);
    await run(["status", "scan-1:f2", "dismissed"], workspace);
    expect(await listed(workspace, "--state", "resolved")).toEqual(["f1"]);
    expect(await listed(workspace, "--state", "dismissed")).toEqual(["f2"]);
    expect(await listed(workspace, "--state", "closed")).toEqual(["f1", "f2"]);
  });

  test("lists a finding under the severity its owner gave it, not the model's", async () => {
    const { workspace } = await folder();
    expect(await listed(workspace, "--severity", "critical")).toEqual(["f1"]);
    await run(["status", "scan-1:f1", "--severity", "low"], workspace);
    expect(await listed(workspace, "--severity", "critical")).toEqual([]);
    expect(await listed(workspace, "--severity", "low")).toEqual(["f1"]);
  });

  test("names the states it takes when one is wrong", async () => {
    const { workspace } = await folder();
    expect(await failure(["findings", "--all", "--state", "ignored"], workspace)).toContain("Unknown state: ignored");
    expect(await failure(["findings", "--all", "--disclosure", "sent"], workspace)).toContain("Unknown disclosure state: sent");
    expect(await failure(["findings", "--all", "--reason", "x"], workspace)).toContain("--reason is not supported here");
  });

  test("shows a disclosure state and a reason once they are set, and an untriaged finding as it always did", async () => {
    const { workspace } = await folder();
    await run(["status", "scan-1:f1", "risk_accepted", "--reason", "Behind the VPN", "--disclosure", "rejected"], workspace);
    const text = await run(["findings", "--all"], workspace);
    expect(text).toContain("scan-1:f1  CRITICAL  risk_accepted  disclosure: rejected  validated");
    expect(text).toContain("Reason: Behind the VPN");
    expect(text).toContain("scan-1:f2  HIGH  open  validated");
    expect(text.match(/Reason:/g)).toHaveLength(1);
    expect(text.match(/disclosure:/g)).toHaveLength(1);
  });

  test("a reason typed with control characters cannot draw on the terminal", async () => {
    const { workspace } = await folder();
    await run(["status", "scan-1:f1", "false_positive", "--reason", "ok\u001b[2J\u001b[31mred"], workspace);
    expect(await run(["findings", "--all"], workspace)).not.toContain("\u001b");
  });
});

describe("the words the commands take", () => {
  test("a state is a status or closed, and a disclosure state is one of five", () => {
    expect(parseState("closed")).toBe("closed");
    expect(parseState("risk_accepted")).toBe("risk_accepted");
    expect(() => parseState("Closed")).toThrow("Unknown state");
    expect(parseDisclosure("duplicate")).toBe("duplicate");
    expect(() => parseDisclosure("Submitted")).toThrow("Unknown disclosure state");
  });

  test("a status change holds what was given and nothing else", () => {
    expect(statusChange("fixed", {})).toEqual({ status: "fixed" });
    expect(statusChange("risk_accepted", { reason: "why" })).toEqual({ status: "risk_accepted", reason: "why" });
    expect(statusChange(undefined, { disclosure: "submitted" })).toEqual({ disclosure: "submitted" });
    expect(statusChange(undefined, { reason: "a better reason" })).toEqual({ reason: "a better reason" });
    expect(statusChange(undefined, { severity: "medium" })).toEqual({ severity: "medium" });
    expect(() => statusChange(undefined, { severity: "info" })).toThrow("Unknown severity: info");
    expect(() => statusChange(undefined, {})).toThrow("Give a status");
  });

  test("only the refusal of a risk without a reason is given the flag's hint", () => {
    expect((withFlagHint(new Error(REASON_REQUIRED)) as Error).message).toContain("--reason");
    const other = new Error("Finding x not found.");
    expect(withFlagHint(other)).toBe(other);
  });

  test("the flags belong to the commands that read them, and status takes one or two arguments", () => {
    const check = (args: string[]) => { const { positionals, values } = parseCli(args); validateCli(positionals, values); };
    expect(() => check(["status", "k:f", "fixed", "--reason", "x", "--disclosure", "none", "--severity", "low", "--json"])).not.toThrow();
    expect(() => check(["status", "k:f", "--disclosure", "submitted"])).not.toThrow();
    expect(() => check(["status"])).toThrow("Usage: omniwarrant status");
    expect(() => check(["status", "k:f", "fixed", "extra"])).toThrow("Usage: omniwarrant status");
    expect(() => check(["findings", "--disclosure", "submitted", "--state", "closed"])).not.toThrow();
    expect(() => check(["scan", "--reason", "x"])).toThrow("--reason is not supported here");
  });

  test("the help says what the new statuses and flags are", () => {
    const status = helpFor("status");
    for (const word of ["open, fixed, false_positive, risk_accepted, duplicate", "--reason TEXT", "--severity LEVEL", "originalSeverity", "--disclosure STATE", "none, submitted, accepted, rejected, duplicate", "resolved and dismissed are the older names"]) expect(status).toContain(word);
    const findings = helpFor("findings");
    expect(findings).toContain("--disclosure STATE");
    expect(findings).toContain("closed (every state but open)");
    expect(help).toContain("status <scan-id:finding-id> [status]");
  });
});
