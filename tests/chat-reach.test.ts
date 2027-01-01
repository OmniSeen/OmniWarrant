import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { needsCard, ownDataTools, UntrustedReads } from "../src/core/chat-approvals";
import { needsConsent } from "../src/core/chat-consent";
import { reachCardSpecs, reachConsentTools, reachReadSpecs } from "../src/core/chat-reach-specs";
import { chatToolSet, confirmedTools, performAction, prepareAction, runChatTool, type ChatActions } from "../src/core/chat-tools";
import { LocalWorkspace } from "../src/core/workspace";

const folders: string[] = [];
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true }))); });

async function fixture(): Promise<{ workspace: LocalWorkspace; actions: ChatActions }> {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-reach-"));
  folders.push(home);
  const workspace = new LocalWorkspace({ home });
  // The actions the workspace hands its chats: the very ones the Assistant uses.
  return { workspace, actions: (workspace as unknown as { chats: { deps: { actions: ChatActions } } }).chats.deps.actions };
}

const blank = (properties: Record<string, unknown>) => Object.fromEntries(Object.entries(properties).map(([name, schema]) => {
  const { type, enum: choices } = schema as { type?: string; enum?: string[] };
  return [name, choices ? choices[0] : type === "integer" || type === "number" ? 0 : ""];
}));

describe("the rest of the dashboard, for the Assistant", () => {
  test("every tool that changes something waits for a card, and the reading ones run at once", () => {
    const offered = new Set(chatToolSet(false).definitions.map(tool => tool.name));
    for (const spec of reachCardSpecs) {
      expect(offered.has(spec.name)).toBe(true);
      expect(confirmedTools.has(spec.name) && needsCard(spec.name, new UntrustedReads())).toBe(true);
    }
    for (const spec of reachReadSpecs) expect(offered.has(spec.name) && !confirmedTools.has(spec.name)).toBe(true);
    // What a report, a run or the memory holds was written from a target or a project, so it counts as outside text.
    for (const name of ["get_status", "get_report", "get_run_data", "get_pentest_memory"]) expect(ownDataTools.has(name)).toBe(false);
  });

  test("what starts or resumes testing also opens the consent dialog, and does nothing without it", async () => {
    for (const tool of ["resume_assignment", "retest_finding"]) {
      expect(reachConsentTools.has(tool) && needsConsent({ tool, payload: {} })).toBe(true);
      await expect(performAction({} as ChatActions, { tool, payload: {} })).rejects.toThrow();
    }
  });

  test("no tool takes a password, a key or a token, or switches on an AI app's access", () => {
    for (const tool of chatToolSet(false).definitions) {
      for (const name of Object.keys(tool.parameters.properties)) expect(`${tool.name}.${name}`).not.toMatch(/password|api_?key|token(?!s)|secret|mcp_?access/i);
    }
  });

  test("an option changes only when its card is run, and not if Settings changed meanwhile", async () => {
    const { workspace, actions } = await fixture();
    const tool = chatToolSet(false).definitions.find(item => item.name === "set_options")!;
    const args = { ...blank(tool.parameters.properties), static_analysis: "on" };
    const prepared = await prepareAction(actions, "set_options", args);
    expect((await workspace.getSettings()).staticAnalysis ?? false).toBe(false);
    expect(prepared.detail.join(" ")).toContain("Static analysis tools: on");
    await workspace.updateSettings({ staticAnalysis: true });
    await expect(performAction(actions, prepared)).rejects.toThrow(/changed after this card/);
  });

  test("a running card of reading tools cannot be run directly", async () => {
    const { actions } = await fixture();
    await expect(runChatTool(actions, "set_options", {})).rejects.toThrow(/Run \/ Cancel card/);
    expect((await runChatTool(actions, "get_status", { part: "privacy", days: 0 })).step).toBe("Checked the status");
    expect((await runChatTool(actions, "get_pentest_memory", {})).result).toBeTruthy();
  });

  test("an export is saved in the workspace, and an earlier file is never written over", async () => {
    const { workspace, actions } = await fixture();
    const tool = chatToolSet(false).definitions.find(item => item.name === "export_files")!;
    const args = { ...blank(tool.parameters.properties), what: "findings", format: "json" };
    const prepared = await prepareAction(actions, "export_files", args);
    const paths = [await performAction(actions, prepared), await performAction(actions, prepared)].map(done => done.result.replace(/^Saved /, ""));
    expect(paths[0]).not.toBe(paths[1]);
    for (const path of paths) {
      expect(path.startsWith(join(workspace.home, "exports"))).toBe(true);
      expect((await readFile(path, "utf8")).length).toBeGreaterThan(0);
    }
  });

  test("a saved scope is edited from its card, and an edit Settings would refuse is refused before the card", async () => {
    const { actions } = await fixture();
    const made = await actions.scopes!.createScope({ name: "Shop", authorizedBy: "Jane Doe", authorizedOn: "2026-01-02", include: ["shop.example.com"] });
    const tool = chatToolSet(false).definitions.find(item => item.name === "edit_saved_scope")!;
    const args = { ...blank(tool.parameters.properties), action: "update_scope", id: made.id };
    await expect(prepareAction(actions, "edit_saved_scope", { ...args, authorized_on: "yesterday" })).rejects.toThrow();
    const prepared = await prepareAction(actions, "edit_saved_scope", { ...args, hosts: "shop.example.com, api.example.com" });
    await performAction(actions, prepared);
    expect((await actions.scopes!.list()).scopes[0]!.include).toEqual(["shop.example.com", "api.example.com"]);
  });

  test("a project-limited chat changes no option and reads no pentest", async () => {
    const { actions } = await fixture();
    const scope = { project: "shop", root: "/tmp/shop" };
    await expect(prepareAction(actions, "set_options", {}, scope)).rejects.toThrow(/limited to shop/);
    await expect(prepareAction(actions, "manage_custom_endpoint", {}, scope)).rejects.toThrow(/limited to shop/);
    await expect(runChatTool(actions, "get_pentest_memory", {}, scope)).rejects.toThrow(/limited to shop/);
    await expect(runChatTool(actions, "get_run_data", { part: "imports" }, scope)).rejects.toThrow(/limited to shop/);
  });
});
