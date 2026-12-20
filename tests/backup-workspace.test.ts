import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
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
