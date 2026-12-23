import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CountCheck, OccurrencePill, SweepBlock, SweepSection } from "../web/src/components/SweepBlock";
import { findingMarkdown } from "../web/src/agent-markdown";
import { printFindings, printScan } from "../src/cli/display";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import {
  DISPOSITION_LABELS, DISPOSITION_ORDER, mergePlaces, occurrenceLocation, occurrencePill, scanTally, sweepCounts, sweepRows, sweepSentence, sweepTotals, tallyLine, totalsLine,
} from "../src/shared/sweep";
import { sweepDispositions, type Finding, type Report, type Sweep, type SweepOccurrence } from "../src/harnesses/code-scanning/types";
import type { FindingRecord } from "../src/shared/contracts";

/** What a scan's page, its command line and a copied finding say about the sweep, and the count that checks it. */
const guard = { gate: "controlled", file: "carts.ts", line: 2, endLine: 2, code: "  requireOwner(user, id);" } as const;
const place = (file: string, disposition: SweepOccurrence["disposition"], extra: Partial<SweepOccurrence> = {}): SweepOccurrence =>
  ({ file, line: 2, endLine: 2, disposition, reason: `${file} reason.`, ...extra });
const sweepOf = (occurrences: SweepOccurrence[], extra: Partial<Sweep> = {}): Sweep =>
  ({ status: "swept", pattern: "A lookup by id without the owner", queries: ["findUnique("], occurrences, unreviewed: 0, outOfScope: 0, ...extra });
const finding = (id: string, extra: Partial<Finding> = {}): Finding => ({
  id, title: `Finding ${id}`, severity: "high", cwe: "CWE-639", file: `${id}.ts`, line: 3, endLine: 3, summary: "Summary.", evidence: "return db.findUnique(id);",
  dataFlow: "id to findUnique", impact: "Reads any record.", remediation: "Scope by owner.", validation: "validated", validationReason: "Confirmed.", ...extra,
});
const swept = sweepOf([place("carts.ts", "eliminated", { defense: guard }), place("invoices.ts", "finding", { findingId: "inv00000001" }), place("notes.ts", "downgraded")]);
const record = (extra: Partial<Finding> = {}): FindingRecord => ({ ...finding("orders0001", extra), key: "scan1:orders0001", scanId: "scan1", project: "p", root: "/p", status: "open", note: "", updatedAt: "" });
const reportOf = (findings: Finding[], tasks: { findingIds?: string[] }[] = []): Report => {
  const report = newReport("/p", "model");
  report.findings = findings;
  if (tasks.length) report.execution = { version: 1, workers: 1, steps: 1, context: "", paused: false, elapsed: 0, cached: 0, events: [], tasks: tasks.map((task, index) => ({ id: `t${index}`, role: "research", title: "t", scope: [], state: "complete", elapsed: 0, duration: 0, files: 0, results: [], trace: [], ...task })) };
  return report;
};
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

describe("the pill on a confirmed finding", () => {
  test("counts the other places, says 'occurrence' for one, and adds a plus when more matched than a sweep looks at", () => {
    expect(occurrencePill(sweepOf([]))).toMatchObject({ text: "0 occurrences", tone: "muted" });
    expect(occurrencePill(sweepOf([place("a.ts", "downgraded")]))).toMatchObject({ text: "1 occurrence" });
    expect(occurrencePill(swept)).toMatchObject({ text: "3 occurrences", tone: "warn" });
    expect(occurrencePill(sweepOf([place("a.ts", "downgraded")], { unreviewed: 4 }))).toMatchObject({ text: "1+ occurrences" });
  });

  test("is amber only when a place is a finding, so a sweep that found guards and gaps does not look like bad news", () => {
    expect(occurrencePill(sweepOf([place("a.ts", "eliminated", { defense: guard }), place("b.ts", "downgraded")]))!.tone).toBe("muted");
    expect(occurrencePill(sweepOf([place("a.ts", "finding")]))!.tone).toBe("warn");
  });

  test("is there for a finding that was swept, and not for one that was not or whose sweep did not run", () => {
    expect(occurrencePill(undefined)).toBeUndefined();
    expect(occurrencePill(sweepOf([], { status: "unavailable", reason: "The model did not return a usable sweep." }))).toBeUndefined();
  });

  test("explains itself: what the sweep searched for and what became of the places", () => {
    expect(occurrencePill(swept)!.hint).toContain("3 other places with the same pattern: 1 finding, 1 eliminated, 1 downgraded.");
    expect(occurrencePill(sweepOf([place("a.ts", "finding")], { unreviewed: 8, outOfScope: 2 }))!.hint).toContain("8 more not reviewed, to bound the cost; 2 places in tests and documentation left out");
    expect(sweepSentence(sweepOf([]))).toBe("No other place with the same pattern.");
  });

  test("renders as a badge that carries the hint", () => {
    const html = renderToStaticMarkup(createElement(OccurrencePill, { sweep: swept }));
    expect(html).toContain('class="fd-badge fd-badge-warn"');
    expect(text(html)).toBe("3 occurrences");
    expect(html).toContain("title=");
    expect(renderToStaticMarkup(createElement(OccurrencePill, { sweep: undefined }))).toBe("");
  });

  test("covers every disposition the harness records, in one order", () => {
    expect([...DISPOSITION_ORDER].sort()).toEqual([...sweepDispositions].sort());
    expect(Object.keys(DISPOSITION_LABELS).sort()).toEqual([...sweepDispositions].sort());
    expect(sweepCounts(swept)).toEqual({ finding: 1, eliminated: 1, downgraded: 1 });
    expect(occurrenceLocation({ file: "a.ts", line: 4, endLine: 4 })).toBe("a.ts:4");
    expect(occurrenceLocation({ file: "a.ts", line: 4, endLine: 9 })).toBe("a.ts:4-9");
  });
});

describe("the count that checks the scan", () => {
  test("confirmed, eliminated and downgraded add up to the candidates", () => {
    const tally = scanTally(reportOf([finding("a"), finding("b", { validation: "rejected" }), finding("c", { validation: "uncertain" }), finding("d", { validation: "uncertain" })]));
    expect(tally).toMatchObject({ candidates: 4, confirmed: 1, eliminated: 1, downgraded: 2, undecided: 0, merged: 0, places: 0, missing: [], balanced: true });
    expect(tallyLine(tally)).toBe("4 candidates = 1 confirmed + 1 eliminated + 2 downgraded");
    expect(tallyLine(scanTally(reportOf([finding("a")])))).toBe("1 candidate = 1 confirmed + 0 eliminated + 0 downgraded");
  });

  test("a report folded into another finding is still a candidate, with its own outcome", () => {
    const tally = scanTally(reportOf([finding("a", { duplicateReports: [finding("b", { validation: "uncertain" }), finding("c")] })]));
    expect(tally).toMatchObject({ candidates: 3, confirmed: 2, downgraded: 1, merged: 2, balanced: true });
  });

  test("a place that only a sweep looked at is a candidate too, once however many sweeps saw it, and a place held by a finding is not counted twice", () => {
    const first = finding("a", { sweep: swept });
    const second = finding("b", { sweep: sweepOf([place("carts.ts", "eliminated", { defense: guard }), place("other.ts", "downgraded")]) });
    const held = finding("inv00000001");
    const tally = scanTally(reportOf([first, second, held]));
    // Three findings; carts.ts and notes.ts and other.ts looked at by sweeps (carts.ts by two); invoices.ts is the finding.
    expect(tally).toMatchObject({ candidates: 6, confirmed: 3, eliminated: 1, downgraded: 2, places: 3, balanced: true });
    expect(tallyLine(tally)).toBe("6 candidates = 3 confirmed + 1 eliminated + 2 downgraded (3 of them places that only a sweep looked at)");
  });

  describe("places that share a line", () => {
    const at = (file: string, disposition: SweepOccurrence["disposition"], line: number, endLine = line) => place(file, disposition, { line, endLine });
    const sweeps = (...lists: SweepOccurrence[][]) => reportOf(lists.map((occurrences, index) => finding(`f${index}`, { cwe: `CWE-${index + 1}`, sweep: sweepOf(occurrences) })));

    test("are one place, whichever sweeps looked at them and however each drew its lines", () => {
      // Two sweeps for different defects judge the same lines, and each records its own range.
      const tally = scanTally(sweeps([at("z.ts", "eliminated", 10, 12)], [at("z.ts", "eliminated", 11)]));
      expect(tally).toMatchObject({ candidates: 3, confirmed: 2, eliminated: 1, downgraded: 0, places: 1, balanced: true });
      expect(tallyLine(tally)).toBe("3 candidates = 2 confirmed + 1 eliminated + 0 downgraded (1 of them places that only a sweep looked at)");
    });

    test("stand as the least settled of what the sweeps said, so a question one of them left open is not hidden by another's elimination", () => {
      expect(scanTally(sweeps([at("z.ts", "eliminated", 10, 12)], [at("z.ts", "downgraded", 11)]))).toMatchObject({ candidates: 3, eliminated: 0, downgraded: 1, places: 1 });
      // In either order.
      expect(scanTally(sweeps([at("z.ts", "downgraded", 11)], [at("z.ts", "eliminated", 10, 12)]))).toMatchObject({ candidates: 3, eliminated: 0, downgraded: 1, places: 1 });
    });

    test("are one place all along a chain of overlaps, in any order, and two places when only their neighbouring lines touch or they are in different files", () => {
      const chain = [at("z.ts", "eliminated", 19, 25), at("z.ts", "eliminated", 10, 12), at("z.ts", "eliminated", 12, 20)];
      expect(scanTally(sweeps(chain.slice(0, 1), chain.slice(1, 2), chain.slice(2)))).toMatchObject({ places: 1, eliminated: 1 });
      expect(scanTally(sweeps([at("z.ts", "eliminated", 10, 12)], [at("z.ts", "eliminated", 13, 14)]))).toMatchObject({ places: 2, eliminated: 2 });
      expect(scanTally(sweeps([at("z.ts", "eliminated", 10, 12)], [at("y.ts", "eliminated", 10, 12)]))).toMatchObject({ places: 2, eliminated: 2 });
    });

    test("are still counted once when a sweep that settled a place before gave the same range again", () => {
      expect(scanTally(sweeps([at("z.ts", "downgraded", 10, 12)], [at("z.ts", "downgraded", 10, 12)]))).toMatchObject({ candidates: 3, downgraded: 1, places: 1 });
    });

    test("are joined into the widest range, in file and line order, and what was passed in is left as it was", () => {
      const input = [at("b.ts", "downgraded", 5), at("a.ts", "eliminated", 20, 22), at("a.ts", "eliminated", 3, 6), at("a.ts", "eliminated", 5, 9)];
      const before = JSON.stringify(input);
      expect(mergePlaces(input).map(joined => `${joined.file}:${joined.line}-${joined.endLine} ${joined.disposition}`)).toEqual(["a.ts:3-9 eliminated", "a.ts:20-22 eliminated", "b.ts:5-5 downgraded"]);
      expect(JSON.stringify(input)).toBe(before);
      expect(mergePlaces([])).toEqual([]);
    });

    test("do not change what the sweeps recorded", () => {
      const report = sweeps([at("z.ts", "eliminated", 10, 12)], [at("z.ts", "downgraded", 11)]);
      const before = JSON.stringify(report);
      scanTally(report);
      expect(JSON.stringify(report)).toBe(before);
    });
  });

  test("a place that a finding came to hold after the sweep went by is that finding, and is not counted twice", () => {
    const guarded = sweepOf([place("carts.ts", "eliminated", { defense: guard })]);
    const hunter = finding("carts000001", { file: "carts.ts", line: 1, endLine: 4, validation: "uncertain" });
    expect(scanTally(reportOf([finding("a", { sweep: guarded }), hunter]))).toMatchObject({ candidates: 2, confirmed: 1, downgraded: 1, eliminated: 0, places: 0 });
    expect(scanTally(reportOf([finding("a", { sweep: guarded })]))).toMatchObject({ candidates: 2, confirmed: 1, eliminated: 1, places: 1 });
  });

  test("the sweep of a finding that is no longer confirmed adds no places", () => {
    expect(scanTally(reportOf([finding("a", { sweep: swept, validation: "uncertain" })]))).toMatchObject({ candidates: 1, places: 0 });
  });

  test("says what does not add up: candidates still waiting for a verdict", () => {
    const tally = scanTally(reportOf([finding("a"), finding("b", { validation: "pending" })]));
    expect(tally).toMatchObject({ candidates: 2, undecided: 1, balanced: false });
    expect(tallyLine(tally)).toBe("2 candidates = 1 confirmed + 0 eliminated + 0 downgraded + 1 undecided");
  });

  test("says what does not add up: a candidate that a hunter or a sweep filed and the report no longer holds", () => {
    const report = reportOf([finding("a")], [{ findingIds: ["a", "lost"] }, { findingIds: ["lost", "also"] }]);
    const tally = scanTally(report);
    expect(tally.missing.sort()).toEqual(["also", "lost"]);
    expect(tally.balanced).toBe(false);
    expect(tallyLine(tally)).toContain("2 candidates filed during the review are not in the report");
    // A candidate folded into another is not lost.
    expect(scanTally(reportOf([finding("a", { duplicateReports: [finding("b")] })], [{ findingIds: ["a", "b"] }])).balanced).toBe(true);
  });

  test("a scan saved before the ids were kept has nothing to check against, and is not called unbalanced for it", () => {
    expect(scanTally(reportOf([finding("a")])).balanced).toBe(true);
    expect(scanTally(reportOf([])).candidates).toBe(0);
  });

  test("renders as one line, and marks it when it does not add up", () => {
    const balanced = renderToStaticMarkup(createElement(CountCheck, { scan: reportOf([finding("a")]) }));
    expect(text(balanced)).toBe("Count check · 1 candidate = 1 confirmed + 0 eliminated + 0 downgraded.");
    expect(balanced).not.toContain("is-open");
    const open = renderToStaticMarkup(createElement(CountCheck, { scan: reportOf([finding("a", { validation: "pending" })]) }));
    expect(open).toContain("is-open");
    expect(renderToStaticMarkup(createElement(CountCheck, { scan: reportOf([]) }))).toBe("");
  });
});

describe("the sweeps of a scan", () => {
  test("lists the confirmed findings that were swept, the ones folded into another included, and adds them up", () => {
    const rows = sweepRows([finding("a", { sweep: swept, duplicateReports: [finding("b", { sweep: sweepOf([place("x.ts", "finding")], { unreviewed: 2, outOfScope: 1 }) }), finding("c", { validation: "uncertain", sweep: swept })] }), finding("d")]);
    expect(rows.map(row => row.finding.id)).toEqual(["a", "b"]);
    const totals = sweepTotals([...rows, { finding: finding("e"), sweep: sweepOf([], { status: "unavailable" }) }]);
    expect(totals).toMatchObject({ swept: 2, unavailable: 1, occurrences: 4, unreviewed: 2, outOfScope: 1, counts: { finding: 2, eliminated: 1, downgraded: 1 } });
    expect(totalsLine(totals)).toBe("2 findings swept · 4 other places: 2 findings, 1 eliminated, 1 downgraded · 2 more not reviewed · 1 finding not swept");
    expect(totalsLine(sweepTotals([{ finding: finding("a"), sweep: sweepOf([]) }]))).toBe("1 finding swept · 0 other places");
    expect(totalsLine(sweepTotals([]))).toBe("No confirmed finding has been swept.");
  });
});

describe("a finding's own view of its sweep", () => {
  const html = (finding: FindingRecord, hrefFor?: (key: string) => string) => renderToStaticMarkup(createElement(SweepSection, { finding, hrefFor }));

  test("shows what was searched for, each place with where it is and what became of it, and the code that stops an eliminated one", () => {
    const shown = text(html(record({ sweep: swept }), key => `#/scans/${key}`));
    expect(shown).toContain("Sweep");
    expect(shown).toContain("3 other places with the same pattern: 1 finding, 1 eliminated, 1 downgraded.");
    expect(shown).toContain("Looked for: A lookup by id without the owner");
    expect(shown).toContain("findUnique(");
    for (const expected of ["carts.ts:2", "invoices.ts:2", "notes.ts:2", "Eliminated", "Finding", "Downgraded", "carts.ts reason.", "notes.ts reason."]) expect(shown).toContain(expected);
    expect(shown).toContain("Code that stops it · Attacker-controlled");
    expect(shown).toContain("requireOwner(user, id);");
  });

  test("links a place to the finding that holds it, and only when it can", () => {
    const linked = html(record({ sweep: swept }), key => `#/scans/${key}`);
    expect(linked).toContain('href="#/scans/scan1:inv00000001"');
    expect(linked.match(/Open the finding/g)).toHaveLength(1);
    expect(html(record({ sweep: swept }))).not.toContain("Open the finding");
  });

  test("says when the sweep did not run, and shows nothing for a finding that was not swept or is not confirmed", () => {
    const unavailable = text(html(record({ sweep: sweepOf([], { status: "unavailable", pattern: "", queries: [], reason: "The model did not return a usable sweep." }) })));
    expect(unavailable).toContain("The model did not return a usable sweep.");
    expect(unavailable).not.toContain("Looked for");
    expect(html(record())).toBe("");
    expect(html(record({ sweep: swept, validation: "uncertain" }))).toBe("");
  });

  test("a sweep that found nothing says so", () => {
    expect(text(html(record({ sweep: sweepOf([]) })))).toContain("No other place with the same pattern.");
  });
});

describe("the block on a scan's page", () => {
  const scan = () => {
    const report = reportOf([finding("orders0001", { sweep: swept }), finding("inv00000001", { sweepOf: "orders0001" })]);
    report.id = "scan1";
    return report;
  };

  test("explains the sweep, states the count, and lists each swept finding with its places", () => {
    const shown = text(renderToStaticMarkup(createElement(SweepBlock, { scan: scan(), hrefFor: key => `#/scans/${key}` })));
    expect(shown).toContain("Sweep");
    expect(shown).toContain("1 finding swept · 3 other places: 1 finding, 1 eliminated, 1 downgraded");
    expect(shown).toContain("The code is read, never run.");
    expect(shown).toContain("Count check · 4 candidates = 2 confirmed + 1 eliminated + 1 downgraded (2 of them places that only a sweep looked at).");
    expect(shown).toContain("Finding orders0001");
    expect(shown).toContain("3 occurrences");
    expect(shown).toContain("carts.ts:2");
  });

  test("links the finding it lists", () => {
    const html = renderToStaticMarkup(createElement(SweepBlock, { scan: scan(), hrefFor: key => `#/scans/${key}` }));
    expect(html).toContain('href="#/scans/scan1:orders0001"');
  });

  test("is not on the page of a scan with nothing to count", () => {
    expect(renderToStaticMarkup(createElement(SweepBlock, { scan: reportOf([]) }))).toBe("");
  });
});

describe("a copied finding", () => {
  test("lists the other places, so whoever fixes this one looks at them too", () => {
    const markdown = findingMarkdown(finding("orders0001", { sweep: swept }));
    expect(markdown).toContain("### Same Pattern Elsewhere");
    expect(markdown).toContain("(A lookup by id without the owner)");
    expect(markdown).toContain("- `carts.ts:2` · Eliminated: carts.ts reason.");
    expect(markdown).toContain("- `invoices.ts:2` · Finding: invoices.ts reason.");
    expect(markdown.indexOf("### Same Pattern Elsewhere")).toBeGreaterThan(markdown.indexOf("### Recommended Fix"));
  });

  test("says nothing about a finding that was not swept, found nothing, or whose sweep did not run", () => {
    expect(findingMarkdown(finding("a"))).not.toContain("Same Pattern");
    expect(findingMarkdown(finding("a", { sweep: sweepOf([]) }))).not.toContain("Same Pattern");
    expect(findingMarkdown(finding("a", { sweep: sweepOf([place("x.ts", "finding")], { status: "unavailable" }) }))).not.toContain("Same Pattern");
  });

  test("keeps a place's reason on one line, whatever the model wrote in it", () => {
    const markdown = findingMarkdown(finding("a", { sweep: sweepOf([place("x.ts", "downgraded", { reason: "First.\n\n## Heading\n- item" })]) }));
    expect(markdown).toContain("- `x.ts:2` · Downgraded: First. ## Heading - item");
  });
});

describe("the command line", () => {
  const lines: string[] = [];
  const spy = () => spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
  afterEach(() => { lines.length = 0; });

  test("a scan says how many occurrences a confirmed finding has, and prints the count and the sweep's totals", () => {
    const log = spy();
    try {
      const report = reportOf([finding("orders0001", { sweep: swept }), finding("inv00000001", { sweepOf: "orders0001" })]);
      printScan(report);
      const output = lines.join("\n");
      expect(output).toContain("[validated] Finding orders0001 (orders0001.ts:3) · 3 occurrences");
      expect(output).toContain("[validated] Finding inv00000001 (inv00000001.ts:3)\n");
      expect(output).toContain("Count check: 4 candidates = 2 confirmed + 1 eliminated + 1 downgraded (2 of them places that only a sweep looked at)");
      expect(output).toContain("Sweep: 1 finding swept · 3 other places: 1 finding, 1 eliminated, 1 downgraded");
    } finally { log.mockRestore(); }
  });

  test("a scan with no candidates, or no sweep, adds nothing", () => {
    const log = spy();
    try {
      printScan(reportOf([]));
      expect(lines.join("\n")).not.toContain("Count check");
      lines.length = 0;
      printScan(reportOf([finding("a", { validation: "uncertain" })]));
      expect(lines.join("\n")).toContain("Count check: 1 candidate = 0 confirmed + 0 eliminated + 1 downgraded");
      expect(lines.join("\n")).not.toContain("Sweep:");
    } finally { log.mockRestore(); }
  });

  test("the list of findings has the pill on a confirmed finding only", () => {
    const log = spy();
    try {
      printFindings([record({ sweep: swept }), record({ sweep: swept, validation: "uncertain", id: "other" })]);
      const output = lines.join("\n");
      expect(output.match(/occurrences/g)).toHaveLength(1);
      expect(output).toContain("orders0001.ts:3 · 3 occurrences");
    } finally { log.mockRestore(); }
  });
});
