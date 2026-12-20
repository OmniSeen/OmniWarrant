import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { processLock } from "../src/core/files";
import {
  DATA_VERSION, DataMigrationError, DataTooNewError, MIGRATIONS, backupPath, dataVersionView, migrateData, migrateDocument, readVersion, stamp, unstamped, validateSteps,
  type MigrationStep,
} from "../src/core/migrations";
import { LocalWorkspace } from "../src/core/workspace";
import { Store } from "../src/harnesses/code-scanning/store";
import { dataVersionSummary } from "../src/shared/data";
import { expectMode } from "./platform";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/* ── What OmniWarrant 2.1.1 wrote. The files below are what its writers produced: no schemaVersion anywhere. ── */

const PENTEST = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const RUN = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const CHAT = "1766000000000-a1b2c3d4";
const SCAN = "scan-2026-12-18-aaaa";
const AT = "2026-12-18T10:00:00.000Z";

const settings211 = {
  provider: "openai", model: "gpt-5-mini", models: { openai: "gpt-5-mini" }, workers: 4, steps: 20, context: "Focus on the API handlers.",
  port: 6969, updateCheck: true, telemetry: false, onboarding: { done: true }, reasoning: null,
};
const chat211 = {
  version: 1, id: CHAT, title: "Where is the key read?", createdAt: AT, updatedAt: AT,
  messages: [
    { id: "m1", role: "user", content: "Where is the key read?", at: AT, root: null },
    {
      id: "m2", role: "assistant", content: "In app.ts.", at: AT, state: "complete", steps: ["Read app.ts"], finishedAt: AT, provider: "openai", model: "gpt-5-mini",
      actions: [{ id: "a1", tool: "update_pentest", title: "Rename Staging app", detail: ["Name: Staging app to Staging"], payload: { id: PENTEST }, state: "done", result: "Saved changes to Staging.", link: `#/pentests/${PENTEST}`, decidedAt: AT }],
    },
  ],
};
function report211(root: string) {
  return {
    provider: "openai", version: 1, id: SCAN, project: "project", root, model: "gpt-5-mini", startedAt: AT, finishedAt: AT, state: "complete", phase: "Complete",
    inventory: { files: 3, bytes: 1200, skipped: 0, limited: false }, readFiles: ["app.ts"],
    findings: [{
      id: "f1", title: "Key read from the environment without a check", severity: "medium", cwe: "CWE-798", file: "app.ts", line: 1, endLine: 1, summary: "The key comes from process.env.",
      evidence: "export const secret = process.env.KEY;", dataFlow: "env to export", impact: "A missing key is not noticed.", remediation: "Fail at startup.",
      validation: "validated", validationReason: "Read the file.",
    }],
    usage: { input: 1000, output: 200, requests: 4, costUsd: 0.01 }, events: [{ at: AT, message: "Scan complete" }],
  };
}
// A pentest saved before reconMinutes, headers, sourcePath and model existed.
const engagement211 = {
  id: PENTEST, name: "Staging app", description: "", targetUrl: "https://staging.example.com", scope: ["staging.example.com"],
  authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true },
  rules: { destructive: false, scanners: true, acceptInvalidTls: false, maxRequestsPerSecond: 20, notes: "" },
  credentials: [{ label: "user A", role: "user", username: "a@example.com", password: "fixture-password" }],
  budget: { minutes: 120, usd: 200 }, poc: "required", createdAt: AT, updatedAt: AT,
};
const run211 = {
  id: RUN, engagementId: PENTEST, state: "complete", startedAt: AT, finishedAt: AT, model: "gpt-test", provider: "OpenAI API", phase: "Complete", findings: 1,
  estimatedCostUsd: 0.12, setup: { targetUrl: "https://staging.example.com", scope: ["staging.example.com"] },
};
const engineReport = { state: "complete", findings: [{ id: "F001", title: "Any user can read another user's invoices", severity: "high", validation: "validated" }], unproven: [], rejected: [], stop_reason: "done", estimated_cost_usd: 0.12 };

const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

async function write(path: string, text: string) { await mkdir(join(path, ".."), { recursive: true }); await writeFile(path, text, { mode: 0o600 }); }

interface Legacy {
  base: string; home: string; project: string;
  versioned: { settings: string; chat: string; scan: string; engagement: string; run: string };
  unversioned: { credentials: string; project: string; scanTriage: string; pentestTriage: string; engineReport: string; events: string };
}
/** A data folder as 2.1.1 left it: five kinds of versioned file, and the files that are not versioned beside them. */
async function legacyFolder(): Promise<Legacy> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-migrate-")));
  roots.push(base);
  const home = join(base, "home"), project = join(base, "project");
  await mkdir(project);
  const store = new Store(project, home);
  const versioned = {
    settings: join(home, "settings.json"),
    chat: join(home, "chats", `${CHAT}.json`),
    scan: join(store.dir, "scans", `${SCAN}.json`),
    engagement: join(home, "pentests", PENTEST, "engagement.json"),
    run: join(home, "pentests", PENTEST, "runs", `${RUN}.json`),
  };
  await write(versioned.settings, pretty(settings211));
  await write(versioned.chat, pretty(chat211));
  await write(versioned.scan, pretty(report211(project)));
  await write(versioned.engagement, pretty(engagement211));
  await write(versioned.run, pretty(run211));
  const unversioned = {
    credentials: join(home, "credentials.json"),
    project: join(store.dir, "project.json"),
    scanTriage: join(store.dir, "triage.json"),
    pentestTriage: join(home, "pentests", PENTEST, "triage.json"),
    engineReport: join(home, "pentests", PENTEST, "runs", RUN, "report.json"),
    events: join(home, "pentests", PENTEST, "runs", RUN, "events.jsonl"),
  };
  await write(unversioned.credentials, pretty({ openai: "fixture-key-1" }));
  await write(unversioned.project, pretty({ root: project }));
  await write(unversioned.scanTriage, pretty({ f1: { status: "open", note: "", updatedAt: AT } }));
  await write(unversioned.pentestTriage, pretty({}));
  await write(unversioned.engineReport, JSON.stringify(engineReport));
  await write(unversioned.events, `${JSON.stringify({ at: AT, event: "done", state: "complete" })}\n`);
  return { base, home, project, versioned, unversioned };
}
const asMap = (paths: Record<string, string>) => Object.entries(paths);

/** Every file under a folder, by relative path, with its bytes. */
async function tree(directory: string, base = directory, found = new Map<string, string>()): Promise<Map<string, string>> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await tree(path, base, found);
    else found.set(relative(base, path).split(sep).join("/"), (await readFile(path)).toString("base64"));
  }
  return found;
}
/** The error a call is refused with; a call that is not refused fails the test. */
async function refused(call: Promise<unknown>): Promise<Error> {
  try { await call; } catch (error) { return error as Error; }
  throw new Error("The call was expected to be refused.");
}
const json = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
const exists = (path: string) => stat(path).then(() => true, () => false);

/** What the program shows of a folder: the same for the same data, whatever the files' version. */
async function view(workspace: LocalWorkspace) {
  const chats = await workspace.listChats();
  return {
    settings: await workspace.getConfiguration(),
    scans: await workspace.listScans(),
    chats, chat: await workspace.getChat(CHAT),
    pentests: await workspace.pentests.list(), pentest: await workspace.pentests.get(PENTEST), run: await workspace.pentests.getRun(PENTEST, RUN),
  };
}

/* ── The steps ── */

test("the shipped steps are numbered 1, 2, 3 with no gap, and the data version is the last one", () => {
  expect(() => validateSteps(MIGRATIONS)).not.toThrow();
  expect(DATA_VERSION).toBe(MIGRATIONS.length);
  expect(DATA_VERSION).toBeGreaterThanOrEqual(1);
  const step = (to: number): MigrationStep => ({ to, summary: "", convert: {} });
  expect(() => validateSteps([step(1), step(2), step(3)])).not.toThrow();
  expect(() => validateSteps([step(1), step(3)])).toThrow("numbered 3");
  expect(() => validateSteps([step(1), step(1)])).toThrow("numbered 1");
  expect(() => validateSteps([step(2)])).toThrow("numbered 2");
  expect(() => validateSteps([step(2), step(1)])).toThrow("Steps are numbered");
  expect(MIGRATIONS.every(item => item.summary.length > 10)).toBe(true);
});

test("a document's version is 0 before versions existed, and anything but a whole number from 1 is refused", () => {
  expect(readVersion({})).toBe(0);
  expect(readVersion({ schemaVersion: 1 })).toBe(1);
  expect(readVersion({ schemaVersion: 7 })).toBe(7);
  for (const bad of ["1", 0, -1, 1.5, null, true, [], {}, Number.NaN]) expect(readVersion({ schemaVersion: bad })).toBeUndefined();
});

test("stamp writes the current version first, and unstamped takes it away without touching anything else", () => {
  const stamped = stamp({ b: 1, a: { c: 2 } });
  expect(Object.keys(stamped)).toEqual(["schemaVersion", "b", "a"]);
  expect(stamped.schemaVersion).toBe(DATA_VERSION);
  expect(stamp({ schemaVersion: 0, x: 1 })).toEqual({ schemaVersion: DATA_VERSION, x: 1 });
  expect(Object.keys(stamp({ schemaVersion: 0, x: 1 }))).toEqual(["schemaVersion", "x"]);
  expect(unstamped(stamped as object)).toEqual({ b: 1, a: { c: 2 } });
  const plain = { b: 1 };
  expect(unstamped(plain)).toBe(plain);
  expect(unstamped("text")).toBe("text");
  expect(unstamped(null)).toBeNull();
  expect(unstamped([1, 2])).toEqual([1, 2]);
});

test("a document from before versions is converted by step 1, keeping everything it does not change, and the input is not modified", () => {
  const input = structuredClone(settings211) as Record<string, unknown>;
  const settings = migrateDocument("settings", input);
  expect(settings).toMatchObject({ from: 0, to: DATA_VERSION, changed: true });
  const { telemetry: _retired, ...kept } = settings211;
  expect(settings.document).toEqual({ schemaVersion: DATA_VERSION, ...kept });
  expect(Object.keys(settings.document)[0]).toBe("schemaVersion");
  expect(input).toEqual(settings211);

  // Settings this version does not know are kept, not dropped: they are tolerated when read.
  const future = migrateDocument("settings", { provider: "openai", futureSetting: { anything: true } });
  expect(future.document).toEqual({ schemaVersion: DATA_VERSION, provider: "openai", futureSetting: { anything: true } });

  // Kinds that step 1 does not change only get their number.
  for (const kind of ["chat", "scan", "run"] as const) {
    expect(migrateDocument(kind, { id: "x", note: "kept" }).document).toEqual({ schemaVersion: DATA_VERSION, id: "x", note: "kept" });
  }
});

test("a pentest saved before some fields existed gets what the engagement reader always filled in, and keeps what it has", () => {
  const old = migrateDocument("engagement", structuredClone(engagement211) as Record<string, unknown>).document;
  expect(old).toMatchObject({ reconMinutes: 5, headers: [], sourcePath: "", model: null, schemaVersion: DATA_VERSION });
  expect(old.credentials).toEqual(engagement211.credentials);
  const set = { ...engagement211, reconMinutes: 12, headers: [{ name: "X-Tenant", value: "t1" }], sourcePath: "/src/app", model: { provider: "openai", name: "gpt-5" } };
  expect(migrateDocument("engagement", set).document).toEqual({ schemaVersion: DATA_VERSION, ...set });
  // A saved zero is a value, not an absence.
  expect(migrateDocument("engagement", { ...engagement211, reconMinutes: 0 }).document.reconMinutes).toBe(0);
});

test("a document that is already current comes back as it is, one from a newer program is refused, and a version that is not a number is refused", () => {
  const current = { schemaVersion: DATA_VERSION, id: "x" };
  const same = migrateDocument("chat", current);
  expect(same).toEqual({ document: current, from: DATA_VERSION, to: DATA_VERSION, changed: false });
  expect(same.document).toBe(current);
  expect(() => migrateDocument("chat", { schemaVersion: DATA_VERSION + 1 })).toThrow(DataTooNewError);
  expect(() => migrateDocument("chat", { schemaVersion: "1" })).toThrow(DataMigrationError);
});

const addA: MigrationStep = { to: 1, summary: "Add a.", convert: { chat: document => ({ ...document, a: 1 }) } };
const renameB: MigrationStep = { to: 2, summary: "Rename b to c.", convert: { chat: ({ b, ...rest }) => ({ ...rest, c: b }), settings: document => ({ ...document, seen: true }) } };

test("steps run in order from the document's own version, and only the steps above it", () => {
  const steps = [addA, renameB];
  expect(migrateDocument("chat", { b: "x" }, steps)).toEqual({ document: { schemaVersion: 2, c: "x", a: 1 }, from: 0, to: 2, changed: true });
  // From version 1 only the second step runs: the first would add `a` again.
  expect(migrateDocument("chat", { schemaVersion: 1, b: "x" }, steps).document).toEqual({ schemaVersion: 2, c: "x" });
  expect(migrateDocument("settings", { schemaVersion: 1 }, steps).document).toEqual({ schemaVersion: 2, seen: true });
  expect(migrateDocument("chat", { schemaVersion: 2, c: "x" }, steps).changed).toBe(false);
  expect(() => migrateDocument("chat", { schemaVersion: 3 }, steps)).toThrow("up to version 2");
});

/* ── A folder written by 2.1.1 ── */

test("a 2.1.1 data folder is converted file by file, each with a byte-for-byte .bak, and what the program shows does not change", async () => {
  const legacy = await legacyFolder();
  const warn = spyOn(console, "error").mockImplementation(() => {});
  try {
    const before = await tree(legacy.home);
    const shownBefore = await view(new LocalWorkspace({ home: legacy.home }));
    expect(shownBefore.settings.workers).toBe(32);

    const report = await migrateData(legacy.home);
    expect(report).toEqual({ state: "converted", version: DATA_VERSION, converted: 5, skipped: [] });

    for (const [kind, path] of asMap(legacy.versioned)) {
      const converted = await json(path);
      expect(converted.schemaVersion, kind).toBe(DATA_VERSION);
      expect(Object.keys(converted)[0], kind).toBe("schemaVersion");
      const copy = backupPath(path, 0);
      expect(path + ".v0.bak").toBe(copy);
      expect((await readFile(copy)).toString("base64"), `${kind} copy`).toBe(before.get(relative(legacy.home, path).split(sep).join("/"))!);
      await expectMode(copy, 0o600);
      await expectMode(path, 0o600);
    }
    // Everything that is not versioned is exactly as it was, with no copy beside it.
    for (const [kind, path] of asMap(legacy.unversioned)) {
      expect((await readFile(path)).toString("base64"), kind).toBe(before.get(relative(legacy.home, path).split(sep).join("/"))!);
      expect(await exists(backupPath(path, 0)), kind).toBe(false);
    }
    const marker = await json(join(legacy.home, "data-version.json"));
    expect(marker).toMatchObject({ schemaVersion: DATA_VERSION, converted: 5 });
    expect(typeof marker.convertedAt).toBe("string");
    expect(await exists(join(legacy.home, "data-migration.lock"))).toBe(false);

    // The settings kept their unknown parts and lost only the retired one.
    const settings = await json(legacy.versioned.settings);
    expect(settings).toMatchObject({ provider: "openai", workers: 4, context: "Focus on the API handlers.", onboarding: { done: true }, reasoning: null });
    expect(settings).not.toHaveProperty("telemetry");
    expect(await json(legacy.versioned.engagement)).toMatchObject({ reconMinutes: 5, headers: [], sourcePath: "", model: null, name: "Staging app" });

    // The program shows the same thing before and after, without a warning, and none of it carries a version number.
    const shownAfter = await view(new LocalWorkspace({ home: legacy.home }));
    expect(shownAfter).toEqual(shownBefore);
    expect(JSON.stringify(shownAfter)).not.toContain("schemaVersion");
    expect(warn).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

test("a second start reads one small file and changes nothing, and a folder whose marker is gone is checked again without new copies", async () => {
  const legacy = await legacyFolder();
  await migrateData(legacy.home);
  const converted = await tree(legacy.home);
  expect(await migrateData(legacy.home)).toEqual({ state: "current", version: DATA_VERSION, converted: 0, skipped: [] });
  expect(await tree(legacy.home)).toEqual(converted);

  await rm(join(legacy.home, "data-version.json"));
  expect(await migrateData(legacy.home)).toEqual({ state: "current", version: DATA_VERSION, converted: 0, skipped: [] });
  const again = await tree(legacy.home);
  expect([...again.keys()].filter(name => name.endsWith(".bak")).sort()).toEqual([...converted.keys()].filter(name => name.endsWith(".bak")).sort());
  for (const [name, content] of converted) if (name !== "data-version.json") expect(again.get(name)!, name).toBe(content);
});

test("settings this version does not know survive the conversion and are still tolerated, and said once", async () => {
  const legacy = await legacyFolder();
  await write(legacy.versioned.settings, pretty({ ...settings211, futureSetting: { anything: true } }));
  await migrateData(legacy.home);
  expect(await json(legacy.versioned.settings)).toHaveProperty("futureSetting");
  const warn = spyOn(console, "error").mockImplementation(() => {});
  try {
    const workspace = new LocalWorkspace({ home: legacy.home });
    expect((await workspace.getConfiguration()).provider).toBe("openai");
    await workspace.getConfiguration();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toBe("OmniWarrant left out 1 saved setting this version does not have. Check Settings.");
  } finally { warn.mockRestore(); }
});

test("an empty data folder is marked current, and a folder that does not exist yet is not created", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-migrate-")));
  roots.push(base);
  const missing = join(base, "none");
  expect(await migrateData(missing)).toEqual({ state: "empty", version: DATA_VERSION, converted: 0, skipped: [] });
  expect(await exists(missing)).toBe(false);
  const empty = join(base, "empty");
  await mkdir(empty);
  expect(await migrateData(empty)).toEqual({ state: "current", version: DATA_VERSION, converted: 0, skipped: [] });
  expect((await readdir(empty)).sort()).toEqual(["data-version.json"]);
  expect(await json(join(empty, "data-version.json"))).toMatchObject({ schemaVersion: DATA_VERSION });
  expect(await json(join(empty, "data-version.json"))).not.toHaveProperty("converted");
});

/* ── Data from a newer program ── */

test("a folder marked by a newer program is refused, with nothing changed, and the message says what to do", async () => {
  const legacy = await legacyFolder();
  await write(join(legacy.home, "data-version.json"), pretty({ schemaVersion: DATA_VERSION + 4, program: "9.9.9", updatedAt: AT }));
  const before = await tree(legacy.home);
  const failure = await refused(migrateData(legacy.home));
  expect(failure).toBeInstanceOf(DataTooNewError);
  expect((failure as DataTooNewError).found).toBe(DATA_VERSION + 4);
  expect((failure as DataTooNewError).supported).toBe(DATA_VERSION);
  expect(failure.message).toContain("newer OmniWarrant (9.9.9)");
  expect(failure.message).toContain(`data version ${DATA_VERSION + 4}`);
  expect(failure.message).toContain(`up to version ${DATA_VERSION}`);
  expect(failure.message).toContain("Nothing was changed");
  expect(failure.message).toContain("--home");
  expect(await tree(legacy.home)).toEqual(before);
});

test("one file from a newer program is enough: nothing is converted, not even the older files beside it", async () => {
  const legacy = await legacyFolder();
  const second = join(legacy.home, "chats", "1766000000001-ffffffff.json");
  await write(second, pretty({ ...chat211, id: "1766000000001-ffffffff", schemaVersion: DATA_VERSION + 1 }));
  const before = await tree(legacy.home);
  const failure = await refused(migrateData(legacy.home));
  expect(failure).toBeInstanceOf(DataTooNewError);
  expect(failure.message).toContain("chats/1766000000001-ffffffff.json");
  expect(await tree(legacy.home)).toEqual(before);
  expect([...before.keys()].some(name => name.endsWith(".bak"))).toBe(false);
});

test("the workspace refuses a newer folder every time it is asked, and the command line and the dashboard do not start on it", async () => {
  const legacy = await legacyFolder();
  await write(join(legacy.home, "data-version.json"), pretty({ schemaVersion: DATA_VERSION + 1 }));
  const workspace = new LocalWorkspace({ home: legacy.home });
  await expect(workspace.prepareData()).rejects.toBeInstanceOf(DataTooNewError);
  await expect(workspace.prepareData()).rejects.toBeInstanceOf(DataTooNewError);
  const { runDashboard } = await import("../src/cli/dashboard");
  await expect(runDashboard(workspace, 0, true)).rejects.toBeInstanceOf(DataTooNewError);
  expect([...(await tree(legacy.home)).keys()].filter(name => name.startsWith("dashboard-"))).toEqual([]);
});

/* ── When something goes wrong ── */

test("a file that cannot be read is left as it is and reported, and does not stop the others or the start", async () => {
  const legacy = await legacyFolder();
  const broken = join(legacy.home, "chats", "1766000000002-bbbbbbbb.json");
  const list = join(legacy.home, "chats", "1766000000003-cccccccc.json");
  const odd = join(legacy.home, "chats", "1766000000004-dddddddd.json");
  await write(broken, "{ not json SECRET-CONTENT");
  await write(list, "[1, 2]");
  await write(odd, pretty({ ...chat211, schemaVersion: "one" }));
  const report = await migrateData(legacy.home);
  expect(report.state).toBe("converted");
  expect(report.converted).toBe(5);
  expect(report.skipped).toEqual([
    { path: "chats/1766000000002-bbbbbbbb.json", reason: "unreadable" },
    { path: "chats/1766000000003-cccccccc.json", reason: "unreadable" },
    { path: "chats/1766000000004-dddddddd.json", reason: "unreadable" },
  ]);
  expect(JSON.stringify(report)).not.toContain("SECRET-CONTENT");
  expect(await readFile(broken, "utf8")).toBe("{ not json SECRET-CONTENT");
  expect(await readFile(list, "utf8")).toBe("[1, 2]");
  for (const path of [broken, list, odd]) expect(await exists(backupPath(path, 0))).toBe(false);
  expect(await json(join(legacy.home, "data-version.json"))).toMatchObject({ schemaVersion: DATA_VERSION });
});

test("the workspace says which files were left alone, by name only", async () => {
  const legacy = await legacyFolder();
  await write(join(legacy.home, "chats", "1766000000002-bbbbbbbb.json"), "{ not json SECRET-CONTENT");
  const warn = spyOn(console, "error").mockImplementation(() => {});
  try {
    const workspace = new LocalWorkspace({ home: legacy.home });
    expect((await workspace.prepareData()).skipped).toHaveLength(1);
    await workspace.prepareData();
    expect(warn).toHaveBeenCalledTimes(1);
    const said = String(warn.mock.calls[0]![0]);
    expect(said).toBe("OmniWarrant left 1 data file as it was while updating the data folder: chats/1766000000002-bbbbbbbb.json (unreadable).");
    expect(said).not.toContain("SECRET-CONTENT");
  } finally { warn.mockRestore(); }
});

test("a failed conversion stops at that file, which is as it was, and the next start carries on from there", async () => {
  const legacy = await legacyFolder();
  const second = join(legacy.home, "chats", "1766000000005-eeeeeeee.json");
  await write(second, pretty({ ...chat211, id: "1766000000005-eeeeeeee", title: "poison" }));
  const poisoned: MigrationStep[] = [{ to: 1, summary: "Fails on one chat.", convert: { chat: document => { if (document.title === "poison") throw new Error("cannot convert this chat"); return document; } } }];
  const failure = await refused(migrateData(legacy.home, { steps: poisoned }));
  expect(failure).toBeInstanceOf(DataMigrationError);
  expect(failure.message).toContain("chats/1766000000005-eeeeeeee.json");
  expect(failure.message).toContain("cannot convert this chat");
  expect(failure.message).toContain("as it was");
  // Files before it were converted and have their copies; it and the files after it are untouched; no marker.
  expect(await json(legacy.versioned.settings)).toHaveProperty("schemaVersion", 1);
  expect(await exists(backupPath(legacy.versioned.settings, 0))).toBe(true);
  expect(await json(legacy.versioned.chat)).toHaveProperty("schemaVersion", 1);
  expect(await json(second)).not.toHaveProperty("schemaVersion");
  expect(await exists(backupPath(second, 0))).toBe(false);
  expect(await json(legacy.versioned.scan)).not.toHaveProperty("schemaVersion");
  expect(await exists(join(legacy.home, "data-version.json"))).toBe(false);
  expect(await exists(join(legacy.home, "data-migration.lock"))).toBe(false);

  const settingsCopy = await readFile(backupPath(legacy.versioned.settings, 0), "utf8");
  const fixed: MigrationStep[] = [{ to: 1, summary: "Works now.", convert: { settings: document => ({ ...document, second: true }) } }];
  const report = await migrateData(legacy.home, { steps: fixed });
  // The files converted before the failure are not converted again; the rest are.
  expect(report).toMatchObject({ state: "converted", converted: 4, skipped: [] });
  expect(await json(legacy.versioned.settings)).not.toHaveProperty("second");
  expect(await readFile(backupPath(legacy.versioned.settings, 0), "utf8")).toBe(settingsCopy);
  expect(await json(second)).toHaveProperty("schemaVersion", 1);
});

test("if the copy cannot be kept, the file is not rewritten", async () => {
  const legacy = await legacyFolder();
  // A folder where the copy must go: the copy cannot be made.
  await mkdir(backupPath(legacy.versioned.chat, 0));
  const before = await readFile(legacy.versioned.chat, "utf8");
  const failure = await refused(migrateData(legacy.home));
  expect(failure).toBeInstanceOf(DataMigrationError);
  expect(failure.message).toContain(`chats/${CHAT}.json`);
  expect(await readFile(legacy.versioned.chat, "utf8")).toBe(before);
  expect(await exists(join(legacy.home, "data-version.json"))).toBe(false);
  expect((await readdir(join(legacy.home, "chats"))).filter(name => name.endsWith(".tmp"))).toEqual([]);
});

test("a file that changes while it is being converted is not overwritten, its copy is dropped, and the next start converts it", async () => {
  const legacy = await legacyFolder();
  let touched = 0;
  const report = await migrateData(legacy.home, {
    beforeRewrite: async path => { if (path === legacy.versioned.chat && !touched++) await writeFile(path, pretty({ ...chat211, title: "Edited meanwhile" })); },
  });
  expect(report).toMatchObject({ state: "converted", converted: 4, skipped: [{ path: `chats/${CHAT}.json`, reason: "changed" }] });
  expect(await json(legacy.versioned.chat)).toMatchObject({ title: "Edited meanwhile" });
  expect(await json(legacy.versioned.chat)).not.toHaveProperty("schemaVersion");
  expect(await exists(backupPath(legacy.versioned.chat, 0))).toBe(false);
  // The folder is not declared current while a file is left to convert.
  expect(await exists(join(legacy.home, "data-version.json"))).toBe(false);
  expect(await migrateData(legacy.home)).toMatchObject({ state: "converted", converted: 1, skipped: [] });
  expect(await json(legacy.versioned.chat)).toMatchObject({ title: "Edited meanwhile", schemaVersion: 1 });
  expect(JSON.parse(await readFile(backupPath(legacy.versioned.chat, 0), "utf8"))).toMatchObject({ title: "Edited meanwhile" });
  expect(await json(join(legacy.home, "data-version.json"))).toMatchObject({ schemaVersion: 1 });
});

test("two programs never convert one folder at once", async () => {
  const legacy = await legacyFolder();
  const before = await tree(legacy.home);
  const release = await processLock(join(legacy.home, "data-migration.lock"));
  try {
    const failure = await refused(migrateData(legacy.home, { lockWaitMs: 60 }));
    expect(failure).toBeInstanceOf(DataMigrationError);
    expect(failure.message).toContain("Another OmniWarrant is converting");
  } finally { await release(); }
  expect(await tree(legacy.home)).toEqual(before);
  expect((await migrateData(legacy.home, { lockWaitMs: 60 })).converted).toBe(5);
});

test("a folder that cannot be locked is refused with a message that says where and why, and nothing is changed", async () => {
  const legacy = await legacyFolder();
  // A lock file with nothing in it is not one this program can take over.
  await writeFile(join(legacy.home, "data-migration.lock"), "");
  const before = await tree(legacy.home);
  const failure = await refused(migrateData(legacy.home, { lockWaitMs: 60 }));
  expect(failure).toBeInstanceOf(DataMigrationError);
  expect(failure.message).toContain(`cannot update the data folder ${legacy.home}`);
  expect(failure.message).toContain("incomplete or invalid");
  expect(failure.message).toContain("Check that you may write there");
  expect(await tree(legacy.home)).toEqual(before);
});

test("a second program that waited for the lock finds the work done", async () => {
  const legacy = await legacyFolder();
  const release = await processLock(join(legacy.home, "data-migration.lock"));
  const waiting = migrateData(legacy.home, { lockWaitMs: 5000 });
  await Bun.sleep(60);
  // The first program finishes its work, writes the marker and lets go.
  await write(join(legacy.home, "data-version.json"), pretty({ schemaVersion: DATA_VERSION, program: "elsewhere", converted: 2 }));
  await release();
  expect(await waiting).toEqual({ state: "current", version: DATA_VERSION, converted: 0, skipped: [] });
  expect(await exists(backupPath(legacy.versioned.chat, 0))).toBe(false);
});

test("deleting a pentest deletes the copies kept of it, test-account passwords included", async () => {
  const legacy = await legacyFolder();
  await migrateData(legacy.home);
  const copy = backupPath(legacy.versioned.engagement, 0);
  expect(await readFile(copy, "utf8")).toContain("fixture-password");
  await expectMode(copy, 0o600);
  await new LocalWorkspace({ home: legacy.home }).pentests.remove(PENTEST);
  expect(await exists(join(legacy.home, "pentests", PENTEST))).toBe(false);
  for (const [name, content] of await tree(legacy.home)) expect(Buffer.from(content, "base64").toString("utf8"), name).not.toContain("fixture-password");
});

test("a later step keeps the copy of the version it replaced, and never overwrites the older copy", async () => {
  const legacy = await legacyFolder();
  const steps = [addA, renameB];
  await migrateData(legacy.home, { steps: [addA] });
  const first = await readFile(backupPath(legacy.versioned.chat, 0), "utf8");
  expect(JSON.parse(first)).not.toHaveProperty("schemaVersion");
  expect(await json(legacy.versioned.chat)).toMatchObject({ schemaVersion: 1, a: 1 });
  await write(legacy.versioned.chat, pretty({ ...(await json(legacy.versioned.chat)), b: "x" }));
  const report = await migrateData(legacy.home, { steps });
  expect(report.state).toBe("converted");
  expect(await json(legacy.versioned.chat)).toMatchObject({ schemaVersion: 2, c: "x", a: 1 });
  expect(JSON.parse(await readFile(backupPath(legacy.versioned.chat, 1), "utf8"))).toMatchObject({ schemaVersion: 1, b: "x" });
  expect(await readFile(backupPath(legacy.versioned.chat, 0), "utf8")).toBe(first);
  expect(await json(legacy.versioned.settings)).toMatchObject({ schemaVersion: 2, seen: true });
  // The marker follows the newest step; a program that knows only the first step now refuses the folder.
  expect(await json(join(legacy.home, "data-version.json"))).toMatchObject({ schemaVersion: 2 });
  await expect(migrateData(legacy.home, { steps: [addA] })).rejects.toBeInstanceOf(DataTooNewError);
});

/* ── What Settings shows ── */

test("Settings shows the data version, and what the last update converted", async () => {
  const legacy = await legacyFolder();
  const workspace = new LocalWorkspace({ home: legacy.home });
  expect((await workspace.getSettings()).data).toEqual({ version: DATA_VERSION, supported: DATA_VERSION });
  await workspace.prepareData();
  const shown = (await new LocalWorkspace({ home: legacy.home }).getSettings()).data!;
  expect(shown).toMatchObject({ version: DATA_VERSION, supported: DATA_VERSION, converted: 5 });
  expect(await dataVersionView(legacy.home)).toEqual(shown);
  const summary = dataVersionSummary(shown);
  expect(summary.value).toBe(String(DATA_VERSION));
  expect(summary.detail).toContain("The last update converted 5 files on ");
  expect(summary.detail).toContain(".bak");
});

test("the Data version sentences: current, converted once, never converted, and a folder a newer program updated since", () => {
  const plain = dataVersionSummary({ version: 1, supported: 1 });
  expect(plain.value).toBe("1");
  expect(plain.detail).not.toContain("The last update");
  expect(plain.detail).toContain("refuses to start on data written by a newer version");
  expect(dataVersionSummary({ version: 1, supported: 1, converted: 1, convertedAt: "2026-12-20T08:30:00.000Z" }).detail).toContain("converted 1 file on 2026-12-20.");
  expect(dataVersionSummary({ version: 1, supported: 1, converted: 3 }).detail).toContain("converted 3 files.");
  const newer = dataVersionSummary({ version: 3, supported: 1 });
  expect(newer.value).toBe("3");
  expect(newer.detail).toBe("A newer OmniWarrant has updated this storage directory (data version 3). This copy reads up to version 1: close it and use the newer one.");
});

test("a folder without a marker, and one with a damaged marker, are shown at this version and checked again at the next start", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-migrate-")));
  roots.push(base);
  expect(await dataVersionView(join(base, "missing"))).toEqual({ version: DATA_VERSION, supported: DATA_VERSION });
  await write(join(base, "data-version.json"), "{ damaged");
  expect(await dataVersionView(base)).toEqual({ version: DATA_VERSION, supported: DATA_VERSION });
  expect(await migrateData(base)).toMatchObject({ state: "current" });
  expect(await json(join(base, "data-version.json"))).toMatchObject({ schemaVersion: DATA_VERSION });
  // A marker whose version is not a number says nothing, and the files decide.
  await write(join(base, "data-version.json"), pretty({ schemaVersion: "3" }));
  expect(await migrateData(base)).toMatchObject({ state: "current" });
});
