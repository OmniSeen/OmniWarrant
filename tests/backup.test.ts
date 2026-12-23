import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gunzipSync } from "node:zlib";
import { BackupError, DataBackups, runningScans } from "../src/core/backup";
import { writeArchive } from "../src/core/backup-archive";
import { processLock } from "../src/core/files";
import { sealValue } from "../src/core/secrets";
import { AAD_PASSWORD, aadTrace } from "../src/core/secrets-files";
import { DATA_VERSION } from "../src/core/migrations";
import { BACKUP_FOLDER, DEFAULT_KEEP, backupFileName, parseBackupName } from "../src/shared/backup";
import { expectMode, needsPosix } from "./platform";

/**
 * Backing up and restoring the data folder, on a real folder in a temporary place. Most of these tests are about what must
 * NOT happen: a key in an archive, a half-done restore, a file planted by an archive, a backup of a folder that is being
 * written. Each is proved by looking at the bytes on disk, not at what the code reports.
 */

const SECRETS = {
  modelKey: "sk-test-SENTINEL-model-key-0001",
  accountToken: "ACCOUNT-TOKEN-SENTINEL-0002",
  keyFile: "KEY-FILE-SENTINEL-0003",
  dashboardToken: "d".repeat(64),
  password: "PASSWORD-SENTINEL-0004",
  header: "Bearer HEADER-SENTINEL-0005",
};
const ENGAGEMENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const RUN = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";
const PROJECT = "0123456789abcdef0123456789abcdef";
const ENGAGEMENT_FILE = `pentests/${ENGAGEMENT}/engagement.json`;
/** Where a test of a platform with case-sensitive file names, which macOS and Windows usually do not have, needs one. */
const needsCaseSensitiveNames = test.skipIf(process.platform !== "linux");

// Writing, reading back and swapping real folders takes a while on a busy machine or a slow disk.
setDefaultTimeout(120_000);

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function temp(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-backup-")));
  roots.push(root);
  return root;
}
const put = async (home: string, path: string, content: string) => {
  const file = join(home, ...path.split("/"));
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, content);
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

const ENGAGEMENT_DOCUMENT = {
  schemaVersion: 1, id: ENGAGEMENT, name: "Staging", targetUrl: "https://staging.example.com", scope: ["staging.example.com"],
  authorization: { authorizedBy: "Dana, CTO", reference: "T-1", confirmed: true }, rules: { destructive: false },
  credentials: [{ label: "admin", role: "admin", username: "root", password: SECRETS.password }],
  headers: [{ name: "Authorization", value: SECRETS.header }],
};

/** A data folder as a working install leaves it, with everything a backup must leave out sitting beside what it must keep. */
async function dataFolder(home: string, overrides: Record<string, string> = {}): Promise<void> {
  const files: Record<string, string> = {
    "settings.json": json({ schemaVersion: 1, provider: "openai", steps: 15, context: "scan the API" }),
    "data-version.json": json({ schemaVersion: 1, program: "2.1.1", updatedAt: "2026-12-20T09:00:00.000Z" }),
    "credentials.json": json({ openai: SECRETS.modelKey }),
    "credentials.lock": "1:abc",
    "account.json": json({ token: SECRETS.accountToken }),
    "secret.key": SECRETS.keyFile,
    "dashboard-6969.json": json({ version: 1, port: 6969, token: SECRETS.dashboardToken }),
    "dashboard-6969.log": "started",
    "settings.lock": "1:def",
    "secrets.json": json({ version: 1, enabled: true, keyId: "0badc0de", since: "2026-12-01" }),
    "secrets.lock": "1:ghi",
    "installed-update.json": json({ version: "2.1.1" }),
    "outbound.jsonl": '{"host":"api.openai.com","reason":"model"}\n',
    "updates.json": json({ checkedAt: "2026-12-20" }),
    "stray/notes.txt": "not part of the data",
    "pentest/engine/README.md": "the engine, extracted",
    "chats/1700000000000-ab12.json": json({ schemaVersion: 1, id: "1700000000000-ab12", title: "A chat" }),
    "chats/1700000000000-ab12.json.v0.bak": "old copy",
    "chats/leftover.json.0f0f.tmp": "half written",
    [`projects/${PROJECT}/project.json`]: json({ root: "/work/app" }),
    [`projects/${PROJECT}/triage.json`]: json({ "f-1": { status: "open", note: "", updatedAt: "2026-12-20" } }),
    [`projects/${PROJECT}/scans/s-1.json`]: json({ schemaVersion: 1, id: "s-1", state: "complete", findings: [] }),
    [`projects/${PROJECT}/scans/s-0.lock`]: "99999999:aaaa",
    [ENGAGEMENT_FILE]: json(ENGAGEMENT_DOCUMENT),
    [`pentests/${ENGAGEMENT}/triage.json`]: json({}),
    [`pentests/${ENGAGEMENT}/runs/${RUN}.json`]: json({ schemaVersion: 1, id: RUN, engagementId: ENGAGEMENT, state: "complete" }),
    [`pentests/${ENGAGEMENT}/runs/${RUN}/report.json`]: json({ findings: [{ title: "XSS", evidence: "session=abc123" }] }),
    [`pentests/${ENGAGEMENT}/runs/${RUN}/events.jsonl`]: '{"event":"phase"}\n',
    [`pentests/${ENGAGEMENT}/runs/${RUN}/part-1/proxy-log.jsonl`]: '{"host":"staging.example.com"}\n',
    // What the tester saved as evidence keeps its name, even one that looks like a lock or a copy.
    [`pentests/${ENGAGEMENT}/runs/${RUN}/database.v1.bak`]: "downloaded as evidence",
    [`pentests/${ENGAGEMENT}/runs/${RUN}/notes.lock`]: "evidence too",
    [`${BACKUP_FOLDER}/${backupFileName("backup", new Date("2026-01-01T00:00:00Z"))}`]: "an earlier backup",
    ...overrides,
  };
  for (const [path, content] of Object.entries(files)) await put(home, path, content);
}

/** Every file under a folder, by path, with a hash of what it holds. */
async function snapshot(root: string, skip: (path: string) => boolean = () => false): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const visit = async (folder: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name), name = relative(root, path).split("\\").join("/");
      if (skip(name)) continue;
      if (entry.isDirectory()) await visit(path); else out[name] = sha(await readFile(path));
    }
  };
  await visit(root);
  return out;
}
/** All of a folder except the backups and the lock that a backup or restore itself makes. */
const everything = (home: string) => snapshot(home, path => path === BACKUP_FOLDER || path.startsWith(`${BACKUP_FOLDER}/`) || path === "backup.lock");
/** What a backup holds: the settings, the record of connections, the chats, the scans and the pentests, without locks, temporary files and update copies (outside a run's evidence). */
const dataSet = (home: string) => snapshot(home, path => !/^(settings\.json|chats|projects|pentests)(\/|$)/.test(path) || (!/^pentests\/[^/]+\/runs\/[^/]+\/./.test(path) && /\.(lock|tmp)$|\.v\d+\.bak$/.test(path)));
/** What a restore of `original` leaves in the data set: the same, with the engagement's test accounts and headers emptied. */
const restoredSet = (original: Record<string, string>): Record<string, string> => ({ ...original, [ENGAGEMENT_FILE]: sha(json({ ...ENGAGEMENT_DOCUMENT, credentials: [], headers: [] })) });
const notRestoreWork = async (home: string) => (await readdir(home)).filter(name => name.startsWith(".restore") || name === "backup.lock");

/** The tar inside an archive, to look at what is really in it. */
const tarOf = async (path: string) => gunzipSync(await readFile(path));
function membersOf(tar: Buffer): string[] {
  const names: string[] = [];
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every(byte => byte === 0)) break;
    const text = (from: number, to: number) => { const part = header.subarray(from, to); const end = part.indexOf(0); return part.subarray(0, end === -1 ? part.length : end).toString("utf8"); };
    names.push(text(345, 500) ? `${text(345, 500)}/${text(0, 100)}` : text(0, 100));
    at += 512 + Math.ceil(Number.parseInt(text(124, 136), 8) / 512) * 512;
  }
  return names;
}

function backups(home: string, options: Partial<ConstructorParameters<typeof DataBackups>[0]> = {}) {
  let clock = Date.parse("2026-12-20T10:00:00Z");
  const tool = new DataBackups({ home, now: () => new Date((clock += 1000)), ...options });
  return Object.assign(tool, { at: (iso: string) => { clock = Date.parse(iso) - 1000; } });
}

/* ── A backup ── */

describe("a backup", () => {
  test("holds the data and nothing else: no key, no token, no lock, no copy, nothing it does not know", async () => {
    const home = await temp();
    await dataFolder(home);
    const report = await backups(home).create();
    expect(report.path).toBe(join(home, BACKUP_FOLDER, "omniwarrant-backup-20261220T100001Z.tar.gz"));
    const tar = await tarOf(report.path);
    expect(membersOf(tar).filter(name => name.startsWith("data/")).map(name => name.slice(5)).sort()).toEqual([
      "chats/1700000000000-ab12.json",
      ENGAGEMENT_FILE,
      `pentests/${ENGAGEMENT}/runs/${RUN}.json`,
      `pentests/${ENGAGEMENT}/runs/${RUN}/database.v1.bak`,
      `pentests/${ENGAGEMENT}/runs/${RUN}/events.jsonl`,
      `pentests/${ENGAGEMENT}/runs/${RUN}/notes.lock`,
      `pentests/${ENGAGEMENT}/runs/${RUN}/part-1/proxy-log.jsonl`,
      `pentests/${ENGAGEMENT}/runs/${RUN}/report.json`,
      `pentests/${ENGAGEMENT}/triage.json`,
      `projects/${PROJECT}/project.json`,
      `projects/${PROJECT}/scans/s-1.json`,
      `projects/${PROJECT}/triage.json`,
      "settings.json",
    ].sort());
    // The bytes of the archive, not only its list: not one secret of the folder is anywhere in it.
    const text = tar.toString("latin1");
    for (const [name, secret] of Object.entries(SECRETS)) expect(text.includes(secret), name).toBe(false);
    for (const word of ["credentials.json", "account.json", "secret.key", "dashboard-6969", "stray", "an earlier backup", "outbound.jsonl", "api.openai.com", "secrets.json", "0badc0de", "installed-update"]) expect(text.includes(word), word).toBe(false);
    // What the tester collected as evidence is kept as it was written.
    expect(text).toContain("session=abc123");
    expect(text).toContain("downloaded as evidence");
  });

  test("leaves sealed test accounts out like readable ones, and keeps the traces that encryption sealed sealed, with no key anywhere in the archive", async () => {
    const home = await temp();
    const key = randomBytes(32);
    const sealedPassword = sealValue(key, AAD_PASSWORD, "SEALED-PASSWORD-PLAIN-0006");
    const sealedTrace = sealValue(key, aadTrace("transcript.jsonl"), '{"cookie":"session=SEALED-TRACE-0007"}');
    await dataFolder(home, {
      [ENGAGEMENT_FILE]: json({ ...ENGAGEMENT_DOCUMENT, credentials: [{ label: "admin", role: "admin", username: "root", password: sealedPassword }] }),
      [`pentests/${ENGAGEMENT}/runs/${RUN}/transcript.jsonl`]: `${sealedTrace}\n`,
    });
    const report = await backups(home).create();
    expect(report.info).toMatchObject({ testAccountsLeftOut: 1, skipped: [] });
    const text = (await tarOf(report.path)).toString("latin1");
    expect(text.includes(sealedPassword)).toBe(false);
    // A sealed trace is kept byte for byte, still sealed: nothing readable in it, and nothing that opens it.
    expect(text.includes(sealedTrace)).toBe(true);
    expect(text.includes("SEALED-TRACE-0007")).toBe(false);
    for (const form of [key.toString("base64"), key.toString("hex"), key.toString("latin1")]) expect(text.includes(form)).toBe(false);
    // Restored on a machine without the key, it is the same bytes: unreadable there until that machine has the key, which is the point of keeping them apart.
    const target = await temp();
    await backups(target).restore(report.path);
    expect(await readFile(join(target, "pentests", ENGAGEMENT, "runs", RUN, "transcript.jsonl"), "utf8")).toBe(`${sealedTrace}\n`);
  });

  test("keeps an engagement, its authorization record included, and empties only its test accounts and headers", async () => {
    const home = await temp();
    await dataFolder(home);
    const report = await backups(home).create();
    const target = await temp();
    await backups(target).restore(report.path);
    const saved = JSON.parse(await readFile(join(target, ENGAGEMENT_FILE), "utf8"));
    expect(saved).toEqual({ ...ENGAGEMENT_DOCUMENT, credentials: [], headers: [] });
    expect(saved.authorization).toEqual({ authorizedBy: "Dana, CTO", reference: "T-1", confirmed: true });
    // Key order is kept, so the schema version is still the first key, as every reader of a versioned file expects.
    expect(Object.keys(saved)[0]).toBe("schemaVersion");
    // The live folder was not touched.
    expect(JSON.parse(await readFile(join(home, ENGAGEMENT_FILE), "utf8")).credentials[0].password).toBe(SECRETS.password);
  });

  test("says what it holds and what it left out, and a second look at the file says the same", async () => {
    const home = await temp();
    await dataFolder(home);
    const report = await backups(home).create();
    expect(report.info).toMatchObject({
      name: "omniwarrant-backup-20261220T100001Z.tar.gz", createdAt: "2026-12-20T10:00:01.000Z", dataVersion: DATA_VERSION, testAccountsLeftOut: 1, keepsTestAccounts: false,
      contents: { scans: 1, pentests: 1, runs: 1, chats: 1, files: 13 },
      skipped: [],
    });
    expect(report.info.contents.bytes).toBeGreaterThan(0);
    expect(report.archiveBytes).toBe((await stat(report.path)).size);
    expect(await backups(home).inspect(report.path)).toEqual(report.info);
  });

  test("is readable by its owner only, in a folder that is too, and leaves no partial file behind", async () => {
    const home = await temp();
    await dataFolder(home);
    const report = await backups(home).create();
    await expectMode(report.path, 0o600);
    await expectMode(join(home, BACKUP_FOLDER), 0o700);
    expect((await readdir(join(home, BACKUP_FOLDER))).filter(name => name.endsWith(".partial"))).toEqual([]);
  });

  test("names what it could not save instead of saving a file that cannot be restored, and never what is inside it", async () => {
    const home = await temp();
    await dataFolder(home, { [ENGAGEMENT_FILE]: "{ this is not json PASSWORD-SENTINEL-0004" });
    const report = await backups(home).create();
    expect(report.info.skipped).toEqual([{ path: ENGAGEMENT_FILE, reason: "could not be read to leave its test accounts out" }]);
    expect(membersOf(await tarOf(report.path))).not.toContain(`data/${ENGAGEMENT_FILE}`);
    expect(JSON.stringify(report)).not.toContain("PASSWORD-SENTINEL");
    expect((await tarOf(report.path)).toString("latin1")).not.toContain("PASSWORD-SENTINEL");
  });

  needsPosix("names a file whose name cannot be restored on every system, and keeps the rest", async () => {
    const home = await temp();
    await dataFolder(home, { [`pentests/${ENGAGEMENT}/runs/${RUN}/colon:name.txt`]: "a", [`pentests/${ENGAGEMENT}/runs/${RUN}/trailing.`]: "b" });
    const report = await backups(home).create();
    expect(report.info.skipped.map(item => item.path).sort()).toEqual([`pentests/${ENGAGEMENT}/runs/${RUN}/colon:name.txt`, `pentests/${ENGAGEMENT}/runs/${RUN}/trailing.`]);
    expect(new Set(report.info.skipped.map(item => item.reason))).toEqual(new Set(["name not allowed on every system"]));
    expect(report.info.contents.files).toBe(13);
    // And it can be restored: the archive holds only names that every system accepts.
    await expect(backups(await temp()).inspect(report.path)).resolves.toBeDefined();
  });

  needsCaseSensitiveNames("keeps one of two files whose names differ only by capitals and names the other, so that no system loses one by accident", async () => {
    const home = await temp();
    await dataFolder(home, { [`pentests/${ENGAGEMENT}/runs/${RUN}/Same.txt`]: "a", [`pentests/${ENGAGEMENT}/runs/${RUN}/same.txt`]: "b" });
    const report = await backups(home).create();
    expect(membersOf(await tarOf(report.path)).filter(name => /same\.txt$/i.test(name))).toHaveLength(1);
    expect(report.info.skipped).toHaveLength(1);
    expect(report.info.skipped[0]!.reason).toContain("differs from another only by capitals");
  });

  test("is refused when there is nothing to save, says where it looked, and writes nothing", async () => {
    const parent = await temp();
    await expect(backups(join(parent, "nowhere")).create()).rejects.toMatchObject({ problem: "nothing" });
    const empty = join(parent, "empty");
    await put(empty, "credentials.json", json({ openai: SECRETS.modelKey }));
    const failure = await backups(empty).create().catch(error => error);
    expect(failure).toBeInstanceOf(BackupError);
    expect(failure.problem).toBe("nothing");
    expect(failure.message).toContain(empty);
    // No backup folder, no partial file, no lock left behind.
    expect(await readdir(empty)).toEqual(["credentials.json"]);
  });

  test("two in the same second get two names, and the newest is first in the list", async () => {
    const home = await temp();
    await dataFolder(home);
    const fixed = new DataBackups({ home, now: () => new Date("2026-12-20T10:00:00Z") });
    const first = await fixed.create(), second = await fixed.create();
    expect([first.info.name, second.info.name]).toEqual(["omniwarrant-backup-20261220T100000Z.tar.gz", "omniwarrant-backup-20261220T100000Z-2.tar.gz"]);
    expect((await fixed.list()).backups.map(entry => entry.name).slice(0, 2)).toEqual([second.info.name, first.info.name]);
  });
});

/* ── Rotation ── */

describe("rotation", () => {
  test("keeps the newest N backups and removes the others, and touches nothing that is not a backup this program made", async () => {
    const home = await temp();
    await dataFolder(home);
    const folder = join(home, BACKUP_FOLDER);
    const tool = backups(home);
    // Things in the folder that are not backups made by this program are never touched, however old.
    const others = [
      "notes.txt", "omniwarrant-backup-foo.tar.gz", backupFileName("before-restore", new Date("2020-01-01T00:00:00Z")),
    ];
    for (const name of others) await put(home, `${BACKUP_FOLDER}/${name}`, "mine");
    const folderNamedLikeBackup = backupFileName("backup", new Date("2019-01-01T00:00:00Z"));
    await mkdir(join(folder, folderNamedLikeBackup));
    const made: string[] = [];
    for (let day = 1; day <= 5; day++) {
      tool.at(`2026-12-0${day}T08:00:00Z`);
      made.push((await tool.create({ keep: 3 })).info.name);
    }
    // The fixture's backup of January 2026 is the oldest backup, so it went first.
    expect((await readdir(folder)).sort()).toEqual([...made.slice(2), ...others, folderNamedLikeBackup].sort());
    expect(await readFile(join(folder, "notes.txt"), "utf8")).toBe("mine");
  });

  test("says which it removed, and removes none while there are no more than N", async () => {
    const home = await temp();
    await dataFolder(home);
    await rm(join(home, BACKUP_FOLDER), { recursive: true });
    const tool = backups(home);
    tool.at("2026-12-01T08:00:00Z");
    expect((await tool.create({ keep: 2 })).pruned).toEqual([]);
    tool.at("2026-12-02T08:00:00Z");
    expect((await tool.create({ keep: 2 })).pruned).toEqual([]);
    tool.at("2026-12-03T08:00:00Z");
    const third = await tool.create({ keep: 2 });
    expect(third.pruned.map(name => parseBackupName(name)!.createdAt)).toEqual(["2026-12-01T08:00:00.000Z"]);
    // Whatever the clock does, the backup just made is never the one removed.
    tool.at("2020-01-01T00:00:00Z");
    const old = await tool.create({ keep: 1 });
    expect((await tool.list()).backups.map(entry => entry.name)).toContain(old.info.name);
  });

  test("N is a whole number from 1 to 1000, and a bad one stops the backup before it writes", async () => {
    const home = await temp();
    await dataFolder(home);
    const before = await readdir(join(home, BACKUP_FOLDER));
    for (const keep of [0, -1, 1.5, Number.NaN, 1001]) {
      await expect(backups(home).create({ keep }), String(keep)).rejects.toMatchObject({ problem: "invalid" });
    }
    expect(await readdir(join(home, BACKUP_FOLDER))).toEqual(before);
    await expect(backups(home).create({ keep: 1000 })).resolves.toBeDefined();
    expect(DEFAULT_KEEP).toBe(10);
  });
});

/* ── Where it goes ── */

describe("where a backup goes", () => {
  test("to another folder when asked, made if it is not there, and the default folder is left alone", async () => {
    const home = await temp(), elsewhere = join(await temp(), "usb", "backups");
    await dataFolder(home);
    const before = await readdir(join(home, BACKUP_FOLDER));
    const report = await backups(home).create({ to: elsewhere, keep: 1 });
    expect(report.path).toBe(join(elsewhere, report.info.name));
    expect(await readdir(elsewhere)).toEqual([report.info.name]);
    expect(await readdir(join(home, BACKUP_FOLDER))).toEqual(before);
    expect((await backups(home).list(elsewhere)).backups.map(entry => entry.name)).toEqual([report.info.name]);
    // Rotation counts what is in that folder.
    const again = await backups(home).create({ to: elsewhere, keep: 1 });
    expect(await readdir(elsewhere)).toEqual([again.info.name]);
  });

  test("never inside the folders it saves, where the next backup would save it again", async () => {
    const home = await temp();
    await dataFolder(home);
    const chats = await readdir(join(home, "chats"));
    for (const inside of [join(home, "chats"), join(home, "pentests", ENGAGEMENT, "runs"), join(home, "projects")]) {
      await expect(backups(home).create({ to: inside }), inside).rejects.toMatchObject({ problem: "invalid" });
    }
    expect(await readdir(join(home, "chats"))).toEqual(chats);
    // The data folder itself is fine: its files are chosen by name, so the archive is not saved again.
    const report = await backups(home).create({ to: home });
    expect(report.path).toBe(join(home, report.info.name));
    expect(membersOf(await tarOf(report.path)).some(name => name.includes("omniwarrant-backup-"))).toBe(false);
  });

  test("a name from the dashboard means a backup in the backup folder and nothing else", async () => {
    const home = await temp();
    await dataFolder(home);
    const tool = backups(home);
    const report = await tool.create();
    expect(await tool.named(report.info.name)).toBe(report.path);
    for (const bad of ["../x.tar.gz", "..\\x.tar.gz", "settings.json", `${report.info.name}/../../settings.json`, "C:\\Windows\\win.ini", "/etc/passwd", ""]) {
      await expect(tool.named(bad), bad).rejects.toMatchObject({ problem: "invalid" });
    }
    await expect(tool.named(backupFileName("backup", new Date("2001-01-01T00:00:00Z")))).rejects.toMatchObject({ problem: "missing" });
  });

  test("the list is names, dates and sizes, newest first, safety copies marked, and nothing in it is read", async () => {
    const home = await temp();
    await dataFolder(home);
    const tool = backups(home);
    tool.at("2026-12-10T08:00:00Z");
    await tool.create();
    await put(home, `${BACKUP_FOLDER}/${backupFileName("before-restore", new Date("2026-12-15T08:00:00Z"))}`, "safety");
    // Not archives of this program: left out of the list.
    await put(home, `${BACKUP_FOLDER}/omniwarrant-backup-20261230T100000Z.tar.gz.partial`, "half");
    await put(home, `${BACKUP_FOLDER}/omniwarrant-backup-99999999T999999Z.tar.gz`, "no such date");
    tool.at("2026-12-20T08:00:00Z");
    await tool.create();
    const listing = await tool.list();
    expect(listing.directory).toBe(join(home, BACKUP_FOLDER));
    expect(listing.keep).toBe(DEFAULT_KEEP);
    expect(listing.backups.map(entry => [entry.kind, entry.createdAt])).toEqual([
      ["backup", "2026-12-20T08:00:00.000Z"], ["before-restore", "2026-12-15T08:00:00.000Z"], ["backup", "2026-12-10T08:00:00.000Z"], ["backup", "2026-01-01T00:00:00.000Z"],
    ]);
    expect(listing.backups.every(entry => entry.bytes > 0)).toBe(true);
    expect((await tool.list(join(home, "no-such-folder"))).backups).toEqual([]);
  });
});

/* ── Refused while something is working ── */

describe("a backup is refused while a scan or a pentest is running", () => {
  test("by what the program says is running and by what the caller says, and nothing is written", async () => {
    const home = await temp();
    await dataFolder(home);
    const before = { files: await everything(home), backups: await readdir(join(home, BACKUP_FOLDER)) };
    await expect(backups(home, { busy: () => "A pentest is running." }).create()).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A pentest is running.") });
    await expect(backups(home).create({ alsoBusy: () => "The dashboard is running a pentest." })).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("The dashboard is running a pentest.") });
    expect({ files: await everything(home), backups: await readdir(join(home, BACKUP_FOLDER)) }).toEqual(before);
    // Both say nothing is running: it goes ahead.
    await expect(backups(home, { busy: () => undefined }).create({ alsoBusy: async () => undefined })).resolves.toBeDefined();
  });

  test("by a scan of any process, which holds a lock named for it with its process number", async () => {
    const home = await temp();
    await dataFolder(home);
    const lock = `projects/${PROJECT}/scans/s-1.lock`;
    // The fixture's lock names a process that is gone: it is not a scan.
    expect(await runningScans(home)).toBe(0);
    await put(home, lock, `${process.pid}:11111111-2222-3333-4444-555555555555`);
    expect(await runningScans(home)).toBe(1);
    const failure = await backups(home).create().catch(error => error);
    expect(failure).toBeInstanceOf(BackupError);
    expect(failure.problem).toBe("busy");
    expect(failure.message).toContain("1 scan is running");
    await rm(join(home, lock));
    await put(home, `projects/${PROJECT}/scan.lock`, `${process.pid}:11111111-2222-3333-4444-555555555555`);
    await expect(backups(home).create()).rejects.toMatchObject({ problem: "busy" });
    await rm(join(home, "projects", PROJECT, "scan.lock"));
    await expect(backups(home).create()).resolves.toBeDefined();
  });

  test("one backup or restore at a time", async () => {
    const home = await temp();
    await dataFolder(home);
    const release = await processLock(join(home, "backup.lock"));
    try {
      await expect(backups(home).create()).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("Another backup or restore") });
    } finally { await release(); }
    await expect(backups(home).create()).resolves.toBeDefined();
  });
});

/* ── What starts while a backup or a restore works ── */

describe("work that would start while a backup or a restore runs", () => {
  async function saved() {
    const home = await temp();
    await dataFolder(home);
    return { home, report: await backups(home).create() };
  }
  const safetyCopies = async (home: string) => (await readdir(join(home, BACKUP_FOLDER))).filter(name => parseBackupName(name)?.kind === "before-restore");

  test("the lock is held while the program is asked what is running, so that a start that looks at the lock cannot miss the operation", async () => {
    const { home, report } = await saved();
    const held: boolean[] = [];
    const tool = backups(home, { busy: async () => { held.push(await stat(join(home, "backup.lock")).then(() => true, () => false)); return undefined; } });
    await tool.create();
    await tool.restore(report.path);
    expect(held.length).toBeGreaterThanOrEqual(4);
    expect(held.every(Boolean)).toBe(true);
    expect(await notRestoreWork(home)).toEqual([]);
  });

  test("what starts work asks first: refused while this process backs up or restores, and while another does", async () => {
    const { home, report } = await saved();
    const answers: string[] = [];
    const tool: DataBackups = backups(home, {
      busy: async operation => { answers.push(`${operation}: ${await tool.refuseNewWork().then(() => "allowed", (error: BackupError) => `${error.problem} ${error.message}`)}`); return undefined; },
    });
    await tool.create();
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatch(/^backup: busy A backup of your data is running\. /);
    answers.length = 0;
    await tool.restore(report.path);
    expect(answers.length).toBeGreaterThanOrEqual(3);
    for (const answer of answers) expect(answer).toMatch(/^restore: busy A restore of your data is running\. /);
    // Nothing is working: nothing is in the way.
    await expect(tool.refuseNewWork()).resolves.toBeUndefined();

    // Another process (or another copy of the program) holds the lock: the same refusal, which says where the lock is.
    const release = await processLock(join(home, "backup.lock"));
    try {
      const failure = await tool.refuseNewWork().catch(error => error);
      expect(failure).toBeInstanceOf(BackupError);
      expect(failure.problem).toBe("busy");
      expect(failure.message).toContain("in another OmniWarrant process");
      expect(failure.message).toContain(join(home, "backup.lock"));
    } finally { await release(); }
    await expect(tool.refuseNewWork()).resolves.toBeUndefined();
    // A lock left by a process that is gone is nobody's.
    await put(home, "backup.lock", "99999999:aaaa");
    await expect(tool.refuseNewWork()).resolves.toBeUndefined();
    await rm(join(home, "backup.lock"));
  });

  test("a restore asks again once the archive is staged and again right before it swaps, and what began in between stops it with nothing changed", async () => {
    const { home, report } = await saved();
    await put(home, "settings.json", json({ schemaVersion: 1, provider: "anthropic", steps: 3 }));
    const before = await everything(home);
    // A scan starts while the archive is being read: the program says so once the data is staged, before a copy of what is here is made.
    const staged = backups(home, { busy: async () => ((await readdir(home)).some(name => name.startsWith(".restore-")) ? "A scan is running." : undefined) });
    await expect(staged.restore(report.path)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A scan is running.") });
    expect(await safetyCopies(home)).toEqual([]);
    expect(await everything(home)).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);

    // A pentest starts while the copy is being kept (which is the long part): the program says so once that copy is there.
    const copied = backups(home, { busy: async () => ((await safetyCopies(home)).length ? "A pentest is running." : undefined) });
    await expect(copied.restore(report.path)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A pentest is running.") });
    // Nothing was replaced, so the copy made for this restore is no way back to anything, and is not left behind.
    expect(await safetyCopies(home)).toEqual([]);
    expect(await everything(home)).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);

    // The same for what only the caller can see (the dashboard a terminal restore asks about).
    let asked = 0;
    await expect(backups(home).restore(report.path, { alsoBusy: () => (++asked >= 3 ? "The dashboard is running a scan or a pentest." : undefined) })).rejects.toMatchObject({ problem: "busy" });
    expect(asked).toBe(3);
    expect(await safetyCopies(home)).toEqual([]);
    expect(await everything(home)).toEqual(before);

    // With nothing starting, the same restore goes through.
    await expect(backups(home).restore(report.path)).resolves.toBeDefined();
    expect(JSON.parse(await readFile(join(home, "settings.json"), "utf8")).provider).toBe("openai");
  });

  test("the last look is the first thing the swap does: work reported only once the swap has begun stops it before anything has moved", async () => {
    const { home, report } = await saved();
    await put(home, "settings.json", json({ schemaVersion: 1, provider: "anthropic", steps: 3 }));
    const before = await everything(home);
    let swapping = false, hooks = 0;
    const tool = backups(home, { beforeSwap: () => { swapping = true; hooks++; }, busy: () => (swapping ? "A scan is running." : undefined) });
    await expect(tool.restore(report.path)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A scan is running.") });
    // The swap announced its first move, asked once more, and moved nothing.
    expect(hooks).toBe(1);
    expect(await everything(home)).toEqual(before);
    expect(await safetyCopies(home)).toEqual([]);
    expect(await notRestoreWork(home)).toEqual([]);
  });
});

/* ── Restoring ── */

describe("a restore", () => {
  async function saved() {
    const home = await temp();
    await dataFolder(home);
    const tool = backups(home);
    const original = await dataSet(home);
    return { home, tool, original, report: await tool.create() };
  }

  test("puts the data back as it was when the backup was made, and nothing that was added since", async () => {
    const { home, tool, original, report } = await saved();
    // The folder moves on: a setting changes, a chat goes, another appears, a scan and a pentest are added, a run's evidence changes.
    await put(home, "settings.json", json({ schemaVersion: 1, provider: "anthropic", steps: 3 }));
    await rm(join(home, "chats", "1700000000000-ab12.json"));
    await put(home, "chats/1700000000001-new.json", json({ schemaVersion: 1, id: "1700000000001-new" }));
    await put(home, `projects/${PROJECT}/scans/s-2.json`, json({ schemaVersion: 1, id: "s-2" }));
    await put(home, `pentests/11111111-aaaa-bbbb-cccc-222222222222/engagement.json`, json({ schemaVersion: 1, name: "Added later" }));
    await put(home, `pentests/${ENGAGEMENT}/runs/${RUN}/events.jsonl`, "changed\n");
    expect(await dataSet(home)).not.toEqual(original);

    const result = await tool.restore(report.path);

    expect(result.restored.name).toBe(report.info.name);
    expect(result.converted).toBe(0);
    expect(await dataSet(home)).toEqual(restoredSet(original));
    // The folder is current: the marker was rewritten, and says so.
    expect(JSON.parse(await readFile(join(home, "data-version.json"), "utf8"))).toMatchObject({ schemaVersion: DATA_VERSION });
  });

  test("clears the hidden folder of an earlier restore that was cut short, unless it still holds data that was set aside", async () => {
    const { home, tool, report } = await saved();
    const idle = `.restore-${crypto.randomUUID()}`, holding = `.restore-${crypto.randomUUID()}`;
    await put(home, `${idle}/new/chats/x.json`, "{}");
    await mkdir(join(home, idle, "old"));
    await put(home, `${holding}/old/chats/kept.json`, "data that was set aside");
    await put(home, ".restore-not-one-of-ours/x", "x");
    await tool.restore(report.path);
    expect((await readdir(home)).filter(name => name.startsWith(".restore")).sort()).toEqual([holding, ".restore-not-one-of-ours"].sort());
    expect(await readFile(join(home, holding, "old", "chats", "kept.json"), "utf8")).toBe("data that was set aside");
  });

  test("never changes how this machine keeps its secrets: its encryption setting is neither saved nor replaced nor removed", async () => {
    const { home, tool, report } = await saved();
    const marker = json({ version: 1, enabled: true, keyId: "feedface", since: "2026-12-19" });
    await put(home, "secrets.json", marker);
    await tool.restore(report.path);
    expect(await readFile(join(home, "secrets.json"), "utf8")).toBe(marker);
    // Even into a folder that has none: the archive has none to bring.
    const fresh = await temp();
    await backups(fresh).restore(report.path);
    await expect(readFile(join(fresh, "secrets.json"))).rejects.toMatchObject({ code: "ENOENT" });
    // And an archive that carries one is refused, like any file outside the layout of a backup.
    const archive = join(await temp(), "marker.tar.gz");
    await writeArchive(archive, { createdAt: "2026-12-20T10:00:00.000Z", program: "2.1.1", dataVersion: DATA_VERSION, keepsTestAccounts: false, testAccountsLeftOut: 0, contents: { scans: 0, pentests: 0, runs: 0, chats: 0, files: 1, bytes: marker.length }, skipped: [] }, [{ path: "secrets.json", source: { bytes: Buffer.from(marker) } }], new Date());
    await expect(tool.restore(archive)).rejects.toMatchObject({ problem: "invalid", message: expect.stringContaining("not part of a backup") });
    expect(await readFile(join(home, "secrets.json"), "utf8")).toBe(marker);
  });

  test("never touches a saved key, the dashboard's state, a lock or a file it does not know, and leaves nothing of its own behind", async () => {
    const { home, tool, report } = await saved();
    await put(home, "credentials.json", json({ openai: "sk-test-THE-KEY-OF-THIS-MACHINE-0009" }));
    await put(home, "outbound.jsonl", '{"host":"api.openai.com"}\n{"host":"added-after-the-backup.example"}\n');
    const kept = ["outbound.jsonl", "credentials.json", "credentials.lock", "account.json", "secret.key", "dashboard-6969.json", "dashboard-6969.log", "settings.lock", "secrets.json", "secrets.lock", "installed-update.json", "updates.json", "stray/notes.txt", "pentest/engine/README.md"];
    const before = await Promise.all(kept.map(path => readFile(join(home, ...path.split("/")), "utf8")));
    await tool.restore(report.path);
    expect(await Promise.all(kept.map(path => readFile(join(home, ...path.split("/")), "utf8")))).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);
  });

  test("keeps a copy of what it replaced first, with its test accounts, and going back to that copy undoes the restore", async () => {
    const { home, tool, report } = await saved();
    await put(home, "settings.json", json({ schemaVersion: 1, provider: "anthropic", steps: 3 }));
    await put(home, "chats/1700000000001-new.json", json({ schemaVersion: 1, id: "1700000000001-new" }));
    const before = await dataSet(home);

    const result = await tool.restore(report.path);

    expect(result.safetyCopy).toBeDefined();
    expect(parseBackupName(result.safetyCopy!.name)!.kind).toBe("before-restore");
    expect(result.safetyCopy!.path).toBe(join(home, BACKUP_FOLDER, result.safetyCopy!.name));
    await expectMode(result.safetyCopy!.path, 0o600);
    // It is what was there, test accounts included: it is the way back, and it stays in the data folder. A saved key is never in it.
    expect(await backups(await temp()).inspect(result.safetyCopy!.path)).toMatchObject({ keepsTestAccounts: true, testAccountsLeftOut: 0 });
    const copy = (await tarOf(result.safetyCopy!.path)).toString("latin1");
    expect(copy).toContain(SECRETS.password);
    for (const secret of [SECRETS.modelKey, SECRETS.accountToken, SECRETS.keyFile, SECRETS.dashboardToken]) expect(copy.includes(secret)).toBe(false);
    expect(await dataSet(home)).not.toEqual(before);

    await tool.restore(result.safetyCopy!.path);

    expect(await dataSet(home)).toEqual(before);
    expect(JSON.parse(await readFile(join(home, ENGAGEMENT_FILE), "utf8")).credentials[0].password).toBe(SECRETS.password);
  });

  test("a safety copy is not a backup: rotation counts and removes backups only", async () => {
    const { home, tool, report } = await saved();
    const result = await tool.restore(report.path);
    tool.at("2030-01-01T00:00:00Z");
    for (let more = 0; more < 3; more++) await tool.create({ keep: 1 });
    const left = await readdir(join(home, BACKUP_FOLDER));
    expect(left).toContain(result.safetyCopy!.name);
    expect(left.filter(name => parseBackupName(name)?.kind === "backup")).toHaveLength(1);
  });

  test("into a folder that does not exist yet, as on a new machine, with no key brought along", async () => {
    const { report } = await saved();
    const fresh = join(await temp(), ".omniwarrant");
    const result = await backups(fresh).restore(report.path);
    expect(result.safetyCopy).toBeUndefined();
    expect(JSON.parse(await readFile(join(fresh, "settings.json"), "utf8"))).toMatchObject({ provider: "openai" });
    expect(await readdir(join(fresh, "pentests"))).toEqual([ENGAGEMENT]);
    await expectMode(fresh, 0o700);
    expect((await readdir(fresh)).sort()).toEqual(["chats", "data-version.json", "pentests", "projects", "settings.json"]);
  });

  test("brings older data up to this version's formats, with a copy beside each file it converts", async () => {
    const home = await temp();
    // How 2.1.1 wrote them: no data version in the files, and no marker.
    await dataFolder(home, {
      "settings.json": json({ provider: "openai", telemetry: true, steps: 12 }),
      "chats/1700000000000-ab12.json": json({ id: "1700000000000-ab12", title: "Old chat" }),
    });
    await rm(join(home, "data-version.json"));
    const report = await backups(home).create();
    const target = await temp();
    const result = await backups(target).restore(report.path);
    // The settings and the chat are the two files of this folder that carry no version.
    expect(result.converted).toBe(2);
    expect(JSON.parse(await readFile(join(target, "chats", "1700000000000-ab12.json"), "utf8"))).toMatchObject({ schemaVersion: DATA_VERSION, title: "Old chat" });
    expect(await readFile(join(target, "chats", "1700000000000-ab12.json.v0.bak"), "utf8")).not.toContain("schemaVersion");
    const settings = JSON.parse(await readFile(join(target, "settings.json"), "utf8"));
    expect(settings).toMatchObject({ schemaVersion: DATA_VERSION, provider: "openai", steps: 12 });
    expect(settings).not.toHaveProperty("telemetry");
    expect(await readFile(join(target, "settings.json.v0.bak"), "utf8")).toContain("telemetry");
    expect(JSON.parse(await readFile(join(target, "data-version.json"), "utf8")).schemaVersion).toBe(DATA_VERSION);
  });

  test("is refused while a scan or a pentest is running, and changes nothing", async () => {
    const { home, tool, report } = await saved();
    await put(home, "settings.json", json({ schemaVersion: 1, provider: "anthropic" }));
    const before = { files: await everything(home), backups: await readdir(join(home, BACKUP_FOLDER)) };
    await expect(backups(home, { busy: operation => (operation === "restore" ? "The Assistant is answering." : undefined) }).restore(report.path)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("The Assistant is answering.") });
    // The same state does not stop a backup, which only reads.
    await expect(backups(home, { busy: operation => (operation === "restore" ? "The Assistant is answering." : undefined) }).create()).resolves.toBeDefined();
    await expect(tool.restore(report.path, { alsoBusy: () => "The dashboard is running a pentest." })).rejects.toMatchObject({ problem: "busy" });
    await put(home, `projects/${PROJECT}/scans/s-1.lock`, `${process.pid}:11111111-2222-3333-4444-555555555555`);
    await expect(tool.restore(report.path)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("scan is running") });
    await rm(join(home, `projects/${PROJECT}/scans/s-1.lock`));
    const after = await everything(home);
    expect(Object.fromEntries(Object.entries(after).filter(([path]) => !path.startsWith("backups/")))).toEqual(Object.fromEntries(Object.entries(before.files).filter(([path]) => !path.startsWith("backups/"))));
    expect(await notRestoreWork(home)).toEqual([]);
  });

  test("a missing, damaged or unrelated file changes nothing and says so", async () => {
    const { home, tool, report } = await saved();
    const before = await everything(home);
    await expect(tool.restore(join(home, "no-such.tar.gz"))).rejects.toMatchObject({ problem: "missing" });
    await expect(tool.restore(join(home, "chats"))).rejects.toMatchObject({ problem: "missing" });
    const archive = await readFile(report.path);
    const damaged = join(home, "damaged.tar.gz");
    await writeFile(damaged, archive.subarray(0, archive.length - 40));
    await expect(tool.restore(damaged)).rejects.toMatchObject({ problem: "invalid", message: expect.stringContaining("Nothing was changed") });
    const flipped = Buffer.from(archive);
    flipped[Math.floor(flipped.length / 2)] = flipped[Math.floor(flipped.length / 2)]! ^ 0xff;
    await writeFile(damaged, flipped);
    await expect(tool.restore(damaged)).rejects.toMatchObject({ problem: "invalid" });
    await writeFile(damaged, "not an archive");
    await expect(tool.restore(damaged)).rejects.toMatchObject({ problem: "invalid" });
    await rm(damaged);
    expect(await everything(home)).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);
  });

  test("an archive from a newer OmniWarrant is refused before anything changes, by what it says and by what its files say", async () => {
    const { home, tool } = await saved();
    const before = await everything(home);
    const root = await temp();
    const description = (extra: object, bytes = 3) => ({ createdAt: "2026-12-20T10:00:00.000Z", program: "9.9.9", dataVersion: DATA_VERSION, keepsTestAccounts: false, testAccountsLeftOut: 0, contents: { scans: 0, pentests: 0, runs: 0, chats: 0, files: 1, bytes }, skipped: [], ...extra });
    const empty = [{ path: "settings.json", source: { bytes: Buffer.from("{}\n") } }];
    const newer = join(root, "newer.tar.gz");
    await writeArchive(newer, description({ dataVersion: DATA_VERSION + 1 }), empty, new Date());
    await expect(tool.restore(newer)).rejects.toMatchObject({ problem: "too-new", message: expect.stringContaining("newer OmniWarrant") });
    const format = join(root, "format.tar.gz");
    await writeArchive(format, { ...description({}), formatVersion: 99 }, empty, new Date());
    await expect(tool.restore(format)).rejects.toMatchObject({ problem: "too-new" });
    // The description says it is current; its settings file says another program wrote it.
    const lying = join(root, "lying.tar.gz");
    const settings = Buffer.from(json({ schemaVersion: DATA_VERSION + 5, provider: "openai" }));
    await writeArchive(lying, description({}, settings.length), [{ path: "settings.json", source: { bytes: settings } }], new Date());
    await expect(tool.restore(lying)).rejects.toMatchObject({ problem: "too-new", message: expect.stringContaining("Nothing was changed") });
    expect(await everything(home)).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);
  });

  test("an archive cannot plant a key, a lock, the dashboard's state or anything outside the folders a backup holds", async () => {
    const { home, tool } = await saved();
    const before = await everything(home);
    const root = await temp();
    const description = { createdAt: "2026-12-20T10:00:00.000Z", program: "2.1.1", dataVersion: DATA_VERSION, keepsTestAccounts: false, testAccountsLeftOut: 0, contents: { scans: 0, pentests: 0, runs: 0, chats: 0, files: 1, bytes: 5 }, skipped: [] };
    const planted = ["credentials.json", "secret.key", "account.json", "dashboard-7000.json", "data-version.json", "backup.lock", "updates.json", "backups/omniwarrant-backup-20300101T000000Z.tar.gz", "stray/new.txt", ".restore-x/new.txt", "settings.json/inner.txt", "outbound.jsonl", "chatsx/new.json", "Chats/new.json"];
    for (const [index, path] of planted.entries()) {
      const archive = join(root, `plant-${index}.tar.gz`);
      await writeArchive(archive, description, [{ path, source: { bytes: Buffer.from("PLANT") } }], new Date());
      const failure = await tool.restore(archive).catch(error => error);
      expect(failure, path).toBeInstanceOf(BackupError);
      expect((failure as BackupError).problem, path).toBe("invalid");
      expect((failure as BackupError).message, path).toContain("not part of a backup");
    }
    expect(await everything(home)).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);
  });

  test("an archive that holds more than its description says is refused while it is read, not after it fills the disk", async () => {
    const { home, tool } = await saved();
    const before = await everything(home);
    const archive = join(await temp(), "liar.tar.gz");
    await writeArchive(archive, { createdAt: "2026-12-20T10:00:00.000Z", program: "2.1.1", dataVersion: DATA_VERSION, keepsTestAccounts: false, testAccountsLeftOut: 0, contents: { scans: 0, pentests: 0, runs: 0, chats: 0, files: 1, bytes: 10 }, skipped: [] },
      [{ path: "settings.json", source: { bytes: Buffer.alloc(3 * 1024 * 1024, 32) } }], new Date());
    await expect(tool.restore(archive)).rejects.toMatchObject({ problem: "invalid", message: expect.stringContaining("more than it says") });
    expect(await everything(home)).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);
  });

  test("puts everything back if a move fails half way, says so, and leaks nothing of the error", async () => {
    const { home, report } = await saved();
    await put(home, "settings.json", json({ schemaVersion: 1, provider: "anthropic", steps: 3 }));
    const before = await everything(home);
    let moves = 0;
    const failing = backups(home, { beforeSwap: () => { if (++moves === 4) throw new Error("SWAP-FAILURE-SENTINEL in C:\\private\\path"); } });
    const failure = await failing.restore(report.path).catch(error => error);
    expect(failure).toBeInstanceOf(BackupError);
    expect(moves).toBe(4);
    expect(failure.message).toContain("Everything was put back as it was");
    expect(failure.message).not.toContain("SWAP-FAILURE-SENTINEL");
    expect(await everything(home)).toEqual(before);
    expect(await notRestoreWork(home)).toEqual([]);
    // Once nothing fails, the same restore goes through.
    await expect(backups(home).restore(report.path)).resolves.toBeDefined();
  });

  test("restoring into a folder that holds other data leaves exactly the archive's data there", async () => {
    const { original, report } = await saved();
    const other = await temp();
    await dataFolder(other, { "settings.json": json({ schemaVersion: 1, provider: "morph" }), [`projects/${"f".repeat(32)}/scans/other.json`]: json({ schemaVersion: 1, id: "other" }) });
    expect(await dataSet(other)).not.toEqual(original);
    await backups(other).restore(report.path);
    expect(await dataSet(other)).toEqual(restoredSet(original));
    await expect(stat(join(other, "projects", "f".repeat(32)))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
