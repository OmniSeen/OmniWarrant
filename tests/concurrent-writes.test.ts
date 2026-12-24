import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCredentials, removeCredential, saveCredential } from "../src/core/credentials";
import { lockIsBusy, processLock, whileLocked } from "../src/core/files";
import { LocalWorkspace } from "../src/core/workspace";
import { Store } from "../src/harnesses/code-scanning/store";

/**
 * Two saves that arrive together (two browser tabs, two quick switches, two keys saved one after the other) both happen. The lock
 * file that guards a write is for other processes, and used to refuse the second save of the same process with a message that blamed
 * "another process"; a save now waits its turn instead. What is looked at is what ends up on disk.
 */

const roots: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function temp(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-concurrent-")));
  roots.push(root);
  return root;
}
const names = async (folder: string) => (await readdir(folder)).sort();

describe("whileLocked", () => {
  test("waits for a holder that lets go, and does the work after it", async () => {
    const root = await temp(), lock = join(root, "work.lock");
    const release = await processLock(lock);
    setTimeout(() => { void release(); }, 120);
    const started = Date.now();
    expect(await whileLocked(lock, async () => "done")).toBe("done");
    expect(Date.now() - started).toBeGreaterThanOrEqual(80);
    expect(await names(root)).toEqual([]);
  });

  test("runs the work of simultaneous callers one at a time, none lost, and leaves no lock behind", async () => {
    const root = await temp(), lock = join(root, "work.lock");
    let inside = 0, widest = 0, total = 0;
    await Promise.all(Array.from({ length: 6 }, () => whileLocked(lock, async () => {
      inside++; widest = Math.max(widest, inside);
      const seen = total;
      await Bun.sleep(5);
      total = seen + 1;
      inside--;
    })));
    expect(widest).toBe(1);
    expect(total).toBe(6);
    expect(await names(root)).toEqual([]);
  });

  test("gives up on a holder that is alive and never lets go, with the lock's own message, and does not take the lock", async () => {
    const root = await temp(), lock = join(root, "work.lock");
    const token = `${process.pid}:${crypto.randomUUID()}`;
    await writeFile(lock, token);
    let ran = false;
    const failure = await whileLocked(lock, async () => { ran = true; }, { waitMs: 150 }).catch(error => error);
    expect(lockIsBusy(failure)).toBe(true);
    expect((failure as Error).message).toContain("Another process owns this operation");
    expect(ran).toBe(false);
    expect(await readFile(lock, "utf8")).toBe(token);
  });

  test("does not wait for anything but a busy lock: another failure comes at once", async () => {
    const root = await temp(), lock = join(root, "work.lock");
    await writeFile(lock, "not a lock owner");
    const started = Date.now();
    await expect(whileLocked(lock, async () => "never")).rejects.toThrow("incomplete or invalid");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("lets the work's own failure through and still frees the lock", async () => {
    const root = await temp(), lock = join(root, "work.lock");
    await expect(whileLocked(lock, async () => { throw new Error("the work failed"); })).rejects.toThrow("the work failed");
    expect(await names(root)).toEqual([]);
    expect(await whileLocked(lock, async () => "again")).toBe("again");
  });
});

describe("saves that arrive together", () => {
  test("three changes of the settings at once all land", async () => {
    const home = await temp();
    const workspace = new LocalWorkspace({ home });
    workspaces.push(workspace);
    const settled = await Promise.allSettled([
      workspace.updateSettings({ steps: 11 }),
      workspace.updateSettings({ context: "scan the API first" }),
      workspace.updateSettings({ workers: 7 }),
    ]);
    expect(settled.map(item => item.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    const saved = JSON.parse(await readFile(join(home, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(saved).toMatchObject({ steps: 11, context: "scan the API first", workers: 7 });
    expect((await names(home)).filter(name => name.endsWith(".lock"))).toEqual([]);
  });

  test("two provider keys saved together are both saved", async () => {
    const home = await temp();
    const workspace = new LocalWorkspace({ home });
    workspaces.push(workspace);
    const settled = await Promise.allSettled([
      workspace.configureCredential("openai", "sk-test-first-0001"),
      workspace.configureCredential("anthropic", "sk-test-second-0002"),
      workspace.configureCredential("morph", "sk-test-third-0003"),
    ]);
    expect(settled.map(item => item.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect(await readCredentials(home)).toEqual({ openai: "sk-test-first-0001", anthropic: "sk-test-second-0002", morph: "sk-test-third-0003" });
  });

  test("a key saved while another is removed keeps the one and removes the other", async () => {
    const home = await temp();
    await saveCredential(home, "openai", "sk-test-first-0001");
    await Promise.all([saveCredential(home, "anthropic", "sk-test-second-0002"), removeCredential(home, "openai")]);
    expect(await readCredentials(home)).toEqual({ anthropic: "sk-test-second-0002" });
  });

  test("the triage of two findings of one project, set together, keeps both", async () => {
    const home = await temp(), project = await temp();
    const store = new Store(project, home);
    const settled = await Promise.allSettled([
      store.update(["f1"], { status: "fixed" }),
      store.update(["f2"], { status: "false_positive" }),
      store.update(["f3"], { status: "fixed" }),
    ]);
    expect(settled.map(item => item.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    const triage = await store.triage();
    expect(Object.keys(triage).sort()).toEqual(["f1", "f2", "f3"]);
    expect(triage.f2!.status).toBe("false_positive");
    expect((await names(store.dir)).filter(name => name.endsWith(".lock"))).toEqual([]);
  });
});
