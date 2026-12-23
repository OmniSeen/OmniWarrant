import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../../../src/core/workspace";
import { newReport } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import type { Finding, TriageMap } from "../../../src/harnesses/code-scanning/types";
import { REASON_REQUIRED } from "../../../src/shared/triage";

/**
 * The triage of code findings on a real data folder: what the store keeps, what the workspace shows, and what a change for many
 * findings does. Reports are written straight into the store, so no model and no scan runs.
 */

const dirs: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

const finding = (id: string, title = `Finding ${id}`): Finding => ({
  id, title, severity: "high", cwe: "CWE-862", file: "app.ts", line: 2, endLine: 2, summary: "Missing ownership scope", evidence: "return db.find(id);",
  dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant", validation: "validated", validationReason: "Read the source",
});

/** A data folder with two projects; each report is saved as a finished scan. */
async function folder() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-triage-"))); dirs.push(dir);
  const home = join(dir, "home"), shop = join(dir, "shop"), blog = join(dir, "blog");
  await mkdir(shop); await mkdir(blog);
  const save = async (root: string, id: string, startedAt: string, findings: Finding[]) => {
    const report = newReport(root, "test-model");
    Object.assign(report, { id, startedAt, state: "complete", phase: "Source assignments complete", findings });
    await new Store(root, home).save(report);
  };
  await save(shop, "scan-shop-1", "2026-12-01T10:00:00.000Z", [finding("f1"), finding("f2"), finding("f3")]);
  await save(shop, "scan-shop-2", "2026-12-02T10:00:00.000Z", [finding("f1"), finding("f4")]);
  await save(blog, "scan-blog-1", "2026-12-03T10:00:00.000Z", [finding("f1", "Same fingerprint, other project"), finding("g2")]);
  const workspace = new LocalWorkspace({ home }); workspaces.push(workspace);
  return { dir, home, shop, blog, workspace, store: new Store(shop, home), blogStore: new Store(blog, home) };
}
const raw = (store: Store) => readFile(join(store.dir, "triage.json"), "utf8").catch(() => "");

describe("the triage file of a project", () => {
  test("holds what an earlier build wrote as it was, and gives it back without a reason or a disclosure state", async () => {
    const { store, workspace } = await folder();
    const before: TriageMap = { f1: { status: "resolved", note: "Patched locally", updatedAt: "2026-01-01T00:00:00.000Z" }, f2: { status: "dismissed", note: "", updatedAt: "2026-01-02T00:00:00.000Z" } };
    await writeFile(join(store.dir, "triage.json"), JSON.stringify(before));
    expect(await store.triage()).toEqual(before);
    const records = await workspace.listScanFindings("scan-shop-1");
    expect(records.find(item => item.id === "f1")).toMatchObject({ status: "resolved", note: "Patched locally" });
    expect(records.find(item => item.id === "f2")).toMatchObject({ status: "dismissed", note: "" });
    for (const record of records) { expect("reason" in record).toBe(false); expect("disclosure" in record).toBe(false); }
    // Reading never rewrites it.
    expect(JSON.parse(await raw(store))).toEqual(before);
  });

  test("changes several findings in one write and keeps each one's own note", async () => {
    const { store } = await folder();
    await store.update(["f1"], { note: "Looked at it on Monday" });
    const triage = await store.update(["f1", "f2"], { status: "false_positive", reason: "Test fixture", disclosure: "rejected" });
    expect(triage.f1).toMatchObject({ status: "false_positive", note: "Looked at it on Monday", reason: "Test fixture", disclosure: "rejected" });
    expect(triage.f2).toMatchObject({ status: "false_positive", note: "", reason: "Test fixture", disclosure: "rejected" });
    expect(JSON.parse(await raw(store))).toEqual(triage);
  });

  test("refuses a risk accepted without a reason before it writes anything, for one finding or for all of them", async () => {
    const { store } = await folder();
    await store.update(["f1"], { status: "fixed" });
    const written = await raw(store);
    await expect(store.update(["f1", "f2"], { status: "risk_accepted" })).rejects.toThrow(REASON_REQUIRED);
    await expect(store.update(["f2"], { status: "risk_accepted", reason: "   " })).rejects.toThrow(REASON_REQUIRED);
    expect(await raw(store)).toBe(written);
  });

  test("refuses a finding id that is not one, and then changes none of the others", async () => {
    const { store } = await folder();
    await store.update(["f1"], { status: "fixed" });
    const written = await raw(store);
    await expect(store.update(["f2", "../escape"], { status: "duplicate" })).rejects.toThrow("Invalid finding ID");
    expect(await raw(store)).toBe(written);
  });

  test("keeps the triage of two projects apart when their finding ids are equal", async () => {
    const { store, blogStore } = await folder();
    await store.update(["f1"], { status: "risk_accepted", reason: "Behind the VPN" });
    expect((await blogStore.triage()).f1).toBeUndefined();
  });
});

describe("one finding of a code scan", () => {
  test("takes every status, with its reason and its disclosure state, and shows them in every view of the finding", async () => {
    const { workspace } = await folder();
    const accepted = await workspace.updateFinding("scan-shop-1", "f2", { status: "risk_accepted", reason: "  Internal tool  ", disclosure: "submitted" });
    expect(accepted).toMatchObject({ key: "scan-shop-1:f2", status: "risk_accepted", reason: "Internal tool", disclosure: "submitted" });
    expect(await workspace.getFinding("scan-shop-1", "f2")).toMatchObject({ status: "risk_accepted", reason: "Internal tool", disclosure: "submitted" });
    expect((await workspace.listScanFindings("scan-shop-1")).find(item => item.id === "f2")).toMatchObject({ reason: "Internal tool", disclosure: "submitted" });
    for (const status of ["fixed", "false_positive", "duplicate", "resolved", "dismissed", "open"] as const) {
      expect((await workspace.updateFinding("scan-shop-1", "f3", { status })).status).toBe(status);
    }
  });

  test("refuses a risk accepted without a reason, leaves the finding as it was, and says why", async () => {
    const { workspace } = await folder();
    await expect(workspace.updateFinding("scan-shop-1", "f2", { status: "risk_accepted" })).rejects.toThrow(REASON_REQUIRED);
    expect(await workspace.getFinding("scan-shop-1", "f2")).toMatchObject({ status: "open", note: "" });
  });

  test("a finding nobody triaged has the record it always had", async () => {
    const { workspace } = await folder();
    const record = await workspace.getFinding("scan-shop-1", "f3");
    expect(record).toMatchObject({ status: "open", note: "", updatedAt: "" });
    expect(Object.keys(record)).not.toContain("reason");
    expect(Object.keys(record)).not.toContain("disclosure");
  });

  test("a status, its reason and the disclosure state carry over to the next scan of the project", async () => {
    const { workspace } = await folder();
    await workspace.updateFinding("scan-shop-1", "f1", { status: "risk_accepted", reason: "Behind the VPN", disclosure: "accepted" });
    const latest = (await workspace.listFindings()).filter(item => item.project === "shop");
    expect(latest.map(item => item.scanId)).toEqual(["scan-shop-2", "scan-shop-2"]);
    expect(latest.find(item => item.id === "f1")).toMatchObject({ scanId: "scan-shop-2", status: "risk_accepted", reason: "Behind the VPN", disclosure: "accepted" });
    expect(latest.find(item => item.id === "f4")).toMatchObject({ status: "open" });
  });

  test("the disclosure state is taken off with none", async () => {
    const { workspace } = await folder();
    await workspace.updateFinding("scan-shop-1", "f1", { disclosure: "submitted" });
    const cleared = await workspace.updateFinding("scan-shop-1", "f1", { disclosure: "none" });
    expect("disclosure" in cleared).toBe(false);
  });
});

describe("the owner's rating of a code finding", () => {
  test("replaces the model's in every view of the finding, and the record keeps the model's", async () => {
    const { workspace } = await folder();
    const rated = await workspace.updateFinding("scan-shop-1", "f2", { severity: "low" });
    expect(rated).toMatchObject({ severity: "low", originalSeverity: "high" });
    expect(await workspace.getFinding("scan-shop-1", "f2")).toMatchObject({ severity: "low", originalSeverity: "high" });
    expect((await workspace.listScanFindings("scan-shop-1")).find(item => item.id === "f2")).toMatchObject({ severity: "low", originalSeverity: "high" });
    expect((await workspace.listScanFindings("scan-shop-1")).find(item => item.id === "f1")).toMatchObject({ severity: "high" });
    // The scan's own report is what the model wrote: it is not rewritten.
    expect((await workspace.getScan("scan-shop-1")).findings.find(item => item.id === "f2")?.severity).toBe("high");
  });

  test("is taken off by giving the model's own rating, and leaves nothing in the file", async () => {
    const { workspace, store } = await folder();
    await workspace.updateFinding("scan-shop-1", "f2", { severity: "critical", note: "Worse than rated" });
    expect((await store.triage()).f2).toMatchObject({ severity: "critical" });
    const back = await workspace.updateFinding("scan-shop-1", "f2", { severity: "high" });
    expect(back.severity).toBe("high");
    expect("originalSeverity" in back).toBe(false);
    const stored = (await store.triage()).f2!;
    expect("severity" in stored).toBe(false);
    expect(stored.note).toBe("Worse than rated");
  });

  test("carries over to the next scan of the project, where the model may rate it as it likes", async () => {
    const { workspace } = await folder();
    await workspace.updateFinding("scan-shop-1", "f1", { severity: "low" });
    const next = (await workspace.listFindings()).find(item => item.project === "shop" && item.id === "f1")!;
    expect(next).toMatchObject({ scanId: "scan-shop-2", severity: "low", originalSeverity: "high" });
  });

  test("a change for many findings leaves the rating of each as it is", async () => {
    const { workspace } = await folder();
    await workspace.updateFinding("scan-shop-1", "f1", { severity: "low" });
    const [updated] = await workspace.updateFindings({ keys: ["scan-shop-1:f1"], status: "fixed" });
    expect(updated).toMatchObject({ status: "fixed", severity: "low", originalSeverity: "high" });
  });
});

describe("a change for many findings of code scans", () => {
  test("changes findings of several scans and projects at once, and returns them in the order given", async () => {
    const { workspace, store, blogStore } = await folder();
    const keys = ["scan-blog-1:g2", "scan-shop-1:f3", "scan-shop-2:f4", "scan-shop-1:f1"];
    const updated = await workspace.updateFindings({ keys, status: "false_positive", reason: "Generated code", disclosure: "none" });
    expect(updated.map(item => item.key)).toEqual(keys);
    for (const item of updated) expect(item).toMatchObject({ status: "false_positive", reason: "Generated code" });
    expect(Object.keys(await store.triage()).sort()).toEqual(["f1", "f3", "f4"]);
    expect(Object.keys(await blogStore.triage())).toEqual(["g2"]);
    expect((await workspace.getFinding("scan-shop-1", "f2")).status).toBe("open");
  });

  test("names each finding once, and keeps each one's note", async () => {
    const { workspace } = await folder();
    await workspace.updateFinding("scan-shop-1", "f1", { note: "Own note" });
    const updated = await workspace.updateFindings({ keys: ["scan-shop-1:f1", "scan-shop-1:f1", "scan-shop-1:f2"], status: "fixed" });
    expect(updated.map(item => item.key)).toEqual(["scan-shop-1:f1", "scan-shop-1:f2"]);
    expect(updated[0]).toMatchObject({ status: "fixed", note: "Own note" });
  });

  test("changes nothing at all when one of the findings is not there", async () => {
    const { workspace, store, blogStore } = await folder();
    await expect(workspace.updateFindings({ keys: ["scan-shop-1:f1", "scan-blog-1:nope"], status: "duplicate" })).rejects.toThrow("Finding nope not found");
    await expect(workspace.updateFindings({ keys: ["scan-shop-1:f1", "scan-gone:f1"], status: "duplicate" })).rejects.toThrow("Scan scan-gone not found");
    expect(await raw(store)).toBe("");
    expect(await raw(blogStore)).toBe("");
  });

  test("refuses a key that is not a finding's, and a request that is not valid, before it looks anything up", async () => {
    const { workspace, store } = await folder();
    await expect(workspace.updateFindings({ keys: ["scan-shop-1"], status: "fixed" })).rejects.toThrow("Invalid finding key");
    await expect(workspace.updateFindings({ keys: ["scan-shop-1:f1"], status: "risk_accepted" })).rejects.toThrow();
    await expect(workspace.updateFindings({ keys: [], status: "fixed" })).rejects.toThrow();
    await expect(workspace.updateFindings({ keys: ["scan-shop-1:f1"] } as never)).rejects.toThrow();
    expect(await raw(store)).toBe("");
  });

  test("accepts a risk for many findings when it gives the reason, and the reason is on each of them", async () => {
    const { workspace } = await folder();
    const updated = await workspace.updateFindings({ keys: ["scan-shop-1:f1", "scan-shop-1:f2"], status: "risk_accepted", reason: "Legacy module, retired in March" });
    expect(updated.map(item => item.reason)).toEqual(["Legacy module, retired in March", "Legacy module, retired in March"]);
  });
});
