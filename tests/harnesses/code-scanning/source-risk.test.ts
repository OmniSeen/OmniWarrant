import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import cases from "../../../src/harnesses/pentest/engine/tests/source_risk_cases.json";
import {
  CLIENT_PATTERN, FAMILIES, FAMILY_PATTERNS, LOCKFILE_PATTERN, SERVER_PATTERN, TOP_FILES,
  compareNames, familyHits, rankFamily,
} from "../../../src/harnesses/code-scanning/source-risk";

// The scanner's score is the pentest engine's, ported (source_hints.py). The engine runs these same cases
// (engine/tests/test_source_hints.py), so a pattern, a weight or the sort changed on one side shows up on the other.
// (.gitattributes checks text out with LF everywhere; the replace keeps this test readable by an editor that does not.)
const PYTHON = readFileSync(join(import.meta.dir, "../../../src/harnesses/pentest/engine/src/ph4/source_hints.py"), "utf8").replace(/\r\n/g, "\n");

test("every shared case scores as the engine scores it", () => {
  expect(cases.cases.length).toBeGreaterThan(40);
  for (const item of cases.cases) expect({ name: item.name, hits: familyHits(item.name, item.text) }).toEqual({ name: item.name, hits: item.hits as Record<string, number> });
});

test("the shared cases reach every family, and files the engine skips score nothing", () => {
  expect(new Set(cases.cases.flatMap(item => Object.keys(item.hits)))).toEqual(new Set(FAMILIES));
  for (const name of ["package-lock.json", "sub/package-lock.json", "yarn.lock", "pnpm-lock.yaml", "go.sum", "dist/app.min.js", "dist/app.js.map"]) {
    expect(cases.cases.find(item => item.name === name)?.hits).toEqual({});
  }
  expect(familyHits("src/empty.ts", "")).toEqual({});
});

test("where a file lives sets how much a match counts", () => {
  const one = "db.raw(sql);\n";
  const weights: Record<string, number> = { "src/x.ts": 1, "src/lib/x.ts": 2, "src/components/x.ts": 0.3, "public/api/x.js": 0.6, "src/seed.ts": 0.3 };
  expect(Object.fromEntries(Object.keys(weights).map(name => [name, familyHits(name, one).injection]))).toEqual(weights);
});

test("files are ranked within each family as the pentest ranks them, and the pentest keeps its first twelve", () => {
  const hits = new Map(Object.entries(cases.ranking.files).map(([name, text]) => [name, familyHits(name, text)] as const));
  const expected: Record<string, string[] | undefined> = cases.ranking.families;
  // Every family has files in the recorded project, so none is ranked as empty by default.
  expect(new Set(Object.keys(expected))).toEqual(new Set(FAMILIES));
  for (const family of FAMILIES) expect({ family, files: rankFamily(hits, family).slice(0, TOP_FILES) }).toEqual({ family, files: expected[family] ?? [] });
  // The cut is really exercised: more files match this family than the pentest names.
  expect(rankFamily(hits, "information exposure").length).toBeGreaterThan(TOP_FILES);
});

test("names are compared in code point order, as Python compares them", () => {
  expect(["a", "B", "_", "-", "."].sort(compareNames)).toEqual(["-", ".", "B", "_", "a"]);
  // JavaScript's own `<` puts a character above U+FFFF (here U+1F600) before U+FF21; code point order puts it after.
  expect("\u{1F600}" < "\uFF21").toBe(true);
  expect(compareNames("\u{1F600}", "\uFF21")).toBeGreaterThan(0);
  expect(compareNames("\uFF21", "\u{1F600}")).toBeLessThan(0);
  expect(compareNames("ab", "ab")).toBe(0);
  expect(compareNames("a", "ab")).toBeLessThan(0);
  expect(compareNames("é", "z")).toBeGreaterThan(0);
});

test("a family's files are sorted by weighted matches, then by name", () => {
  const hits = new Map<string, Record<string, number>>([
    ["b.ts", { injection: 2 }], ["a.ts", { injection: 2 }], ["c.ts", { injection: 5 }], ["d.ts", { "access control": 9 }], ["e.ts", {}],
  ]);
  expect(rankFamily(hits, "injection")).toEqual(["c.ts", "a.ts", "b.ts"]);
  expect(rankFamily(hits, "access control")).toEqual(["d.ts"]);
  expect(rankFamily(hits, "business logic")).toEqual([]);
});

// The shared cases cannot exercise every alternative of every pattern, so the pattern text itself is compared with
// the engine's source: a typing slip in a rarely matched alternative would otherwise go unnoticed.
function pythonFamilyPatterns(): Record<string, string[]> {
  const block = /^FAMILY_PATTERNS: dict\[str, list\[str\]\] = \{\n([\s\S]*?)\n\}$/m.exec(PYTHON)?.[1] ?? "";
  const found: Record<string, string[]> = {};
  let family = "", pieces: string[] = [];
  const flush = () => { if (pieces.length) found[family]!.push(pieces.join("")); pieces = []; };
  // Adjacent raw strings are one pattern, as in Python; a comma or the closing bracket ends it.
  for (const token of block.matchAll(/"(?<family>[^"]+)":\s*\[|\br"(?<raw>(?:[^"\\]|\\.)*)"|,|\]/g)) {
    if (token.groups?.family !== undefined) { family = token.groups.family; found[family] = []; }
    else if (token.groups?.raw !== undefined) pieces.push(token.groups.raw);
    else flush();
  }
  return found;
}
const pythonConstant = (name: string) => new RegExp(String.raw`^${name} = re\.compile\(r"((?:[^"\\]|\\.)*)"\)`, "m").exec(PYTHON)?.[1];

test("the patterns, the file rules and the cut are the engine's, character for character", () => {
  const python = pythonFamilyPatterns();
  expect(Object.keys(python)).toEqual(FAMILIES as string[]);
  expect(python).toEqual(FAMILY_PATTERNS as Record<string, string[]>);
  expect(Object.values(python).flat().length).toBeGreaterThan(30);
  expect(pythonConstant("LOCKFILES")).toBe(LOCKFILE_PATTERN);
  expect(pythonConstant("CLIENT")).toBe(CLIENT_PATTERN);
  expect(pythonConstant("SERVER")).toBe(SERVER_PATTERN);
  expect(Number(/^TOP_FILES = (\d+)$/m.exec(PYTHON)?.[1])).toBe(TOP_FILES);
  // The weights.
  expect(PYTHON).toContain("weight = 0.3 if CLIENT.search(name)");
  expect(PYTHON).toContain("weight *= 2");
});
