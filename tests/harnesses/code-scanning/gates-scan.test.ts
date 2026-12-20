import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { reviewed } from "./review-fixture";
import { newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { GATES_PROMPT, JUDGE_CITATIONS_PROMPT, REVIEW_QUESTIONS } from "../../../src/harnesses/code-scanning/gates";
import { Store } from "../../../src/harnesses/code-scanning/store";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";

const ORDERS = 'export async function GET(id: string, user: User) {\n  if (!user) throw new Error("401");\n  return db.order.findUnique({ where: { id } });\n}\n';
const recon = { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [] };
const finding = { title: "Any user can read any order", severity: "critical", cwe: "CWE-639", file: "orders.ts", line: 3, endLine: 3,
  evidence: "return db.order.findUnique({ where: { id } });", summary: "No ownership check", dataFlow: "id from URL to findUnique", impact: "Read any order", remediation: "Scope by owner" };
const real = { name: "requireUser", kind: "authentication", file: "orders.ts", line: 2, covers: "every handler in this file", limits: "" } as const;
const ghost = { name: "csrfGuard", kind: "framework", file: "missing/csrf.ts", line: 4, covers: "every POST", limits: "" } as const;
const pass = { reachable: "pass", controlled: "pass", capability: "pass" } as const;
const guard = { gate: "capability", file: "orders.ts", line: 2, endLine: 2, code: 'if (!user) throw new Error("401");' } as const;
const REVIEWERS = ["Advocacy", "Validation", "Judgment"];
type Answer = Record<string, unknown>;

/** One scan of a small project in which a fake model plays recon, the three reviewers and the proof writer. */
async function run(plan: { defenses?: object[]; answer: (name: string) => Answer; files?: Record<string, string> }) {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-gates-"));
  try {
    for (const [name, text] of Object.entries(plan.files ?? { "orders.ts": ORDERS })) await writeFile(join(root, name), text);
    const report = newReport(root, "test"), store = new Store(root, join(root, ".omniwarrant"));
    const prompts: Record<string, string[]> = {};
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.(); o.onFinish?.("completed");
      (prompts[o.name] ??= []).push(o.prompt);
      if (o.name === "Recon") return o.schema.parse({ ...recon, defenses: plan.defenses ?? [] });
      if (REVIEWERS.includes(o.name)) return o.schema.parse(plan.answer(o.name));
      if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
      return o.schema.parse({ findings: plan.files ? [] : [finding], reviews: reviewed(o.prompt).map(r => ({ ...r, defect: plan.files ? "none" : "reported" })) });
    } };
    await scan({ report, store, client, steps: 4, workers: 4, signal: AbortSignal.timeout(10000), onChange() {} });
    return { report, prompts, saved: await store.latest(report.id) };
  } finally { await rm(root, { recursive: true, force: true }); }
}
const verdict = (value: string, gates: object = pass, citations: object[] = []) => ({ verdict: value, severity: "critical", reason: `Fixture ${value}`, gates, citations });
const judgeTrace = (report: Awaited<ReturnType<typeof run>>["report"]) => report.execution!.tasks.find(t => t.role === "judge")!.trace.map(e => e.text);

describe("the defense catalogue", () => {
  test("the recon agent is asked for it, and only the entries that point at real code are kept", async () => {
    const { report, prompts, saved } = await run({ defenses: [real, ghost], answer: () => verdict("validated") });
    expect(prompts.Recon![0]).toContain("shared defense catalogue");
    expect(report.recon?.defenses).toEqual([real]);
    expect(saved.recon?.defenses).toEqual([real]);
    const planner = report.execution!.tasks.find(t => t.role === "planner")!.trace.map(e => e.text);
    expect(planner).toContain("Catalogued 1 shared defense; 1 more pointed outside the source snapshot or repeated another and was left out.");
  });

  test("the advocate, the skeptic and the judge each read it with the three gates, and the hunters do not", async () => {
    const { prompts } = await run({ defenses: [real], answer: () => verdict("validated") });
    for (const name of REVIEWERS) {
      expect(prompts[name]).toHaveLength(1);
      expect(prompts[name]![0]).toContain("- requireUser (authentication) at orders.ts:2 — covers: every handler in this file");
      expect(prompts[name]![0]).toContain(GATES_PROMPT);
    }
    // Only the judge is told what to do with a rejection that cites code.
    expect(prompts.Judgment![0]).toContain(JUDGE_CITATIONS_PROMPT);
    expect(prompts.Advocacy![0]).not.toContain(JUDGE_CITATIONS_PROMPT);
    // The hunters keep the project model they always had: the catalogue is for the ones who try to disprove.
    for (const hunter of ["Access & identity", "Input & execution", "Data & business logic"]) expect(prompts[hunter]![0]).not.toContain("requireUser");
  });

  test("a recon that found no defense tells the reviewers to look for themselves", async () => {
    const { prompts } = await run({ defenses: [], answer: () => verdict("validated") });
    expect(prompts.Validation![0]).toContain("the recon pass listed none");
  });
});

describe("a finding the three reviewers confirm", () => {
  test("keeps each reviewer's gates, in the finding and in the saved scan", async () => {
    const { report, saved } = await run({ defenses: [real], answer: () => verdict("validated") });
    expect(report.state).toBe("complete");
    for (const scanned of [report, saved]) {
      const [found] = scanned.findings;
      expect(found!.validation).toBe("validated");
      expect(found!.verdicts).toEqual({ advocate: { verdict: "validated", gates: pass }, validator: { verdict: "validated", gates: pass }, judge: { verdict: "validated", gates: pass } });
      expect(scanned.execution!.tasks.find(t => t.role === "judge")!.verdict).toMatchObject({ verdict: "validated", gates: pass, citations: [] });
      expect(scanned.execution!.reviewVersion).toBe(1);
    }
    expect(report.events.some(e => e.message.includes("began before"))).toBe(false);
  });

  test("is not confirmed when the reviewers call it validated with a gate still open", async () => {
    const { report, prompts } = await run({ answer: () => verdict("validated", { ...pass, controlled: "unknown" }) });
    const [found] = report.findings;
    expect(found!.validation).toBe("uncertain");
    expect(found!.validationReason).toContain("Confirmation withheld, a gate did not pass: attacker-controlled is not established.");
    expect(found!.verdicts!.judge).toMatchObject({ verdict: "uncertain", gates: { ...pass, controlled: "unknown" } });
    // Nothing was confirmed, so no proof of concept was written for it.
    expect(prompts["Proof of concept"]).toBeUndefined();
    expect(judgeTrace(report)).toContain("Confirmation withheld: attacker-controlled is not established.");
  });
});

describe("a finding the reviewers reject", () => {
  const rejecting = (citations: object[]) => (name: string) => name === "Advocacy" ? verdict("uncertain", { ...pass, capability: "unknown" }) : verdict("rejected", { ...pass, capability: "fail" }, citations);

  test("is rejected when the skeptic and the judge cite the code that stops it, which the finding then shows as it is in the file", async () => {
    const { report, saved, prompts } = await run({ defenses: [real], answer: rejecting([guard]) });
    for (const scanned of [report, saved]) {
      const [found] = scanned.findings;
      expect(found!.validation).toBe("rejected");
      const cited = { gate: "capability", file: "orders.ts", line: 2, endLine: 2, code: '  if (!user) throw new Error("401");' } as const;
      expect(found!.verdicts!.judge).toEqual({ verdict: "rejected", gates: { ...pass, capability: "fail" }, citations: [cited] });
      expect(found!.verdicts!.validator!.citations).toEqual([cited]);
      expect(found!.verdicts!.advocate).toEqual({ verdict: "uncertain", gates: { ...pass, capability: "unknown" } });
    }
    expect(report.findings[0]!.validationReason).toContain("Judge: rejected — Fixture rejected");
    expect(prompts["Proof of concept"]).toBeUndefined();
  });

  test("stays open for a person when nobody cites anything: no citation, no rejection", async () => {
    const { report } = await run({ answer: rejecting([]) });
    const [found] = report.findings;
    expect(found!.validation).toBe("uncertain");
    expect(found!.validationReason).toContain("Judge: uncertain — Rejection withheld: no cited code that matches the source shows new capability failing. No citation, no rejection.");
    expect(found!.verdicts!.judge).toEqual({ verdict: "uncertain", gates: { ...pass, capability: "fail" } });
    expect(judgeTrace(report)).toContain("Rejection withheld: no cited code that matches the source shows new capability failing.");
    expect(report.state).toBe("complete");
  });

  test("stays open when what is cited is not in the code, and says which citation was dropped", async () => {
    const { report } = await run({ answer: rejecting([{ ...guard, code: "if (!isAdmin(user)) throw new Forbidden();" }]) });
    const [found] = report.findings;
    expect(found!.validation).toBe("uncertain");
    expect(found!.verdicts!.judge!.citations).toBeUndefined();
    expect(judgeTrace(report).some(text => text.startsWith("1 cited location did not match the source and was dropped"))).toBe(true);
  });
});

describe("the review questions", () => {
  const TENANT = "export async function list(req, res) {\n  const tenantId = req.query.tenant || '*';\n  const rows = await db.query(`select * from invoices where tenant_id = '${tenantId}'`);\n  res.send(dompurify.sanitize(rows));\n}\n";
  const PLAIN = "export const add = (a: number, b: number) => a + b;\n";

  test("are asked of the segments that have the shapes they are about, and of no other", async () => {
    const { prompts } = await run({ files: { "tenant.ts": TENANT, "plain.ts": PLAIN }, answer: () => verdict("validated") });
    const lines = (prompts["Access & identity"]![0]!).split("\n");
    const tenant = lines.find(line => line.startsWith("tenant.ts@"))!, plain = lines.find(line => line.startsWith("plain.ts@"))!;
    expect(tenant).toBeTruthy(); expect(plain).toBeTruthy();
    for (const question of Object.values(REVIEW_QUESTIONS)) {
      expect(tenant).toContain(question);
      expect(plain).not.toContain(question);
    }
  });
});

describe("a review that is redone", () => {
  test("shows none of the verdicts from the review before it, until the new ones are in", async () => {
    const root = await mkdtemp(join(tmpdir(), "omniwarrant-redo-"));
    try {
      await writeFile(join(root, "orders.ts"), ORDERS);
      const report = newReport(root, "test"), store = new Store(root, join(root, ".omniwarrant"));
      const client = (skepticFails: boolean): AgentClient => ({ async run<T>(o: AgentOptions<T>) {
        await o.beforeRequest?.(); o.onFinish?.("completed");
        if (o.name === "Recon") return o.schema.parse({ ...recon, defenses: [] });
        if (o.name === "Validation" && skepticFails) throw new Error("The skeptic is unavailable.");
        if (REVIEWERS.includes(o.name)) return o.schema.parse(verdict("validated"));
        if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
        return o.schema.parse({ findings: [finding], reviews: reviewed(o.prompt).map(r => ({ ...r, defect: "reported" })) });
      } });
      const options = { report, store, steps: 4, workers: 4, signal: AbortSignal.timeout(10000), onChange() {} };
      await scan({ ...options, client: client(false) });
      expect(report.findings[0]!.verdicts?.judge?.gates).toEqual(pass);

      // The skeptic's pass did not finish: the finding goes back to waiting, and the verdicts it showed are not its verdicts any more.
      const skeptic = report.execution!.tasks.find(t => t.role === "validator")!;
      skeptic.state = "failed"; skeptic.verdict = undefined;
      await scan({ ...options, client: client(true) });
      expect(report.findings[0]).toMatchObject({ validation: "pending", validationReason: "Waiting for retried independent review and a fresh judgment." });
      expect(report.findings[0]!.verdicts).toBeUndefined();

      await scan({ ...options, client: client(false) });
      expect(report.findings[0]!.validation).toBe("validated");
      expect(report.findings[0]!.verdicts?.validator?.gates).toEqual(pass);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
