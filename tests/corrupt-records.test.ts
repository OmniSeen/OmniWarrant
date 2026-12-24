import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store, projectStores } from "../src/harnesses/code-scanning/store";
import { Docker } from "../src/harnesses/pentest/docker";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import type { PentestRunApproval } from "../src/shared/pentest-consent";

/**
 * One saved file that cannot be read (cut short by a full disk, copied half way, damaged) is left out of the list it belongs to and
 * named once on the error stream; every other scan, project and pentest is still there. The unreadable file itself is never changed
 * or removed, and what is said about it holds its path and nothing it contained.
 */

const SENTINEL = "SENTINEL-CONTENT-OF-A-DAMAGED-FILE-0042";
const roots: string[] = [];
const workspaces: LocalWorkspace[] = [];
const pentestsToStop: LocalPentests[] = [];
let said: { mock: { calls: unknown[][] }; mockRestore(): void };
beforeEach(() => { said = spyOn(console, "error").mockImplementation(() => {}); });
afterEach(async () => {
  said.mockRestore();
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(pentestsToStop.splice(0).map(item => item.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
const lines = (): string[] => said.mock.calls.map(call => call.map(String).join(" "));

async function temp(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-corrupt-")));
  roots.push(root);
  return root;
}
/** Two projects, each with one finished scan. */
async function twoProjects() {
  const base = await temp(), home = join(base, "home");
  const made: { path: string; store: Store; scanId: string }[] = [];
  for (const name of ["app", "api"]) {
    const path = join(base, name);
    await mkdir(path);
    await writeFile(join(path, "main.ts"), "export const x = 1;\n");
    const report = newReport(path, "fixture-model");
    report.state = "complete";
    report.finishedAt = report.startedAt;
    const store = new Store(path, home);
    await store.save(report);
    made.push({ path, store, scanId: report.id });
  }
  const workspace = new LocalWorkspace({ home, pentests: { skipChecks: true } });
  workspaces.push(workspace);
  return { base, home, workspace, first: made[0]!, second: made[1]! };
}

describe("a damaged scan or project record", () => {
  test("a scan file cut short is left out; the other scans of its project and of every project are listed", async () => {
    const { workspace, first, second } = await twoProjects();
    // A second, healthy scan in the same project as the damaged one.
    const sibling = newReport(second.path, "fixture-model");
    sibling.state = "complete";
    await second.store.save(sibling);
    const damaged = join(second.store.dir, "scans", `${second.scanId}.json`);
    await writeFile(damaged, `{"version":1,"id":"${SENTINEL}`);
    const listed = await workspace.listScans();
    expect(listed.map(scan => scan.id).sort()).toEqual([first.scanId, sibling.id].sort());
    // The file is as it was: it is not repaired, moved or deleted by being looked at.
    expect(await readFile(damaged, "utf8")).toBe(`{"version":1,"id":"${SENTINEL}`);
    // The other reads that go through the same list work too.
    expect((await workspace.getScan(first.scanId)).id).toBe(first.scanId);
    expect(await workspace.listFindings()).toEqual([]);
    expect((await second.store.latest()).id).toBe(sibling.id);
  });

  test("it is said once, with the file's path under the data folder and nothing the file held", async () => {
    const { workspace, second } = await twoProjects();
    await writeFile(join(second.store.dir, "scans", `${second.scanId}.json`), `{"version":1,"id":"${SENTINEL}`);
    await workspace.listScans();
    await workspace.listScans();
    const told = lines().filter(line => line.includes(`${second.scanId}.json`));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("projects/");
    expect(lines().join("\n")).not.toContain(SENTINEL);
    expect(told[0]).not.toContain("JSON");
  });

  test("a scan file that is empty, is not an object, or does not fit the report format is left out", async () => {
    const { workspace, first, second } = await twoProjects();
    const kept = newReport(second.path, "fixture-model");
    kept.state = "complete";
    await second.store.save(kept);
    const scans = join(second.store.dir, "scans");
    await writeFile(join(scans, "empty-one.json"), "");
    await writeFile(join(scans, "array-one.json"), "[1,2,3]");
    await writeFile(join(scans, "other-shape.json"), JSON.stringify({ version: 1, id: "other-shape", note: SENTINEL }));
    expect((await workspace.listScans()).map(scan => scan.id).sort()).toEqual([first.scanId, second.scanId, kept.id].sort());
    expect(await readdir(scans)).toContain("empty-one.json");
  });

  test("a report that names another project's folder is left out, and the project it names still lists its own", async () => {
    const { workspace, first, second } = await twoProjects();
    const real = JSON.parse(await readFile(join(first.store.dir, "scans", `${first.scanId}.json`), "utf8")) as Record<string, unknown>;
    // The first project's report, copied into the second project's folder.
    await writeFile(join(second.store.dir, "scans", "copied-over.json"), JSON.stringify({ ...real, id: "copied-over" }));
    const ids = (await workspace.listScans()).map(scan => scan.id).sort();
    expect(ids).toEqual([first.scanId, second.scanId].sort());
  });

  test("an empty project.json takes that project out of the list and no other", async () => {
    const { workspace, first, second } = await twoProjects();
    await writeFile(join(second.store.dir, "project.json"), "");
    expect((await workspace.listScans()).map(scan => scan.id)).toEqual([first.scanId]);
    expect((await projectStores(workspace.home)).map(store => store.root)).toEqual([first.path]);
    expect(lines().filter(line => line.includes("project.json"))).toHaveLength(1);
  });

  test("a project.json that names another folder's project is left out the same way", async () => {
    const { workspace, first, second } = await twoProjects();
    await writeFile(join(second.store.dir, "project.json"), JSON.stringify({ root: first.path }));
    expect((await workspace.listScans()).map(scan => scan.id)).toEqual([first.scanId]);
  });

  test("a project with no project.json is still skipped quietly, as before", async () => {
    const { workspace, first, second } = await twoProjects();
    await rm(join(second.store.dir, "project.json"));
    expect((await workspace.listScans()).map(scan => scan.id)).toEqual([first.scanId]);
    expect(lines()).toEqual([]);
  });
});

describe("a damaged pentest run record", () => {
  const noDocker = async () => ({ code: 0, stdout: "", stderr: "" });
  const finishing: HarnessLauncher = options => ({
    stop() {},
    done: (async () => {
      await mkdir(options.output, { recursive: true });
      await writeFile(join(options.output, "report.json"), JSON.stringify({ state: "complete", findings: [], unproven: [], rejected: [], stop_reason: "done", estimated_cost_usd: 0.1 }));
      options.onEvent({ at: new Date().toISOString(), event: "done", state: "complete" });
      return 0;
    })(),
  });
  const consent: PentestRunApproval = { via: "dashboard", action: "start", at: "2026-12-23T09:59:00.000Z", authorizedBy: "Jordan Lee", reference: "SOW-12", targets: ["staging.example.com"], excluded: [] };

  async function service() {
    const home = await temp();
    const pentests = new LocalPentests({
      home, root: home, skipChecks: true, launcher: finishing, docker: new Docker(noDocker),
      model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    });
    pentestsToStop.push(pentests);
    return { home, pentests };
  }
  const input = (name: string) => ({ name, targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true as const } });

  test("the pentest list, a pentest and its other runs are there with one run file cut short", async () => {
    const { home, pentests } = await service();
    const healthy = await pentests.create(input("Healthy"));
    const damagedOwner = await pentests.create(input("Has a damaged run"));
    const run = await pentests.startRun(damagedOwner.id, consent);
    for (let attempt = 0; attempt < 600 && (await pentests.getRun(damagedOwner.id, run.id)).state === "running"; attempt++) await Bun.sleep(10);
    for (let attempt = 0; attempt < 600 && pentests.activeCount > 0; attempt++) await Bun.sleep(10);
    const runs = join(home, "pentests", damagedOwner.id, "runs");
    const damaged = join(runs, "00000000-0000-4000-8000-000000000001.json");
    await writeFile(damaged, `{"id":"${SENTINEL}`);

    const listed = await pentests.list();
    expect(listed.map(item => item.id).sort()).toEqual([healthy.id, damagedOwner.id].sort());
    expect(listed.find(item => item.id === damagedOwner.id)!.runs).toBe(1);
    const opened = await pentests.get(damagedOwner.id);
    expect(opened.runs.map(item => item.id)).toEqual([run.id]);
    expect(await pentests.get(healthy.id)).toMatchObject({ runs: [] });
    expect(await readFile(damaged, "utf8")).toBe(`{"id":"${SENTINEL}`);
    expect(lines().filter(line => line.includes("00000000-0000-4000-8000-000000000001.json"))).toHaveLength(1);
    expect(lines().join("\n")).not.toContain(SENTINEL);
  });
});
