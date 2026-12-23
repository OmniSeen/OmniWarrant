import { expect, test } from "bun:test";
import { isMeasured, mergeMappingQuality, parseMappingQuality, verdictOf } from "../../src/shared/mapping-quality";

/**
 * The mapping-quality record as a run's files carry it. The engine counts it (engine/src/ph4/mapping_gate.py); the dashboard only reads it,
 * and nothing in a file on disk is trusted: every field is typed and cut, and a wrong value is repaired toward showing a shortfall.
 */

const check = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, label: `Label of ${id}`, status, measured: 3, needed: 2, detail: `${id} detail.`, owner: id === "methods" || id === "scripts" ? "tester" : "platform", ...extra,
});
const record = (extra: Record<string, unknown> = {}) => ({
  verdict: "thin", final: true, note: "Counted by the platform.",
  checks: [check("wordlist", "met"), check("nested", "met"), check("methods", "missing", { measured: 1 }), check("scripts", "met")],
  facts: { mapped: true, requests: 812, routes: 41, words: 214, directories: 3, scripts_found: 6, scripts_read: 6, commands: 9, methods: ["GET", "POST"], tester_scripts: 0 },
  told_count: 1, told: [{ worker: "w1", assignment: "injection", missing: ["methods"], at: "2026-12-23T10:00:00+00:00" }],
  ...extra,
});

test("a record is read as the engine wrote it, in the dashboard's own words", () => {
  const read = parseMappingQuality(record())!;
  expect(read.verdict).toBe("thin");
  expect(read.final).toBe(true);
  expect(read.checks.map(item => [item.id, item.status])).toEqual([["wordlist", "met"], ["nested", "met"], ["methods", "missing"], ["scripts", "met"]]);
  expect(read.checks[2]).toEqual({ id: "methods", label: "Label of methods", status: "missing", measured: 1, needed: 2, detail: "methods detail.", owner: "tester" });
  expect(read.facts).toEqual({ mapped: true, requests: 812, routes: 41, words: 214, directories: 3, scriptsFound: 6, scriptsRead: 6, commands: 9, methods: ["GET", "POST"], testerScripts: 0 });
  expect(read.toldCount).toBe(1);
  expect(read.told).toEqual([{ worker: "w1", assignment: "injection", missing: ["methods"], at: "2026-12-23T10:00:00+00:00" }]);
  expect(read.skipped).toBeUndefined();
});

test("an event of the run is read the same way as the report", () => {
  const event = { at: "2026-12-23T10:00:00.000Z", event: "mapping_quality", ...record({ final: false }) };
  const read = parseMappingQuality(event)!;
  expect(read.final).toBe(false);
  expect(read.checks).toHaveLength(4);
});

test("a record with nothing to show, or that is not one, is not shown", () => {
  for (const value of [undefined, null, 3, "thin", [], {}, { checks: [] }, { checks: "no" }, { checks: [null, 3, {}, { id: "x" }, { label: "y" }] }]) {
    expect(parseMappingQuality(value)).toBeUndefined();
  }
});

test("a damaged field is cut or repaired, never trusted", () => {
  const read = parseMappingQuality(record({
    verdict: "perfect", final: "yes", note: `n${"x".repeat(900)}\u0000`, skipped: "a\u0000b".repeat(200),
    checks: [check("wordlist", "great", { measured: -4, needed: 2.5, detail: `d\n${"y".repeat(500)}`, label: "l".repeat(300), owner: "everyone" }), ...Array.from({ length: 30 }, (_, index) => check(`extra${index}`, "met"))],
    facts: { mapped: "yes", requests: -1, routes: "many", words: 1.5, directories: null, commands: -3, methods: ["x".repeat(100), 4, "POST"], tester_scripts: "all" },
    told_count: -2, told: [null, 4, { worker: "w".repeat(90), assignment: 7, missing: ["a", "", 3, "methods"] }, ...Array.from({ length: 80 }, () => ({ worker: "w2" }))],
  }))!;
  // A status that is not one of the five is not "met"; a verdict that is not one of the four is worked out from the checks.
  expect(read.checks[0]).toMatchObject({ status: "unknown", measured: null, needed: 0, owner: "platform" });
  expect(read.checks[0]!.label).toHaveLength(120);
  expect(read.checks[0]!.detail).toHaveLength(300);
  expect(read.checks[0]!.detail.startsWith("d y")).toBe(true);
  expect(read.checks).toHaveLength(12);
  expect(read.verdict).toBe("not_measured");
  expect(read.final).toBe(false);
  expect(read.note).toHaveLength(400);
  expect(read.skipped).toHaveLength(200);
  expect(read.skipped).not.toContain("\u0000");
  expect(read.facts).toEqual({ mapped: false, requests: null, routes: null, words: null, directories: null, scriptsFound: null, scriptsRead: null, commands: 0, methods: ["x".repeat(12), "POST"], testerScripts: 0 });
  expect(read.told).toHaveLength(50);
  expect(read.told[0]).toEqual({ worker: "w".repeat(40), assignment: "", missing: ["a", "methods"], at: "" });
  expect(read.toldCount).toBe(50);
});

test("a record never reads sufficient or pending while a check is missing", () => {
  // A hand-edited verdict cannot hide a shortfall.
  expect(parseMappingQuality(record({ verdict: "sufficient" }))!.verdict).toBe("thin");
  expect(parseMappingQuality(record({ verdict: "pending" }))!.verdict).toBe("thin");
  expect(parseMappingQuality(record({ verdict: "perfect" }))!.verdict).toBe("thin");
  // "Not measured" is the engine's word for a mapping that reported no count: the missing row is still there to be read.
  expect(parseMappingQuality(record({ verdict: "not_measured" }))!.verdict).toBe("not_measured");
  // Without a shortfall the engine's word stands when it is one of the four.
  const quiet = { checks: [check("wordlist", "met"), check("methods", "pending")] };
  expect(parseMappingQuality({ ...quiet, verdict: "sufficient" })!.verdict).toBe("sufficient");
  expect(parseMappingQuality({ ...quiet, verdict: "bogus" })!.verdict).toBe("pending");
});

test("the verdict follows the worst check", () => {
  const of = (...statuses: string[]) => verdictOf(statuses.map(status => ({ status: status as "met" })));
  expect(of("met", "not_applicable")).toBe("sufficient");
  expect(of("met", "missing", "pending")).toBe("thin");
  expect(of("met", "pending")).toBe("pending");
  expect(of("met", "unknown")).toBe("not_measured");
  expect(of("not_applicable", "not_applicable")).toBe("not_measured");
  expect(of()).toBe("not_measured");
});

test("a part of a run that continued an earlier one keeps the part that measured the mapping", () => {
  const measured = record();
  const continued = record({ verdict: "not_measured", skipped: "this part of the run continues an earlier one, which did the mapping", facts: { mapped: false, commands: 4, methods: ["GET"] } });
  expect(isMeasured(parseMappingQuality(measured))).toBe(true);
  expect(isMeasured(parseMappingQuality(continued))).toBe(false);
  expect(mergeMappingQuality(measured, continued)).toBe(measured);
  expect(mergeMappingQuality(continued, measured)).toBe(measured);
  // When both measured, the later part's record (which holds the whole run's) is the one kept.
  const later = record({ told_count: 3 });
  expect(mergeMappingQuality(measured, later)).toBe(later);
  // When neither did, the later one stands; when only one exists, that one.
  expect(mergeMappingQuality(continued, record({ verdict: "not_measured", facts: { mapped: false } }))).not.toBe(continued);
  expect(mergeMappingQuality(undefined, continued)).toBe(continued);
  expect(mergeMappingQuality(measured, undefined)).toBe(measured);
  expect(mergeMappingQuality(undefined, undefined)).toBeUndefined();
  expect(mergeMappingQuality({}, "no")).toBeUndefined();
  expect(mergeMappingQuality({}, measured)).toBe(measured);
});
