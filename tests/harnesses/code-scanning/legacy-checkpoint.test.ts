import { expect, test } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { inventory } from "../../../src/harnesses/code-scanning/project";
import { planSource, segmentKey } from "../../../src/harnesses/code-scanning/coverage";
import { fingerprint, newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import { reportSchema, type Report } from "../../../src/harnesses/code-scanning/types";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";

/**
 * A scan that was stopped before reviewers recorded gates and citations, as the version before this one
 * saved it: a recon with no catalogue, an advocate and a skeptic that have validated with no gates, a
 * finding waiting for its judge. Resuming it must work, and must not rewrite what was already decided.
 */
const ORDERS = 'export async function GET(id: string, user: User) {\n  if (!user) throw new Error("401");\n  return db.order.findUnique({ where: { id } });\n}\n';
const finding = { title: "Any user can read any order", severity: "critical", cwe: "CWE-639", file: "orders.ts", line: 3, endLine: 3,
  evidence: "return db.order.findUnique({ where: { id } });", summary: "No ownership check", dataFlow: "id from URL to findUnique", impact: "Read any order", remediation: "Scope by owner" };
const earlier = { verdict: "validated", severity: "critical", reason: "Read the handler: nothing checks the owner." } as const;
const pass = { reachable: "pass", controlled: "pass", capability: "pass" } as const;

async function legacyCheckpoint(root: string): Promise<unknown> {
  const segment = planSource(await inventory(root))[0]![0]!;
  const id = fingerprint(finding as never);
  const task = (over: object) => ({ elapsed: 1, duration: 1, files: 1, results: [], trace: [], scope: ["orders.ts"], ...over });
  return JSON.parse(JSON.stringify({
    version: 1, id: "1700000000000-legacy01", project: basename(root), root, model: "test", startedAt: "2026-12-01T10:00:00.000Z",
    state: "partial", phase: "Scan interrupted", error: "Interrupted. Completed tasks and partial findings were saved.",
    inventory: { files: 1, bytes: ORDERS.length, skipped: 0, limited: false }, readFiles: ["orders.ts"],
    recon: { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [] },
    findings: [{ ...finding, id, validation: "pending", validationReason: "Queued for independent validation and judging." }],
    usage: { input: 10, output: 10, requests: 4 }, events: [],
    execution: { version: 1, workers: 4, steps: 4, context: "", paused: false, elapsed: 5, cached: 0, planVersion: 2, events: [], tasks: [
      task({ id: "planner-01", role: "planner", title: "Recon", state: "complete" }),
      task({ id: "hunter-1", role: "research", title: "Access & identity", state: "complete", segments: [segment], findingIds: [id], reviews: [{ key: segmentKey(segment), status: "reviewed", defect: "reported", reason: "Reported." }] }),
      task({ id: `advocate-${id}`, role: "advocate", title: `Advocate ${id}`, state: "complete", candidate: id, verdict: earlier }),
      task({ id: `validator-${id}`, role: "validator", title: `Skeptic ${id}`, state: "complete", candidate: id, verdict: earlier }),
      task({ id: `judge-${id}`, role: "judge", title: `Judge ${id}`, state: "queued", candidate: id }),
    ] },
  }));
}

test("a checkpoint saved before gates, citations and the catalogue loads, resumes, and keeps what was already decided", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-legacy-"));
  try {
    await writeFile(join(root, "orders.ts"), ORDERS);
    const saved = await legacyCheckpoint(root);
    // It is accepted as it is, and read back from the store as it was written.
    expect(() => reportSchema.parse(saved)).not.toThrow();
    const store = new Store(root, join(root, ".omniwarrant"));
    await store.save(saved as Report);
    const [loaded] = await store.history();
    expect(loaded!.execution!.reviewVersion).toBeUndefined();
    expect(loaded!.recon!.defenses).toBeUndefined();

    const names: string[] = [], prompts: Record<string, string> = {};
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.(); o.onFinish?.("completed");
      names.push(o.name); prompts[o.name] = o.prompt;
      if (o.name === "Judgment") return o.schema.parse({ verdict: "validated", severity: "critical", reason: "Read it again: still no owner check.", gates: pass, citations: [] });
      if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
      if (o.name === "Sweep search") return o.schema.parse({ pattern: "Fixture", queries: ["no other place has this text"] });
      throw new Error(`Unexpected request: ${o.name}`);
    } };
    await scan({ report: loaded!, store, client, steps: 4, workers: 4, signal: AbortSignal.timeout(10000), onChange() {} });

    // Only the judge, and what follows a confirmation (the proof of concept and the sweep), ran: nothing already done was done again.
    expect(names).toEqual(["Judgment", "Proof of concept", "Sweep search"]);
    expect(loaded!.state).toBe("complete");
    // The judge was told, truthfully, that this scan has no catalogue.
    expect(prompts.Judgment).toContain("no catalogue was recorded for this scan");
    const [found] = loaded!.findings;
    expect(found!.validation).toBe("validated");
    expect(found!.validationReason).toContain(`Advocate: validated — ${earlier.reason}`);
    // The reviews made before keep their form, with no gates to show; the one made now has them.
    expect(found!.verdicts).toEqual({ advocate: { verdict: "validated" }, validator: { verdict: "validated" }, judge: { verdict: "validated", gates: pass } });
    const tasks = loaded!.execution!.tasks;
    expect(tasks.find(t => t.role === "advocate")!.verdict).toEqual(earlier);

    // The checkpoint is now marked, once, and says so in its events.
    expect(loaded!.execution!.reviewVersion).toBe(1);
    const notes = () => loaded!.events.filter(e => e.message.includes("began before reviewers recorded"));
    expect(notes()).toHaveLength(1);
    const [reread] = await store.history();
    expect(reread!.execution!.reviewVersion).toBe(1);
    expect(reread!.findings[0]!.verdicts!.judge!.gates).toEqual(pass);

    // Resuming it again does not say it a second time.
    names.length = 0;
    await scan({ report: reread!, store, client, steps: 4, workers: 4, signal: AbortSignal.timeout(10000), onChange() {} });
    expect(names).toEqual([]);
    expect(reread!.events.filter(e => e.message.includes("began before reviewers recorded"))).toHaveLength(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a scan that begins now is marked with the review version from the start and has no such note", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-current-"));
  try {
    await writeFile(join(root, "orders.ts"), ORDERS);
    const report = newReport(root, "test");
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.(); o.onFinish?.("completed");
      if (o.name === "Recon") return o.schema.parse({ overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [], defenses: [] });
      return o.schema.parse({ findings: [], reviews: [...o.prompt.matchAll(/^REVIEW KEY (.+)$/gm)].map(m => ({ key: m[1]!, status: "reviewed", defect: "none", reason: "Read." })) });
    } };
    await scan({ report, store: new Store(root, join(root, ".omniwarrant")), client, steps: 4, workers: 4, signal: AbortSignal.timeout(10000), onChange() {} });
    expect(report.execution!.reviewVersion).toBe(1);
    expect(report.events.some(e => e.message.includes("began before reviewers recorded"))).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
