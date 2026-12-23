import { expect, test } from "bun:test";
import { runChatTool, type ChatActions } from "../src/core/chat-tools";
import type { FindingRecord } from "../src/shared/contracts";
import type { PentestFindingRecord } from "../src/shared/pentest";

/** What the Assistant reads of a finding: the level on the scale of 0 to 4 and the verification state, for a pentest finding only. */

const HASH = "0123456789abcdef".repeat(4);
const link = (exchange: string, role: string, run: string) => ({ exchange, role, run, method: "GET", url: "http://localhost/x", status: 200, request_sha256: HASH, response_sha256: HASH });
const pentest = (id: string, changes: Record<string, unknown> = {}) => ({
  id, title: `Finding ${id}`, severity: "high", endpoint: "GET /api/orders/{id}", cwe: "CWE-639", validation: "validated", key: `eng1:run1:${id}`, source: "pentest",
  engagementId: "eng1", engagementName: "Shop", runId: "run1", targetUrl: "http://localhost:1", status: "open", note: "", foundAt: "2026-01-01T00:00:00.000Z", ...changes,
}) as unknown as PentestFindingRecord;
const code = { id: "c1", title: "IDOR in orders", severity: "high", cwe: "CWE-639", file: "src/orders.ts", line: 12, endLine: 12, validation: "validated",
  key: "scan1:c1", scanId: "scan1", project: "demo", root: "/demo", status: "open", note: "", updatedAt: "", poc: { status: "written", script: "curl http://localhost/x" } } as unknown as FindingRecord;

function actions(...found: PentestFindingRecord[]) {
  return { listFindings: async () => [code], pentests: { findings: async () => found } } as unknown as ChatActions;
}
const args = { source: "all", project: "", severity: "all", status: "all", disclosure: "any", query: "", limit: 20 };

test("the Assistant is told the level and the state of a pentest finding, and a code scan's finding has neither", async () => {
  const proven = pentest("F1", {
    poc: { status: "proven" }, evidence_check: { request: { state: "found" }, response: { state: "found" } },
    linked_traffic: [link("x-0123456789", "proof", "attack"), link("x-abcdef0123", "control", "control")],
  });
  const result = await runChatTool(actions(proven, pentest("F2", { validation: "uncertain" }), pentest("F3", { poc: { status: "proven" } })), "list_findings", args);
  const findings = (result.result as { findings: Record<string, unknown>[] }).findings;
  const byTitle = Object.fromEntries(findings.map(item => [item.title, item]));
  expect(byTitle["Finding F1"]).toMatchObject({ evidenceLevel: 3, verification: "verified", proofBasis: "not recorded" });
  expect(byTitle["Finding F2"]).toMatchObject({ evidenceLevel: 0, verification: "blocked" });
  expect(byTitle["Finding F3"]).toMatchObject({ evidenceLevel: 2, verification: "verified" });
  // A code scan reads source and runs nothing: its written proof of concept is never counted, and it has no level.
  expect(byTitle["IDOR in orders"]).toMatchObject({ source: "code", proofBasis: "static" });
  expect("evidenceLevel" in byTitle["IDOR in orders"]!).toBe(false);
  expect("verification" in byTitle["IDOR in orders"]!).toBe(false);
});

test("a pentest finding whose record does not place it says so instead of guessing", async () => {
  const result = await runChatTool(actions(pentest("F9", { validation: "uncertain" }), pentest("F8", { validation: "bogus" })), "list_findings", { ...args, source: "pentest" });
  const findings = (result.result as { findings: Record<string, unknown>[] }).findings;
  expect(findings.find(item => item.title === "Finding F8")).toMatchObject({ evidenceLevel: "not recorded", verification: "not recorded" });
});
