import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackupError } from "../src/core/backup";
import { processLock } from "../src/core/files";
import { LocalWorkspace, type WorkspaceOptions } from "../src/core/workspace";
import type { AgentClient } from "../src/harnesses/code-scanning/openai";
import { Docker, type CommandRunner } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import { BACKUP_FOLDER } from "../src/shared/backup";

/**
 * The refusal that matters most: a backup or a restore of a folder a scan or a pentest is writing to. Here the real workspace
 * runs a real scan (with a client that waits) and a real pentest run (with a launcher that waits), in this process, and the
 * backups it hands out must refuse, with the reason, until the work is stopped.
 */

setDefaultTimeout(120_000);
const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");
const noDocker: CommandRunner = async () => ({ code: 0, stdout: "", stderr: "" });

const roots: string[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function folder() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-backup-workspace-")));
  roots.push(dir);
  const home = join(dir, "home"), project = join(dir, "project");
  await mkdir(project);
  await writeFile(join(project, "app.ts"), "export const answer = 42;\n");
  return { dir, home, project };
}

/** The scanner's model client that never answers until the scan is cancelled. */
const waiting: AgentClient = {
  async run(options) {
    options.signal.throwIfAborted();
    await new Promise<void>((_resolve, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    throw new Error("unreachable");
  },
};

test("a scan that is running refuses a backup and a restore, and both work once it is cancelled", async () => {
  const { home, project } = await folder();
  const app = new LocalWorkspace({ home, clientFactory: () => waiting });
  workspaces.push(app);
  await app.updateSettings({ steps: 12 });
  const archive = (await app.backups.create()).path;

  const scan = await app.startScan({ path: project });
  const failure = await app.backups.create().catch(error => error);
  expect(failure).toMatchObject({ name: "BackupError", problem: "busy" });
  expect(failure.message).toMatch(/scan is running/);
  await expect(app.backups.restore(archive)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("scan is running") });
  // Neither wrote anything: one backup in the folder, no safety copy, no half-finished restore.
  expect(await readdir(join(home, BACKUP_FOLDER))).toHaveLength(1);
  expect((await readdir(home)).filter(name => name.startsWith(".restore"))).toEqual([]);

  await app.cancelScan(scan.id);
  await expect(app.backups.create()).resolves.toBeDefined();
  await expect(app.backups.restore(archive)).resolves.toBeDefined();
});

test("a pentest that is running refuses a backup and a restore, and both work once it is stopped", async () => {
  const { home } = await folder();
  let stop: (code: number) => void = () => {};
  // A run that does nothing and never ends by itself: it ends when it is stopped.
  const launcher: HarnessLauncher = () => ({ done: new Promise<number>(resolve => { stop = resolve; }), stop: () => stop(130) });
  const app = new LocalWorkspace({
    home,
    pentests: {
      root: ENGINE, skipChecks: true, docker: new Docker(noDocker), launcher,
      model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    },
  });
  workspaces.push(app);
  const pentest = await app.pentests.create({ name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "", confirmed: true as const }, credentials: [{ label: "a", role: "user", username: "a@example.com", password: "hunter2-secret" }] });
  const archive = (await app.backups.create()).path;

  const run = await app.pentests.startRun(pentest.id);
  expect(app.pentests.activeCount).toBe(1);
  await expect(app.backups.create()).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A pentest is running.") });
  await expect(app.backups.restore(archive)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A pentest is running.") });
  expect(await readdir(join(home, BACKUP_FOLDER))).toHaveLength(1);

  await app.pentests.cancelRun(pentest.id, run.id);
  expect(app.pentests.activeCount).toBe(0);
  await expect(app.backups.create()).resolves.toBeDefined();
  // The run is over: the restore is allowed, and what it brings back is the engagement as backed up, without its test accounts.
  await app.backups.restore(archive);
  expect((await app.pentests.get(pentest.id)).pentest.credentials).toEqual([]);
});

/* ── The other way round: work that would start while a backup or a restore runs ── */

/** Scans wait until they are cancelled; the Assistant (which sets a system prompt) answers at once. */
const answering: AgentClient = {
  async run(options) {
    if (options.system !== undefined) return options.schema.parse({ answer: "Hello." });
    return waiting.run(options);
  },
};
const authorization = { authorizedBy: "Jordan Lee", reference: "", confirmed: true as const };
const model = async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } });
/**
 * Pentest options whose runs do nothing and end when they are stopped. A run stopped before its engine has started ends at once
 * and goes on writing its record in the background, so `engineStarted(n)` waits for the n-th start: only a run whose engine has
 * started is stopped with everything it writes in place when the stop returns.
 */
function quietPentests(options: Partial<NonNullable<WorkspaceOptions["pentests"]>> = {}) {
  let stop: (code: number) => void = () => {};
  let starts = 0;
  const launcher: HarnessLauncher = () => { starts++; return { done: new Promise<number>(resolve => { stop = resolve; }), stop: () => stop(130) }; };
  const pentests: NonNullable<WorkspaceOptions["pentests"]> = { root: ENGINE, skipChecks: true, docker: new Docker(noDocker), launcher, model, ...options };
  const engineStarted = async (count: number) => {
    for (let attempt = 0; attempt < 600 && starts < count; attempt++) await Bun.sleep(5);
    expect(starts).toBe(count);
  };
  return { pentests, engineStarted };
}
async function answered(app: LocalWorkspace, id: string) {
  for (let attempt = 0; attempt < 500; attempt++) {
    const chat = await app.getChat(id);
    if (!chat.messages.some(message => message.state === "pending")) return chat;
    await Bun.sleep(10);
  }
  throw new Error("The Assistant did not answer.");
}
/** Every file of a folder with what it holds, to show that something wrote nothing. Temporary files, which a write makes and removes, are not files. */
async function tree(root: string, at = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(join(root, at), { withFileTypes: true })) {
    const path = at ? `${at}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, await tree(root, path));
    else if (path !== "backup.lock" && !entry.name.endsWith(".tmp")) out[path] = await Bun.file(join(root, path)).text();
  }
  return out;
}
const refused = async (attempt: () => Promise<unknown>) => {
  const failure = await attempt().then(() => undefined, (error: unknown) => error);
  expect(failure).toBeInstanceOf(BackupError);
  expect(failure).toMatchObject({ problem: "busy" });
  return failure as BackupError;
};

test("while another process backs up or restores, no scan, pentest run or Assistant message can start, and each can once it is done", async () => {
  const { home, project } = await folder();
  const { pentests, engineStarted } = quietPentests();
  const app = new LocalWorkspace({ home, clientFactory: () => answering, pentests });
  workspaces.push(app);
  // A scan and a run that were stopped (so that they can be resumed), and a chat that has been answered.
  const scan = await app.startScan({ path: project });
  await app.cancelScan(scan.id);
  const pentest = await app.pentests.create({ name: "Staging", targetUrl: "https://staging.example.com", authorization });
  const run = await app.pentests.startRun(pentest.id);
  await engineStarted(1);
  await app.pentests.cancelRun(pentest.id, run.id);
  const chat = await app.createChat({ message: "First question", provider: "openai", root: null });
  await answered(app, chat.id);
  const before = await tree(home);

  // The lock that a backup or a restore of any process holds while it works (here, this test holds it).
  const release = await processLock(join(home, "backup.lock"));
  try {
    const failure = await refused(() => app.startScan({ path: project }));
    expect(failure.message).toContain("in another OmniWarrant process");
    await refused(() => app.resumeScan(scan.id));
    await refused(() => app.pentests.startRun(pentest.id));
    await refused(() => app.pentests.resumeRun(pentest.id, run.id));
    await refused(() => app.createChat({ message: "Another question", provider: "openai", root: null }));
    await refused(() => app.sendChatMessage(chat.id, { message: "A follow-up", provider: "openai", root: null }));
  } finally { await release(); }
  // Refusing wrote nothing: not a report, not a run, not a chat.
  expect(await tree(home)).toEqual(before);
  expect(app.activeScanCount).toBe(0);

  // The lock is gone: each of them starts again, so the refusal did not stick.
  const again = await app.startScan({ path: project });
  await app.cancelScan(again.id);
  await app.resumeScan(scan.id);
  await app.cancelScan(scan.id);
  const next = await app.pentests.startRun(pentest.id);
  await engineStarted(2);
  await app.pentests.cancelRun(pentest.id, next.id);
  await app.pentests.resumeRun(pentest.id, run.id);
  await engineStarted(3);
  await app.createChat({ message: "Another question", provider: "openai", root: null });
  await app.sendChatMessage(chat.id, { message: "A follow-up", provider: "openai", root: null });
  await answered(app, chat.id);
});

test("a scan, a pentest run and an Assistant message that are started while a restore swaps the folders are refused, and write nothing", async () => {
  const { home, project } = await folder();
  let pentestId = "";
  const attempts: unknown[] = [], trees: Record<string, string>[] = [];
  const { pentests, engineStarted } = quietPentests();
  const app: LocalWorkspace = new LocalWorkspace({
    home, clientFactory: () => answering, pentests,
    // The restore is half way through the swap, holding the lock: the moment a person starting work in another tab or terminal would hit.
    backups: {
      beforeSwap: async () => {
        if (attempts.length) return;
        trees.push(await tree(home));
        for (const attempt of [() => app.startScan({ path: project }), () => app.pentests.startRun(pentestId), () => app.createChat({ message: "Hello", provider: "openai", root: null })]) {
          attempts.push(await attempt().then(() => "started", (error: unknown) => error));
        }
        trees.push(await tree(home));
      },
    },
  });
  workspaces.push(app);
  pentestId = (await app.pentests.create({ name: "Staging", targetUrl: "https://staging.example.com", authorization })).id;
  await app.updateSettings({ steps: 12 });
  const archive = (await app.backups.create()).path;

  await app.backups.restore(archive);

  expect(attempts).toHaveLength(3);
  for (const attempt of attempts) {
    expect(attempt).toBeInstanceOf(BackupError);
    expect((attempt as BackupError).message).toContain("A restore of your data is running");
  }
  expect(trees).toHaveLength(2);
  expect(trees[1]).toEqual(trees[0]!);
  // Restored, with nothing started and nothing left over: work starts again.
  expect(app.activeScanCount).toBe(0);
  expect((await app.getSettings()).steps).toBe(12);
  const scan = await app.startScan({ path: project });
  await app.cancelScan(scan.id);
  const run = await app.pentests.startRun(pentestId);
  await engineStarted(1);
  await app.pentests.cancelRun(pentestId, run.id);
});

test("a pentest run that is being set up counts as running, so that a backup or a restore does not slip in before it", async () => {
  const { home } = await folder();
  let open: () => void = () => {};
  const gate = new Promise<void>(resolve => { open = resolve; });
  let hold = false, reached = false;
  const { pentests, engineStarted } = quietPentests({ model: async () => { if (hold) { reached = true; await gate; } return model(); } });
  const app = new LocalWorkspace({ home, pentests });
  workspaces.push(app);
  const pentest = await app.pentests.create({ name: "Staging", targetUrl: "https://staging.example.com", authorization });
  const archive = (await app.backups.create()).path;

  hold = true;
  const starting = app.pentests.startRun(pentest.id);
  for (let attempt = 0; attempt < 400 && !reached; attempt++) await Bun.sleep(5);
  expect(reached).toBe(true);
  // Not running yet (its sandbox is still being set up), and already something a backup must wait for.
  expect(app.pentests.activeCount).toBe(0);
  await expect(app.backups.create()).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A pentest is running.") });
  await expect(app.backups.restore(archive)).rejects.toMatchObject({ problem: "busy", message: expect.stringContaining("A pentest is running.") });
  expect(await readdir(join(home, BACKUP_FOLDER))).toHaveLength(1);

  hold = false;
  open();
  const run = await starting;
  await engineStarted(1);
  await app.pentests.cancelRun(pentest.id, run.id);
  await expect(app.backups.create()).resolves.toBeDefined();
});

test("a scan that is being set up counts as running too", async () => {
  const { home, project } = await folder();
  const seen: (string | undefined)[] = [];
  const app: LocalWorkspace = new LocalWorkspace({
    home,
    // Called while the scan is being set up, before it runs: what the program would tell a backup or a restore that asked right now.
    clientFactory: () => { seen.push((app as unknown as { workInProgress(operation: "backup" | "restore"): string | undefined }).workInProgress("backup")); return waiting; },
  });
  workspaces.push(app);
  const scan = await app.startScan({ path: project });
  expect(seen).toEqual(["A scan is running."]);
  await app.cancelScan(scan.id);
  expect((app as unknown as { workInProgress(operation: "backup" | "restore"): string | undefined }).workInProgress("backup")).toBeUndefined();
});
