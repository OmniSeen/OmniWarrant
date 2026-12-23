import { expect, test } from "bun:test";
import { cweChipView } from "../../web/src/cwe-chip";
import { cweInfo } from "../../src/core/knowledge";
import { findingMarkdown, pentestFindingMarkdown } from "../../web/src/agent-markdown";

test("a CWE the catalogue knows shows its number and name and opens MITRE's page", () => {
  expect(cweChipView("CWE-639", cweInfo("CWE-639"))).toEqual({
    label: "CWE-639", name: "Authorization Bypass Through User-Controlled Key", href: "https://cwe.mitre.org/data/definitions/639.html", tone: "link", tooltip: "Open CWE-639 on cwe.mitre.org",
  });
});

test("a real CWE without a name here still opens MITRE's page, and says why it has no name", () => {
  const view = cweChipView("CWE-264", cweInfo("CWE-264"));
  expect(view).toMatchObject({ label: "CWE-264", href: "https://cwe.mitre.org/data/definitions/264.html", tone: "link" });
  expect(view.name).toBeUndefined();
  expect(view.tooltip).toContain("no name");
});

test("a number that is not a CWE is shown as not valid and links nowhere", () => {
  const fresh = cweChipView("CWE-0", cweInfo("CWE-0", "CWE-424242"));
  expect(fresh).toMatchObject({ label: "No valid CWE", tone: "warn" });
  expect(fresh.href).toBeUndefined();
  expect(fresh.tooltip).toBe("CWE-424242 is not a CWE in OmniWarrant's catalogue, so it is not shown as one.");
  // A finding saved before the check keeps its number on the chip, flagged.
  const old = cweChipView("CWE-424242", cweInfo("CWE-424242"));
  expect(old).toMatchObject({ label: "CWE-424242", name: "not in the CWE catalogue", tone: "warn" });
  expect(old.href).toBeUndefined();
});

test("a finding with no CWE, or one the server did not describe, keeps a plain chip", () => {
  expect(cweChipView("CWE-0", cweInfo("CWE-0"))).toMatchObject({ label: "No CWE", tone: "plain" });
  const undescribed = cweChipView("CWE-639", undefined);
  expect(undescribed).toMatchObject({ label: "CWE-639", tone: "plain" });
  expect(undescribed.href).toBeUndefined();
});

test("the chip never links to an address the finding supplied", () => {
  // Even a record whose info was tampered with in transit has a link only when the status says the catalogue accepted the number.
  const hostile = { id: "CWE-0", status: "unrecognised" as const, claimed: "CWE-1", url: "https://evil.example/" };
  expect(cweChipView("CWE-0", hostile).href).toBeUndefined();
  expect(cweChipView("CWE-0", { id: "CWE-0", status: "none", url: "https://evil.example/" }).href).toBeUndefined();
});

test("the copy for an agent names the CWE only when the catalogue did", () => {
  const code = { title: "t", severity: "high", cwe: "CWE-639", file: "a.ts", line: 1, endLine: 1, summary: "s", impact: "", evidence: "", dataFlow: "", remediation: "" } as never;
  expect(findingMarkdown({ ...(code as object), cweInfo: cweInfo("CWE-639") } as never)).toContain("**Category:** CWE-639: Authorization Bypass Through User-Controlled Key\n");
  expect(findingMarkdown({ ...(code as object), cweInfo: cweInfo("CWE-0", "CWE-424242"), cwe: "CWE-0" } as never)).toContain("**Category:** CWE-0\n");
  expect(findingMarkdown(code)).toContain("**Category:** CWE-639\n");
  const pentest = { title: "t", severity: "high", vulnerability_class: "idor", endpoint: "GET /x", targetUrl: "https://x", cwe: "CWE-613", cweInfo: cweInfo("CWE-613"), impact: "", steps: "", request_evidence: "", response_evidence: "", remediation: "" } as never;
  expect(pentestFindingMarkdown(pentest)).toContain("**Category:** CWE-613 (idor)\n");
});
