import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { combinedReport, scanReport } from "../src/core/findings-report";
import { ReportView } from "../web/src/components/ReportView";
import { SCAN_ID, ROOT, codeFinding, pentestFinding, writtenPoc } from "./export-fixture";

/**
 * The Report tab shows a report a model wrote about code and a target wrote answers to. It is built from elements and never from HTML, so that
 * what is in the report cannot add markup, a script or a link that runs, to the page.
 */

const html = (text: string) => renderToStaticMarkup(createElement(ReportView, { text }));

describe("a report as the page shows it", () => {
  test("is built of elements: a title one level down, a table in its own scroller, code in a block", () => {
    const shown = html("# Title\n\n## Summary\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```\n");
    expect(shown).toContain("<h2>Title</h2>");
    expect(shown).toContain("<h3>Summary</h3>");
    expect(shown).toContain('<div class="report-table"><table>');
    expect(shown).toContain("<th>a</th>");
    expect(shown).toContain("<pre><code>code\n</code></pre>");
  });

  test("a web address is a link that opens elsewhere without giving the page away; any other address is only its text", () => {
    const shown = html("[ok](https://example.com/a?b=1) [js](javascript:alert(1)) [file](file:///etc/passwd) [data](data:text/html,x) [path](../../secret)");
    expect(shown).toContain('<a href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer">ok</a>');
    expect(shown.match(/<a /g)).toHaveLength(1);
    for (const text of ["js", "file", "data", "path"]) expect(shown).toContain(text);
    expect(shown).not.toMatch(/javascript:|file:\/\/|data:text/);
  });

  test("an image is its description, and HTML in a report is text, not markup", () => {
    const shown = html('![a picture](http://attacker.example/x.png)\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n<a href="javascript:alert(1)">click</a>\n');
    expect(shown).toContain("a picture");
    expect(shown).not.toMatch(/<img|<script|<a href="javascript|onerror=alert\(1\)>/);
    expect(shown).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("the reports OmniWarrant writes show as they were written: their tables, their headings and their code", () => {
    const mixed = html(combinedReport([codeFinding({ poc: writtenPoc }), pentestFinding()], { generatedAt: new Date("2026-12-23T10:15:09.000Z"), version: "9.9.9", notes: false, evidence: true }));
    expect(mixed).toContain("<h2>OmniWarrant findings report</h2>");
    expect(mixed).toContain("<th>Severity</th>");
    expect(mixed).toContain("Proof of Concept (not run)");
    expect(mixed).toContain("<hr/>");
    const scan = html(scanReport({
      version: 1, id: SCAN_ID, project: "shop", root: ROOT, model: "gpt-test", startedAt: "2026-12-22T10:40:00.000Z", state: "complete", phase: "Complete",
      inventory: { files: 1, bytes: 1, skipped: 0, limited: false }, readFiles: [], findings: [], usage: { input: 0, output: 0, requests: 0 }, events: [],
    }, [], { generatedAt: new Date("2026-12-23T10:15:09.000Z"), version: "9.9.9" }));
    expect(scan).toContain("<h2>Code scan report: shop</h2>");
    expect(scan).toContain("did not run any proof of concept");
  });
});
