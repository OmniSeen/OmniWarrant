import { reviewed, withReviews } from "./review-fixture";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { batchRisk, orderedPaths, planSource, rankSource } from "../../../src/harnesses/code-scanning/coverage";
import { newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";
import type { Project } from "../../../src/harnesses/code-scanning/project";

const recon = { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [] };
// Each repeated word is one match for one family and no other: child_process for injection, bcrypt for
// authentication and sessions, axios for server-side requests.
const times = (word: string, count: number) => `${word}\n`.repeat(count);
const project = (files: [string, string][]): Pick<Project, "files"> => ({ files: new Map(files) });

test("files that match an attack family are read first, and each family's most exposed file before any family's second", () => {
  const ranking = rankSource(project([
    ["src/aaa.ts", "export const b = 2;\n"],
    ["src/api/plain.ts", "export const a = 1;\n"],
    ["src/inj3.ts", times("child_process", 8)], ["src/inj2.ts", times("child_process", 9)], ["src/inj1.ts", times("child_process", 10)],
    ["src/req1.ts", times("axios", 1)], ["src/auth1.ts", times("bcrypt", 2)],
  ]));
  // A plain sum of matches would read the three injection files first; the rounds keep one family from crowding out the rest.
  expect(ranking.order).toEqual(["src/inj1.ts", "src/auth1.ts", "src/req1.ts", "src/inj2.ts", "src/inj3.ts", "src/api/plain.ts", "src/aaa.ts"]);
  expect(ranking.order.map(path => ranking.position(path))).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(ranking.position("src/missing.ts")).toBe(ranking.order.length);
});

test("what a file is most exposed to is the family it ranks best in", () => {
  const ranking = rankSource(project([
    ["src/y.ts", times("child_process", 5)],
    ["src/x.ts", times("child_process", 3) + times("bcrypt", 1)],
    ["src/none.ts", "export {};\n"],
  ]));
  expect(ranking.risk("src/y.ts")).toEqual({ family: "injection", rank: 1, hits: 5, total: 5 });
  // x has more matches for injection (3) but is second there, and first for authentication (1): the better rank wins.
  expect(ranking.risk("src/x.ts")).toEqual({ family: "authentication and sessions", rank: 1, hits: 1, total: 4 });
  expect(ranking.risk("src/none.ts")).toBeUndefined();
});

test("a file with equal ranks in two families is shown for the family where it has more matches", () => {
  const ranking = rankSource(project([["src/only.ts", times("child_process", 2) + times("bcrypt", 4)]]));
  expect(ranking.risk("src/only.ts")).toEqual({ family: "authentication and sessions", rank: 1, hits: 4, total: 6 });
});

test("manifests and configuration come first and tests and documentation last, whatever they match", () => {
  const ranking = rankSource(project([
    ["tests/db.test.ts", times("child_process", 50)],
    ["docs/guide.md", times("bcrypt", 9)],
    ["src/other.ts", "export {};\n"],
    ["package.json", '{"name":"x"}\n'],
    ["src/lib/db.ts", times("child_process", 5)],
    ["next.config.js", times("axios", 3)],
  ]));
  expect(ranking.order).toEqual(["next.config.js", "package.json", "src/lib/db.ts", "src/other.ts", "tests/db.test.ts", "docs/guide.md"]);
});

test("where a file lives changes its place: server code counts double, browser code a third", () => {
  const same = times("child_process", 3);
  const ranking = rankSource(project([["src/components/Panel.tsx", same], ["src/util/x.ts", same], ["src/lib/y.ts", same]]));
  expect(ranking.order).toEqual(["src/lib/y.ts", "src/util/x.ts", "src/components/Panel.tsx"]);
});

test("files that match nothing keep the folder layout order, and ties are broken by name in code point order", () => {
  const ranking = rankSource(project([
    ["src/zeta.ts", "export {};\n"], ["src/api/zz.ts", "export {};\n"], ["src/alpha.ts", "export {};\n"],
    ["src/b.ts", times("child_process", 1)], ["src/a.ts", times("child_process", 1)], ["src/B.ts", times("child_process", 1)],
  ]));
  // B sorts before a by code point (a locale-aware sort would put it after); the files with no match follow, api/ code first.
  expect(ranking.order).toEqual(["src/B.ts", "src/a.ts", "src/b.ts", "src/api/zz.ts", "src/alpha.ts", "src/zeta.ts"]);
});

test("the reading order does not depend on the order the files were listed in", () => {
  const entries: [string, string][] = [
    ["package.json", "{}\n"], ["src/lib/db.ts", times("child_process", 5)], ["src/auth.ts", times("bcrypt", 5)], ["src/x.ts", times("axios", 2)],
    ["src/y.ts", times("axios", 2)], ["src/plain.ts", "export {};\n"], ["tests/a.test.ts", times("child_process", 1)], ["README.md", "hello\n"],
  ];
  const expected = rankSource(project(entries)).order;
  expect(expected).toHaveLength(entries.length);
  for (const shuffled of [[...entries].reverse(), [...entries.slice(3), ...entries.slice(0, 3)], [...entries].sort((a, b) => a[1].length - b[1].length)]) {
    expect(rankSource(project(shuffled)).order).toEqual(expected);
  }
});

test("the plan keeps every character of every file, once, whatever the order", () => {
  const long = (word: string) => `${word}\n`.repeat(6000);   // far above the 16,000 character segment size
  const files: [string, string][] = [["src/a.ts", "export {};\n"], ["src/b.ts", long("child_process")], ["src/c.ts", long("bcrypt")], ["package.json", "{}\n"], ["tests/d.test.ts", long("axios")]];
  const snapshot = { ...project(files), root: "/x", bytes: 0, skipped: 0, limited: false, omissions: [], unread: [], readFiles: new Set<string>() } as Project;
  const ranking = rankSource(snapshot), plan = planSource(snapshot, ranking), segments = plan.flat();
  expect(orderedPaths(snapshot, ranking)).toEqual([...ranking.order]);
  for (const [path, source] of snapshot.files) {
    const parts = segments.filter(segment => segment.path === path).sort((a, b) => a.from - b.from);
    expect(parts[0]!.from).toBe(0);
    expect(parts.at(-1)!.to).toBe(source.length);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.from).toBe(parts[i - 1]!.to);
  }
  // The files first appear in the plan in reading order.
  expect([...new Set(segments.map(segment => segment.path))]).toEqual([...ranking.order]);
  // The default is the ranked order too.
  expect(planSource(snapshot).flat()).toEqual(segments);
});

test("an assignment's static risk lists its most exposed files in reading order, at most three", () => {
  const ranking = rankSource(project([
    ["src/c.ts", times("axios", 1)], ["src/a.ts", times("child_process", 10)], ["src/b.ts", times("bcrypt", 2)], ["src/d.ts", times("axios", 1)],
    ["src/components/s.ts", times("child_process", 3)], ["src/none.ts", "export {};\n"],
  ]));
  const all = ["src/none.ts", "src/d.ts", "src/c.ts", "src/b.ts", "src/a.ts", "src/b.ts"];
  expect(batchRisk(all, ranking)).toEqual({ files: [
    { path: "src/a.ts", family: "injection", rank: 1, hits: 10 },
    { path: "src/b.ts", family: "authentication and sessions", rank: 1, hits: 2 },
    { path: "src/c.ts", family: "server-side requests and files", rank: 1, hits: 1 },
  ] });
  expect(batchRisk(all, ranking, 1)?.files.map(file => file.path)).toEqual(["src/a.ts"]);
  // Three browser-code matches count 0.9, shown without the float noise (3 x 0.3 is 0.8999999999999999).
  expect(batchRisk(["src/components/s.ts"], ranking)?.files[0]?.hits).toBe(0.9);
  expect(batchRisk(["src/none.ts", "src/missing.ts"], ranking)).toBeUndefined();
  expect(batchRisk([], ranking)).toBeUndefined();
});

// --- the whole scan -------------------------------------------------------------------------------------

const filler = (chars: number) => "// filler line\n".repeat(Math.ceil(chars / 15));
async function write(root: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
}
/** Twelve plain files, one that matches an injection pattern whose name sorts last, and a plain one under api/. Three fit a packet. */
async function riskyProject() {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-reading-order-"));
  const files: Record<string, string> = { "zz-risky.ts": times("child_process", 5) + filler(9000), "api/zz-guard.ts": filler(9000) };
  for (let i = 1; i <= 12; i++) files[`f${String(i).padStart(2, "0")}.ts`] = filler(9000);
  await write(root, files);
  return root;
}

test("a scan that stops at its spend limit has read the most exposed file first, and Resume finishes the rest", async () => {
  const root = await riskyProject();
  try {
    const runs: string[] = [];
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.();
      o.signal?.throwIfAborted();
      runs.push(o.name);
      o.onUsage?.(o.name === "Recon" ? 1000 : 3_000_000, 0, 0); // each source review costs $30, past the $25 limit
      o.signal?.throwIfAborted();
      return o.schema.parse(withReviews(o.name === "Recon" ? recon : { findings: [] }, o.prompt));
    } };
    const report = newReport(root, "test"), store = new Store(root, join(root, ".omniwarrant"));
    await scan({ report, store, client, steps: 8, workers: 1, limits: { spendUsd: 25, prices: { input: 10, cachedInput: 1, output: 30 } }, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(report.paused).toEqual({ reason: "spend", limitUsd: 25 });
    const reviews = report.execution!.tasks.filter(t => t.id.startsWith("scope-"));
    expect(reviews.length).toBeGreaterThan(3);
    expect(runs).toEqual(["Recon", `Source review 1/${reviews.length}`]);
    // Only the first packet was read before the stop, and the file that matches an attack family was in it
    // although its name sorts after every other file's.
    expect([...report.readFiles].sort()).toEqual(["api/zz-guard.ts", "f01.ts", "zz-risky.ts"]);
    expect(report.execution!.events.some(e => e.text.startsWith("Reading order: 1 of 14 files match attack-family patterns"))).toBe(true);
    // The assignment says why: it holds the most exposed file for injection, and the assignments after it hold nothing that matched.
    expect(reviews[0]!.risk).toEqual({ files: [{ path: "zz-risky.ts", family: "injection", rank: 1, hits: 5 }] });
    expect(reviews.slice(1).every(t => t.risk === undefined)).toBe(true);
    // It is saved with the checkpoint.
    expect((await store.latest(report.id)).execution!.tasks.find(t => t.id === "scope-001")!.risk).toEqual(reviews[0]!.risk);

    // A checkpoint saved before static risk existed has none, and Resume does not invent one: the plan it saved stays as it was.
    const plan = JSON.stringify(report.execution!.tasks.filter(t => t.role === "research").map(t => [t.id, t.segments]));
    for (const task of report.execution!.tasks) delete task.risk;
    report.paused = undefined; (report as { state: string }).state = "running";
    await scan({ report, store, client, steps: 8, workers: 1, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(report.state).toBe("complete");
    expect(JSON.stringify(report.execution!.tasks.filter(t => t.role === "research").map(t => [t.id, t.segments]))).toBe(plan);
    expect(report.execution!.tasks.every(t => t.risk === undefined)).toBe(true);
    expect(report.readFiles).toHaveLength(14);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("source reviews are started in reading order, not in folder order", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-queue-order-"));
  try {
    // Reading order: i1, a1, i2, a2, i3, a3 (the first, second and third most exposed file of two families), then
    // api/auth.ts, only fourth for authentication, then the files that match nothing. Three files fit a packet.
    const files: Record<string, string> = { "api/auth.ts": times("bcrypt", 1) + filler(9000), "f1.ts": filler(9000), "f2.ts": filler(9000), "f3.ts": filler(9000) };
    for (const [i, hits] of [[1, 9], [2, 8], [3, 7]] as const) files[`i${i}.ts`] = times("child_process", hits) + filler(9000);
    for (const [i, hits] of [[1, 5], [2, 4], [3, 3]] as const) files[`a${i}.ts`] = times("bcrypt", hits) + filler(9000);
    await write(root, files);
    const started: string[] = [];
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.();
      if (o.name.startsWith("Source review")) started.push(o.name);
      return o.schema.parse(withReviews(o.name === "Recon" ? recon : { findings: [] }, o.prompt));
    } };
    const report = newReport(root, "test");
    await scan({ report, store: new Store(root, join(root, ".omniwarrant")), client, steps: 8, workers: 1, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(report.state).toBe("complete");
    const packets = report.execution!.tasks.filter(t => t.id.startsWith("scope-"));
    expect(packets.map(t => [...new Set(t.segments!.map(s => s.path))])).toEqual([
      ["i1.ts", "a1.ts", "i2.ts"], ["a2.ts", "i3.ts", "a3.ts"], ["api/auth.ts", "f1.ts", "f2.ts"], ["f3.ts"],
    ]);
    // The third packet holds api/, which the folder layout ranks higher than the first two packets' files; it still waits its turn.
    expect(started).toEqual(["Source review 1/4", "Source review 2/4", "Source review 3/4", "Source review 4/4"]);
    // Every file was still reviewed.
    expect(report.readFiles).toHaveLength(10);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("of an entry file's neighbours, the one that matches an attack family is shown first even when its name sorts last", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-related-risk-"));
  try {
    const neighbours = ["z1", "z2", "z3", "z4", "zz-risky"];
    const big = (extra = "") => extra + filler(11_000);   // two fit a packet, so the entry file's packet holds none of its neighbours
    // require() rather than import: the word import is itself one of the patterns for server-side requests and files.
    const files: Record<string, string> = { "a1.ts": big(), "a2.ts": big(), "m-entry.ts": big(neighbours.map((name, i) => `const dep${i} = require("./${name}");\n`).join("")) };
    for (const name of neighbours) files[`${name}.ts`] = big(name === "zz-risky" ? times("child_process", 3) : "");
    await write(root, files);
    const prompts: string[] = [];
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      if (o.name.startsWith("Source review") && o.prompt.includes("SOURCE m-entry.ts · lines")) prompts.push(o.prompt);
      return o.schema.parse(withReviews(o.name === "Recon" ? recon : { findings: [] }, o.prompt));
    } };
    const report = newReport(root, "test");
    await scan({ report, store: new Store(root, join(root, ".omniwarrant")), client, steps: 8, workers: 1, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(report.state).toBe("complete");
    expect(prompts).toHaveLength(1);
    // Three excerpts at most, the most exposed neighbour first; by name alone they would have been z1, z2 and z3.
    expect([...prompts[0]!.matchAll(/^RELATED TO m-entry\.ts: imports (.+)$/gm)].map(match => match[1])).toEqual(["zz-risky.ts", "z1.ts", "z2.ts"]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("agents that read a small project all carry its most exposed files, and a recovery agent carries its own file's risk", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-small-risk-"));
  try {
    await write(root, { "app.ts": times("child_process", 2), "plain.ts": "export {};\n" });
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.(); o.onFinish?.("completed");
      if (o.name === "Recon") return o.schema.parse(withReviews({ ...recon, risks: ["Shell commands built from input"] }, o.prompt));
      // The first agents leave every objective unreviewed, so each objective gets a recovery agent, and those finish.
      const status = o.name.startsWith("Recover ") ? "reviewed" : "unreviewed";
      return o.schema.parse({ findings: [], reviews: reviewed(o.prompt).map(review => ({ ...review, status, reason: "Need to trace a guard" })) });
    } };
    const report = newReport(root, "test");
    await scan({ report, store: new Store(root, join(root, ".omniwarrant")), client, steps: 2, workers: 4, signal: AbortSignal.timeout(15000), onChange() {} });
    const injection = { files: [{ path: "app.ts", family: "injection", rank: 1, hits: 2 }] };
    const research = report.execution!.tasks.filter(t => t.role === "research");
    // The project fits one packet, so every hunter and every project-risk agent reads both files.
    const readers = research.filter(t => !t.recoveryOf);
    expect(readers.map(t => t.id)).toContain("hunter-1");
    expect(readers.map(t => t.id)).toContain("feature-1");
    for (const task of readers) expect(task.risk).toEqual(injection);
    // A recovery agent has one segment: the file that matches shows its risk, the file that matches nothing shows none.
    const recoveries = research.filter(t => t.recoveryOf);
    expect(new Set(recoveries.map(t => t.scope.join()))).toEqual(new Set(["app.ts", "plain.ts"]));
    for (const task of recoveries) expect(task.risk).toEqual(task.scope[0] === "app.ts" ? injection : undefined);
    expect(report.state).toBe("complete");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);
