import { describe, expect, test } from "bun:test";
import { engagementInputSchema, engagementPatchSchema } from "../../src/shared/pentest";
import {
  LIVE_HINT, LIVE_LABEL, LIVE_SHORT, MAX_SCAN_LEADS, isLiveResult, liveResults, liveSource, readLeadResults, scanLeadsChoiceSchema,
} from "../../src/shared/scan-leads";

/**
 * What the code knows about a scan's findings used as leads by a pentest: the choice a pentest keeps (a scan, and nothing that could add a
 * target), the words a result is shown in, and how a run's report is read back. A report is read defensively: it is a file a run wrote.
 */

const base = { name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Ana Martin", reference: "", confirmed: true as const } };

describe("the choice a pentest keeps", () => {
  test("it is the scan's id and nothing else: no host, no scope, no target can ride on it", () => {
    expect(scanLeadsChoiceSchema.parse({ scanId: "1700000000000-a1b2c3d4" })).toEqual({ scanId: "1700000000000-a1b2c3d4" });
    for (const extra of [{ scope: ["evil.example.net"] }, { targets: ["https://evil.example.net"] }, { host: "evil.example.net" }, { deny: [] }, { confirmed: true }]) {
      expect(scanLeadsChoiceSchema.safeParse({ scanId: "scan-1", ...extra }).success).toBe(false);
    }
    for (const bad of ["", "a/b", "../x", "scan 1", "x".repeat(101), "scan:1"]) expect(scanLeadsChoiceSchema.safeParse({ scanId: bad }).success).toBe(false);
  });

  test("a pentest has none unless one is named, and naming one changes nothing the person confirmed", () => {
    const plain = engagementInputSchema.parse(base);
    expect(plain.scanLeads).toBeNull();
    const withLeads = engagementInputSchema.parse({ ...base, sourcePath: "/work/app", scanLeads: { scanId: "scan-1" } });
    expect(withLeads.scanLeads).toEqual({ scanId: "scan-1" });
    // Everything the consent covers is what it was: the target, the scope, the exclusions, the rules and the authorization.
    const { scanLeads: _a, ...rest } = withLeads, { scanLeads: _b, sourcePath: _c, ...before } = plain as typeof plain & { sourcePath?: string };
    expect({ ...rest, sourcePath: undefined }).toEqual({ ...before, sourcePath: undefined });
    expect(withLeads.authorization.confirmed).toBe(true);
    expect(withLeads.rules.destructive).toBe(false);
    // The authorization stays required whatever else is sent.
    expect(engagementInputSchema.safeParse({ ...base, authorization: { authorizedBy: "Ana", reference: "" }, scanLeads: { scanId: "scan-1" } }).success).toBe(false);
  });

  test("an edit may carry it, and an edit that does not leaves it alone", () => {
    expect(engagementPatchSchema.parse({ scanLeads: null }).scanLeads).toBeNull();
    expect(engagementPatchSchema.parse({ scanLeads: { scanId: "scan-2" } }).scanLeads).toEqual({ scanId: "scan-2" });
    expect(engagementPatchSchema.safeParse({ scanLeads: { scanId: "scan-2", scope: ["x.example.net"] } }).success).toBe(false);
  });

  test("a run takes at most as many as the engine does", () => {
    expect(MAX_SCAN_LEADS).toBe(15);
  });
});

describe("the words a result is shown in", () => {
  test("every result has a label, a short label and a hint, and no hint reads as a verdict on the code", () => {
    expect([...liveResults]).toEqual(["confirmed", "not-reproduced", "not-tested"]);
    for (const result of liveResults) {
      expect(isLiveResult(result)).toBe(true);
      expect(LIVE_LABEL[result]).toMatch(/on the target$/);
      expect(LIVE_SHORT[result].length).toBeGreaterThan(5);
      expect(LIVE_HINT[result].length).toBeGreaterThan(40);
    }
    expect(isLiveResult("fixed")).toBe(false);
    expect(isLiveResult(undefined)).toBe(false);
    // Not reproduced is not a clean bill: the hint says so.
    expect(LIVE_HINT["not-reproduced"]).toContain("says nothing about the code");
  });

  test("where a result came from reads as the pentest and the day, and a missing name or date is left out", () => {
    expect(liveSource({ pentestName: "Staging shop", at: "2026-12-23T10:11:12.000Z" })).toBe('Pentest "Staging shop", 2026-12-23');
    expect(liveSource({ pentestName: "", at: "not a date" })).toBe("A pentest");
  });
});

describe("reading what a run said of its leads", () => {
  const entry = (id: string, result: string, more: Record<string, unknown> = {}) => ({ id, result, reason: "why", findings: [], ...more });

  test("each lead's result is kept, with the findings that proved it", () => {
    const read = readLeadResults({ scan_id: "s", leads: [
      entry("a1", "confirmed", { reason: "proven on the target: F002", findings: [{ id: "F002", title: "SQLi", endpoint: "GET /api/search" }] }),
      entry("a2", "not-reproduced", { reason: "a worker tried it" }), entry("a3", "not-tested"),
    ] });
    expect(read.map(item => [item.id, item.result])).toEqual([["a1", "confirmed"], ["a2", "not-reproduced"], ["a3", "not-tested"]]);
    expect(read[0]!.findings).toEqual([{ id: "F002", title: "SQLi", endpoint: "GET /api/search" }]);
    expect(read[1]!.reason).toBe("a worker tried it");
  });

  test("a continued run renumbers its findings: the proving finding is found again by its title and endpoint", () => {
    const read = readLeadResults({ leads: [entry("a1", "confirmed", { findings: [{ id: "F001", title: "SQLi", endpoint: "GET /api/search" }] })] },
      (title, endpoint) => (title === "SQLi" && endpoint === "GET /api/search" ? "F007" : undefined));
    expect(read[0]!.findings[0]!.id).toBe("F007");
    // Nothing found: the engine's own id stands.
    expect(readLeadResults({ leads: [entry("a1", "confirmed", { findings: [{ id: "F001", title: "x", endpoint: "y" }] })] })[0]!.findings[0]!.id).toBe("F001");
  });

  test("anything that is not a result is left out, and a report without the block has none", () => {
    for (const raw of [undefined, null, "x", 3, [], {}, { leads: "no" }, { leads: [] }]) expect(readLeadResults(raw)).toEqual([]);
    const read = readLeadResults({ leads: [
      null, "x", entry("ok", "confirmed"), entry("ok", "not-reproduced"),  // a repeat of an id is read once
      entry("bad id", "confirmed"), entry("../x", "confirmed"), entry("", "confirmed"), entry("fine", "fixed"), entry("also-fine", "confirmed", { findings: [null, { id: "../F1", title: "t", endpoint: "e" }, { id: "F003", title: "t", endpoint: "e" }] }),
    ] });
    expect(read.map(item => item.id)).toEqual(["ok", "also-fine"]);
    expect(read[0]!.result).toBe("confirmed");
    expect(read[1]!.findings.map(item => item.id)).toEqual(["F003"]);
  });

  test("long texts are cut, and a finding list is kept to ten", () => {
    const read = readLeadResults({ leads: [entry("a1", "confirmed", {
      reason: "r".repeat(1000), findings: Array.from({ length: 30 }, (_, index) => ({ id: `F${String(index + 1).padStart(3, "0")}`, title: "t".repeat(500), endpoint: "e" })),
    })] });
    expect(read[0]!.reason).toHaveLength(300);
    expect(read[0]!.findings).toHaveLength(10);
    expect(read[0]!.findings[0]!.title).toHaveLength(180);
  });
});

describe("what the Privacy screen says", () => {
  test("the model line says that a pentest's source folder goes to the model, and that a scan's findings go only if the person ticks the box", async () => {
    const { privacyChannels } = await import("../../src/shared/privacy");
    const { providerHosts } = await import("../../src/shared/outbound");
    const model = privacyChannels({ provider: providerHosts("openai"), updateCheck: false, updatesConfigured: true }).find(item => item.id === "model")!;
    expect(model.note).toContain("the open findings of a scan of that folder only if you tick Use the findings of this scan");
    // Nothing is on because of it: the channel is the model's, which the person chose.
    expect(model.state).toBe("used");
  });
});

describe("a run's block on its leads", () => {
  test("it is read with the title and place of each lead, and the counts are worked out from the results", async () => {
    const { readRunScanLeads } = await import("../../src/shared/scan-leads");
    const block = readRunScanLeads({ scan_id: "scan-1", counts: { confirmed: 99 }, leads: [
      { id: "a", result: "confirmed", reason: "proven", title: "SQLi", severity: "high", file: "src/a.ts", line: 4, findings: [{ id: "F001", title: "SQLi live", endpoint: "GET /x" }] },
      { id: "b", result: "not-reproduced", reason: "tried" }, { id: "c", result: "not-tested", reason: "" }, { id: "d", result: "nonsense" },
    ] });
    expect(block).toMatchObject({ scanId: "scan-1", counts: { confirmed: 1, "not-reproduced": 1, "not-tested": 1 } });  // never the counts the file claims
    expect(block!.leads.map(lead => lead.id)).toEqual(["a", "b", "c"]);
    expect(block!.leads[0]).toMatchObject({ title: "SQLi", severity: "high", file: "src/a.ts", line: 4 });
    expect(block!.leads[1]).not.toHaveProperty("title");
    for (const raw of [undefined, null, "x", {}, { leads: [] }, { leads: [{ id: "x", result: "fixed" }] }]) expect(readRunScanLeads(raw)).toBeUndefined();
  });
});
