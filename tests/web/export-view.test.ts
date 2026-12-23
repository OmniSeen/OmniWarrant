import { describe, expect, test } from "bun:test";
import { EXPORT_FORMATS, EXPORT_SCOPES, MAX_EXPORT_KEYS, exportRequestSchema, type ExportFilter, type ExportWithin } from "../../src/shared/findings-export";
import {
  chosenIn, countFrom, emptyDraft, exportNotices, exportProblem, exportRequest, exportSummary, fileNameFrom, filterFromParams, findingsCount, formatOptions, notesFrom,
  optionState, savedMessage, scopeCounts, scopeOptions, startScope, type ExportDraft,
} from "../../web/src/export-view";
import { PENTEST_ID, RUN_ID, SCAN_ID, codeFinding, pentestFinding } from "../export-fixture";

const params = (query: string) => new URLSearchParams(query);

describe("the list's filters, read from the address", () => {
  test("an address that says nothing is the page's own starting list: open findings on the Findings page, all of them on a scan's", () => {
    expect(filterFromParams(params(""), "open")).toEqual({ status: "open" });
    expect(filterFromParams(params(""), "all")).toEqual({ status: "all" });
  });

  test("reads the filters the list keeps in the address, under the names it gives them", () => {
    const filter = filterFromParams(params("project=pentests&severity=high&state=closed&validated=1&disclosure=submitted&rejected=1&search=%20orders%20"), "open");
    expect(filter).toEqual({ project: "pentests", severity: "high", status: "closed", validated: true, disclosure: "submitted", rejected: true, search: "orders" });
  });

  test("a value the list would not take is the list's default, and a filter that is off says nothing", () => {
    expect(filterFromParams(params("state=nonsense&severity=urgent&project=all&disclosure=all&validated=0&rejected=0&search=%20%20"), "open")).toEqual({ status: "open" });
    expect(filterFromParams(params("state=all"), "open")).toEqual({ status: "all" });
    expect(filterFromParams(params(`search=${"x".repeat(500)}`), "all").search).toHaveLength(200);
  });

  test("whatever the address says, what comes out is something the server accepts", () => {
    for (const query of ["", "project=/home/ana/shop&severity=low&state=open", "disclosure=from-the-future", "search=a%00b", "severity=critical&validated=1&rejected=1"]) {
      expect(exportRequestSchema.safeParse({ format: "csv", scope: "filtered", filter: filterFromParams(params(query), "open") }).success).toBe(true);
    }
  });
});

describe("what each choice means", () => {
  const pool = [
    codeFinding({ id: "a", severity: "low" }), codeFinding({ id: "b", severity: "critical", status: "fixed" }), codeFinding({ id: "c", validation: "rejected" }),
    pentestFinding({ id: "P1" }), pentestFinding({ id: "P2", severity: "medium" }),
  ];

  test("counts the ticked findings, the list as it shows, and everything the review did not reject", () => {
    expect(scopeCounts(pool, [pool[0]!.key], { status: "open" })).toEqual({ selected: 1, filtered: 3, all: 4 });
    expect(scopeCounts(pool, [], { status: "all" })).toEqual({ selected: 0, filtered: 4, all: 4 });
    expect(scopeCounts(pool, [], { status: "all", rejected: true })).toEqual({ selected: 0, filtered: 5, all: 4 });
    expect(scopeCounts(pool, [], { status: "open", severity: "critical" })).toEqual({ selected: 0, filtered: 1, all: 4 });
    expect(scopeCounts(pool, [], { status: "closed", severity: "low" })).toEqual({ selected: 0, filtered: 0, all: 4 });
    expect(scopeCounts([], [], { status: "open" })).toEqual({ selected: 0, filtered: 0, all: 0 });
  });

  test("starts on the ticked findings, else on the list as it shows, else on everything; a page about one scan or run starts on everything", () => {
    expect(startScope({ selected: 2, filtered: 5, all: 9 })).toBe("selected");
    expect(startScope({ selected: 0, filtered: 5, all: 9 })).toBe("filtered");
    expect(startScope({ selected: 0, filtered: 0, all: 9 })).toBe("all");
    expect(startScope({ selected: 0, filtered: 5, all: 9 }, "all")).toBe("all");
    expect(startScope({ selected: 2, filtered: 5, all: 9 }, "all")).toBe("selected");
  });

  test("offers a selection only when something is ticked, each choice with its number, in the words of the page", () => {
    expect(scopeOptions({ selected: 0, filtered: 3, all: 40 })).toEqual([
      { value: "filtered", label: "Findings in the list now (3)" }, { value: "all", label: "All findings (40)" },
    ]);
    expect(scopeOptions({ selected: 2, filtered: 3, all: 1200 }, { filtered: "Findings of this run in the list", all: "All findings of this run" })).toEqual([
      { value: "selected", label: "Selected findings (2)" }, { value: "filtered", label: "Findings of this run in the list (3)" }, { value: "all", label: "All findings of this run (1,200)" },
    ]);
  });

  test("the findings a draft means are the ones the server will export, so the window's notices are about the right ones", () => {
    const filter: ExportFilter = { status: "open" };
    expect(chosenIn(pool, { scope: "selected" }, [pool[3]!.key], filter).map(f => f.id)).toEqual(["P1"]);
    expect(chosenIn(pool, { scope: "filtered" }, [], filter).map(f => f.id)).toEqual(["P1", "P2", "a"]);
    expect(chosenIn(pool, { scope: "all" }, [], filter).map(f => f.id)).toEqual(["b", "P1", "P2", "a"]);
  });

  test("a number of findings is said in the singular for one", () => {
    expect(findingsCount(1)).toBe("1 finding");
    expect(findingsCount(0)).toBe("0 findings");
    expect(findingsCount(1200)).toBe("1,200 findings");
  });
});

describe("what the options mean for a format", () => {
  const code = [codeFinding()], pentest = [pentestFinding()];

  test("a CSV holds no evidence whatever is asked, so the option is off and cannot be turned on", () => {
    const state = optionState(emptyDraft("all", "csv"), code);
    expect(state.evidence).toEqual({ on: false, disabled: true });
    expect(state.evidenceFiles).toEqual({ on: false, disabled: true });
    expect(state.notes).toEqual({ on: false, disabled: false });
    expect(optionState({ ...emptyDraft("all", "csv"), notes: true }, code).notes).toEqual({ on: true, disabled: false });
    expect(optionState(emptyDraft("all", "markdown"), code).evidence).toEqual({ on: true, disabled: false });
  });

  test("a SARIF file holds no evidence and no notes, so neither can be asked of it", () => {
    const state = optionState({ ...emptyDraft("all", "sarif"), notes: true }, [...code, ...pentest]);
    expect(state).toEqual({ evidence: { on: false, disabled: true }, evidenceFiles: { on: false, disabled: true }, notes: { on: false, disabled: true } });
    expect(exportRequest({ ...emptyDraft("all", "sarif"), notes: true, evidenceFiles: true }, { selected: [], filter: { status: "open" } }, pentest)).toMatchObject({ format: "sarif", evidence: true, evidenceFiles: false, notes: false });
  });

  test("evidence files are a ZIP's, with the evidence on and a pentest finding among the chosen", () => {
    const zip: ExportDraft = { ...emptyDraft("all", "zip"), evidenceFiles: true };
    expect(optionState(zip, pentest).evidenceFiles).toEqual({ on: true, disabled: false });
    expect(optionState(zip, code).evidenceFiles).toEqual({ on: false, disabled: true });
    expect(optionState(zip, [...code, ...pentest]).evidenceFiles.on).toBe(true);
    expect(optionState({ ...zip, evidence: false }, pentest).evidenceFiles).toEqual({ on: false, disabled: true });
    expect(optionState({ ...zip, format: "json" }, pentest).evidenceFiles).toEqual({ on: false, disabled: true });
    expect(optionState({ ...emptyDraft("all", "zip") }, pentest).evidenceFiles).toEqual({ on: false, disabled: false });
  });

  test("a window starts with the evidence in, the notes out and no evidence files, as the server's defaults do", () => {
    expect(emptyDraft("filtered")).toEqual({ scope: "filtered", format: "zip", evidence: true, evidenceFiles: false, notes: false });
    expect(exportRequestSchema.parse({ format: "zip", scope: "filtered" })).toMatchObject({ evidence: true, evidenceFiles: false, notes: false });
  });

  test("offers the four formats in the order the server names them", () => {
    expect(formatOptions().map(option => option.value)).toEqual([...EXPORT_FORMATS]);
    expect(formatOptions().map(option => option.label)).toEqual(["Markdown", "ZIP", "CSV", "JSON", "SARIF"]);
  });
});

describe("what stops the button", () => {
  test("nothing to export, said for the choice that was made", () => {
    expect(exportProblem(emptyDraft("selected"), { selected: 0, filtered: 3, all: 3 })).toBe("Select at least one finding.");
    expect(exportProblem(emptyDraft("filtered"), { selected: 0, filtered: 0, all: 3 })).toBe("No finding matches. Change the filters, or choose All findings.");
    expect(exportProblem(emptyDraft("all"), { selected: 0, filtered: 0, all: 0 })).toBe("No finding matches. Change the filters, or choose All findings.");
  });

  test("a selection larger than a request can name", () => {
    expect(exportProblem(emptyDraft("selected"), { selected: MAX_EXPORT_KEYS + 1, filtered: 0, all: 0 })).toContain(`at most ${MAX_EXPORT_KEYS}`);
    expect(exportProblem(emptyDraft("selected"), { selected: MAX_EXPORT_KEYS, filtered: 0, all: 0 })).toBeUndefined();
    expect(exportProblem(emptyDraft("all"), { selected: 0, filtered: 0, all: 5000 })).toBeUndefined();
  });
});

describe("what is sent", () => {
  const filter: ExportFilter = { status: "open", severity: "high" };
  const keys = [`${SCAN_ID}:a`, `${PENTEST_ID}:${RUN_ID}:F001`];
  const pentest = [pentestFinding()], code = [codeFinding()];

  test("a selection goes as its keys, the list as its filters, and everything as nothing more", () => {
    expect(exportRequest(emptyDraft("selected"), { selected: keys, filter }, code)).toEqual({ format: "zip", scope: "selected", keys, evidence: true, evidenceFiles: false, notes: false });
    expect(exportRequest(emptyDraft("filtered"), { selected: keys, filter }, code)).toEqual({ format: "zip", scope: "filtered", filter, evidence: true, evidenceFiles: false, notes: false });
    expect(exportRequest(emptyDraft("all"), { selected: keys, filter }, code)).toEqual({ format: "zip", scope: "all", evidence: true, evidenceFiles: false, notes: false });
  });

  test("a scan's or a run's page says whose findings, except for a selection, which is named by its keys", () => {
    const within: ExportWithin = { pentestId: PENTEST_ID, runId: RUN_ID };
    expect(exportRequest(emptyDraft("filtered"), { selected: [], filter, within }, pentest)).toMatchObject({ scope: "filtered", filter, within });
    expect(exportRequest(emptyDraft("all"), { selected: [], filter, within }, pentest)).toMatchObject({ scope: "all", within });
    expect(exportRequest(emptyDraft("selected"), { selected: keys, filter, within }, pentest)).not.toHaveProperty("within");
  });

  test("an option the window does not offer is not asked for", () => {
    const asked = exportRequest({ ...emptyDraft("all", "csv"), evidenceFiles: true }, { selected: [], filter }, pentest);
    expect(asked).toMatchObject({ format: "csv", evidenceFiles: false });
    expect(exportRequest({ ...emptyDraft("all", "zip"), evidenceFiles: true }, { selected: [], filter }, code)).toMatchObject({ evidenceFiles: false });
    expect(exportRequest({ ...emptyDraft("all", "zip"), evidenceFiles: true }, { selected: [], filter }, pentest)).toMatchObject({ evidenceFiles: true });
    expect(exportRequest({ ...emptyDraft("all", "zip"), evidence: false, evidenceFiles: true }, { selected: [], filter }, pentest)).toMatchObject({ evidence: false, evidenceFiles: false });
    expect(exportRequest({ ...emptyDraft("all", "json"), notes: true }, { selected: [], filter }, code)).toMatchObject({ notes: true });
  });

  test("every request the window can make is one the server accepts", () => {
    const within: ExportWithin[] = [{ scanId: SCAN_ID }, { pentestId: PENTEST_ID, runId: RUN_ID }];
    let made = 0;
    for (const scope of EXPORT_SCOPES) for (const format of EXPORT_FORMATS) for (const evidence of [true, false]) for (const evidenceFiles of [true, false]) for (const notes of [true, false]) {
      for (const place of [undefined, ...within]) for (const chosen of [code, pentest, [...code, ...pentest]]) {
        const request = exportRequest({ scope, format, evidence, evidenceFiles, notes }, { selected: keys, filter, ...(place ? { within: place } : {}) }, chosen);
        const result = exportRequestSchema.safeParse(request);
        expect({ request, problem: result.success ? undefined : result.error.issues[0]?.message }).toEqual({ request, problem: undefined });
        made++;
      }
    }
    expect(made).toBe(3 * 5 * 2 * 2 * 2 * 3 * 3);
  });
});

describe("what the window says", () => {
  const code = [codeFinding()], pentest = [pentestFinding()];

  test("what will be made, for each format", () => {
    expect(exportSummary(emptyDraft("all", "markdown"), 3, code)).toBe("3 findings in one Markdown report.");
    expect(exportSummary({ ...emptyDraft("all", "markdown"), evidence: false }, 1, code)).toBe("1 finding in one Markdown report, as a summary.");
    expect(exportSummary(emptyDraft("all", "csv"), 2, code)).toBe("2 findings, one row each, in a CSV file for a spreadsheet.");
    expect(exportSummary(emptyDraft("all", "sarif"), 3, code)).toBe("3 findings, the ones the review confirmed, as a SARIF 2.1.0 file for GitHub code scanning or a CI tool.");
    expect(exportSummary({ ...emptyDraft("all", "json"), evidence: false }, 2, code)).toBe("2 findings in one JSON file, without their evidence.");
    expect(exportSummary(emptyDraft("all", "zip"), 4, code)).toBe("4 findings in a ZIP: a report, one Markdown file for each finding and a manifest with the SHA-256 of every file.");
    expect(exportSummary({ ...emptyDraft("all", "zip"), evidenceFiles: true }, 4, pentest)).toContain("and the requests and responses the runs kept as files");
  });

  test("always says what the masking can do and cannot; says that proofs of concept of code scans were not run when a code finding is chosen, and only then", () => {
    const withCode = exportNotices(code, emptyDraft("all", "markdown"));
    expect(withCode[0]).toContain("It cannot recognise every secret");
    expect(withCode).toContain("Proofs of concept of code scans were written from the source and were not run: the file says so.");
    expect(exportNotices(pentest, emptyDraft("all", "markdown"))).toHaveLength(1);
    expect(exportNotices(code, emptyDraft("all", "csv"))).toHaveLength(1);
    expect(exportNotices(code, emptyDraft("all", "sarif"))).toContain("Proofs of concept of code scans were written from the source and were not run: the file says so.");
    expect(exportNotices(pentest, { ...emptyDraft("all", "sarif"), notes: true })).toHaveLength(1);
    expect(exportNotices([], emptyDraft("all", "zip"))).toHaveLength(1);
    expect(exportNotices(pentest, { ...emptyDraft("all", "zip"), notes: true })).toContain("Your notes on the findings will be in the file.");
  });
});

describe("what comes back", () => {
  test("takes the name the server gave, when it is a plain one", () => {
    expect(fileNameFrom('attachment; filename="omniwarrant-findings-20261223-101509.zip"')).toBe("omniwarrant-findings-20261223-101509.zip");
    expect(fileNameFrom('attachment; filename="../../evil.sh"')).toBeUndefined();
    expect(fileNameFrom('attachment; filename=".hidden"')).toBeUndefined();
    expect(fileNameFrom('attachment; filename="a b.zip"')).toBeUndefined();
    expect(fileNameFrom("attachment")).toBeUndefined();
    expect(fileNameFrom(null)).toBeUndefined();
  });

  test("reads the count and the notes the server put in its headers", () => {
    expect(countFrom("12")).toBe(12);
    expect(countFrom("0")).toBe(0);
    for (const bad of [null, "", " ", "x", "-1", "1.5"]) expect(countFrom(bad)).toBeUndefined();
    expect(notesFrom(encodeURIComponent("1 linked request could not be read. Done."))).toBe("1 linked request could not be read. Done.");
    expect(notesFrom(null)).toBe("");
    expect(notesFrom("%E0%A4%A")).toBe("");
  });

  test("tells what was saved, and what could not be done", () => {
    expect(savedMessage("a.zip", 3, "")).toBe("Saved a.zip, with 3 findings.");
    expect(savedMessage("a.csv", 1, "Evidence files come from pentests: none here.")).toBe("Saved a.csv, with 1 finding. Evidence files come from pentests: none here.");
    expect(savedMessage("a.md", undefined, "")).toBe("Saved a.md.");
  });
});
