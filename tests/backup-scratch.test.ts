import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gunzipSync } from "node:zlib";
import { DataBackups } from "../src/core/backup";
import { readArchive, writeArchive } from "../src/core/backup-archive";
import { DATA_VERSION } from "../src/core/migrations";
import { Docker } from "../src/harnesses/pentest/docker";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import { scratchFor, scratchRoot, sweepScratch, type HarnessLauncher, type LaunchOptions } from "../src/harnesses/pentest/runner";
import type { PentestRunApproval } from "../src/shared/pentest-consent";

/**
 * What a pentest's launcher writes for the engine (the engagement with its test accounts, the model key, a copy of the source) is
 * removed once it is inside the container. A program that is killed in the few seconds before that leaves it on disk. It must not
 * reach a backup (which is made to be copied and shared), must not be put back by a restore of an archive that holds it, and is cleaned up
 * the next time the program starts. Each of these is proved on the bytes on disk.
 */

const KEY = "sk-test-LEFTOVER-KEY-SENTINEL-0001";
const PASSWORD = "LEFTOVER-PASSWORD-SENTINEL-0002";
const ENGAGEMENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const RUN = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";
const DEAD = 99_999_999;

const roots: string[] = [];
const pentestsToStop: LocalPentests[] = [];
afterEach(async () => {
  await Promise.all(pentestsToStop.splice(0).map(item => item.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function temp(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-scratch-")));
  roots.push(root);
  return root;
}
const put = async (home: string, path: string, content: string) => {
  const file = join(home, ...path.split("/"));
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, content);
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const runs = (...rest: string[]) => ["pentests", ENGAGEMENT, "runs", ...rest].join("/");

/** Every name a launcher's scratch can have, as each launcher makes them with mkdtemp. */
const LEFTOVERS: Record<string, string> = {
  [runs("in-AbCdEf", "key")]: KEY,
  [runs("in-AbCdEf", "fallback-key")]: KEY,
  [runs("in-AbCdEf", "engagement.json")]: json({ credentials: [{ label: "admin", password: PASSWORD }] }),
  [runs("in-AbCdEf", "source", "app.ts")]: `const token = "${PASSWORD}";`,
  [runs("live-QrStUv", "report.json")]: json({ note: PASSWORD }),
  [runs("control-WxYz01", "00000001-a.json")]: json({ note: PASSWORD }),
  [runs("src-Ab12Cd", "app.ts")]: `const token = "${PASSWORD}";`,
  [runs("skills-Ef34Gh", "mine", "SKILL.md")]: "a skill",
};

async function dataFolder(home: string): Promise<void> {
  await put(home, "settings.json", json({ schemaVersion: 1, provider: "openai", steps: 15 }));
  await put(home, `pentests/${ENGAGEMENT}/engagement.json`, json({ schemaVersion: 1, id: ENGAGEMENT, name: "Staging", targetUrl: "https://staging.example.com", credentials: [], headers: [] }));
  await put(home, runs(`${RUN}.json`), json({ schemaVersion: 1, id: RUN, engagementId: ENGAGEMENT, state: "complete", startedAt: "2026-12-20T10:00:00.000Z" }));
  await put(home, runs(RUN, "report.json"), json({ findings: [] }));
  await put(home, runs(RUN, "part-1", "events.jsonl"), '{"event":"phase"}\n');
  await put(home, runs(`${RUN}.authorization`, "manifest.json"), json({ run: RUN }));
}
const leaveSome = async (home: string) => { for (const [path, content] of Object.entries(LEFTOVERS)) await put(home, path, content); };
const KEPT = [`pentests/${ENGAGEMENT}/engagement.json`, runs(`${RUN}.json`), runs(RUN, "report.json"), runs(RUN, "part-1", "events.jsonl"), runs(`${RUN}.authorization`, "manifest.json"), "settings.json"].sort();

async function namesIn(archive: string): Promise<string[]> {
  const names: string[] = [];
  await readArchive(archive, { accept: path => { names.push(path); return undefined; } });
  return names.sort();
}
const backups = (home: string) => new DataBackups({ home, now: (() => { let clock = Date.parse("2026-12-20T10:00:00Z"); return () => new Date((clock += 1000)); })() });

describe("a backup after a run that stopped while it was starting", () => {
  test("holds the run's own files and nothing a launcher left, and the archive's bytes hold no key or password", async () => {
    const home = await temp();
    await dataFolder(home);
    await leaveSome(home);
    const report = await backups(home).create();
    expect(await namesIn(report.path)).toEqual(KEPT);
    const bytes = gunzipSync(await readFile(report.path)).toString("latin1");
    for (const secret of [KEY, PASSWORD]) expect(bytes).not.toContain(secret);
    // It says what it left out, by folder, and never what was in them.
    const skipped = report.info.skipped.map(item => item.path).sort();
    expect(skipped).toEqual(Object.keys(LEFTOVERS).map(path => path.split("/").slice(0, 4).join("/")).filter((path, at, all) => all.indexOf(path) === at).sort());
    expect(report.info.contents.files).toBe(KEPT.length);
  });

  test("a file the launcher left directly in the runs folder is left out too, whatever its name", async () => {
    const home = await temp();
    await dataFolder(home);
    await put(home, runs("key"), KEY);
    await put(home, runs("in-stray.txt"), KEY);
    const report = await backups(home).create();
    expect(await namesIn(report.path)).toEqual(KEPT);
  });

  test("the copy a restore keeps of what is here leaves them out as well, and the restore itself removes them with the folder it replaces", async () => {
    const home = await temp(), tool = backups(home);
    await dataFolder(home);
    const saved = await tool.create();
    await leaveSome(home);
    const restored = await tool.restore(saved.path);
    expect(await namesIn(restored.safetyCopy!.path)).toEqual(KEPT);
    expect(gunzipSync(await readFile(restored.safetyCopy!.path)).toString("latin1")).not.toContain(PASSWORD);
    expect((await readdir(join(home, "pentests", ENGAGEMENT, "runs"))).sort()).toEqual([`${RUN}.authorization`, `${RUN}.json`, RUN].sort());
  });

  test("a backup made before this was fixed, that holds them, is read but does not put them back", async () => {
    const home = await temp(), tool = backups(home);
    await dataFolder(home);
    const archive = join(await temp(), "old.tar.gz");
    const files = [
      { path: "settings.json", content: json({ schemaVersion: 1, provider: "openai", steps: 9 }) },
      { path: runs(`${RUN}.json`), content: json({ schemaVersion: 1, id: RUN, engagementId: ENGAGEMENT, state: "complete", startedAt: "2026-12-20T10:00:00.000Z" }) },
      ...Object.entries(LEFTOVERS).map(([path, content]) => ({ path, content })),
    ];
    const bytes = files.reduce((total, file) => total + Buffer.byteLength(file.content), 0);
    await writeArchive(archive, { createdAt: "2026-12-20T10:00:00.000Z", program: "2.1.1", dataVersion: DATA_VERSION, keepsTestAccounts: false, testAccountsLeftOut: 0, contents: { scans: 0, pentests: 0, runs: 1, chats: 0, files: files.length, bytes }, skipped: [] },
      files.map(file => ({ path: file.path, source: { bytes: Buffer.from(file.content) } })), new Date());
    const inspected = await tool.inspect(archive);
    expect(inspected.contents.files).toBe(files.length);
    await tool.restore(archive);
    const found: string[] = [];
    const visit = async (folder: string) => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) await visit(path); else found.push(relative(home, path).split("\\").join("/"));
      }
    };
    await visit(join(home, "pentests"));
    expect(found.sort()).toEqual([runs(`${RUN}.json`)]);
    expect(JSON.parse(await readFile(join(home, "settings.json"), "utf8"))).toMatchObject({ steps: 9 });
  });
});

describe("where a launcher puts what it hands to the engine", () => {
  const noDocker = async () => ({ code: 0, stdout: "", stderr: "" });
  const consent: PentestRunApproval = { via: "dashboard", action: "start", at: "2026-12-23T09:59:00.000Z", authorizedBy: "Jordan Lee", reference: "SOW-12", targets: ["staging.example.com"], excluded: [] };
  const input = { name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true as const } };
  async function service(launcher: HarnessLauncher) {
    const home = await temp();
    const pentests = new LocalPentests({
      home, root: home, skipChecks: true, launcher, docker: new Docker(noDocker),
      model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    });
    pentestsToStop.push(pentests);
    return { home, pentests };
  }

  test("is a private folder of the data folder that no backup holds, never one inside a pentest's own folder", async () => {
    const seen: { options: LaunchOptions; isFolder: boolean }[] = [];
    const { home, pentests } = await service(options => ({
      stop() {},
      done: (async () => {
        seen.push({ options, isFolder: await stat(options.scratch).then(info => info.isDirectory(), () => false) });
        await mkdir(options.output, { recursive: true });
        await writeFile(join(options.output, "report.json"), JSON.stringify({ state: "complete", findings: [], unproven: [], rejected: [], stop_reason: "done" }));
        options.onEvent({ at: new Date().toISOString(), event: "done", state: "complete" });
        return 0;
      })(),
    }));
    const { id } = await pentests.create(input);
    const run = await pentests.startRun(id, consent);
    for (let attempt = 0; attempt < 600 && (await pentests.getRun(id, run.id)).state === "running"; attempt++) await Bun.sleep(10);
    for (let attempt = 0; attempt < 600 && pentests.activeCount > 0; attempt++) await Bun.sleep(10);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.options.scratch).toBe(scratchFor(home));
    expect(seen[0]!.isFolder).toBe(true);
    const between = relative(home, seen[0]!.options.scratch).split("\\").join("/");
    expect(between.split("/")[0]).toBe("scratch");
    for (const saved of ["chats", "projects", "pentests", "library"]) expect(between.startsWith(`${saved}/`)).toBe(false);
    // And the runs folder holds the run's own files only.
    expect((await readdir(join(home, "pentests", id, "runs"))).filter(name => !name.startsWith(run.id))).toEqual([]);
  });

  test("a restore never puts back a folder with that name, and a backup does not read it", async () => {
    const home = await temp();
    await dataFolder(home);
    await put(home, "scratch/p1234/in-AbCdEf/key", KEY);
    const report = await backups(home).create();
    expect(await namesIn(report.path)).toEqual(KEPT);
  });
});

describe("what a program that was killed leaves is cleaned up when the next one starts", () => {
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const aged = async (path: string, when: Date) => { await utimes(path, when, when); };

  test("the scratch folder of a process that is gone is removed; that of a live process, and what is not a process's folder, stay", async () => {
    const home = await temp();
    await put(home, `scratch/p${DEAD}/in-AbCdEf/key`, KEY);
    await put(home, `scratch/p${DEAD}/src-Ab12Cd/app.ts`, "x");
    await put(home, `scratch/p${process.pid}/in-AbCdEf/key`, KEY);
    await put(home, "scratch/notes/readme.txt", "not ours");
    const removed = await sweepScratch(home);
    expect(removed).toBe(1);
    expect((await readdir(scratchRoot(home))).sort()).toEqual(["notes", `p${process.pid}`].sort());
    expect(await readFile(join(scratchFor(home), "in-AbCdEf", "key"), "utf8")).toBe(KEY);
  });

  test("a launcher folder left in a run's folder by an earlier program is removed once it is old, and a run's own files never are", async () => {
    const home = await temp();
    await dataFolder(home);
    await leaveSome(home);
    await put(home, runs("in-notes-for-me", "x.txt"), "not a launcher's name");
    const folders = ["in-AbCdEf", "live-QrStUv", "control-WxYz01", "src-Ab12Cd", "skills-Ef34Gh"];
    for (const name of folders) await aged(join(home, "pentests", ENGAGEMENT, "runs", name), old);
    // The run's own folder is old too, and is not touched.
    await aged(join(home, "pentests", ENGAGEMENT, "runs", RUN), old);
    await sweepScratch(home);
    expect((await readdir(join(home, "pentests", ENGAGEMENT, "runs"))).sort()).toEqual([`${RUN}.authorization`, `${RUN}.json`, RUN, "in-notes-for-me"].sort());
    expect(await readFile(join(home, "pentests", ENGAGEMENT, "runs", RUN, "report.json"), "utf8")).toBe(json({ findings: [] }));
  });

  test("a launcher folder in a run's folder that is recent stays: an older program may be starting a run right now", async () => {
    const home = await temp();
    await dataFolder(home);
    await leaveSome(home);
    expect(await sweepScratch(home)).toBe(0);
    expect((await readdir(join(home, "pentests", ENGAGEMENT, "runs"))).filter(name => /^(in|live|control|src|skills)-/.test(name)).sort())
      .toEqual(["control-WxYz01", "in-AbCdEf", "live-QrStUv", "skills-Ef34Gh", "src-Ab12Cd"]);
  });

  test("a data folder with nothing in it, or no pentests, is nothing to clean", async () => {
    const home = await temp();
    expect(await sweepScratch(home)).toBe(0);
    await mkdir(join(home, "pentests", ENGAGEMENT), { recursive: true });
    expect(await sweepScratch(home)).toBe(0);
  });

  test("starting the pentest service cleans, without anyone asking and without waiting for it", async () => {
    const home = await temp();
    await put(home, `scratch/p${DEAD}/in-AbCdEf/key`, KEY);
    const pentests = new LocalPentests({ home, root: home, skipChecks: true, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })), model: async () => ({ ok: false as const, detail: "none" }) });
    pentestsToStop.push(pentests);
    for (let attempt = 0; attempt < 300 && await stat(join(home, "scratch", `p${DEAD}`)).then(() => true, () => false); attempt++) await Bun.sleep(10);
    expect(await stat(join(home, "scratch", `p${DEAD}`)).then(() => true, () => false)).toBe(false);
  });
});
