/** `omniwarrant app` (src/cli/app.ts) and what desktop/ may bring into the project. Nothing is started. */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { desktopDirectory, type DesktopDependencies } from "../../src/cli/app";
import { runCli } from "../../src/cli/run";

const root = resolve(import.meta.dir, "../..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(folder => rm(folder, { recursive: true, force: true }))); });

/** A desktop folder as `bun run desktop:setup` leaves it, with a stand-in for Electron's program. */
async function installed(): Promise<{ folder: string; program: string }> {
  const folder = await mkdtemp(join(tmpdir(), "omniwarrant-app-"));
  roots.push(folder);
  const electron = join(folder, "node_modules", "electron");
  await mkdir(join(electron, "dist"), { recursive: true });
  await writeFile(join(electron, "path.txt"), "electron-stand-in");
  await writeFile(join(electron, "dist", "electron-stand-in"), "");
  return { folder, program: join(electron, "dist", "electron-stand-in") };
}

async function run(args: string[], desktop: DesktopDependencies) {
  const said = spyOn(console, "log").mockImplementation(() => {});
  try { await runCli(args, undefined, { desktop }); return said.mock.calls.map(call => String(call[0])).join("\n"); }
  finally { said.mockRestore(); }
}

describe("omniwarrant app", () => {
  test("starts Electron on the app's folder with this Bun, and says what closing the window does", async () => {
    const { folder, program } = await installed();
    const started: { program: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const said = await run(["app"], { directory: folder, launch: async (program, args, env) => { started.push({ program, args, env }); } });
    expect(started).toHaveLength(1);
    expect(started[0]!.program).toBe(program);
    expect(started[0]!.args).toEqual([folder, `--ow-bun=${process.execPath}`]);
    expect(started[0]!.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(said).toContain("leaves the dashboard, with its scans and pentests, running");
  });

  test("passes the port and the data folder on", async () => {
    const { folder } = await installed();
    let passed: string[] = [];
    await run(["app", "--port", "7123", "--home", "data"], { directory: folder, launch: async (_program, args) => { passed = args; } });
    expect(passed.slice(2)).toEqual(["--ow-port=7123", `--ow-home=${resolve("data")}`]);
  });

  test("refuses a port that is none, and flags it does not take", async () => {
    const { folder } = await installed();
    const desktop: DesktopDependencies = { directory: folder, launch: async () => { throw new Error("started"); } };
    await expect(run(["app", "--port", "0"], desktop)).rejects.not.toThrow("started");
    await expect(run(["app", "--json"], desktop)).rejects.toThrow("--json is not supported here");
    await expect(run(["app", "extra"], desktop)).rejects.toThrow("Usage: omniwarrant app");
  });

  test("says how to install the app when Electron is not there, and downloads nothing", async () => {
    const folder = await mkdtemp(join(tmpdir(), "omniwarrant-app-"));
    roots.push(folder);
    const desktop: DesktopDependencies = { directory: folder, launch: async () => { throw new Error("started"); } };
    await expect(run(["app"], desktop)).rejects.toThrow("bun run desktop:setup");
    await expect(run(["app"], { directory: null })).rejects.toThrow("this copy does not have it");
  });

  test("finds the app from the sources and from the built command line", () => {
    expect(desktopDirectory()).toBe(join(root, "desktop"));
    expect(desktopDirectory(join(root, "dist"))).toBe(join(root, "desktop"));
    expect(desktopDirectory(tmpdir())).toBeUndefined();
  });
});

describe("what desktop/ brings into the project", () => {
  const project = JSON.parse(read("package.json")) as Record<string, unknown> & { scripts: Record<string, string>; files: string[] };
  const desktop = JSON.parse(read("desktop/package.json")) as { dependencies?: object; devDependencies: Record<string, string>; scripts?: object };

  test("one package, pinned to an exact version, in a lockfile of its own", () => {
    expect(Object.keys(desktop.devDependencies)).toEqual(["electron"]);
    expect(desktop.devDependencies.electron).toMatch(/^\d+\.\d+\.\d+$/);
    expect(desktop.dependencies).toBeUndefined();
    expect(desktop.scripts).toBeUndefined();
    expect(read("desktop/bun.lock")).toContain(`"electron@${desktop.devDependencies.electron}"`);
  });

  test("a normal install of the project downloads nothing for it", () => {
    for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) expect(Object.keys((project[key] ?? {}) as object)).not.toContain("electron");
    expect(project.workspaces).toBeUndefined();
    expect(read("bun.lock")).not.toContain('"electron@');
    expect(project.files.some(entry => entry.startsWith("desktop"))).toBe(false);
    for (const hook of ["preinstall", "install", "postinstall", "prepare"]) expect(project.scripts[hook]).toBeUndefined();
    expect(project.scripts["desktop:setup"]).toContain("--frozen-lockfile");
  });

  test("the window's icon holds the sizes Windows asks for, and the launcher is there", () => {
    const icon = readFileSync(join(root, "desktop/assets/icon.ico"));
    expect(icon.readUInt16LE(2)).toBe(1);
    const sizes = Array.from({ length: icon.readUInt16LE(4) }, (_, index) => {
      const at = 6 + 16 * index;
      // Each picture is a PNG, where the table says it is.
      expect(icon.subarray(icon.readUInt32LE(at + 12), icon.readUInt32LE(at + 12) + 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      return icon.readUInt8(at) || 256;
    });
    for (const size of [16, 32, 48, 256]) expect(sizes).toContain(size);
    expect(existsSync(join(root, "desktop/assets/icon.png"))).toBe(true);
    expect(read("desktop/OmniWarrant.cmd")).toContain("node_modules\\electron\\dist\\electron.exe");
  });
});
