import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { reviewed } from "./review-fixture";
import { newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { coverageSummary } from "../../../src/harnesses/code-scanning/coverage";
import { Store } from "../../../src/harnesses/code-scanning/store";
import { reportSchema, type Finding, type Report } from "../../../src/harnesses/code-scanning/types";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";
import { occurrencePill, scanTally } from "../../../src/shared/sweep";

/**
 * A whole scan in which a fake model plays recon, the hunters, the three reviewers, the proof writer and the sweep, so
 * that what the sweep does to a scan is seen as the scan keeps it: the places it settled, the findings it filed, what
 * those findings go through, what it costs, and the count that checks it.
 */
const ORDERS = 'export async function GET(id: string, user: User) {\n  if (!user) throw new Error("401");\n  return db.order.findUnique({ where: { id } });\n}\n';
const INVOICES = "export async function GET(id: string) {\n  return db.invoice.findUnique({ where: { id } });\n}\n";
const CARTS = "export async function GET(id: string, user: User) {\n  requireOwner(user, id);\n  return db.cart.findUnique({ where: { id } });\n}\n";
const NOTES = "export async function GET(id: string) {\n  return db.note.findUnique({ where: { id } });\n}\n";
const FILES = { "orders.ts": ORDERS, "invoices.ts": INVOICES, "carts.ts": CARTS, "notes.ts": NOTES, "tests/orders.test.ts": "db.order.findUnique({ where: { id: 1 } });\n" };
const recon = { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [], defenses: [] };
const hunted = { title: "Any user can read any order", severity: "critical", cwe: "CWE-639", file: "orders.ts", line: 3, endLine: 3,
  evidence: "return db.order.findUnique({ where: { id } });", summary: "No ownership check", dataFlow: "id from URL to findUnique", impact: "Read any order", remediation: "Scope by owner" };
const pass = { reachable: "pass", controlled: "pass", capability: "pass" } as const;
const verdict = (value: string, extra: object = {}) => ({ verdict: value, severity: "critical", reason: `Fixture ${value}`, gates: pass, citations: [], ...extra });
const REVIEWERS = ["Advocacy", "Validation", "Judgment"];
const SEARCH = { pattern: "A lookup by id that does not check who owns the record", queries: ["findUnique("] };
const guard = { gate: "controlled", file: "carts.ts", line: 2, endLine: 2, code: "requireOwner(user, id);" } as const;

type Place = { n: number; file: string; from: number; to: number };
const placesIn = (prompt: string): Place[] => [...prompt.matchAll(/^PLACE (\d+) · (.+) · lines (\d+)-(\d+)$/gm)].map(m => ({ n: Number(m[1]), file: m[2]!, from: Number(m[3]), to: Number(m[4]) }));
/** What a careful reviewer says of the four-file project: invoices has the flaw, carts checks the owner, notes is a gap. */
const settled = (places: Place[]) => ({ places: places.map(place => place.file === "invoices.ts"
  ? { place: place.n, disposition: "finding", reason: "Same lookup, no owner check.", dataFlow: "The id is read from the URL and used as the key.", citations: [] }
  : place.file === "carts.ts"
    ? { place: place.n, disposition: "eliminated", reason: "The owner is checked first.", dataFlow: "", citations: [guard] }
    : { place: place.n, disposition: "downgraded", reason: "Notes are not private, so this is a hardening gap.", dataFlow: "", citations: [] }) });

interface Plan {
  files?: Record<string, string>;
  /** Findings the report already holds when the scan begins, as an earlier run of it left them. */
  seed?: Finding[];
  hunted?: object[];
  search?: (o: AgentOptions<unknown>, attempt: number) => unknown;
  review?: (places: Place[], prompt: string) => unknown;
  verdict?: (o: AgentOptions<unknown>) => object;
  compare?: (records: { id: string; file: string }[]) => object;
  onSweep?: (o: AgentOptions<unknown>) => void;
}
async function run(plan: Plan = {}) {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-sweep-"));
  try {
    for (const [name, text] of Object.entries(plan.files ?? FILES)) { await mkdir(dirname(join(root, name)), { recursive: true }); await writeFile(join(root, name), text); }
    const report = newReport(root, "test"), store = new Store(root, join(root, ".omniwarrant"));
    report.findings.push(...(plan.seed ?? []));
    const calls: { name: string; prompt: string }[] = [];
    let inFlight = 0, overlap = 0, searches = 0;
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.(); o.onFinish?.("completed");
      calls.push({ name: o.name, prompt: o.prompt });
      const sweeping = o.name.startsWith("Sweep ");
      if (sweeping) { inFlight++; overlap = Math.max(overlap, inFlight); plan.onSweep?.(o as AgentOptions<unknown>); await new Promise(resolve => setTimeout(resolve, 10)); }
      try {
        if (o.name === "Recon") return o.schema.parse(recon);
        if (REVIEWERS.includes(o.name)) return o.schema.parse(plan.verdict?.(o as AgentOptions<unknown>) ?? verdict("validated"));
        if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
        if (o.name === "Sweep search") return o.schema.parse(plan.search ? plan.search(o as AgentOptions<unknown>, ++searches) : SEARCH);
        if (o.name === "Sweep review") return o.schema.parse((plan.review ?? ((places: Place[]) => settled(places)))(placesIn(o.prompt), o.prompt));
        if (o.name === "Compare findings") return o.schema.parse(plan.compare ? plan.compare(JSON.parse(o.prompt.slice(o.prompt.indexOf("Records:\n") + 9))) : { groups: [] });
        return o.schema.parse({ findings: plan.hunted ?? [hunted], reviews: reviewed(o.prompt).map(r => ({ ...r, defect: "reported" })) });
      } finally { if (sweeping) inFlight--; }
    } };
    await scan({ report, store, client, steps: 4, workers: 4, limits: { retryDelayMs: 5 }, signal: AbortSignal.timeout(25000), onChange() {} });
    return { report, store, calls, overlap, saved: await store.latest(report.id), names: () => calls.map(call => call.name) };
  } finally { await rm(root, { recursive: true, force: true }); }
}
const count = (names: string[], name: string) => names.filter(entry => entry === name).length;
const byFile = (report: Report, file: string): Finding => report.findings.find(f => f.file === file)!;
const trace = (report: Report, id: string) => report.execution!.tasks.find(t => t.id === id)!.trace.map(e => e.text);

describe("a confirmed finding is swept", () => {
  test("every other place with the same pattern gets a disposition, and the ones that are not code under review are left out", async () => {
    const { report, saved, calls } = await run();
    expect(report.state).toBe("complete");
    const parent = byFile(report, "orders.ts");
    expect(parent.validation).toBe("validated");
    expect(parent.sweep).toMatchObject({ status: "swept", queries: SEARCH.queries, pattern: SEARCH.pattern, unreviewed: 0, outOfScope: 1 });
    expect(parent.sweep!.occurrences.map(o => [o.file, o.line, o.disposition])).toEqual([["carts.ts", 3, "eliminated"], ["invoices.ts", 2, "finding"], ["notes.ts", 2, "downgraded"]]);
    // The review was shown those three places, numbered, and neither the finding's own lines nor the test file.
    const review = calls.find(call => call.name === "Sweep review")!;
    expect(placesIn(review.prompt).map(place => place.file)).toEqual(["carts.ts", "invoices.ts", "notes.ts"]);
    expect(review.prompt).not.toContain("PLACE 1 · orders.ts");
    // (The navigation paths every agent is given name the test file; no place does.)
    expect(review.prompt).not.toMatch(/^PLACE \d+ · tests\//m);
    // What is kept survives a save and reads back as the same scan.
    expect(saved.findings.find(f => f.file === "orders.ts")!.sweep).toEqual(parent.sweep);
    expect(() => reportSchema.parse(JSON.parse(JSON.stringify(saved)))).not.toThrow();
  });

  test("an elimination keeps the code that stops it, as the source has it", async () => {
    const { report } = await run();
    const eliminated = byFile(report, "orders.ts").sweep!.occurrences.find(o => o.disposition === "eliminated")!;
    expect(eliminated.defense).toEqual({ gate: "controlled", file: "carts.ts", line: 2, endLine: 2, code: "  requireOwner(user, id);" });
    expect(eliminated.reason).toBe("The owner is checked first.");
  });

  test("a place that is a finding becomes a candidate with the source as its evidence, and goes through the same three reviewers and a proof", async () => {
    const { report, names } = await run();
    const parent = byFile(report, "orders.ts"), filed = byFile(report, "invoices.ts");
    expect(filed).toMatchObject({
      sweepOf: parent.id, validation: "validated", severity: "critical", cwe: "CWE-639", line: 2, endLine: 2,
      title: "Any user can read any order (also at invoices.ts:2)", evidence: "  return db.invoice.findUnique({ where: { id } });",
      summary: "Same lookup, no owner check.", dataFlow: "The id is read from the URL and used as the key.",
    });
    expect(filed.remediation).toBe("Scope by owner Apply the same fix at invoices.ts:2.");
    for (const name of REVIEWERS) expect(count(names(), name)).toBe(2);
    expect(count(names(), "Proof of concept")).toBe(2);
    expect(filed.poc?.status).toBe("unavailable");
    expect(parent.sweep!.occurrences.find(o => o.file === "invoices.ts")).toMatchObject({ disposition: "finding", findingId: filed.id });
    expect(report.execution!.tasks.find(t => t.id === `advocate-${filed.id}`)!.state).toBe("complete");
  });

  test("is asked for after the judge confirms, takes two calls, and is not asked for again for the finding it filed", async () => {
    const { report, names } = await run();
    const order = names();
    expect(order.indexOf("Sweep search")).toBeGreaterThan(order.indexOf("Judgment"));
    expect(order.indexOf("Sweep review")).toBeGreaterThan(order.indexOf("Sweep search"));
    expect(count(order, "Sweep search")).toBe(1);
    expect(count(order, "Sweep review")).toBe(1);
    const filed = byFile(report, "invoices.ts");
    expect(filed.sweep).toBeUndefined();
    expect(report.execution!.tasks.some(t => t.id === `sweep-${filed.id}`)).toBe(false);
    expect(report.execution!.tasks.find(t => t.id === `sweep-${byFile(report, "orders.ts").id}`)).toMatchObject({ role: "sweep", state: "complete" });
  });

  test("is never asked for a finding that was not confirmed", async () => {
    const { report, names } = await run({ verdict: () => verdict("uncertain") });
    expect(report.findings[0]!.validation).toBe("uncertain");
    expect(names().some(name => name.startsWith("Sweep"))).toBe(false);
    expect(report.execution!.tasks.some(t => t.role === "sweep")).toBe(false);
    expect(report.findings[0]!.sweep).toBeUndefined();
  });

  test("a search that matches nothing else makes one call, and says so: no occurrences", async () => {
    const { report, names } = await run({ search: () => ({ pattern: "A unique case", queries: ["no other place has this text"] }) });
    expect(report.state).toBe("complete");
    expect(count(names(), "Sweep search")).toBe(1);
    expect(count(names(), "Sweep review")).toBe(0);
    const parent = report.findings[0]!;
    expect(parent.sweep).toMatchObject({ status: "swept", occurrences: [], unreviewed: 0 });
    expect(occurrencePill(parent.sweep)).toMatchObject({ text: "0 occurrences" });
    expect(trace(report, `sweep-${parent.id}`).some(text => text.includes("No other place with the same pattern"))).toBe(true);
  });

  test("tells the model what it will and will not see, and keeps the project's own words out of the instructions", async () => {
    const { calls } = await run();
    const search = calls.find(call => call.name === "Sweep search")!.prompt;
    expect(search).toContain("return db.order.findUnique({ where: { id } });");
    expect(search).toContain("Tests, documentation and vendored code are left out");
    expect(calls.find(call => call.name === "Sweep review")!.prompt).toContain("No citation, no elimination");
  });
});

describe("the count that checks the scan", () => {
  test("candidates are confirmed, eliminated or downgraded, a place is counted once, and the scan says so as it finishes", async () => {
    const { report } = await run();
    const tally = scanTally(report);
    // Two findings (the hunter's and the one the sweep filed) and the two places that only the sweep looked at.
    expect(tally).toMatchObject({ candidates: 4, confirmed: 2, eliminated: 1, downgraded: 1, undecided: 0, merged: 0, places: 2, missing: [], balanced: true });
    expect(tally.confirmed + tally.eliminated + tally.downgraded).toBe(tally.candidates);
    const line = report.events.find(event => event.message.includes("Count check:"))!;
    expect(line.message).toBe("coordinator: Count check: 4 candidates = 2 confirmed + 1 eliminated + 1 downgraded (2 of them places that only a sweep looked at).");
    expect(report.events.at(-1)!.message).toContain("Scan finished");
  });

  test("a finding that its review rejects is counted as eliminated, and the place that led to it says so instead of promising a finding", async () => {
    const rejecting = (o: AgentOptions<unknown>) => o.prompt.includes('"file":"invoices.ts"')
      ? verdict("rejected", { gates: { ...pass, capability: "fail" }, citations: [{ gate: "capability", file: "invoices.ts", line: 1, endLine: 1, code: "export async function GET(id: string) {" }] })
      : verdict("validated");
    const { report } = await run({ verdict: rejecting });
    const parent = byFile(report, "orders.ts"), filed = byFile(report, "invoices.ts");
    expect(filed.validation).toBe("rejected");
    const place = parent.sweep!.occurrences.find(o => o.file === "invoices.ts")!;
    expect(place).toMatchObject({ disposition: "eliminated", findingId: filed.id });
    expect(place.defense).toMatchObject({ file: "invoices.ts", line: 1 });
    expect(place.reason).toContain("rejected by its review");
    expect(occurrencePill(parent.sweep)!.tone).toBe("muted");
    expect(scanTally(report)).toMatchObject({ candidates: 4, confirmed: 1, eliminated: 2, downgraded: 1 });
  });

  test("a sweep-born finding is never folded into the finding it came from, even when the comparison says it is a duplicate", async () => {
    const { report, calls } = await run({ compare: records => ({ groups: [{ primary: records.find(r => r.file === "orders.ts")!.id, duplicates: [records.find(r => r.file === "invoices.ts")!.id] }] }) });
    expect(calls.some(call => call.name === "Compare findings")).toBe(true);
    expect(report.findings.map(f => f.file).sort()).toEqual(["invoices.ts", "orders.ts"]);
    expect(report.findings.every(f => !f.duplicateReports?.length)).toBe(true);
    expect(scanTally(report).merged).toBe(0);
  });
});

describe("what a sweep costs is bounded", () => {
  const many = Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`f${String(index + 1).padStart(2, "0")}.ts`, `export const read${index} = (id: string) => db.item${index}.findUnique({ where: { id } });\n`]));

  test("reviews at most twelve places, files at most five of them, and counts what it did not look at", async () => {
    const { report, names, calls } = await run({
      files: { "orders.ts": ORDERS, ...many },
      review: places => ({ places: places.map(place => ({ place: place.n, disposition: "finding", reason: "Same lookup.", dataFlow: "From the URL.", citations: [] })) }),
    });
    const parent = byFile(report, "orders.ts");
    expect(placesIn(calls.find(call => call.name === "Sweep review")!.prompt)).toHaveLength(12);
    expect(parent.sweep!.occurrences).toHaveLength(12);
    expect(parent.sweep!.unreviewed).toBe(2);
    expect(parent.sweep!.occurrences.filter(o => o.disposition === "finding")).toHaveLength(5);
    const rest = parent.sweep!.occurrences.filter(o => o.disposition === "downgraded");
    expect(rest).toHaveLength(7);
    expect(rest.every(o => o.reason.includes("limited to 5 per sweep and 25 per scan"))).toBe(true);
    // Five new candidates, each reviewed and given a proof; none of them swept again.
    expect(report.findings.filter(f => f.sweepOf === parent.id)).toHaveLength(5);
    expect(count(names(), "Advocacy")).toBe(6);
    expect(count(names(), "Sweep search")).toBe(1);
    expect(count(names(), "Sweep review")).toBe(1);
    expect(occurrencePill(parent.sweep)!.text).toBe("12+ occurrences");
  });

  test("what the sweeps of one scan may add is bounded as a whole: with the room nearly used up, the rest is downgraded", async () => {
    // Twenty-three candidates that earlier sweeps filed and a review left uncertain, so nothing reviews them again; one room of two is left.
    const stubs = Array.from({ length: 23 }, (_, index) => `stub line ${index + 1};`);
    const stubbed: Finding[] = Array.from({ length: 23 }, (_, index) => ({ ...hunted, severity: "critical" as const, id: `stub${String(index + 1).padStart(8, "0")}`, title: `Filed earlier ${index + 1}`, file: "stubs.ts", line: index + 1, endLine: index + 1,
      evidence: stubs[index]!, sweepOf: "earlier", validation: "uncertain" as const, validationReason: "Left uncertain." }));
    const places = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`p${index + 1}.ts`, `export const read = (id: string) => db.item${index}.findUnique({ where: { id } });\n`]));
    const { report, names } = await run({
      files: { "orders.ts": ORDERS, "stubs.ts": `${stubs.join("\n")}\n`, ...places }, seed: stubbed,
      review: placed => ({ places: placed.map(place => ({ place: place.n, disposition: "finding", reason: "Same lookup.", dataFlow: "From the URL.", citations: [] })) }),
    });
    expect(report.state).toBe("complete");
    expect(count(names(), "Sweep search")).toBe(1);
    const parent = byFile(report, "orders.ts");
    expect(parent.sweep!.occurrences.filter(o => o.disposition === "finding")).toHaveLength(2);
    const unfiled = parent.sweep!.occurrences.filter(o => o.disposition === "downgraded");
    expect(unfiled).toHaveLength(3);
    expect(unfiled.every(o => o.reason.includes("limited to 5 per sweep and 25 per scan"))).toBe(true);
    expect(report.findings.filter(f => f.sweepOf && f.sweepOf !== "earlier")).toHaveLength(2);
    expect(report.findings.filter(f => f.sweepOf)).toHaveLength(25);
  });

  test("one sweep at a time, and a place that an earlier sweep settled is not judged again", async () => {
    const two = [
      { ...hunted, title: "Orders leak", file: "orders.ts" },
      { ...hunted, title: "Notes leak", file: "notes.ts", line: 2, endLine: 2, evidence: "return db.note.findUnique({ where: { id } });" },
    ];
    const { report, names, calls, overlap } = await run({
      hunted: two, files: { "orders.ts": ORDERS, "notes.ts": NOTES, "carts.ts": CARTS, "invoices.ts": INVOICES },
      review: places => ({ places: places.map(place => place.file === "carts.ts"
        ? { place: place.n, disposition: "eliminated", reason: "The owner is checked first.", dataFlow: "", citations: [guard] }
        : { place: place.n, disposition: "downgraded", reason: "A gap.", dataFlow: "", citations: [] }) }),
    });
    expect(report.state).toBe("complete");
    expect(overlap).toBe(1);
    expect(count(names(), "Sweep search")).toBe(2);
    // Only the sweep that ran first had places to judge; the second found them settled, or already candidates.
    expect(count(names(), "Sweep review")).toBe(1);
    expect(placesIn(calls.find(call => call.name === "Sweep review")!.prompt).map(place => place.file)).toEqual(["carts.ts", "invoices.ts"]);
    const [first, second] = [byFile(report, "orders.ts"), byFile(report, "notes.ts")];
    const range = (finding: Finding, file: string) => finding.sweep!.occurrences.filter(o => o.file === file).map(o => `${o.line}-${o.endLine}`);
    expect(range(first!, "carts.ts")).toEqual(range(second!, "carts.ts"));
    expect(range(first!, "invoices.ts")).toEqual(range(second!, "invoices.ts"));
    const copied = [first!, second!].flatMap(f => f.sweep!.occurrences).filter(o => o.reason.startsWith("Already settled by the sweep of another finding:"));
    expect(copied.length).toBe(2);
    // The two findings, and the two places that only a sweep looked at, once each however many sweeps saw them.
    expect(scanTally(report)).toMatchObject({ candidates: 4, confirmed: 2, eliminated: 1, downgraded: 1, places: 2, balanced: true });
  });
});

describe("a place is judged for the defect that is swept", () => {
  const held = (cwe: string, extra: Partial<Finding> = {}): Finding => ({ ...hunted, severity: "critical" as const, id: "held00000001", cwe, title: "Held for another defect", file: "invoices.ts", line: 2, endLine: 2,
    evidence: "return db.invoice.findUnique({ where: { id } });", validation: "uncertain" as const, validationReason: "Left uncertain.", ...extra });
  const two = { "orders.ts": ORDERS, "invoices.ts": INVOICES };
  // A SQL injection that its review rejected, citing the code that stops it: the verdict says nothing about a missing owner check on the same lines.
  const rejected = (cwe: string) => held(cwe, { title: "SQL injection", validation: "rejected", validationReason: "Rejected.",
    verdicts: { judge: { verdict: "rejected", citations: [{ gate: "capability", file: "invoices.ts", line: 1, endLine: 1, code: "export async function GET(id: string) {" }] } } });

  test("a candidate of the same CWE on those lines answers for the place, and the model is not asked about it", async () => {
    const { report, names } = await run({ files: two, seed: [held("CWE-639")] });
    expect(count(names(), "Sweep review")).toBe(0);
    expect(byFile(report, "orders.ts").sweep!.occurrences).toMatchObject([{ file: "invoices.ts", disposition: "downgraded", findingId: "held00000001" }]);
  });

  test("a candidate of another CWE does not: the sweep is shown the place, and a finding there is filed beside it", async () => {
    const { report, calls, names } = await run({ files: two, seed: [rejected("CWE-89")] });
    expect(report.state).toBe("complete");
    const parent = byFile(report, "orders.ts");
    // The place was put to the model; before, it was settled from the SQL injection's rejection and never judged.
    expect(placesIn(calls.find(call => call.name === "Sweep review")!.prompt).map(place => place.file)).toEqual(["invoices.ts"]);
    const onInvoices = report.findings.filter(f => f.file === "invoices.ts");
    expect(onInvoices.map(f => f.cwe).sort()).toEqual(["CWE-639", "CWE-89"]);
    // The SQL injection is as it was, and the new candidate went through the same three reviewers and a proof.
    expect(onInvoices.find(f => f.cwe === "CWE-89")).toMatchObject({ id: "held00000001", validation: "rejected" });
    const filed = onInvoices.find(f => f.cwe === "CWE-639")!;
    expect(filed).toMatchObject({ sweepOf: parent.id, validation: "validated", title: "Any user can read any order (also at invoices.ts:2)" });
    expect(count(names(), "Judgment")).toBe(2);
    expect(parent.sweep!.occurrences).toHaveLength(1);
    expect(parent.sweep!.occurrences[0]).toMatchObject({ file: "invoices.ts", disposition: "finding", findingId: filed.id });
    expect(parent.sweep!.occurrences[0]!.reason).not.toContain("SQL injection");
  });

  test("what the model says about such a place is what is kept, and the rejection of the other defect is not borrowed", async () => {
    const { report, calls } = await run({ files: two, seed: [rejected("CWE-89")],
      review: places => ({ places: places.map(place => ({ place: place.n, disposition: "downgraded", reason: "The lookup has no owner check, but only public invoices are stored.", dataFlow: "", citations: [] })) }) });
    expect(calls.some(call => call.name === "Sweep review")).toBe(true);
    const place = byFile(report, "orders.ts").sweep!.occurrences[0]!;
    expect(place).toMatchObject({ file: "invoices.ts", disposition: "downgraded", reason: "The lookup has no owner check, but only public invoices are stored." });
    expect(place.defense).toBeUndefined();
    expect(place.findingId).toBeUndefined();
    expect(report.findings.filter(f => f.file === "invoices.ts")).toHaveLength(1);
  });

  const CART_BODY = "export async function GET(id: string, user: User) {\n  requireOwner(user, id);\n  const cart = db.cart.findUnique({ where: { id } });\n  return respond(cart);\n}\n";
  test("a place that the sweeps of two defects both reach is judged by each, and the count checks it once however each drew its lines", async () => {
    const hunters = [
      { ...hunted, title: "Orders leak", file: "orders.ts" },
      { ...hunted, title: "Notes XSS", cwe: "CWE-79", file: "notes.ts", line: 2, endLine: 2, evidence: "return db.note.findUnique({ where: { id } });" },
    ];
    const { report, names, calls } = await run({
      hunted: hunters, files: { "orders.ts": ORDERS, "notes.ts": NOTES, "carts.ts": CART_BODY, "invoices.ts": INVOICES },
      // The second sweep also looks for what follows the lookup, so it draws carts.ts as lines 3-4 where the first has line 3.
      search: o => o.prompt.includes('"title":"Orders leak"') ? SEARCH : { pattern: "Text read from the database is written into the page", queries: ["findUnique(", "respond("] },
      review: places => ({ places: places.map(place => place.file === "carts.ts"
        ? { place: place.n, disposition: "eliminated", reason: "The owner is checked first.", dataFlow: "", citations: [guard] }
        : { place: place.n, disposition: "downgraded", reason: "A gap.", dataFlow: "", citations: [] }) }),
    });
    expect(report.state).toBe("complete");
    expect(count(names(), "Sweep search")).toBe(2);
    // The second sweep looked for another defect, so it did not take the first one's verdicts: each judged its own places.
    expect(count(names(), "Sweep review")).toBe(2);
    expect(calls.filter(call => call.name === "Sweep review").map(call => placesIn(call.prompt).map(place => place.file))).toEqual([
      expect.arrayContaining(["carts.ts", "invoices.ts"]), expect.arrayContaining(["carts.ts", "invoices.ts"]),
    ]);
    const [orders, notes] = [byFile(report, "orders.ts"), byFile(report, "notes.ts")];
    const lines = (finding: Finding) => finding.sweep!.occurrences.map(o => `${o.file}:${o.line}-${o.endLine}`);
    // The other finding's own place is judged for this defect too, as a new place.
    expect(lines(orders)).toEqual(["carts.ts:3-3", "invoices.ts:2-2", "notes.ts:2-2"]);
    expect(lines(notes)).toEqual(["carts.ts:3-4", "invoices.ts:2-2", "orders.ts:3-3"]);
    expect([...orders.sweep!.occurrences, ...notes.sweep!.occurrences].some(o => o.reason.startsWith("Already"))).toBe(false);
    // Two findings, and the two places that only a sweep looked at: carts.ts and invoices.ts, each once.
    expect(scanTally(report)).toMatchObject({ candidates: 4, confirmed: 2, eliminated: 1, downgraded: 1, places: 2, balanced: true });
    expect(report.events.find(event => event.message.includes("Count check:"))!.message)
      .toBe("coordinator: Count check: 4 candidates = 2 confirmed + 1 eliminated + 1 downgraded (2 of them places that only a sweep looked at).");
  });
});

describe("a sweep that does not work", () => {
  test("leaves the finding confirmed and the scan complete, and keeps nothing the provider said", async () => {
    const { report, saved } = await run({ search: () => { throw new Error("upstream said: SECRET source line"); } });
    expect(report.state).toBe("complete");
    expect(coverageSummary(report).partial).toBe(false);
    const parent = report.findings[0]!;
    expect(parent.validation).toBe("validated");
    expect(parent.sweep).toEqual({ status: "unavailable", pattern: "", queries: [], occurrences: [], unreviewed: 0, outOfScope: 0, reason: "The model did not return a usable sweep." });
    expect(occurrencePill(parent.sweep)).toBeUndefined();
    expect(JSON.stringify(saved)).not.toContain("SECRET");
    expect(trace(report, `sweep-${parent.id}`)).toContain(`${parent.id} · no sweep`);
  });

  test("files nothing when the answer about the places cannot be used", async () => {
    const { report } = await run({ review: () => { throw new Error("The model returned invalid structured output"); } });
    expect(report.state).toBe("complete");
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]!.sweep!.status).toBe("unavailable");
  });

  test("a model that names no usable search string says nothing was searched, instead of reporting no occurrences", async () => {
    const { report, names } = await run({ search: () => ({ pattern: "Something", queries: ["ab"] }) });
    expect(report.findings[0]!.sweep).toMatchObject({ status: "unavailable", occurrences: [] });
    expect(report.findings[0]!.sweep!.reason).toContain("named no search string");
    expect(count(names(), "Sweep review")).toBe(0);
    expect(occurrencePill(report.findings[0]!.sweep)).toBeUndefined();
  });

  test("a rate-limited sweep is tried again", async () => {
    const { report, names } = await run({ search: (_, attempt) => { if (attempt === 1) throw new Error("429 Too Many Requests"); return SEARCH; } });
    expect(count(names(), "Sweep search")).toBe(2);
    expect(report.state).toBe("complete");
    expect(report.findings.find(f => f.file === "orders.ts")!.sweep!.status).toBe("swept");
  });

  test("running out of tool rounds in a sweep does not make the review incomplete", async () => {
    const { report } = await run({ onSweep: o => o.onFinish?.("tool_limit") });
    expect(report.state).toBe("complete");
    expect(report.execution!.tasks.filter(t => t.role === "sweep").every(t => t.state === "complete")).toBe(true);
    expect(coverageSummary(report).reasons).toEqual([]);
  });
});

describe("a scan that is resumed", () => {
  test("sweeps a confirmed finding that has none, without filing the same finding twice, and never sweeps the one a sweep filed", async () => {
    const root = await mkdtemp(join(tmpdir(), "omniwarrant-sweep-resume-"));
    try {
      for (const [name, text] of Object.entries(FILES)) { await mkdir(dirname(join(root, name)), { recursive: true }); await writeFile(join(root, name), text); }
      const report = newReport(root, "test"), store = new Store(root, join(root, ".omniwarrant"));
      const names: string[] = [];
      const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
        await o.beforeRequest?.(); o.onFinish?.("completed"); names.push(o.name);
        if (o.name === "Recon") return o.schema.parse(recon);
        if (REVIEWERS.includes(o.name)) return o.schema.parse(verdict("validated"));
        if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
        if (o.name === "Sweep search") return o.schema.parse(SEARCH);
        if (o.name === "Sweep review") return o.schema.parse(settled(placesIn(o.prompt)));
        if (o.name === "Compare findings") return o.schema.parse({ groups: [] });
        return o.schema.parse({ findings: [hunted], reviews: reviewed(o.prompt).map(r => ({ ...r, defect: "reported" })) });
      } };
      const options = { report, store, client, steps: 4, workers: 4, signal: AbortSignal.timeout(25000), onChange() {} };
      await scan(options);
      const filedId = byFile(report, "invoices.ts").id;
      // As a scan from before sweeps left it: confirmed, with no sweep and no sweep task, and the same for the finding the sweep filed.
      for (const finding of report.findings) finding.sweep = undefined;
      report.execution!.tasks = report.execution!.tasks.filter(t => t.role !== "sweep");
      (report as Report).state = "partial";
      names.length = 0;
      await scan(options);
      expect(names.filter(name => name.startsWith("Sweep"))).toEqual(["Sweep search", "Sweep review"]);
      expect(report.findings.map(f => f.file).sort()).toEqual(["invoices.ts", "orders.ts"]);
      expect(byFile(report, "invoices.ts").id).toBe(filedId);
      expect(byFile(report, "invoices.ts").sweep).toBeUndefined();
      // The place the first sweep filed is still the same candidate, now found as one the scan already holds.
      expect(byFile(report, "orders.ts").sweep!.occurrences.find(o => o.file === "invoices.ts")).toMatchObject({ disposition: "finding", findingId: filedId });
      expect((report as Report).state).toBe("complete");
      // Resumed once more, nothing is left to do.
      names.length = 0;
      await scan(options);
      expect(names.filter(name => name.startsWith("Sweep"))).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test("a finding with no usable CWE is the same cause as what its own sweep filed, so sweeping it again does not file that twice", async () => {
    const root = await mkdtemp(join(tmpdir(), "omniwarrant-sweep-resume-"));
    try {
      for (const [name, text] of Object.entries(FILES)) { await mkdir(dirname(join(root, name)), { recursive: true }); await writeFile(join(root, name), text); }
      const report = newReport(root, "test"), store = new Store(root, join(root, ".omniwarrant"));
      const reviews: string[][] = [];
      const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
        await o.beforeRequest?.(); o.onFinish?.("completed");
        if (o.name === "Recon") return o.schema.parse(recon);
        if (REVIEWERS.includes(o.name)) return o.schema.parse(verdict("validated"));
        if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
        if (o.name === "Sweep search") return o.schema.parse(SEARCH);
        if (o.name === "Sweep review") { reviews.push(placesIn(o.prompt).map(place => place.file)); return o.schema.parse(settled(placesIn(o.prompt))); }
        if (o.name === "Compare findings") return o.schema.parse({ groups: [] });
        return o.schema.parse({ findings: [{ ...hunted, cwe: "CWE-0" }], reviews: reviewed(o.prompt).map(r => ({ ...r, defect: "reported" })) });
      } };
      const options = { report, store, client, steps: 4, workers: 4, signal: AbortSignal.timeout(25000), onChange() {} };
      await scan(options);
      expect(report.findings.map(f => [f.file, f.cwe]).sort()).toEqual([["invoices.ts", "CWE-0"], ["orders.ts", "CWE-0"]]);
      const filedId = byFile(report, "invoices.ts").id;
      // As a scan from before sweeps left it, and resumed.
      for (const finding of report.findings) finding.sweep = undefined;
      report.execution!.tasks = report.execution!.tasks.filter(t => t.role !== "sweep");
      (report as Report).state = "partial";
      reviews.length = 0;
      await scan(options);
      // The place the first sweep filed is found again as that candidate, and is not put to the model a second time.
      expect(reviews).toEqual([["carts.ts", "notes.ts"]]);
      expect(report.findings.map(f => f.file).sort()).toEqual(["invoices.ts", "orders.ts"]);
      expect(byFile(report, "orders.ts").sweep!.occurrences.find(o => o.file === "invoices.ts")).toMatchObject({ disposition: "finding", findingId: filedId });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
