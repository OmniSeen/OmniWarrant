import { afterEach, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canSymlink, expectMode, findCli, hasCli, makeLink, needsPosix, needsSymlink, onWindows, pythonCandidates } from "./platform";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function folder() {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-platform-"));
  roots.push(root);
  return root;
}

// A probe that wrongly says "no" would skip tests on the platforms that run them in CI, and hide a regression there.
needsPosix("macOS and Linux skip no test for a platform reason", () => {
  expect(onWindows).toBe(false);
  expect(canSymlink).toBe(true);
  expect(hasCli("tar")).toBe(true);
});

// Without Python the tests that start the stand-in engine are skipped; on CI that must not go unnoticed.
test.skipIf(!process.env.CI)("CI has a Python 3, so the tests that start the stand-in engine run there", () => {
  expect(findCli(...pythonCandidates)).toBeDefined();
});

test("a command counts only when it starts and succeeds", () => {
  expect(hasCli(process.execPath)).toBe(true);
  expect(hasCli("omniwarrant-no-such-command")).toBe(false);
  expect(findCli("omniwarrant-no-such-command", process.execPath)).toBe(process.execPath);
  expect(findCli("omniwarrant-no-such-command", "omniwarrant-another")).toBeUndefined();
});

test("a missing path fails the permission check on every platform", async () => {
  const root = await folder();
  await expect(expectMode(join(root, "missing"), 0o600)).rejects.toThrow();
});

needsPosix("the permission check compares the real bits where they exist", async () => {
  const path = join(await folder(), "private.json");
  await writeFile(path, "{}", { mode: 0o600 });
  await expectMode(path, 0o600);
  await expect(expectMode(path, 0o644)).rejects.toThrow();
});

needsSymlink("a link made with makeLink is a link to its target, for a file and for a folder", async () => {
  const root = await folder();
  await writeFile(join(root, "file.txt"), "content");
  await mkdir(join(root, "dir"));
  await makeLink(join(root, "file.txt"), join(root, "file-link"));
  await makeLink(join(root, "dir"), join(root, "dir-link"));
  expect((await lstat(join(root, "file-link"))).isSymbolicLink()).toBe(true);
  expect((await lstat(join(root, "dir-link"))).isSymbolicLink()).toBe(true);
  expect(await readFile(join(root, "file-link"), "utf8")).toBe("content");
  expect(await readdir(join(root, "dir-link"))).toEqual([]);
});
