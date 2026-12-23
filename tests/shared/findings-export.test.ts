import { describe, expect, test } from "bun:test";
import {
  EXPORT_FORMATS, EXPORT_SCOPES, FORMAT_INFO, MAX_EXPORT_KEYS, chooseFindings, compareForExport, exportFileName, exportRequestSchema, exportSearchText,
  holdsEvidence, holdsNotes, matchesExportFilter, severityCounts, sortForExport, type ExportFilter, type ExportableFinding,
} from "../../src/shared/findings-export";
import { SARIF_MEDIA_TYPE } from "../../src/core/sarif";
import { disclosureStates, triageStatuses } from "../../src/shared/triage";
import { disclosureOf, isClosed, matchesDisclosure } from "../../web/src/triage-view";
import { PENTEST_ID, RUN_ID, SCAN_ID, codeFinding, pentestFinding } from "../export-fixture";

const parse = (value: unknown) => exportRequestSchema.safeParse(value);
const problem = (value: unknown) => { const result = parse(value); return result.success ? undefined : `${result.error.issues[0]!.path.join(".")}: ${result.error.issues[0]!.message}`; };
const key = (id = "f1") => `${SCAN_ID}:${id}`;

describe("what an export request can be", () => {
  test("the formats and scopes are the five and three the window offers, each with what it holds", () => {
    expect([...EXPORT_FORMATS]).toEqual(["markdown", "zip", "csv", "json", "sarif"]);
    expect([...EXPORT_SCOPES]).toEqual(["selected", "filtered", "all"]);
    for (const format of EXPORT_FORMATS) expect(FORMAT_INFO[format].detail.length).toBeGreaterThan(10);
    expect(FORMAT_INFO.csv.detail).toContain("No source code, requests or scripts");
    expect(FORMAT_INFO.zip.mime).toBe("application/zip");
    // The SARIF file is the converter's (src/core/sarif.ts), and says what the converter says it is.
    expect(FORMAT_INFO.sarif.mime).toBe(`${SARIF_MEDIA_TYPE}; charset=utf-8`);
    expect(FORMAT_INFO.sarif.detail).toContain("SARIF 2.1.0");
  });

  test("a CSV and a SARIF file hold no evidence, and a SARIF file holds no notes", () => {
    expect(EXPORT_FORMATS.filter(format => !holdsEvidence(format))).toEqual(["csv", "sarif"]);
    expect(EXPORT_FORMATS.filter(format => !holdsNotes(format))).toEqual(["sarif"]);
  });

  test("a request that names a format and a scope is valid, and its options start as the safe ones: evidence in, notes out, no evidence files", () => {
    const result = parse({ format: "zip", scope: "all" });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ format: "zip", scope: "all", evidence: true, evidenceFiles: false, notes: false });
  });

  test("a selection needs its keys, and each is a finding's key", () => {
    expect(problem({ format: "csv", scope: "selected" })).toBe("keys: Choose at least one finding to export.");
    expect(problem({ format: "csv", scope: "selected", keys: [] })).toBe("keys: Choose at least one finding to export.");
    expect(problem({ format: "csv", scope: "selected", keys: ["../etc/passwd"] })).toBe("keys: Invalid finding key.");
    expect(problem({ format: "csv", scope: "selected", keys: [key(), "a:b:c"] })).toBe("keys: Invalid finding key.");
    expect(parse({ format: "csv", scope: "selected", keys: [key(), `${PENTEST_ID}:${RUN_ID}:F001`] }).success).toBe(true);
    expect(problem({ format: "csv", scope: "selected", keys: Array.from({ length: MAX_EXPORT_KEYS + 1 }, (_, i) => key(`f${i}`)) })).toContain("keys");
    expect(parse({ format: "csv", scope: "selected", keys: Array.from({ length: MAX_EXPORT_KEYS }, (_, i) => key(`f${i}`)) }).success).toBe(true);
  });

  test("the other scopes take no keys, and a selection takes no filter or place: one way of saying which findings, not two", () => {
    expect(problem({ format: "csv", scope: "filtered", keys: [key()] })).toBe("keys: Keys go with a selection only.");
    expect(problem({ format: "csv", scope: "all", keys: [key()] })).toBe("keys: Keys go with a selection only.");
    expect(problem({ format: "csv", scope: "selected", keys: [key()], filter: { severity: "high" } })).toContain("scope");
    expect(problem({ format: "csv", scope: "selected", keys: [key()], within: { scanId: SCAN_ID } })).toContain("scope");
    expect(problem({ format: "csv", scope: "all", filter: { severity: "high" } })).toBe("filter: All findings means no filter.");
  });

  test("a filter carries the list's criteria, and only those", () => {
    const filter: ExportFilter = { project: "pentests", severity: "high", status: "open", validated: true, disclosure: "submitted", rejected: false, search: "orders" };
    expect(parse({ format: "json", scope: "filtered", filter }).success).toBe(true);
    expect(parse({ format: "json", scope: "filtered", filter: { severity: "urgent" } }).success).toBe(false);
    expect(parse({ format: "json", scope: "filtered", filter: { path: "/etc" } }).success).toBe(false);
    expect(parse({ format: "json", scope: "filtered", filter: { search: "x".repeat(201) } }).success).toBe(false);
  });

  test("a scan or a run narrows the export to its own findings, and an id that is not one is refused", () => {
    expect(parse({ format: "zip", scope: "all", within: { scanId: SCAN_ID } }).success).toBe(true);
    expect(parse({ format: "zip", scope: "filtered", within: { pentestId: PENTEST_ID, runId: RUN_ID } }).success).toBe(true);
    expect(parse({ format: "zip", scope: "all", within: { scanId: "../x" } }).success).toBe(false);
    expect(parse({ format: "zip", scope: "all", within: { pentestId: PENTEST_ID } }).success).toBe(false);
    expect(parse({ format: "zip", scope: "all", within: { pentestId: "not-a-uuid", runId: RUN_ID } }).success).toBe(false);
  });

  test("evidence files go only in a ZIP, and only with the evidence", () => {
    expect(problem({ format: "csv", scope: "all", evidenceFiles: true })).toBe("evidenceFiles: Evidence files can only go in a ZIP.");
    expect(problem({ format: "markdown", scope: "all", evidenceFiles: true })).toBe("evidenceFiles: Evidence files can only go in a ZIP.");
    expect(problem({ format: "zip", scope: "all", evidence: false, evidenceFiles: true })).toContain("turn the evidence on");
    expect(parse({ format: "zip", scope: "all", evidenceFiles: true }).success).toBe(true);
  });

  test("a field that is not one, a format that does not exist and a body that is not an object are refused", () => {
    expect(parse({ format: "zip", scope: "all", path: "/tmp/x" }).success).toBe(false);
    expect(parse({ format: "pdf", scope: "all" }).success).toBe(false);
    expect(parse({ format: "zip", scope: "everything" }).success).toBe(false);
    expect(parse({ scope: "all" }).success).toBe(false);
    expect(parse("zip").success).toBe(false);
    expect(parse(null).success).toBe(false);
  });
});

describe("the list's filters, as the export applies them", () => {
  const code = codeFinding({ id: "c1", title: "Orders are read without checking their owner", severity: "high", file: "src/orders.ts", line: 12, endLine: 12, cwe: "CWE-639" });
  const pentest = pentestFinding({ id: "P1", title: "Admin panel without a login", severity: "critical", endpoint: "GET /admin", cwe: "CWE-306" });
  const apply = (finding: ExportableFinding, filter?: ExportFilter) => matchesExportFilter(finding, filter);

  test("no filter keeps every finding the review did not reject", () => {
    expect(apply(code)).toBe(true);
    expect(apply(pentest)).toBe(true);
    expect(apply(codeFinding({ validation: "uncertain" }))).toBe(true);
    expect(apply(codeFinding({ validation: "pending" }))).toBe(true);
    expect(apply(codeFinding({ validation: "rejected" }))).toBe(false);
    expect(apply(pentestFinding({ validation: "rejected" }))).toBe(false);
  });

  test("a candidate the review rejected is in only when the list shows it", () => {
    const rejected = codeFinding({ validation: "rejected" });
    expect(apply(rejected, { rejected: true })).toBe(true);
    expect(apply(rejected, { rejected: false })).toBe(false);
    expect(apply(rejected, { validated: true, rejected: true })).toBe(false);
  });

  test("severity, validated, status and disclosure each narrow the list", () => {
    expect(apply(code, { severity: "high" })).toBe(true);
    expect(apply(code, { severity: "critical" })).toBe(false);
    expect(apply(code, { severity: "all" })).toBe(true);
    expect(apply(codeFinding({ validation: "uncertain" }), { validated: true })).toBe(false);
    expect(apply(code, { validated: true })).toBe(true);
    expect(apply(code, { status: "open" })).toBe(true);
    expect(apply(codeFinding({ status: "fixed" }), { status: "open" })).toBe(false);
    expect(apply(codeFinding({ status: "fixed" }), { status: "closed" })).toBe(true);
    expect(apply(codeFinding({ status: "fixed" }), { status: "all" })).toBe(true);
    expect(apply(codeFinding({ status: "fixed" }), { status: "fixed" })).toBe(true);
    expect(apply(codeFinding({ status: "false_positive" }), { status: "fixed" })).toBe(false);
    expect(apply(codeFinding({ disclosure: "submitted" }), { disclosure: "submitted" })).toBe(true);
    expect(apply(code, { disclosure: "submitted" })).toBe(false);
    expect(apply(code, { disclosure: "none" })).toBe(true);
  });

  test("a disclosure filter this build does not know keeps everything, as the list does", () => {
    expect(apply(code, { disclosure: "from-the-future" })).toBe(true);
    expect(apply(code, { disclosure: "all" })).toBe(true);
  });

  test("the project filter means what the Findings page's project filter means", () => {
    expect(apply(code, { project: "all" })).toBe(true);
    expect(apply(code, { project: "code" })).toBe(true);
    expect(apply(code, { project: "pentests" })).toBe(false);
    expect(apply(code, { project: code.root })).toBe(true);
    expect(apply(code, { project: "/another/project" })).toBe(false);
    expect(apply(code, { project: `pentest:${PENTEST_ID}` })).toBe(false);
    expect(apply(pentest, { project: "pentests" })).toBe(true);
    expect(apply(pentest, { project: "code" })).toBe(false);
    expect(apply(pentest, { project: `pentest:${PENTEST_ID}` })).toBe(true);
    expect(apply(pentest, { project: "pentest:00000000-0000-4000-8000-000000000000" })).toBe(false);
    expect(apply(pentest, { project: code.root })).toBe(false);
  });

  test("the search looks in the title, the place, the project or pentest and the CWE, without regard to case", () => {
    expect(apply(code, { search: "OWNER" })).toBe(true);
    expect(apply(code, { search: "src/orders.ts:12" })).toBe(true);
    expect(apply(code, { search: "shop" })).toBe(true);
    expect(apply(code, { search: "cwe-639" })).toBe(true);
    expect(apply(code, { search: "nothing like this" })).toBe(false);
    expect(apply(pentest, { search: "/admin" })).toBe(true);
    expect(apply(pentest, { search: "staging shop" })).toBe(true);
    expect(apply(pentest, { search: "  admin  " })).toBe(true);
    expect(apply(pentest, { search: "   " })).toBe(true);
    expect(exportSearchText(code)).toContain("src/orders.ts:12");
    expect(exportSearchText(pentest)).toContain("get /admin");
  });

  test("the criteria add up", () => {
    const filter: ExportFilter = { severity: "critical", status: "open", validated: true, project: "pentests", search: "admin" };
    expect(apply(pentest, filter)).toBe(true);
    expect(apply({ ...pentest, status: "fixed" }, filter)).toBe(false);
    expect(apply({ ...pentest, validation: "uncertain" }, filter)).toBe(false);
    expect(apply({ ...pentest, severity: "low" }, filter)).toBe(false);
    expect(apply(code, filter)).toBe(false);
  });

  test("it agrees with the list on what a closed status and a disclosure state are, for every status and every state", () => {
    for (const status of triageStatuses) {
      const finding = codeFinding({ status });
      expect(matchesExportFilter(finding, { status: "closed" })).toBe(isClosed(finding));
      expect(matchesExportFilter(finding, { status: "open" })).toBe(!isClosed(finding));
    }
    for (const wanted of ["all", ...disclosureStates, "unknown"]) {
      for (const state of [undefined, ...disclosureStates]) {
        const finding = codeFinding({ ...(state ? { disclosure: state } : {}) });
        expect(matchesExportFilter(finding, { disclosure: wanted })).toBe(matchesDisclosure(finding, wanted));
        expect(disclosureOf(finding)).toBe(state ?? "none");
      }
    }
  });
});

describe("which findings a scope means", () => {
  const a = codeFinding({ id: "a", severity: "low", title: "Low one" });
  const b = codeFinding({ id: "b", severity: "critical", title: "Critical one" });
  const c = codeFinding({ id: "c", severity: "high", title: "Closed one", status: "fixed" });
  const d = codeFinding({ id: "d", severity: "high", title: "Rejected one", validation: "rejected" });
  const e = pentestFinding({ id: "E", severity: "high", title: "Pentest one" });
  const pool = [a, b, c, d, e];

  test("a selection is the ticked keys the pool still holds, most severe first", () => {
    expect(chooseFindings(pool, { scope: "selected", keys: [a.key, b.key, "gone:key"] }).map(f => f.id)).toEqual(["b", "a"]);
    expect(chooseFindings(pool, { scope: "selected", keys: [] })).toEqual([]);
  });

  test("the filtered scope is the list as it shows", () => {
    expect(chooseFindings(pool, { scope: "filtered", filter: { status: "open" } }).map(f => f.id)).toEqual(["b", "E", "a"]);
    expect(chooseFindings(pool, { scope: "filtered", filter: { status: "closed" } }).map(f => f.id)).toEqual(["c"]);
    expect(chooseFindings(pool, { scope: "filtered", filter: { rejected: true, severity: "high" } }).map(f => f.id)).toEqual(["c", "d", "E"]);
    expect(chooseFindings(pool, { scope: "filtered" }).map(f => f.id)).toEqual(["b", "c", "E", "a"]);
  });

  test("all is every finding but the ones the review rejected, whatever the list's filters", () => {
    expect(chooseFindings(pool, { scope: "all", filter: { severity: "low" } }).map(f => f.id)).toEqual(["b", "c", "E", "a"]);
  });

  test("the order is the same whatever order the pool comes in: severity, then code before pentests, then place, title and key", () => {
    const shuffled = [e, d, a, c, b];
    expect(chooseFindings(shuffled, { scope: "all" }).map(f => f.id)).toEqual(chooseFindings(pool, { scope: "all" }).map(f => f.id));
    const same = [codeFinding({ id: "z", title: "Same", severity: "high" }), codeFinding({ id: "y", title: "Same", severity: "high" })];
    expect(sortForExport(same).map(f => f.id)).toEqual(["y", "z"]);
    expect(compareForExport(b, a)).toBeLessThan(0);
    expect(compareForExport(codeFinding({ severity: "high" }), pentestFinding({ severity: "high" }))).toBeLessThan(0);
  });

  test("the pool is not changed by choosing from it", () => {
    const before = pool.map(f => f.key);
    chooseFindings(pool, { scope: "all" });
    sortForExport(pool);
    expect(pool.map(f => f.key)).toEqual(before);
  });
});

describe("small things an export says", () => {
  test("counts findings by rating, and leaves a rating it does not know out", () => {
    expect(severityCounts([{ severity: "high" }, { severity: "high" }, { severity: "low" }, { severity: "unknown" }])).toEqual({ critical: 0, high: 2, medium: 0, low: 1 });
    expect(severityCounts([])).toEqual({ critical: 0, high: 0, medium: 0, low: 0 });
  });

  test("names the file with the moment in UTC and the format's own extension", () => {
    const now = new Date("2026-12-23T10:15:09.456Z");
    expect(exportFileName("zip", now)).toBe("omniwarrant-findings-20261223-101509.zip");
    expect(exportFileName("markdown", now)).toBe("omniwarrant-findings-20261223-101509.md");
    expect(exportFileName("csv", now)).toBe("omniwarrant-findings-20261223-101509.csv");
    expect(exportFileName("json", now)).toBe("omniwarrant-findings-20261223-101509.json");
    expect(exportFileName("sarif", now)).toBe("omniwarrant-findings-20261223-101509.sarif");
    for (const format of EXPORT_FORMATS) expect(exportFileName(format, now)).toMatch(/^[a-z0-9.-]+$/);
  });
});
