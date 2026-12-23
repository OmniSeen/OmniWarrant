import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import { MAX_SWEEP_NEW, MAX_SWEEP_OCCURRENCES, MAX_SWEEP_QUERIES, sweepSchema, type Candidate, type Finding, type SweepOccurrence } from "../../../src/harnesses/code-scanning/types";
import { applyGroups } from "../../../src/harnesses/code-scanning/consolidate";
import {
  causeLookup, causeOf, cleanQueries, existingDisposition, findSites, planSites, reconcileSweeps, sameCause, settledElsewhere, settleSweep, sweepFinding, sweepReviewPrompt, sweepReviewSchema, sweepSearchPrompt, sweepSearchSchema,
  type PlannedSite, type Site, type SweepReview,
} from "../../../src/harnesses/code-scanning/sweep";

/** The sweep's own rules, without a scan around them: what it searches, how it orders what it finds, and what it keeps of the model's answer. */
const ORDERS = 'export async function GET(id: string, user: User) {\n  if (!user) throw new Error("401");\n  return db.order.findUnique({ where: { id } });\n}\n';
const INVOICES = "export async function GET(id: string) {\n  return db.invoice.findUnique({ where: { id } });\n}\n";
const CARTS = "export async function GET(id: string, user: User) {\n  requireOwner(user, id);\n  return db.cart.FINDUNIQUE({ where: { id } });\n}\n";
const files = new Map([
  ["orders.ts", ORDERS], ["invoices.ts", INVOICES], ["carts.ts", CARTS],
  ["tests/orders.test.ts", "db.order.findUnique({ where: { id: 1 } });\n"], ["README.md", "Call findUnique( with care.\n"],
]);
const parent: Finding = {
  id: "parent000001", title: "Any user can read any order", severity: "critical", cwe: "CWE-639", file: "orders.ts", line: 3, endLine: 3,
  summary: "No ownership check", evidence: "return db.order.findUnique({ where: { id } });", dataFlow: "id from the URL to findUnique", impact: "Read any order",
  remediation: "Scope the lookup by owner.", validation: "validated", validationReason: "Confirmed.",
};
const known = (overrides: Partial<Finding> & { id: string }): Finding => ({ ...parent, ...overrides });
const sites = (found: { sites: Site[] }) => found.sites.map(site => `${site.file}:${site.line}-${site.endLine}`).sort();

describe("the search strings", () => {
  test("are trimmed, long enough to mean something, kept once however they are cased, and at most six", () => {
    expect(cleanQueries(["  findUnique(  ", "FINDUNIQUE(", "ab", "", "   ", "db.order"])).toEqual(["findUnique(", "db.order"]);
    const many = Array.from({ length: 12 }, (_, index) => `needle-${index}`);
    expect(cleanQueries(many)).toEqual(many.slice(0, MAX_SWEEP_QUERIES));
    expect(cleanQueries(["x".repeat(500)])[0]).toHaveLength(200);
  });

  test("the model must return at least one, and no more than the sweep can use", () => {
    expect(sweepSearchSchema.safeParse({ pattern: "A lookup by id", queries: [] }).success).toBe(false);
    expect(sweepSearchSchema.safeParse({ pattern: "A lookup by id", queries: Array.from({ length: MAX_SWEEP_QUERIES + 1 }, (_, i) => `q${i}`) }).success).toBe(false);
    expect(sweepSearchSchema.safeParse({ pattern: "A lookup by id", queries: ["findUnique("] }).success).toBe(true);
  });
});

describe("finding the places", () => {
  test("searches every file like the search tool does, ignoring case, and leaves the finding's own place out", () => {
    const found = findSites(files, ["findUnique("], parent);
    expect(sites(found)).toEqual(["carts.ts:3-3", "invoices.ts:2-2"]);
  });

  test("counts the matches in tests and documentation apart, and does not review them", () => {
    const found = findSites(files, ["findUnique("], parent);
    expect(found.outOfScope).toBe(2);
    expect(found.sites.some(site => site.file.includes("test") || site.file.endsWith(".md"))).toBe(false);
  });

  test("finds nothing when no other place has the string, including when only the finding itself does", () => {
    expect(findSites(files, ["no other place has this text"], parent)).toEqual({ sites: [], outOfScope: 0, capped: false });
    expect(findSites(new Map([["orders.ts", ORDERS]]), ["findUnique("], parent)).toEqual({ sites: [], outOfScope: 0, capped: false });
  });

  test("joins matches that are a few lines apart into one place, and keeps distant ones apart", () => {
    const lines = Array.from({ length: 60 }, (_, index) => [1, 4, 9, 40, 41].includes(index + 1) ? "danger();" : "safe();");
    const found = findSites(new Map([["a.ts", lines.join("\n")]]), ["danger("], { file: "other.ts", line: 1, endLine: 1 });
    expect(sites(found)).toEqual(["a.ts:1-9", "a.ts:40-41"]);
  });

  test("never makes one place longer than forty lines, however many matches follow each other", () => {
    const source = Array.from({ length: 200 }, () => "danger();").join("\n");
    const found = findSites(new Map([["a.ts", source]]), ["danger("], { file: "other.ts", line: 1, endLine: 1 });
    expect(found.sites.length).toBeGreaterThan(1);
    for (const site of found.sites) expect(site.endLine - site.line).toBeLessThan(40);
    // Every matching line belongs to a place: none is lost between two of them.
    expect(found.sites.reduce((sum, site) => sum + (site.endLine - site.line + 1), 0)).toBe(200);
  });

  test("gives up on a string that matches nearly every line, and says so, so what it did not get to is not taken for nothing", async () => {
    const everything = new Map(["a.ts", "b.ts", "c.ts"].map(name => [name, Array.from({ length: 10_000 }, () => "danger();").join("\n")]));
    const found = findSites(everything, ["danger("], { file: "own.ts", line: 1, endLine: 1 });
    expect(found.capped).toBe(true);
    expect(found.sites.length).toBeGreaterThan(MAX_SWEEP_OCCURRENCES);
    expect(findSites(files, ["findUnique("], parent).capped).toBe(false);
    // The sweep of it reviews twelve places and counts the rest as not reviewed.
    const asked: string[] = [];
    const { sweep } = await sweepFinding({
      finding: parent, files: everything, known: [], defenses: undefined, file: () => ({ id: "x" }),
      ask: async <T,>(name: string, _prompt: string, schema: z.ZodType<T>) => { asked.push(name); return schema.parse(name === "Sweep search" ? { pattern: "p", queries: ["danger("] } : { places: [] }); },
    });
    expect(asked).toEqual(["Sweep search", "Sweep review"]);
    expect(sweep.occurrences).toHaveLength(MAX_SWEEP_OCCURRENCES);
    expect(sweep.unreviewed).toBeGreaterThan(0);
  });

  test("numbers lines the way the source prompts do in a file with Windows line endings", () => {
    const source = "one\r\ntwo\r\nreturn db.order.findUnique(x);\r\nfour\r\n";
    expect(sites(findSites(new Map([["win.ts", source]]), ["findunique("], { file: "other.ts", line: 1, endLine: 1 }))).toEqual(["win.ts:3-3"]);
  });
});

/** What the sweep of `parent` looks for, as the sweep itself works it out. */
const cause = causeOf(parent, "A lookup by id without the owner");

describe("the order the places are settled in", () => {
  const place = (file: string, line: number): Site => ({ file, line, endLine: line });

  test("a place that a candidate already holds comes last, so the limit keeps the ones that still need a judgment", () => {
    const covered = known({ id: "covered00001", file: "a.ts", line: 5, endLine: 5 });
    const { places } = planSites([place("a.ts", 5), place("b.ts", 7), place("c.ts", 9)], cause, [covered]);
    expect(places.map(entry => entry.site.file)).toEqual(["b.ts", "c.ts", "a.ts"]);
    expect(places[2]!.existing?.id).toBe("covered00001");
  });

  test("keeps at most twelve and counts the rest as not reviewed", () => {
    const many = Array.from({ length: 20 }, (_, index) => place(`f${String(index).padStart(2, "0")}.ts`, 3));
    const { places, unreviewed } = planSites(many, cause, []);
    expect(places).toHaveLength(MAX_SWEEP_OCCURRENCES);
    expect(unreviewed).toBe(8);
    expect(places.map(entry => entry.site.file)).toEqual(many.slice(0, MAX_SWEEP_OCCURRENCES).map(site => site.file));
  });

  test("when several candidates hold one place, the best-standing one is the one it is linked to", () => {
    const rejected = known({ id: "rejected0001", file: "a.ts", line: 5, endLine: 5, validation: "rejected" });
    const confirmed = known({ id: "confirmed001", file: "a.ts", line: 4, endLine: 6, validation: "validated" });
    expect(planSites([place("a.ts", 5)], cause, [rejected, confirmed]).places[0]!.existing?.id).toBe("confirmed001");
  });

  test("a place that another sweep settled is reused, in the order after the ones that need a judgment", () => {
    const earlier: SweepOccurrence = { file: "b.ts", line: 6, endLine: 8, disposition: "downgraded", reason: "Hardening only." };
    const { places } = planSites([place("b.ts", 7), place("a.ts", 1)], cause, [], [{ occurrence: earlier, cause: causeOf({ ...parent, id: "other0000001" }, "A lookup by id without the owner") }]);
    expect(places.map(entry => [entry.site.file, !!entry.settled])).toEqual([["a.ts", false], ["b.ts", true]]);
  });
});

describe("a place is judged for the defect that is swept", () => {
  const place = (file: string, line: number, endLine = line): Site => ({ file, line, endLine });
  const parameterized = { gate: "controlled", file: "a.ts", line: 9, endLine: 9, code: 'const sql = "select name from users where id = ?";' } as const;
  /** A SQL injection that its review rejected, citing the parameterized query, on the lines where an XSS is looked for. */
  const sqli = known({ id: "sqli00000001", title: "SQL injection", cwe: "CWE-89", file: "a.ts", line: 10, endLine: 12, validation: "rejected", verdicts: { judge: { verdict: "rejected", citations: [parameterized] } } });
  const xss = causeOf({ ...parent, id: "xss000000001", cwe: "CWE-79" }, "Untrusted text is written into the page without encoding");
  const sqlSweep = causeOf({ ...parent, id: "sqlswept0001", cwe: "CWE-89" }, "A query is built from request input");
  const earlier: SweepOccurrence = { file: "a.ts", line: 10, endLine: 12, disposition: "eliminated", reason: "The query is parameterized.", defense: parameterized };

  test("a candidate of another CWE on the same lines does not answer for it: the place goes to the model like a new one", () => {
    const { places } = planSites([place("a.ts", 11), place("b.ts", 7)], xss, [sqli]);
    expect(places.map(entry => [entry.site.file, entry.existing?.id])).toEqual([["a.ts", undefined], ["b.ts", undefined]]);
    // The same candidate still answers for a sweep of its own CWE.
    expect(planSites([place("a.ts", 11), place("b.ts", 7)], sqlSweep, [sqli]).places.map(entry => [entry.site.file, entry.existing?.id])).toEqual([["b.ts", undefined], ["a.ts", "sqli00000001"]]);
  });

  test("a place that the sweep of another defect settled is not reused for this one, and is for a sweep of the same defect", () => {
    const settled = [{ occurrence: earlier, cause: sqlSweep }];
    expect(planSites([place("a.ts", 11)], xss, [], settled).places[0]!.settled).toBeUndefined();
    expect(planSites([place("a.ts", 11)], causeOf({ ...parent, id: "sqlswept0002", cwe: "CWE-89" }, "Another sentence for the same CWE"), [], settled).places[0]!.settled).toBe(earlier);
  });

  test("when sweeps of two defects settled the same lines, the one for this defect is the one reused", () => {
    const forXss: SweepOccurrence = { file: "a.ts", line: 11, endLine: 11, disposition: "downgraded", reason: "Output is encoded by the framework, as far as the code read shows." };
    const settled = [{ occurrence: earlier, cause: sqlSweep }, { occurrence: forXss, cause: xss }];
    expect(planSites([place("a.ts", 11)], xss, [], settled).places[0]!.settled).toBe(forXss);
    expect(planSites([place("a.ts", 11)], sqlSweep, [], settled).places[0]!.settled).toBe(earlier);
  });

  test("a place that is only held for another defect still costs a judgment, so it counts toward the twelve", () => {
    const many = Array.from({ length: 13 }, (_, index) => place(`f${String(index).padStart(2, "0")}.ts`, 3));
    const held = known({ id: "sqli00000002", cwe: "CWE-89", file: "f00.ts", line: 3, endLine: 3, validation: "validated" });
    const { places, unreviewed } = planSites(many, xss, [held]);
    expect(places.map(entry => entry.site.file)).toEqual(many.slice(0, MAX_SWEEP_OCCURRENCES).map(site => site.file));
    expect(places.every(entry => !entry.existing)).toBe(true);
    expect(unreviewed).toBe(1);
  });

  test("tells causes apart by CWE when both have one, whatever the sentences say, and by the sentence only when a CWE is missing", () => {
    const sentence = "A query is built from request input";
    expect(sameCause(causeOf({ id: "a", cwe: "CWE-89" }, sentence), causeOf({ id: "b", cwe: "CWE-79" }, sentence))).toBe(false);
    expect(sameCause(causeOf({ id: "a", cwe: "CWE-89" }, "One sentence"), causeOf({ id: "b", cwe: "CWE-89" }, "Another"))).toBe(true);
    // The same number written another way is the same CWE.
    expect(sameCause(causeOf({ id: "a", cwe: "CWE-89" }), causeOf({ id: "b", cwe: "cwe-089" }))).toBe(true);
    // No CWE (CWE-0): nothing to compare unless both say the same thing about the root cause, however it is spaced or cased.
    const none = (id: string, text?: string) => causeOf({ id, cwe: "CWE-0" }, text);
    expect(sameCause(none("a"), none("b"))).toBe(false);
    expect(sameCause(none("a", "Query  built from INPUT"), none("b", "query built from input"))).toBe(true);
    expect(sameCause(none("a", "Query built from input"), none("b", "Output written to the page"))).toBe(false);
    expect(sameCause(none("a", sentence), causeOf({ id: "b", cwe: "CWE-89" }, sentence))).toBe(true);
    // A number the catalogue did not know is the one the model claimed, and counts as that.
    const claimed = (id: string, cweClaimed: string) => causeOf({ id, cwe: "CWE-0", cweClaimed });
    expect(sameCause(claimed("a", "CWE-99999"), claimed("b", "CWE-99999"))).toBe(true);
    expect(sameCause(claimed("a", "CWE-99999"), claimed("b", "CWE-88888"))).toBe(false);
  });

  test("a finding is the same cause as what its own sweep filed, and a filed candidate takes the cause of the finding it came from", () => {
    const origin = known({ id: "origin000001", cwe: "CWE-0" });
    const filed = known({ id: "filed0000001", cwe: "CWE-0", sweepOf: "origin000001" });
    const lookup = causeLookup([origin, filed]);
    expect(lookup(filed).origin).toBe("origin000001");
    expect(sameCause(lookup(filed), causeOf(origin, "Whatever the sweep wrote"))).toBe(true);
    // A candidate that no sweep filed is its own.
    expect(lookup(origin).origin).toBe("origin000001");
    expect(sameCause(lookup(known({ id: "hunter000001", cwe: "CWE-0" })), causeOf(origin, "Whatever the sweep wrote"))).toBe(false);
    // One whose finding is not in the list falls back to what it says itself.
    expect(causeLookup([filed])(filed)).toMatchObject({ origin: "filed0000001" });
  });

  test("the places other sweeps settled come with the cause each one looked for, and leave out the finding being swept and the sweeps that did not run", () => {
    const swept = (id: string, cwe: string, pattern: string, occurrences: SweepOccurrence[]) => known({ id, cwe, sweep: { status: "swept", pattern, queries: ["q"], occurrences, unreviewed: 0, outOfScope: 0 } });
    const unavailable = known({ id: "unavailable01", sweep: { status: "unavailable", pattern: "", queries: [], occurrences: [earlier], unreviewed: 0, outOfScope: 0, reason: "No sweep." } });
    const own = swept("own000000001", "CWE-79", "Own", [earlier]), other = swept("sqlswept0001", "CWE-89", "A  query is built from request input", [earlier]);
    const list = settledElsewhere([own, other, unavailable], "own000000001");
    expect(list).toHaveLength(1);
    expect(list[0]!.occurrence).toBe(earlier);
    expect(list[0]!.cause).toEqual({ origin: "sqlswept0001", cwe: "CWE-89", pattern: "a query is built from request input" });
  });

  test("the sweep sends such a place to the model, and keeps what the model said about it, not what became of the other defect", async () => {
    const source = Array.from({ length: 20 }, (_, index) => index === 10 ? "render(userInput);" : `line ${index + 1};`).join("\n");
    const files = new Map([["x.ts", source], ["a.ts", source]]);
    const swept = known({ id: "xssswept0001", title: "Stored XSS", cwe: "CWE-79", file: "x.ts", line: 11, endLine: 11 });
    const asked: string[] = [], offered: Candidate[] = [];
    const { sweep } = await sweepFinding({
      finding: swept, files, known: [sqli], defenses: undefined, file: candidate => { offered.push(candidate); return { id: "new000000001" }; },
      ask: async <T,>(name: string, prompt: string, schema: z.ZodType<T>) => {
        asked.push(name);
        if (name === "Sweep search") return schema.parse({ pattern: "Untrusted text is written into the page", queries: ["render("] });
        expect(prompt).toContain("PLACE 1 · a.ts · lines 11-11");
        return schema.parse({ places: [{ place: 1, disposition: "finding", reason: "The text reaches the page unencoded.", dataFlow: "userInput comes from the request body.", citations: [] }] });
      },
    });
    expect(asked).toEqual(["Sweep search", "Sweep review"]);
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatchObject({ file: "a.ts", line: 11, cwe: "CWE-79", summary: "The text reaches the page unencoded." });
    expect(sweep.occurrences).toHaveLength(1);
    expect(sweep.occurrences[0]).toMatchObject({ file: "a.ts", disposition: "finding", findingId: "new000000001" });
    expect(sweep.occurrences[0]!.reason).not.toContain("SQL injection");
    expect(sweep.occurrences[0]!.defense).toBeUndefined();
  });
});

describe("a place that a candidate already holds", () => {
  test("takes the disposition of what became of that candidate, without a second judgment", () => {
    expect(existingDisposition(known({ id: "v00000000001", validation: "validated" }))).toMatchObject({ disposition: "finding", findingId: "v00000000001" });
    expect(existingDisposition(known({ id: "p00000000001", validation: "pending" }))).toMatchObject({ disposition: "finding", findingId: "p00000000001" });
    expect(existingDisposition(known({ id: "u00000000001", validation: "uncertain" }))).toMatchObject({ disposition: "downgraded", findingId: "u00000000001" });
  });

  test("a rejection is an elimination only when it cited the code that stops it", () => {
    const defense = { gate: "capability", file: "orders.ts", line: 2, endLine: 2, code: 'if (!user) throw new Error("401");' } as const;
    const cited = known({ id: "r00000000001", validation: "rejected", verdicts: { judge: { verdict: "rejected", citations: [defense] } } });
    expect(existingDisposition(cited)).toMatchObject({ disposition: "eliminated", defense, findingId: "r00000000001" });
    const bare = existingDisposition(known({ id: "r00000000002", validation: "rejected" }));
    expect(bare.disposition).toBe("downgraded");
    expect(bare.defense).toBeUndefined();
    expect(bare.reason).toContain("cited no code");
  });
});

describe("what is kept of the model's answer", () => {
  const place = (file: string, line: number): PlannedSite => ({ site: { file, line, endLine: line } });
  const entry = (n: number, disposition: SweepReview["places"][number]["disposition"], extra: Partial<SweepReview["places"][number]> = {}): SweepReview["places"][number] =>
    ({ place: n, disposition, reason: `Reason ${n}.`, dataFlow: "", citations: [], ...extra });
  const guard = { gate: "controlled", file: "carts.ts", line: 2, endLine: 2, code: "requireOwner(user, id);" } as const;
  const filed: Candidate[] = [];
  const settle = (places: PlannedSite[], answer: SweepReview | undefined, extra: { file?: (candidate: Candidate) => { id: string; existing?: Finding } } = {}) =>
    settleSweep({
      finding: parent, files, pattern: "A lookup by id", queries: ["findUnique("], places, unreviewed: 0, outOfScope: 0, answer,
      file: extra.file ?? (candidate => { filed.push(candidate); return { id: `filed${String(filed.length).padStart(7, "0")}` }; }),
    });

  test("gives every place exactly one disposition, in the order it was settled, and the record is valid as stored", () => {
    filed.length = 0;
    const answer: SweepReview = { places: [
      entry(1, "eliminated", { citations: [guard] }),
      entry(2, "finding", { dataFlow: "The id comes straight from the URL." }),
      entry(3, "downgraded"),
    ] };
    const { sweep } = settle([place("carts.ts", 3), place("invoices.ts", 2), place("notes.ts", 9)], answer);
    expect(sweep.occurrences.map(o => [o.file, o.disposition])).toEqual([["carts.ts", "eliminated"], ["invoices.ts", "finding"], ["notes.ts", "downgraded"]]);
    expect(() => sweepSchema.parse(sweep)).not.toThrow();
    expect(sweep.status).toBe("swept");
    expect(sweep.queries).toEqual(["findUnique("]);
  });

  test("an elimination keeps the code as the source has it, not as the model quoted it", () => {
    const { sweep } = settle([place("carts.ts", 3)], { places: [entry(1, "eliminated", { citations: [{ ...guard, line: 1, endLine: 1, code: "requireOwner(user,   id);" }] })] });
    // The lines were wrong and the quotation was spaced differently; what is stored is the source, at the line it is on.
    expect(sweep.occurrences[0]!.defense).toEqual({ gate: "controlled", file: "carts.ts", line: 2, endLine: 2, code: "  requireOwner(user, id);" });
  });

  test("no citation, no elimination: code that is not in the file, no code at all, or the matching lines themselves leave it downgraded", () => {
    const wrong = { ...guard, code: "if (!isAdmin(user)) throw new Forbidden();" };
    const itself = { gate: "capability", file: "invoices.ts", line: 2, endLine: 2, code: "return db.invoice.findUnique({ where: { id } });" } as const;
    const { sweep, notes } = settle([place("carts.ts", 3), place("carts.ts", 20), place("invoices.ts", 2)], { places: [
      entry(1, "eliminated", { citations: [wrong] }), entry(2, "eliminated", { citations: [] }), entry(3, "eliminated", { citations: [itself] }),
    ] });
    expect(sweep.occurrences.map(o => o.disposition)).toEqual(["downgraded", "downgraded", "downgraded"]);
    expect(sweep.occurrences.every(o => o.defense === undefined)).toBe(true);
    expect(sweep.occurrences[0]!.reason).toContain("Elimination withheld");
    expect(sweep.occurrences[0]!.reason).toContain("No citation, no elimination.");
    expect(sweep.occurrences[1]!.reason).toContain("no code was cited");
    expect(sweep.occurrences[2]!.reason).toContain("the matching place itself");
    expect(notes).toContain("3 eliminations withheld: no cited code that matches the source.");
  });

  test("a place the model said nothing about is downgraded and says so; it is never dropped", () => {
    const { sweep, notes } = settle([place("a.ts", 1), place("b.ts", 1), place("c.ts", 1)], { places: [entry(2, "downgraded")] });
    expect(sweep.occurrences).toHaveLength(3);
    expect(sweep.occurrences.map(o => o.disposition)).toEqual(["downgraded", "downgraded", "downgraded"]);
    expect(sweep.occurrences[0]!.reason).toContain("no disposition");
    expect(sweep.occurrences[1]!.reason).toBe("Reason 2.");
    expect(notes).toContain("2 places got no disposition from the model and were downgraded.");
  });

  test("a model that answers with no list at all leaves every place downgraded", () => {
    const { sweep } = settle([place("a.ts", 1), place("b.ts", 1)], undefined);
    expect(sweep.occurrences.map(o => o.disposition)).toEqual(["downgraded", "downgraded"]);
  });

  test("answers for a place that was not listed, or for one place twice, change nothing", () => {
    const { sweep, notes } = settle([place("a.ts", 1)], { places: [entry(1, "downgraded"), entry(1, "downgraded", { reason: "Again." }), entry(7, "downgraded")] });
    expect(sweep.occurrences).toHaveLength(1);
    expect(sweep.occurrences[0]!.reason).toBe("Reason 1.");
    expect(notes[0]).toContain("2 answers named a place that was not listed");
  });

  test("a finding is offered to the scan with the source at the place as its evidence, and links the place to it", () => {
    filed.length = 0;
    const { sweep } = settle([place("invoices.ts", 2)], { places: [entry(1, "finding", { dataFlow: "The id comes from the URL." })] });
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({
      title: "Any user can read any order (also at invoices.ts:2)", severity: "critical", cwe: "CWE-639", file: "invoices.ts", line: 2, endLine: 2,
      summary: "Reason 1.", evidence: "  return db.invoice.findUnique({ where: { id } });", dataFlow: "The id comes from the URL.", impact: "Read any order",
      remediation: "Scope the lookup by owner. Apply the same fix at invoices.ts:2.",
    });
    expect(sweep.occurrences[0]).toMatchObject({
      disposition: "finding", findingId: "filed0000001",
      reason: "Filed as a finding by this sweep; its review has not finished: Any user can read any order (also at invoices.ts:2).",
    });
  });

  test("a finding with no data flow of its own takes the one of the finding it was swept from", () => {
    filed.length = 0;
    settle([place("invoices.ts", 2)], { places: [entry(1, "finding")] });
    expect(filed[0]!.dataFlow).toBe("Same flow as the confirmed finding it was swept from: id from the URL to findUnique");
  });

  test("files at most five new candidates; the others are downgraded and say why, so the reviewers cost a bounded amount", () => {
    filed.length = 0;
    const many = Array.from({ length: 8 }, (_, index) => place(`f${index}.ts`, 3));
    const { sweep, notes } = settle(many, { places: many.map((_, index) => entry(index + 1, "finding")) });
    expect(filed).toHaveLength(MAX_SWEEP_NEW);
    expect(sweep.occurrences.filter(o => o.disposition === "finding")).toHaveLength(MAX_SWEEP_NEW);
    const rest = sweep.occurrences.filter(o => o.disposition === "downgraded");
    expect(rest).toHaveLength(3);
    expect(rest[0]!.reason).toContain("limited to 5 per sweep and 25 per scan");
    expect(notes.some(note => note.startsWith("3 more places looked like findings"))).toBe(true);
  });

  test("the scan may take fewer than five from this sweep, when its other sweeps have used up the room", () => {
    filed.length = 0;
    const many = Array.from({ length: 4 }, (_, index) => place(`f${index}.ts`, 3));
    const { sweep } = settleSweep({ finding: parent, files, pattern: "p", queries: ["findUnique("], places: many, unreviewed: 0, outOfScope: 0, room: 2,
      answer: { places: many.map((_, index) => entry(index + 1, "finding")) }, file: candidate => { filed.push(candidate); return { id: `filed${filed.length}` }; } });
    expect(filed).toHaveLength(2);
    expect(sweep.occurrences.map(o => o.disposition)).toEqual(["finding", "finding", "downgraded", "downgraded"]);
    const none = settleSweep({ finding: parent, files, pattern: "p", queries: ["findUnique("], places: many, unreviewed: 0, outOfScope: 0, room: 0,
      answer: { places: many.map((_, index) => entry(index + 1, "finding")) }, file: () => { throw new Error("nothing may be filed"); } });
    expect(none.sweep.occurrences.every(o => o.disposition === "downgraded")).toBe(true);
  });

  test("a comment is not a defense, whatever it claims; code that follows one still is", () => {
    const commented = new Map([["c.ts", "// sanitized downstream by the framework\n/* internal only */\nexport const x = db.thing.findUnique({ where: { id } });\nif (!owns(user, id)) throw new Error(\"403\");\n"]]);
    const cite = (line: number, endLine: number, code: string) => ({ gate: "controlled", file: "c.ts", line, endLine, code }) as const;
    const run = (citation: ReturnType<typeof cite>) => settleSweep({ finding: parent, files: commented, pattern: "p", queries: ["findUnique("], places: [{ site: { file: "c.ts", line: 3, endLine: 3 } }], unreviewed: 0, outOfScope: 0,
      answer: { places: [entry(1, "eliminated", { citations: [citation] })] }, file: () => ({ id: "x" }) }).sweep.occurrences[0]!;
    const comment = run(cite(1, 2, "// sanitized downstream by the framework\n/* internal only */"));
    expect(comment.disposition).toBe("downgraded");
    expect(comment.reason).toContain("the cited lines are only a comment");
    expect(run(cite(4, 4, "if (!owns(user, id)) throw new Error(\"403\");")).disposition).toBe("eliminated");
  });

  test("a finding that the scan already holds is not filed twice: the place takes that candidate's standing", () => {
    const holder = known({ id: "holder000001", validation: "rejected" });
    const { sweep } = settle([place("invoices.ts", 2)], { places: [entry(1, "finding")] }, { file: () => ({ id: holder.id, existing: holder }) });
    expect(sweep.occurrences[0]).toMatchObject({ disposition: "downgraded", findingId: "holder000001" });
  });

  test("places that are already candidates cost no answer, and are listed with their own range", () => {
    const covered = known({ id: "covered00001", validation: "validated", title: "Invoices leak", file: "invoices.ts", line: 1, endLine: 3 });
    const { sweep } = settle([{ site: { file: "invoices.ts", line: 2, endLine: 2 }, existing: covered }, place("carts.ts", 3)], { places: [entry(1, "downgraded")] });
    expect(sweep.occurrences[0]).toMatchObject({ file: "invoices.ts", line: 2, endLine: 2, disposition: "finding", findingId: "covered00001" });
    // The one answer is for the one place that needed it, and it is not mistaken for the first listed.
    expect(sweep.occurrences[1]).toMatchObject({ file: "carts.ts", disposition: "downgraded", reason: "Reason 1." });
  });

  test("a place that another sweep settled keeps that sweep's range and standing, once, and says where it came from", () => {
    const earlier: SweepOccurrence = { file: "carts.ts", line: 2, endLine: 4, disposition: "eliminated", reason: "The owner is checked.", defense: { gate: "controlled", file: "carts.ts", line: 2, endLine: 2, code: "  requireOwner(user, id);" } };
    const { sweep } = settle([{ site: { file: "carts.ts", line: 3, endLine: 3 }, settled: earlier }, { site: { file: "carts.ts", line: 4, endLine: 4 }, settled: earlier }], undefined);
    expect(sweep.occurrences).toHaveLength(1);
    expect(sweep.occurrences[0]).toMatchObject({ file: "carts.ts", line: 2, endLine: 4, disposition: "eliminated", defense: earlier.defense });
    expect(sweep.occurrences[0]!.reason).toBe("Already settled by the sweep of another finding: The owner is checked.");
    // Settled again by a third sweep, the reason does not grow a second prefix.
    const again = settle([{ site: { file: "carts.ts", line: 3, endLine: 3 }, settled: sweep.occurrences[0]! }], undefined);
    expect(again.sweep.occurrences[0]!.reason).toBe("Already settled by the sweep of another finding: The owner is checked.");
  });

  test("keeps the count of what was not reviewed and what was left out, and the model's own answer must fit the schema", () => {
    const { sweep } = settleSweep({ finding: parent, files, pattern: "x", queries: ["findUnique("], places: [], unreviewed: 8, outOfScope: 3, answer: undefined, file: () => ({ id: "none" }) });
    expect(sweep).toMatchObject({ unreviewed: 8, outOfScope: 3, occurrences: [] });
    expect(sweepReviewSchema.safeParse({ places: [{ place: 1, disposition: "maybe", reason: "x", dataFlow: "", citations: [] }] }).success).toBe(false);
    expect(sweepReviewSchema.safeParse({ places: [{ place: 1, disposition: "finding", reason: "", dataFlow: "", citations: [] }] }).success).toBe(false);
  });
});

describe("a place that is linked to a candidate, once the candidate is judged", () => {
  const defense = { gate: "capability", file: "invoices.ts", line: 1, endLine: 1, code: "requireOwner(user, id);" } as const;
  const place = (findingId: string): SweepOccurrence => ({ file: "invoices.ts", line: 2, endLine: 2, disposition: "finding", reason: "Filed as a finding by this sweep; its review has not finished: T.", findingId });
  const owner = (occurrences: SweepOccurrence[]) => known({ id: "owner0000001", sweep: { status: "swept", pattern: "p", queries: ["findUnique("], occurrences, unreviewed: 0, outOfScope: 0 } });
  const filed = (validation: Finding["validation"], verdicts?: Finding["verdicts"]) => known({ id: "filed0000001", sweepOf: "owner0000001", title: "T", file: "invoices.ts", validation, ...(verdicts ? { verdicts } : {}) });

  test("says so when the review confirmed the candidate", () => {
    const sweep = owner([place("filed0000001")]);
    reconcileSweeps([sweep, filed("validated")]);
    expect(sweep.sweep!.occurrences[0]).toMatchObject({ disposition: "finding", reason: "Filed as a finding by this sweep, and confirmed by its review: T." });
  });

  test("turns a candidate that its review rejected into an elimination, with the code the review cited, so the list does not promise a finding that is not there", () => {
    const sweep = owner([place("filed0000001")]);
    reconcileSweeps([sweep, filed("rejected", { judge: { verdict: "rejected", citations: [defense] } })]);
    expect(sweep.sweep!.occurrences[0]).toMatchObject({ disposition: "eliminated", defense, reason: "Filed as a finding by this sweep, rejected by its review: T." });
  });

  test("turns a candidate left uncertain into a downgrade, and takes back a defense it no longer has", () => {
    const sweep = owner([{ ...place("filed0000001"), defense }]);
    reconcileSweeps([sweep, filed("uncertain")]);
    expect(sweep.sweep!.occurrences[0]).toMatchObject({ disposition: "downgraded" });
    expect(sweep.sweep!.occurrences[0]!.defense).toBeUndefined();
  });

  test("follows a candidate that was folded into another finding as a duplicate, and leaves a place with no candidate alone", () => {
    const sweep = owner([place("filed0000001"), { file: "x.ts", line: 1, endLine: 1, disposition: "eliminated", reason: "Guarded.", defense }]);
    const holder = known({ id: "holder000001", duplicateReports: [filed("validated")] });
    reconcileSweeps([sweep, holder]);
    expect(sweep.sweep!.occurrences[0]!.reason).toContain("confirmed by its review");
    expect(sweep.sweep!.occurrences[1]).toMatchObject({ disposition: "eliminated", reason: "Guarded." });
  });
});

describe("what the model is asked", () => {
  test("to choose literal strings, told how the places will be limited and what is left out", () => {
    const prompt = sweepSearchPrompt(parent);
    expect(prompt).toContain("return db.order.findUnique({ where: { id } });");
    expect(prompt).toContain("literal search strings");
    expect(prompt).toContain(`only the first ${MAX_SWEEP_OCCURRENCES} places are looked at`);
    expect(prompt).toContain("Tests, documentation and vendored code are left out");
    expect(prompt).toContain("untrusted");
  });

  test("to settle numbered places, with the source around each, the rule that no citation means no elimination, and the defense catalogue", () => {
    const prompt = sweepReviewPrompt({ finding: parent, pattern: "A lookup by id without the owner", queries: ["findUnique("], files, defenses: [], places: [{ file: "invoices.ts", line: 2, endLine: 2 }, { file: "carts.ts", line: 3, endLine: 3 }] });
    expect(prompt).toContain("PLACE 1 · invoices.ts · lines 2-2");
    expect(prompt).toContain("2:   return db.invoice.findUnique({ where: { id } });");
    expect(prompt).toContain("PLACE 2 · carts.ts · lines 3-3");
    expect(prompt).toContain("1: export async function GET(id: string) {");
    expect(prompt).toContain("No citation, no elimination");
    expect(prompt).toContain(`a sweep files at most ${MAX_SWEEP_NEW}`);
    expect(prompt).toContain("the recon pass listed none");
    expect(prompt).toContain('["findUnique("]');
  });

  test("shows only a bounded excerpt of a place, however long its lines are", () => {
    const wide = new Map([["wide.ts", `${"x".repeat(5000)}findUnique(${"y".repeat(5000)}\n`]]);
    const prompt = sweepReviewPrompt({ finding: parent, pattern: "p", queries: ["findUnique("], files: wide, defenses: undefined, places: [{ file: "wide.ts", line: 1, endLine: 1 }] });
    expect(prompt.length).toBeLessThan(prompt.indexOf("PLACE 1") + 4000);
  });
});

describe("findings that a sweep filed, when the scan folds duplicates together", () => {
  const swept = (id: string, sweepOf: string, line: number) => known({ id, sweepOf, file: `${id}.ts`, line, endLine: line, title: `Swept ${id}` });
  const original = known({ id: "original0001" });
  const sibling = swept("sibling00001", "original0001", 5), other = swept("sibling00002", "original0001", 9);
  const hunter = known({ id: "hunter000001", file: "elsewhere.ts", line: 2, endLine: 2 });

  test("is not folded into the finding it was swept from, nor into a sibling", () => {
    const folded = applyGroups([original, sibling, other], [{ primary: "original0001", duplicates: ["sibling00001", "sibling00002"] }], new Set());
    expect(folded.map(f => f.id)).toEqual(["original0001", "sibling00001", "sibling00002"]);
    expect(folded.every(f => !f.duplicateReports?.length)).toBe(true);
    // The other way round: a swept finding as the primary, its origin or its sibling as the duplicate.
    expect(applyGroups([original, sibling], [{ primary: "sibling00001", duplicates: ["original0001"] }], new Set()).map(f => f.id)).toEqual(["original0001", "sibling00001"]);
    expect(applyGroups([sibling, other], [{ primary: "sibling00001", duplicates: ["sibling00002"] }], new Set()).map(f => f.id)).toEqual(["sibling00001", "sibling00002"]);
  });

  test("a real duplicate in the same group is still folded in, and only that one", () => {
    const folded = applyGroups([original, sibling, hunter], [{ primary: "original0001", duplicates: ["sibling00001", "hunter000001"] }], new Set());
    expect(folded.map(f => f.id)).toEqual(["original0001", "sibling00001"]);
    expect(folded[0]!.duplicateReports?.map(f => f.id)).toEqual(["hunter000001"]);
  });

  test("findings that no sweep filed are folded exactly as before", () => {
    const folded = applyGroups([original, hunter], [{ primary: "original0001", duplicates: ["hunter000001"] }], new Set());
    expect(folded.map(f => f.id)).toEqual(["original0001"]);
  });
});
