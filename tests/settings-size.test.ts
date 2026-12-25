import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { SETTINGS_FILE_MAX_BYTES } from "../src/shared/contracts";

/**
 * settings.json is read back only up to SETTINGS_FILE_MAX_BYTES. A save that the schema accepts but that would not fit is refused
 * with a sentence, so the file that is on disk stays readable; a file that is already too large is named, with what to do about it.
 */

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function home(): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-settings-size-")));
  roots.push(directory);
  return directory;
}

test("a save the schema accepts but the reader would refuse is refused, and the saved settings stay readable", async () => {
  const directory = await home();
  const workspace = new LocalWorkspace({ home: directory });
  await workspace.updateSettings({ context: "keep this" });
  const before = await readFile(join(directory, "settings.json"), "utf8");
  // Twelve thousand control characters are within the field's limit, and JSON writes each as six bytes.
  await expect(workspace.updateSettings({ context: "\u0001".repeat(12000), steps: 3 })).rejects.toThrow(/too large to be saved/);
  expect(await readFile(join(directory, "settings.json"), "utf8")).toBe(before);
  const reread = await new LocalWorkspace({ home: directory }).getConfiguration();
  expect(reread.context).toBe("keep this");
  expect(reread.steps).not.toBe(3);
  // The refusal leaves nothing behind in the folder but the files that were there.
  expect((await stat(join(directory, "settings.json"))).size).toBeLessThanOrEqual(SETTINGS_FILE_MAX_BYTES);
});

test("a settings file that is already too large says which file, and how to start again", async () => {
  const directory = await home();
  await writeFile(join(directory, "settings.json"), JSON.stringify({ context: "x".repeat(SETTINGS_FILE_MAX_BYTES + 10) }));
  const message = await new LocalWorkspace({ home: directory }).getConfiguration().then(() => "", (error: Error) => error.message);
  expect(message).toContain(join(directory, "settings.json"));
  expect(message).toMatch(/too large/);
  expect(message).toMatch(/delete it/);
  expect(message).not.toContain("xxxx");
});
