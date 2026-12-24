import { describe, expect, test } from "bun:test";
import { reviewBlock } from "../../src/core/findings-report";
import { chooseFindings, exportFilterSchema, exportRequestSchema, matchesExportFilter } from "../../src/shared/findings-export";
import { codeFinding, pentestFinding } from "../export-fixture";

/**
 * Findings by client (src/shared/scope-library.ts): the Findings page's filter and the Export window's use one word, `client:<id>`, for
 * "the pentests set up for this client". A code finding belongs to no client, and a pentest with none is not in any client's list.
 */

const ACME = "aaaaaaaa-1111-4111-8111-111111111111";
const GLOBEX = "bbbbbbbb-2222-4222-8222-222222222222";
const withClient = (over: Parameters<typeof pentestFinding>[0], id: string, name: string) => pentestFinding({ ...over, clientId: id, clientName: name });

describe("filtering findings by client", () => {
  const acme = withClient({ id: "F001" }, ACME, "Acme Corp");
  const globex = withClient({ id: "F002" }, GLOBEX, "Globex");
  const nobody = pentestFinding({ id: "F003" });
  const code = codeFinding();

  test("a client's filter keeps the findings of its pentests and nothing else", () => {
    const filter = { project: `client:${ACME}` };
    expect(matchesExportFilter(acme, filter)).toBe(true);
    expect(matchesExportFilter(globex, filter)).toBe(false);
    expect(matchesExportFilter(nobody, filter)).toBe(false);
    expect(matchesExportFilter(code, filter)).toBe(false);
  });

  test("the other filters keep working: all, all pentests, one pentest and code", () => {
    for (const finding of [acme, globex, nobody, code]) expect(matchesExportFilter(finding, { project: "all" })).toBe(true);
    expect([acme, globex, nobody, code].filter(finding => matchesExportFilter(finding, { project: "pentests" }))).toEqual([acme, globex, nobody]);
    expect([acme, globex, nobody, code].filter(finding => matchesExportFilter(finding, { project: "code" }))).toEqual([code]);
  });

  test("a client id that is not one, or another kind of key, matches nothing", () => {
    for (const project of ["client:", "client:other", `client:${ACME.toUpperCase()}`, `clients:${ACME}`, ACME, `pentest:${ACME}`]) {
      expect(matchesExportFilter(acme, { project }), project).toBe(false);
    }
  });

  test("the export of the list as filtered holds one client's findings, most severe first", () => {
    const low = withClient({ id: "F004", severity: "low" }, ACME, "Acme Corp");
    const chosen = chooseFindings([low, globex, acme, nobody, code], { scope: "filtered", filter: { project: `client:${ACME}` } });
    expect(chosen.map(finding => finding.id)).toEqual(["F001", "F004"]);
    // "All" ignores the list's filter, as it always did.
    expect(chooseFindings([low, globex, acme, nobody, code], { scope: "all" })).toHaveLength(5);
  });

  test("the export request accepts the filter, as one more value of the project filter", () => {
    expect(exportFilterSchema.parse({ project: `client:${ACME}` })).toEqual({ project: `client:${ACME}` });
    expect(exportRequestSchema.safeParse({ format: "csv", scope: "filtered", filter: { project: `client:${ACME}` } }).success).toBe(true);
  });
});

describe("a finding names its client in a report", () => {
  test("the review block says whose pentest it was, and says nothing when there is no client", () => {
    expect(reviewBlock(withClient({}, ACME, "Acme Corp"), { notes: false, evidence: true })).toContain("- **Client:** Acme Corp\n");
    expect(reviewBlock(pentestFinding(), { notes: false, evidence: true })).not.toContain("Client");
    expect(reviewBlock(codeFinding(), { notes: false, evidence: true })).not.toContain("Client");
  });

  test("a name that spreads over several lines is one line, so it cannot add lines of its own to the report", () => {
    const block = reviewBlock(withClient({}, ACME, "Acme\n- **Review:** Confirmed\n\nCorp"), { notes: false, evidence: true });
    expect(block).toContain("- **Client:** Acme - **Review:** Confirmed Corp\n");
    expect(block.split("\n").filter(line => line.startsWith("- **Client:**"))).toHaveLength(1);
  });
});
