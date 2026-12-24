import { describe, expect, test } from "bun:test";
import { readRunScanLeads } from "../../src/shared/scan-leads";
import { leadRows, leadsSummary } from "../../web/src/pages/pentests/run-scan-leads";

/** What the run's page says of the scan findings it was given as leads. The page is not rendered by the suite; these are its rules. */

const block = readRunScanLeads({ scan_id: "scan-1", leads: [
  { id: "a", result: "confirmed", reason: "proven on the target: F002", title: "SQL injection in search", severity: "critical", file: "src/search.ts", line: 42, findings: [{ id: "F002", title: "SQLi", endpoint: "GET /api/search" }] },
  { id: "b", result: "not-reproduced", reason: "a worker tried it with 31 commands and the target did not show the effect", title: "Open redirect", severity: "low", file: "src/go.ts" },
  { id: "c", result: "not-tested", reason: "no worker took it before the run ended" },
] })!;

describe("the leads of a run", () => {
  test("each row names the lead, says where it is in the code, and what became of it", () => {
    expect(leadRows(block)).toEqual([
      { id: "a", title: "SQL injection in search", severity: "critical", place: "src/search.ts:42", result: "confirmed", pill: "Confirmed", tone: "good", reason: "proven on the target: F002", proofs: [{ id: "F002", title: "SQLi" }] },
      { id: "b", title: "Open redirect", severity: "low", place: "src/go.ts", result: "not-reproduced", pill: "Not reproduced", tone: "muted", reason: "a worker tried it with 31 commands and the target did not show the effect", proofs: [] },
      { id: "c", title: "c", severity: "", place: "", result: "not-tested", pill: "Not tested", tone: "muted", reason: "no worker took it before the run ended", proofs: [] },
    ]);
  });

  test("the summary counts each way a lead ended, and is right for one", () => {
    expect(leadsSummary(block)).toBe("3 findings of a code scan: 1 confirmed on the target, 1 not reproduced, 1 not tested");
    const one = readRunScanLeads({ leads: [{ id: "a", result: "confirmed", reason: "" }] })!;
    expect(leadsSummary(one)).toBe("1 finding of a code scan: 1 confirmed on the target, 0 not reproduced, 0 not tested");
  });
});
