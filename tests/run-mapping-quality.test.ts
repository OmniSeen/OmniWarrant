import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PentestEvent, PentestRunDetail } from "../src/shared/pentest";
import { parseMappingQuality, type PentestMappingQuality } from "../src/shared/mapping-quality";
import { mappingQualityView, mappingRow, runMappingQuality } from "../web/src/pages/pentests/run-mapping-quality";

/**
 * What the run page says about the quality of the mapping behind a result. The page only reads. These tests hold the words to the
 * promise: it is counted by the platform, it is advice, and a result of "no findings" is never presented as covering more than was
 * mapped and tried.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");

const check = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, label: `Label of ${id}`, status, measured: 214, needed: 50, detail: `${id} detail.`, owner: id === "methods" || id === "scripts" ? "tester" : "platform", ...extra,
});
const raw = (extra: Record<string, unknown> = {}) => ({
  verdict: "thin", final: true, note: "n",
  checks: [check("wordlist", "met"), check("nested", "met", { measured: 3, needed: 1 }), check("methods", "missing", { measured: 1, needed: 2 }), check("scripts", "met", { measured: 6, needed: 1 })],
  facts: { mapped: true, words: 214 }, told_count: 0, told: [], ...extra,
});
const quality = (extra: Record<string, unknown> = {}): PentestMappingQuality => parseMappingQuality(raw(extra))!;
const event = (extra: Record<string, unknown> = {}): PentestEvent => ({ at: "2026-12-23T10:00:00.000Z", event: "mapping_quality", ...raw(), ...extra });
const run = (events: PentestEvent[], report?: PentestRunDetail["report"]): Pick<PentestRunDetail, "events" | "report"> => ({ events, report });

test("a finished run's report is the record of its mapping quality; a live run reads the latest event", () => {
  const held = quality({ told_count: 2 });
  expect(runMappingQuality(run([event()], { findings: [], unproven: [], rejected: [], mapping_quality: held }))).toBe(held);
  const live = runMappingQuality(run([
    event({ final: false, verdict: "pending" }), { at: "2026-12-23T10:00:05.000Z", event: "phase", text: "testing" },
    event({ final: false, told_count: 1 }), event({ checks: [] }), event({ checks: "bad" }),
  ]));
  // The newest event that holds a record wins; one with nothing in it is passed over.
  expect(live?.toldCount).toBe(1);
  expect(live?.final).toBe(false);
});

test("a run from before the check existed shows nothing", () => {
  expect(runMappingQuality(run([{ at: "2026-12-23T10:00:00.000Z", event: "phase", text: "testing" }], { findings: [], unproven: [], rejected: [] }))).toBeUndefined();
  expect(runMappingQuality(run([]))).toBeUndefined();
});

test("a thin mapping says which checks fell short and that no findings does not show a sound surface", () => {
  const view = mappingQualityView(quality());
  expect(view.tone).toBe("thin");
  expect(view.title).toBe("Mapping looks thin");
  expect(view.summary).toBe("1 check of 4 came up short. No findings on a thin mapping does not show the surface is sound: a result of no findings holds only for what was mapped and tried.");
  expect(view.rows.map(row => [row.id, row.pill, row.figure])).toEqual([
    ["wordlist", "Met", "214 (at least 50)"], ["nested", "Met", "3 (at least 1)"], ["methods", "Missing", "1 (at least 2)"], ["scripts", "Met", "6 (at least 1)"],
  ]);
  expect(view.rows[2]!.owner).toBe("A tester can still cover this.");
  expect(view.rows[0]!.owner).toBe("Only the platform's mapping can change this.");
  expect(view.advice).toBe("");
});

test("a sufficient mapping still says what a result of no findings covers", () => {
  const view = mappingQualityView(quality({ verdict: "sufficient", checks: [check("wordlist", "met"), check("nested", "not_applicable", { measured: 0, needed: 1 }), check("methods", "met")] }));
  expect(view.tone).toBe("ok");
  expect(view.title).toBe("Mapping looks sufficient");
  expect(view.summary).toBe("Every check that applied was met (2 of 2). A result of no findings holds only for what was mapped and tried.");
  // A check that does not apply shows no figure.
  expect(view.rows[1]).toMatchObject({ pill: "Not applicable", figure: "—" });
});

test("a mapping that is still running, or could not be measured, is not called sufficient", () => {
  const waiting = mappingQualityView(quality({ verdict: "pending", final: false, checks: [check("wordlist", "pending", { measured: 12 }), check("methods", "met")] }), true);
  expect(waiting.tone).toBe("pending");
  expect(waiting.title).toBe("Mapping still running");
  expect(waiting.summary).toContain("may still be met");
  const unknown = mappingQualityView(quality({ verdict: "not_measured", skipped: "this part of the run continues an earlier one, which did the mapping",
    checks: [check("wordlist", "unknown", { measured: null }), check("methods", "met")] }));
  expect(unknown.tone).toBe("unknown");
  expect(unknown.title).toBe("Mapping not fully measured");
  expect(unknown.summary).toContain("This part of the run continues an earlier one, which did the mapping.");
  expect(unknown.rows[0]).toMatchObject({ pill: "Not measured", figure: "—" });
  // While the run works, a result that can still change says so.
  expect(mappingQualityView(quality({ final: false }), true).summary.endsWith("It may still change while the run works.")).toBe(true);
  expect(mappingQualityView(quality({ final: true }), true).summary.endsWith("It may still change while the run works.")).toBe(false);
});

test("the card says how many times a tester was advised, and that it was advice only", () => {
  const advised = mappingQualityView(quality({ told_count: 2, told: [
    { worker: "w1", assignment: "injection", missing: ["methods"], at: "" }, { worker: "w2", assignment: "xss", missing: ["methods", "scripts"], at: "" }] }));
  expect(advised.advice).toBe("Advised before closing an assignment with no findings: 2 times (methods, scripts). It was advice only; the test went on as it would have.");
  expect(mappingQualityView(quality({ told_count: 1, told: [] })).advice).toBe("Advised before closing an assignment with no findings: 1 time. It was advice only; the test went on as it would have.");
});

test("a row shows the engine's sentence and nothing the target could have written", () => {
  const row = mappingRow(quality().checks[2]!);
  expect(row).toEqual({ id: "methods", label: "Label of methods", status: "missing", pill: "Missing", figure: "1 (at least 2)", detail: "methods detail.", owner: "A tester can still cover this." });
});

test("the run page only reads: nothing in the mapping card can start, stop, retry or change a run", () => {
  for (const path of ["web/src/pages/pentests/run-mapping-quality.ts", "web/src/pages/pentests/run-mapping-quality.css", "src/shared/mapping-quality.ts"]) {
    const code = source(path);
    expect(code).not.toMatch(/\b(?:fetch|request)\(|\bonClick\b|method:\s*"(?:POST|PUT|PATCH|DELETE)"/);
  }
  const page = source("web/src/pages/pentests/PentestRunPage.tsx");
  const block = page.slice(page.indexOf("function MappingQuality"), page.indexOf("function NotTested"));
  expect(block.length).toBeGreaterThan(200);
  expect(block).not.toMatch(/onClick|<Button|<button|request\(|<input|<Select/);
});
