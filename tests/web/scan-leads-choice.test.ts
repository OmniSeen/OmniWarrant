import { describe, expect, test } from "bun:test";
import { engagementInputSchema } from "../../src/shared/pentest";
import type { LiveCheck, ScanLeadsOffer } from "../../src/shared/scan-leads";
import { findingMarkdown } from "../../web/src/agent-markdown";
import { EMPTY_SETUP, engagementFrom, type Setup } from "../../web/src/pages/pentests/NewPentest";
import {
  SCAN_LEADS_LABEL, SCAN_LEADS_NONE, choiceFor, folderPatch, isTicked, liveBadge, liveOrigin, savedChoiceText, scanLeadsHint,
} from "../../web/src/pages/pentests/scan-leads-choice";
import type { Finding } from "../../src/shared/contracts";

/**
 * The option "Use the findings of this scan" in the Source step, and how a scan finding shows what a pentest found out about it. The
 * screens are not rendered by the suite; these are the rules they apply.
 */

const offer = (over: Partial<ScanLeadsOffer> = {}): ScanLeadsOffer => ({ scanId: "1766397600000-ab12cd34", project: "shop", startedAt: "2026-12-22T10:00:00.000Z", model: "scan-model", total: 4, taken: 4, ...over });
const setup = (patch: Partial<Setup> = {}): Setup => ({ ...EMPTY_SETUP, name: "Staging", targets: [{ address: "https://staging.example.com", subdomains: false }], ...patch });
const person = { authorizedBy: "Ana Martin", reference: "", confirmed: true };

describe("the box", () => {
  test("it says what is sent, that a lead is not a finding yet, and that the scope is not touched", () => {
    const hint = scanLeadsHint(offer());
    expect(hint).toContain("2026-12-22");
    expect(hint).toContain("shop");
    expect(hint).toContain("4 open findings that its reviewers validated");
    expect(hint).toContain("All 4 go to the pentest as leads to prove on the target");
    expect(hint).toContain("sent to the pentest's model");
    expect(hint).toContain("not a finding until the pentest proves it");
    expect(hint).toContain("never adds a target or widens the scope");
  });

  test("it says how many are taken when there are more than a run takes, and says so for one finding", () => {
    expect(scanLeadsHint(offer({ total: 20, taken: 15 }))).toContain("The 15 most severe of 20 go to the pentest");
    expect(scanLeadsHint(offer({ total: 1, taken: 1 }))).toContain("1 open finding that");
    expect(scanLeadsHint(offer({ total: 1, taken: 1 }))).toContain("That finding goes to");
  });

  test("a folder with nothing to offer says why, in two words of its own", () => {
    expect(SCAN_LEADS_NONE["no-scan"]).toContain("No scan of this folder is saved");
    expect(SCAN_LEADS_NONE["no-findings"]).toContain("no open finding that its reviewers validated");
    expect(SCAN_LEADS_LABEL).toBe("Use the findings of this scan");
  });

  test("ticking it saves the scan offered, and clearing it saves none; it reads as ticked only for the scan on offer", () => {
    expect(choiceFor(offer(), true)).toEqual({ scanId: "1766397600000-ab12cd34" });
    expect(choiceFor(offer(), false)).toBeNull();
    expect(choiceFor(null, true)).toBeNull();
    expect(isTicked({ scanId: "1766397600000-ab12cd34" }, offer())).toBe(true);
    expect(isTicked({ scanId: "an-older-scan" }, offer())).toBe(false);  // the folder has a newer scan now: the person is asked again
    expect(isTicked(null, offer())).toBe(false);
    expect(isTicked({ scanId: "x" }, null)).toBe(false);
  });
});

describe("the choice follows the folder", () => {
  const withChoice = { sourcePath: "/work/shop", scanLeads: { scanId: "scan-1" } };

  test("another folder, or none, takes it off; the same folder again keeps it", () => {
    expect(folderPatch(withChoice, "/work/other")).toEqual({ sourcePath: "/work/other", scanLeads: null });
    expect(folderPatch(withChoice, "")).toEqual({ sourcePath: "", scanLeads: null });
    expect(folderPatch(withChoice, "/work/shop")).toEqual({ sourcePath: "/work/shop", scanLeads: { scanId: "scan-1" } });
    expect(folderPatch({ sourcePath: "", scanLeads: null }, "/work/shop")).toEqual({ sourcePath: "/work/shop", scanLeads: null });
  });

  test("a new pentest starts with none, and what is saved carries the choice only with the folder it belongs to", () => {
    expect(EMPTY_SETUP.scanLeads).toBeNull();
    expect(engagementFrom(setup(), person).scanLeads).toBeNull();
    const chosen = engagementFrom(setup({ sourcePath: "/work/shop", scanLeads: { scanId: "scan-1" } }), person);
    expect(chosen.sourcePath).toBe("/work/shop");
    expect(chosen.scanLeads).toEqual({ scanId: "scan-1" });
    // A choice left behind when the folder was cleared is never saved.
    expect(engagementFrom(setup({ sourcePath: "", scanLeads: { scanId: "scan-1" } }), person).scanLeads).toBeNull();
    // What the screen sends is what the server accepts, and the choice changes nothing the person confirmed.
    const body = engagementFrom(setup({ sourcePath: "/work/shop", scanLeads: { scanId: "scan-1" } }), person);
    const parsed = engagementInputSchema.parse(body);
    const plain = engagementInputSchema.parse(engagementFrom(setup({ sourcePath: "/work/shop" }), person));
    expect(parsed.scope).toEqual(plain.scope);
    expect(parsed.targetUrl).toBe(plain.targetUrl);
    expect(parsed.deny).toEqual(plain.deny);
    expect(parsed.authorization).toEqual(plain.authorization);
    expect(parsed.rules).toEqual(plain.rules);
  });

  test("a saved pentest says in its Context what its runs take", () => {
    const text = savedChoiceText({ scanId: "1766397600000-ab12cd34" });
    expect(text).toContain("open findings of scan 1766397600000-ab12cd34");
    expect(text).toContain("not findings until it proves them");
    expect(text).toContain("add no target");
  });
});

describe("what a scan finding shows of a pentest's answer", () => {
  const check = (result: LiveCheck["result"]): LiveCheck => ({
    result, reason: "proven on the target: F002", scanId: "scan-1", pentestId: "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b", pentestName: "Staging shop",
    runId: "7a1f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6c", at: "2026-12-23T09:00:00.000Z", findings: [{ id: "F002", title: "SQLi" }],
  });

  test("confirmed is green and the others are grey, and what is not reproduced is never worded as a clean bill for the code", () => {
    expect(liveBadge(check("confirmed"))).toMatchObject({ label: "Confirmed on the target", short: "Confirmed live", tone: "good" });
    expect(liveBadge(check("not-reproduced"))).toMatchObject({ label: "Not reproduced on the target", tone: "muted" });
    expect(liveBadge(check("not-tested"))).toMatchObject({ label: "Not tested on the target", tone: "muted" });
    expect(liveBadge(check("not-reproduced")).hint).toContain("says nothing about the code");
  });

  test("it says which pentest said so, on which day, and links to the run", () => {
    expect(liveOrigin(check("confirmed"))).toEqual({
      text: 'Pentest "Staging shop", 2026-12-23',
      href: "#/pentests/0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b/runs/7a1f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6c",
    });
  });

  test("a copied finding says it too, so an agent does not take 'not reproduced' for 'safe'", () => {
    const finding = { id: "a", title: "SQLi", severity: "high", cwe: "CWE-89", file: "src/a.ts", line: 3, endLine: 3, summary: "s", evidence: "e", dataFlow: "d", impact: "i", remediation: "r", validation: "validated", validationReason: "v" } as Finding;
    expect(findingMarkdown(finding)).not.toContain("On the target");
    expect(findingMarkdown({ ...finding, live: check("confirmed") } as Finding)).toContain('**On the target:** Confirmed on the target (Pentest "Staging shop", 2026-12-23)\n');
    expect(findingMarkdown({ ...finding, live: check("not-reproduced") } as Finding)).toContain("Not reproduced on the target (Pentest \"Staging shop\", 2026-12-23), which does not clear the code");
  });
});
