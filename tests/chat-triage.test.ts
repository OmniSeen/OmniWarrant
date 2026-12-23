import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UntrustedReads, needsCard, performCard, prepareCard } from "../src/core/chat-approvals";
import { NOTHING_ASKED, chatToolSet, confirmedTools, runChatTool, triageChange, type ChatActions } from "../src/core/chat-tools";
import { LocalWorkspace } from "../src/core/workspace";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store } from "../src/harnesses/code-scanning/store";
import type { Finding } from "../src/harnesses/code-scanning/types";
import { REASON_REQUIRED } from "../src/shared/triage";

/**
 * What the Assistant can do about a finding's triage: the statuses, the reason and the disclosure state its tool takes, the card that
 * shows the change before anything is saved, and the rule that it waits for the person once its answer has read outside text. The
 * actions are the real workspace's, on a temporary data folder holding one scan of three findings.
 */

const dirs: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const finding = (id: string): Finding => ({
  id, title: `Finding ${id}`, severity: "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, summary: "Missing ownership scope", evidence: "return db.find(id);",
  dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant", validation: "validated", validationReason: "Read the source",
});
async function assistant() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-chat-triage-"))); dirs.push(dir);
  const home = join(dir, "home"), project = join(dir, "project");
  await mkdir(project);
  const report = newReport(project, "test-model");
  Object.assign(report, { id: "scan-1", state: "complete", phase: "Source assignments complete", findings: [finding("f1"), finding("f2"), finding("f3")] });
  await new Store(project, home).save(report);
  const workspace = new LocalWorkspace({ home }); workspaces.push(workspace);
  const actions: ChatActions = {
    listScans: () => workspace.listScans(), getScan: id => workspace.getScan(id), startScan: input => workspace.startScan(input),
    resumeScan: id => workspace.resumeScan(id), cancelScan: id => workspace.cancelScan(id),
    listFindings: () => workspace.listFindings(), getFinding: (scanId, findingId) => workspace.getFinding(scanId, findingId),
    updateFinding: (scanId, findingId, patch) => workspace.updateFinding(scanId, findingId, patch),
    getSettings: () => workspace.getSettings(), updateSettings: patch => workspace.updateSettings(patch),
    refreshProviders: () => workspace.refreshProviders(), listModels: provider => workspace.listModels(provider),
    pentests: workspace.pentests,
  };
  return { actions, workspace };
}
/** What the model sends for update_finding: every field, "unchanged" or empty where it changes nothing. */
const update = (key: string, over: Record<string, unknown> = {}) => ({ key, status: "unchanged", note: "", set_note: false, reason: "", disclosure: "unchanged", severity: "unchanged", ...over });
const afterRead = () => { const reads = new UntrustedReads(); reads.note("list_findings"); return reads; };

describe("the tools", () => {
  const tools = chatToolSet(false);

  test("update_finding takes every status, a reason and a disclosure state, and a call from before them still goes through", () => {
    for (const status of ["open", "fixed", "false_positive", "risk_accepted", "duplicate", "resolved", "dismissed", "unchanged"]) {
      expect(tools.parse("update_finding", update("scan-1:f1", { status })).status).toBe(status);
    }
    for (const disclosure of ["none", "submitted", "accepted", "rejected", "duplicate", "unchanged"]) {
      expect(tools.parse("update_finding", update("scan-1:f1", { disclosure })).disclosure).toBe(disclosure);
    }
    expect(tools.parse("update_finding", { key: "scan-1:f1", status: "dismissed", note: "", set_note: false })).toMatchObject({ status: "dismissed" });
    expect(() => tools.parse("update_finding", update("scan-1:f1", { status: "ignored" }))).toThrow("Invalid arguments");
    expect(() => tools.parse("update_finding", update("scan-1:f1", { disclosure: "sent" }))).toThrow("Invalid arguments");
    expect(() => tools.parse("update_finding", update("scan-1:f1", { reason: "x".repeat(2001) }))).toThrow("Invalid arguments");
  });

  test("the providers are told every field, the statuses and the disclosure states, and that a risk accepted needs a reason", () => {
    const definition = tools.definitions.find(item => item.name === "update_finding")!;
    expect(definition.parameters.required).toEqual(["key", "status", "note", "set_note", "reason", "disclosure", "severity"]);
    expect((definition.parameters.properties.severity as { enum: string[] }).enum).toEqual(["unchanged", "critical", "high", "medium", "low"]);
    expect((definition.parameters.properties.status as { enum: string[] }).enum).toEqual(["unchanged", "open", "fixed", "false_positive", "risk_accepted", "duplicate", "resolved", "dismissed"]);
    expect((definition.parameters.properties.disclosure as { enum: string[] }).enum).toEqual(["unchanged", "none", "submitted", "accepted", "rejected", "duplicate"]);
    expect(definition.description).toContain("risk_accepted (needs a reason)");
    const listing = tools.definitions.find(item => item.name === "list_findings")!;
    expect((listing.parameters.properties.status as { enum: string[] }).enum).toEqual(["all", "closed", "open", "fixed", "false_positive", "risk_accepted", "duplicate", "resolved", "dismissed"]);
    expect((listing.parameters.properties.disclosure as { enum: string[] }).enum).toEqual(["any", "none", "submitted", "accepted", "rejected", "duplicate"]);
  });

  test("what a call leaves empty or unchanged stays as it is", () => {
    expect(triageChange(update("k"))).toEqual({});
    expect(triageChange(update("k", { status: "fixed", reason: "  " }))).toEqual({ status: "fixed" });
    expect(triageChange(update("k", { status: "risk_accepted", reason: "Behind the VPN", disclosure: "submitted", set_note: true, note: "n" })))
      .toEqual({ status: "risk_accepted", reason: "Behind the VPN", disclosure: "submitted", note: "n" });
    expect(triageChange({ key: "k", status: "unchanged", note: "", set_note: false })).toEqual({});
    expect(triageChange(update("k", { severity: "low" }))).toEqual({ severity: "low" });
  });

  test("the triage keeps its rule: a change waits for a card after outside text was read, and runs at once before", () => {
    expect(confirmedTools.has("update_finding")).toBe(false);
    expect(needsCard("update_finding", new UntrustedReads())).toBe(false);
    expect(needsCard("update_finding", afterRead())).toBe(true);
  });
});

describe("listing findings", () => {
  test("filters by every status, by closed, and by disclosure state, and shows the reason and the state once they are set", async () => {
    const { actions } = await assistant();
    await actions.updateFinding("scan-1", "f1", { status: "risk_accepted", reason: "Behind the VPN", disclosure: "submitted" });
    await actions.updateFinding("scan-1", "f2", { status: "false_positive" });
    const list = async (over: Record<string, unknown>) => ((await runChatTool(actions, "list_findings", { source: "all", project: "", severity: "all", status: "all", query: "", limit: 10, ...over })).result as { findings: { title: string; status: string; reason?: string; disclosure?: string }[] }).findings;
    expect((await list({ status: "risk_accepted" })).map(item => item.title)).toEqual(["Finding f1"]);
    expect((await list({ status: "false_positive" })).map(item => item.title)).toEqual(["Finding f2"]);
    expect((await list({ status: "closed" })).map(item => item.title).sort()).toEqual(["Finding f1", "Finding f2"]);
    expect((await list({ status: "open" })).map(item => item.title)).toEqual(["Finding f3"]);
    expect((await list({ disclosure: "submitted" })).map(item => item.title)).toEqual(["Finding f1"]);
    expect((await list({ disclosure: "none" })).map(item => item.title).sort()).toEqual(["Finding f2", "Finding f3"]);
    expect((await list({ disclosure: "any" })).length).toBe(3);
    const accepted = (await list({ status: "risk_accepted" }))[0]!;
    expect(accepted).toMatchObject({ reason: "Behind the VPN", disclosure: "submitted" });
    const open = (await list({ status: "open" }))[0]!;
    expect(Object.keys(open)).not.toContain("reason");
    expect(Object.keys(open)).not.toContain("disclosure");
  });

  test("the overview counts as open only what nobody decided about", async () => {
    const { actions } = await assistant();
    await actions.updateFinding("scan-1", "f1", { status: "duplicate" });
    await actions.updateFinding("scan-1", "f2", { status: "risk_accepted", reason: "Accepted" });
    const overview = (await runChatTool(actions, "get_overview", {})).result as { findings: { open: number; high: number } };
    expect(overview.findings).toMatchObject({ open: 1, high: 1 });
  });
});

describe("a card for a change of triage", () => {
  test("shows the new status in words and the change it makes, and saves nothing until it is run", async () => {
    const { actions, workspace } = await assistant();
    const card = await prepareCard(actions, "update_finding", update("scan-1:f1", { status: "false_positive" }));
    expect(card.title).toBe("Mark “Finding f1” as false positive");
    expect(card.detail.slice(0, 3)).toEqual(["Finding: Finding f1 (high)", expect.stringContaining("app.ts:2"), "Status: open → false positive"]);
    expect(card.payload).toMatchObject({ key: "scan-1:f1", patch: { status: "false_positive" }, before: { status: "open", note: "" } });
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("open");
    const done = await performCard(actions, card);
    expect(done).toEqual({ result: "Marked “Finding f1” as false positive.", link: "#/findings/scan-1%3Af1" });
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("false_positive");
  });

  test("the older names read as they always did on the card", async () => {
    const { actions } = await assistant();
    const card = await prepareCard(actions, "update_finding", update("scan-1:f1", { status: "dismissed" }));
    expect(card.title).toBe("Mark “Finding f1” as dismissed");
    expect(card.detail).toContain("Status: open → dismissed");
  });

  test("a risk accepted needs the reason, which the card shows with what it replaces, and is saved with the status", async () => {
    const { actions, workspace } = await assistant();
    await expect(prepareCard(actions, "update_finding", update("scan-1:f1", { status: "risk_accepted" }))).rejects.toThrow(REASON_REQUIRED);
    await expect(prepareCard(actions, "update_finding", update("scan-1:f1", { status: "risk_accepted", reason: " " }))).rejects.toThrow(REASON_REQUIRED);
    const card = await prepareCard(actions, "update_finding", update("scan-1:f1", { status: "risk_accepted", reason: "Behind the VPN" }));
    expect(card.detail).toEqual(expect.arrayContaining(["Status: open → risk accepted", "Reason, before: (empty)", "Reason, after: Behind the VPN"]));
    await performCard(actions, card);
    expect(await workspace.getFinding("scan-1", "f1")).toMatchObject({ status: "risk_accepted", reason: "Behind the VPN" });
  });

  test("a disclosure state is a change of its own, with a title and a line that say so", async () => {
    const { actions, workspace } = await assistant();
    const card = await prepareCard(actions, "update_finding", update("scan-1:f2", { disclosure: "submitted" }));
    expect(card.title).toBe("Set the disclosure of “Finding f2” to submitted");
    expect(card.detail).toContain("Disclosure: none → submitted");
    expect((await performCard(actions, card)).result).toBe("Set the disclosure of “Finding f2” to submitted.");
    expect(await workspace.getFinding("scan-1", "f2")).toMatchObject({ status: "open", disclosure: "submitted" });
    const again = await prepareCard(actions, "update_finding", update("scan-1:f2", { disclosure: "none" }));
    expect(again.detail).toContain("Disclosure: submitted → none");
  });

  test("a new reason for a decision that is already made is a change of the reason, and is shown as one", async () => {
    const { actions } = await assistant();
    await actions.updateFinding("scan-1", "f1", { status: "risk_accepted", reason: "Behind the VPN" });
    const card = await prepareCard(actions, "update_finding", update("scan-1:f1", { reason: "Accepted by the CTO" }));
    expect(card.title).toBe("Change the reason on “Finding f1”");
    expect(card.detail).toEqual(expect.arrayContaining(["Reason, before: Behind the VPN", "Reason, after: Accepted by the CTO"]));
  });

  test("a severity is a change of its own: the card says what the model rated it, runs only on Run, and the rating is then the finding's", async () => {
    const { actions, workspace } = await assistant();
    const card = await prepareCard(actions, "update_finding", update("scan-1:f1", { severity: "low" }));
    expect(card.title).toBe("Change the severity of “Finding f1” to low");
    expect(card.detail).toContain("Severity: high → low (the model rated it high)");
    expect((await workspace.getFinding("scan-1", "f1")).severity).toBe("high");
    expect((await performCard(actions, card)).result).toBe("Changed the severity of “Finding f1” to low.");
    expect(await workspace.getFinding("scan-1", "f1")).toMatchObject({ severity: "low", originalSeverity: "high" });
    // Going back to the model's rating is shown as that.
    const back = await prepareCard(actions, "update_finding", update("scan-1:f1", { severity: "high" }));
    expect(back.detail).toContain("Severity: low → high (the model's rating)");
    await performCard(actions, back);
    expect("originalSeverity" in (await workspace.getFinding("scan-1", "f1"))).toBe(false);
    await expect(prepareCard(actions, "update_finding", update("scan-1:f1", { severity: "high" }))).rejects.toThrow("Nothing to change");
  });

  test("a card for a severity refuses to run when the finding was rated after the card was shown", async () => {
    const { actions, workspace } = await assistant();
    const card = await prepareCard(actions, "update_finding", update("scan-1:f2", { severity: "low" }));
    await workspace.updateFinding("scan-1", "f2", { severity: "medium" });
    await expect(performCard(actions, card)).rejects.toThrow("changed after this card was shown");
    expect((await workspace.getFinding("scan-1", "f2")).severity).toBe("medium");
  });

  test("the Assistant is told when the owner rated a finding otherwise than the model", async () => {
    const { actions } = await assistant();
    await actions.updateFinding("scan-1", "f1", { severity: "low" });
    const listing = (await runChatTool(actions, "list_findings", { source: "all", project: "", severity: "low", status: "all", query: "", limit: 10 })).result as { findings: { title: string; severity: string; originalSeverity?: string }[] };
    expect(listing.findings).toEqual([expect.objectContaining({ title: "Finding f1", severity: "low", originalSeverity: "high" })]);
  });

  test("a reason on an open finding explains no decision, so a card for it has nothing to change", async () => {
    const { actions } = await assistant();
    await expect(prepareCard(actions, "update_finding", update("scan-1:f1", { reason: "no decision yet" }))).rejects.toThrow("Nothing to change");
  });

  test("says when nothing is asked, and when the finding already has what is asked", async () => {
    const { actions } = await assistant();
    await expect(prepareCard(actions, "update_finding", update("scan-1:f1"))).rejects.toThrow(NOTHING_ASKED);
    await actions.updateFinding("scan-1", "f1", { status: "fixed", disclosure: "accepted" });
    await expect(prepareCard(actions, "update_finding", update("scan-1:f1", { status: "fixed", disclosure: "accepted" }))).rejects.toThrow("already has that status, reason, severity, disclosure state and note");
  });

  test("refuses to run when the finding changed after the card was shown", async () => {
    const { actions, workspace } = await assistant();
    const card = await prepareCard(actions, "update_finding", update("scan-1:f1", { status: "fixed" }));
    await workspace.updateFinding("scan-1", "f1", { status: "duplicate" });
    await expect(performCard(actions, card)).rejects.toThrow("changed after this card was shown");
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("duplicate");
    const disclosure = await prepareCard(actions, "update_finding", update("scan-1:f3", { disclosure: "submitted" }));
    await workspace.updateFinding("scan-1", "f3", { disclosure: "rejected" });
    await expect(performCard(actions, disclosure)).rejects.toThrow("changed after this card was shown");
    expect((await workspace.getFinding("scan-1", "f3")).disclosure).toBe("rejected");
  });

  test("a card kept from before reasons and disclosure states existed still runs", async () => {
    const { actions, workspace } = await assistant();
    const old = { tool: "update_finding", payload: { key: "scan-1:f1", patch: { status: "dismissed" }, before: { status: "open", note: "" } } };
    expect((await performCard(actions, old)).result).toBe("Marked “Finding f1” as dismissed.");
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("dismissed");
  });

  test("a warning is added to the card once the answer has read outside text, as before", async () => {
    const { actions } = await assistant();
    const card = await prepareCard(actions, "update_finding", update("scan-1:f1", { status: "fixed" }), undefined, afterRead());
    expect(card.detail.at(-1)).toContain("This answer read findings");
  });
});

describe("a change that runs at once", () => {
  test("is the same change, and says what it did", async () => {
    const { actions, workspace } = await assistant();
    const done = await runChatTool(actions, "update_finding", update("scan-1:f1", { status: "false_positive", reason: "Test fixture", disclosure: "rejected" }));
    expect(done.step).toBe("Marked Finding f1 false positive");
    expect(done.result).toMatchObject({ updated: true, key: "scan-1:f1", status: "false_positive", reason: "Test fixture", disclosure: "rejected" });
    expect(await workspace.getFinding("scan-1", "f1")).toMatchObject({ status: "false_positive", reason: "Test fixture", disclosure: "rejected" });
  });

  test("cannot accept a risk without a reason, and asks for something to change", async () => {
    const { actions, workspace } = await assistant();
    await expect(runChatTool(actions, "update_finding", update("scan-1:f1", { status: "risk_accepted" }))).rejects.toThrow(REASON_REQUIRED);
    await expect(runChatTool(actions, "update_finding", update("scan-1:f1"))).rejects.toThrow(NOTHING_ASKED);
    expect((await workspace.getFinding("scan-1", "f1")).status).toBe("open");
  });
});
