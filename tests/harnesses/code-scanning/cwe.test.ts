import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../../../src/core/workspace";
import { newReport, scan, fingerprint } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import { findingSchema } from "../../../src/harnesses/code-scanning/types";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";
import { findingMarkdown } from "../../../web/src/agent-markdown";
import { reviewed } from "./review-fixture";

const recon = { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [], defenses: [] };
const orders = "export async function GET(id: string) {\n  return db.order.findUnique({ where: { id } });\n}\n";
/** What each of the three reviewers says about the finding: confirmed, with the three gates passed. */
const confirmed = { verdict: "validated", severity: "critical", reason: "Fixture", gates: { reachable: "pass", controlled: "pass", capability: "pass" }, citations: [] };
const finding = (cwe: string) => ({ title: "Any user can read any order", severity: "critical", cwe, file: "orders.ts", line: 2, endLine: 2,
  evidence: "return db.order.findUnique({ where: { id } });", summary: "No ownership check", dataFlow: "id from URL to findUnique", impact: "Read any order", remediation: "Scope by owner" });

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

/** A one-file project scanned by a model that gives each hunter's candidate the CWE `cwes` yields next. */
async function scanWith(cwes: () => string) {
  const hunts: string[] = [];
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-cwe-"));
  dirs.push(root);
  await writeFile(join(root, "orders.ts"), orders);
  const report = newReport(root, "test");
  const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
    await o.beforeRequest?.(); o.onFinish?.("completed");
    if (o.name === "Recon") return o.schema.parse(recon);
    if (["Advocacy", "Validation", "Judgment"].includes(o.name)) return o.schema.parse(confirmed);
    if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
    hunts.push(o.name);
    return o.schema.parse({ findings: [finding(cwes())], reviews: reviewed(o.prompt).map(r => ({ ...r, defect: "reported" })) });
  } };
  await scan({ report, store: new Store(root, join(root, ".omniwarrant")), client, steps: 4, workers: 4, limits: { retryDelayMs: 5 }, signal: AbortSignal.timeout(20000), onChange() {} });
  return Object.assign(report, { hunts });
}

test("a CWE the catalogue knows is kept as it was written", async () => {
  const report = await scanWith(() => "CWE-639");
  expect(report.state).toBe("complete");
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]).toMatchObject({ cwe: "CWE-639", validation: "validated" });
  expect(report.findings[0]).not.toHaveProperty("cweClaimed");
});

test("a number that is not a CWE becomes CWE-0, and the number the model gave stays beside it", async () => {
  const report = await scanWith(() => "CWE-424242");
  expect(report.findings).toHaveLength(1);
  const [found] = report.findings;
  expect(found).toMatchObject({ cwe: "CWE-0", cweClaimed: "CWE-424242", validation: "validated" });
  // The finding is kept, not rejected: only the claim is not believed. Its identity follows the checked CWE.
  expect(found!.id).toBe(fingerprint({ ...finding("CWE-0") } as never));
  expect(findingSchema.safeParse(found).success).toBe(true);
});

test("hunters that invent different numbers for the same defect do not make it several findings", async () => {
  let next = 100000;
  const report = await scanWith(() => `CWE-${next++}`);
  // Several hunters each filed it under a different invented number: they are one finding once none of them counts.
  expect(report.hunts.length).toBeGreaterThan(1);
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]).toMatchObject({ cwe: "CWE-0" });
  expect(report.findings[0]!.cweClaimed).toMatch(/^CWE-1000\d\d$/);
});

test("a real CWE that the catalogue's snapshot leaves out is kept and linked, not replaced", async () => {
  const report = await scanWith(() => "CWE-613");
  expect(report.findings[0]).toMatchObject({ cwe: "CWE-613" });
  expect(report.findings[0]).not.toHaveProperty("cweClaimed");
});

test("the dashboard's findings carry the CWE's name and link, and the copy for an agent says what the CWE is", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omniwarrant-cwe-workspace-"));
  dirs.push(dir);
  const project = join(dir, "project"), home = join(dir, "home");
  await mkdir(project);
  await writeFile(join(project, "orders.ts"), orders);
  const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
    await o.beforeRequest?.(); o.onFinish?.("completed"); o.onUsage(1, 1);
    if (o.name === "Recon") return o.schema.parse(recon);
    if (["Advocacy", "Validation", "Judgment"].includes(o.name)) return o.schema.parse(confirmed);
    if (o.name === "Proof of concept") return o.schema.parse({ possible: false, reason: "Fixture", language: "bash", prerequisites: "", script: "", expected: "" });
    return o.schema.parse({ findings: [finding("CWE-639")], reviews: reviewed(o.prompt).map(r => ({ ...r, defect: "reported" })) });
  } };
  const workspace = new LocalWorkspace({ home, clientFactory: () => client });
  try {
    const started = await workspace.startScan({ path: project, workers: 2 });
    await workspace.waitForScan(started.id);
    const [record] = await workspace.listFindings();
    expect(record!.cwe).toBe("CWE-639");
    expect(record!.cweInfo).toEqual({ id: "CWE-639", status: "known", name: "Authorization Bypass Through User-Controlled Key", url: "https://cwe.mitre.org/data/definitions/639.html" });
    expect((await workspace.getFinding(record!.scanId, record!.id)).cweInfo?.name).toBe("Authorization Bypass Through User-Controlled Key");
    expect((await workspace.updateFinding(record!.scanId, record!.id, { note: "seen" })).cweInfo?.status).toBe("known");
    expect((await workspace.listScanFindings(record!.scanId))[0]!.cweInfo?.status).toBe("known");
    expect(findingMarkdown(record!, record!.root)).toContain("**Category:** CWE-639: Authorization Bypass Through User-Controlled Key\n");
    // A finding handed over without the dashboard's extra field reads as it always did.
    const { cweInfo: _dropped, ...plain } = record!;
    expect(findingMarkdown(plain)).toContain("**Category:** CWE-639\n");
  } finally { await workspace.shutdown(); }
});
