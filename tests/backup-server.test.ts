import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processLock } from "../src/core/files";
import { LocalWorkspace, type WorkspaceOptions } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { DATA_VERSION } from "../src/core/migrations";
import { BACKUP_FOLDER, backupFileName, type BackupListing, type BackupReport, type RestoreReport } from "../src/shared/backup";

/** Settings > Data talks to /api/backups. The dashboard here is a real one on a loopback port of this test, over a temporary data folder. */

const KEY = "sk-test-SERVER-SENTINEL-model-key";
const PASSWORD = "SERVER-PASSWORD-SENTINEL";
const ENGAGEMENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const PROJECT = "0123456789abcdef0123456789abcdef";

// Writing, reading back and swapping real folders takes a while on a busy machine or a slow disk.
setDefaultTimeout(120_000);

const roots: string[] = [], servers: Bun.Server<void>[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
const put = async (root: string, path: string, content: string) => {
  const file = join(root, ...path.split("/"));
  await mkdir(join(file, ".."), { recursive: true });
  // Owner only, as the app writes it: elsewhere than on Windows, saved keys that others can read are refused.
  await writeFile(file, content, { mode: 0o600 });
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

async function dashboard(options: Omit<WorkspaceOptions, "home"> = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-backup-server-")));
  roots.push(home);
  await put(home, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "openai", steps: 15 }));
  await put(home, "credentials.json", json({ openai: KEY }));
  await put(home, "chats/1700000000000-ab12.json", json({ schemaVersion: DATA_VERSION, id: "1700000000000-ab12", title: "Chat" }));
  await put(home, `projects/${PROJECT}/scans/s-1.json`, json({ schemaVersion: DATA_VERSION, id: "s-1" }));
  await put(home, `pentests/${ENGAGEMENT}/engagement.json`, json({ schemaVersion: DATA_VERSION, id: ENGAGEMENT, name: "Staging", credentials: [{ label: "a", role: "r", username: "u", password: PASSWORD }], headers: [] }));
  const workspace = new LocalWorkspace({ home, ...options });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
  const post = (path: string, body: unknown = {}) => fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { home, url, headers, post, workspace };
}

describe("GET /api/backups", () => {
  test("lists the backups in the backup folder, newest first, with their sizes and nothing from inside them", async () => {
    const app = await dashboard();
    expect(await fetch(`${app.url}/api/backups`).then(response => response.json())).toEqual({ listing: { directory: join(app.home, BACKUP_FOLDER), keep: 10, backups: [] } });
    await app.post("/api/backups");
    await put(app.home, `${BACKUP_FOLDER}/${backupFileName("before-restore", new Date("2026-01-01T00:00:00Z"))}`, "x");
    const { listing } = await fetch(`${app.url}/api/backups`).then(response => response.json() as Promise<{ listing: BackupListing }>);
    expect(listing.backups.map(entry => entry.kind)).toEqual(["backup", "before-restore"]);
    expect(listing.backups[0]!.bytes).toBeGreaterThan(100);
  });
});

describe("POST /api/backups", () => {
  test("makes a backup and answers with what is in it, never a key", async () => {
    const app = await dashboard();
    const response = await app.post("/api/backups");
    expect(response.status).toBe(201);
    const text = await response.text();
    const { backup } = JSON.parse(text) as { backup: BackupReport };
    expect(backup.info.contents).toMatchObject({ scans: 1, pentests: 1, chats: 1 });
    expect(backup.info.testAccountsLeftOut).toBe(1);
    expect(backup.path).toBe(join(app.home, BACKUP_FOLDER, backup.info.name));
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(PASSWORD);
    expect(await readdir(join(app.home, BACKUP_FOLDER))).toEqual([backup.info.name]);
  });

  test("is a change like any other: it needs the dashboard's header and a JSON body", async () => {
    const app = await dashboard();
    const bare = await fetch(`${app.url}/api/backups`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(bare.status).toBe(403);
    const form = await fetch(`${app.url}/api/backups`, { method: "POST", headers: { "X-OmniWarrant-Client": "dashboard", "Content-Type": "text/plain" }, body: "{}" });
    expect(form.status).toBe(403);
    expect((await fetch(`${app.url}/api/backups`, { method: "POST", headers: { ...app.headers, Origin: "https://evil.example" }, body: "{}" })).status).toBe(403);
    expect(await readdir(app.home)).not.toContain(BACKUP_FOLDER);
  });

  test("takes no options: a body with anything in it is refused, so a page cannot choose where it writes", async () => {
    const app = await dashboard();
    for (const body of [{ to: "C:/somewhere" }, { keep: 1 }, { include: "credentials" }, [], "x"]) {
      const response = await app.post("/api/backups", body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(await readdir(app.home)).not.toContain(BACKUP_FOLDER);
  });

  test("is refused while a scan is running, with the reason, and writes nothing", async () => {
    const app = await dashboard();
    await put(app.home, `projects/${PROJECT}/scans/s-1.lock`, `${process.pid}:11111111-2222-3333-4444-555555555555`);
    const response = await app.post("/api/backups");
    expect(response.status).toBe(409);
    expect((await response.json() as { error: string }).error).toContain("1 scan is running");
    expect(await readdir(app.home)).not.toContain(BACKUP_FOLDER);
  });

  test("answers 405 to the other methods", async () => {
    const app = await dashboard();
    for (const method of ["PUT", "PATCH", "DELETE"]) expect((await fetch(`${app.url}/api/backups`, { method, headers: app.headers, body: "{}" })).status, method).toBe(405);
  });
});

describe("POST /api/backups/inspect and /restore", () => {
  async function withBackup() {
    const app = await dashboard();
    const { backup } = await (await app.post("/api/backups")).json() as { backup: BackupReport };
    return { ...app, name: backup.info.name };
  }

  test("inspect reads the whole archive and says what is in it", async () => {
    const app = await withBackup();
    const response = await app.post("/api/backups/inspect", { name: app.name });
    expect(response.status).toBe(200);
    const { info } = await response.json() as { info: BackupReport["info"] };
    expect(info).toMatchObject({ name: app.name, dataVersion: DATA_VERSION, contents: { scans: 1, pentests: 1, chats: 1 }, keepsTestAccounts: false });
  });

  test("a backup is only ever named: a path, a traversal or another file's name is refused before any file is opened", async () => {
    const app = await withBackup();
    for (const name of ["../settings.json", "..\\settings.json", join(app.home, BACKUP_FOLDER, app.name), "settings.json", "credentials.json", `${app.name}/../../credentials.json`, "", "C:\\Windows\\win.ini"]) {
      for (const path of ["/api/backups/inspect", "/api/backups/restore"]) {
        const response = await app.post(path, path.endsWith("restore") ? { name, confirm: true } : { name });
        expect(response.status, `${path} ${name}`).toBe(400);
        expect(await response.text()).not.toContain(KEY);
      }
    }
    expect((await app.post("/api/backups/inspect", { name: backupFileName("backup", new Date("2001-01-01T00:00:00Z")) })).status).toBe(404);
    expect((await app.post("/api/backups/inspect", { name: app.name, extra: 1 })).status).toBe(400);
    expect((await app.post("/api/backups/inspect", {})).status).toBe(400);
  });

  test("restore needs the confirmation, and puts the data back with the saved key untouched", async () => {
    const app = await withBackup();
    await put(app.home, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "anthropic", steps: 3 }));
    await put(app.home, "credentials.json", json({ openai: "sk-test-THIS-MACHINES-OWN-KEY" }));
    for (const body of [{ name: app.name }, { name: app.name, confirm: false }, { name: app.name, confirm: "yes" }]) {
      expect((await app.post("/api/backups/restore", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(JSON.parse(await readFile(join(app.home, "settings.json"), "utf8")).provider).toBe("anthropic");

    const response = await app.post("/api/backups/restore", { name: app.name, confirm: true });
    expect(response.status).toBe(200);
    const { restore } = await response.json() as { restore: RestoreReport };
    expect(restore.restored.name).toBe(app.name);
    expect(restore.safetyCopy!.name).toMatch(/^omniwarrant-before-restore-/);
    expect(JSON.parse(await readFile(join(app.home, "settings.json"), "utf8"))).toMatchObject({ provider: "openai", steps: 15 });
    expect(await readFile(join(app.home, "credentials.json"), "utf8")).toContain("THIS-MACHINES-OWN-KEY");
    // The dashboard reads the restored settings straight away.
    expect(await fetch(`${app.url}/api/settings`).then(result => result.json()).then((body: { settings: { provider: string } }) => body.settings.provider)).toBe("openai");
  });

  test("restore is refused while a scan runs, and for a damaged archive, and changes nothing either time", async () => {
    const app = await withBackup();
    await put(app.home, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "anthropic" }));
    const before = await readFile(join(app.home, "settings.json"), "utf8");
    await put(app.home, `projects/${PROJECT}/scans/s-1.lock`, `${process.pid}:11111111-2222-3333-4444-555555555555`);
    const busy = await app.post("/api/backups/restore", { name: app.name, confirm: true });
    expect(busy.status).toBe(409);
    expect((await busy.json() as { error: string }).error).toContain("scan is running");
    await rm(join(app.home, `projects/${PROJECT}/scans/s-1.lock`));
    const archive = join(app.home, BACKUP_FOLDER, app.name);
    const bytes = await readFile(archive);
    await writeFile(archive, bytes.subarray(0, bytes.length - 30));
    const damaged = await app.post("/api/backups/restore", { name: app.name, confirm: true });
    expect(damaged.status).toBe(400);
    expect((await damaged.json() as { error: string }).error).toContain("Nothing was changed");
    expect(await readFile(join(app.home, "settings.json"), "utf8")).toBe(before);
  });

  test("answers 405 to anything but POST", async () => {
    const app = await withBackup();
    for (const path of ["/api/backups/inspect", "/api/backups/restore"]) expect((await fetch(`${app.url}${path}`)).status, path).toBe(405);
  });
});

describe("work that is started while a backup or a restore runs", () => {
  test("is refused with 409 and the reason, by the same API that starts it: a scan and an Assistant chat", async () => {
    // A client that never answers: if the refusal failed, the work would start for real, and still reach no provider.
    const app = await dashboard({ clientFactory: () => ({ run: () => new Promise<never>(() => {}) }) });
    await mkdir(join(app.home, "project"));
    await writeFile(join(app.home, "project", "app.ts"), "export const answer = 42;\n");
    const before = (await readdir(app.home)).sort();
    const release = await processLock(join(app.home, "backup.lock"));
    try {
      const scan = await app.post("/api/scans", { path: join(app.home, "project") });
      expect(scan.status).toBe(409);
      expect((await scan.json() as { error: string }).error).toContain("A backup or a restore of your data is running in another OmniWarrant process");
      const chat = await app.post("/api/chats", { message: "Hello", provider: "openai", root: null });
      expect(chat.status).toBe(409);
      expect((await chat.json() as { error: string }).error).toContain("A backup or a restore of your data is running");
    } finally { await release(); }
    expect((await readdir(app.home)).sort()).toEqual(before);
    expect(app.workspace.activeScanCount).toBe(0);
  });
});
