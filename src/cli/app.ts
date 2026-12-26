/**
 * `omniwarrant app`: starts the desktop window (desktop/), which shows the dashboard. It only finds Electron where `bun run
 * desktop:setup` put it and starts it on its own, so the terminal is free at once. Nothing is downloaded here.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

/** What a test replaces: where the app is, and how a program is started. */
export interface DesktopDependencies {
  directory?: string | null;
  launch?: (program: string, args: string[], env: NodeJS.ProcessEnv) => Promise<void>;
}

/** The desktop/ folder of a source checkout, seen from src/cli or from the built dist/. A packaged copy has none. */
export function desktopDirectory(from = import.meta.dir): string | undefined {
  return [resolve(from, "../../desktop"), resolve(from, "../desktop")].find(folder => existsSync(join(folder, "src", "main.ts")));
}

/** Electron's program inside the app's folder, when it has been downloaded (the file its installer writes names it). */
export function electronProgram(directory: string): string | undefined {
  const electron = join(directory, "node_modules", "electron");
  try {
    const program = join(electron, "dist", readFileSync(join(electron, "path.txt"), "utf8").trim());
    return existsSync(program) ? program : undefined;
  } catch { return undefined; }
}

const launchDetached = (program: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<void>((done, failed) => {
  // windowsHide would hide the window itself: Electron is not a console program, so it opens no black window.
  const child = spawn(program, args, { detached: true, stdio: "ignore", env, windowsHide: false });
  child.once("error", failed);
  child.once("spawn", () => { child.unref(); done(); });
});

export async function openDesktopApp(options: { port?: string; home?: string }, dependencies: DesktopDependencies = {}): Promise<void> {
  const directory = dependencies.directory === undefined ? desktopDirectory() : dependencies.directory;
  if (!directory) throw new Error("The desktop app comes with the source code of OmniWarrant, and this copy does not have it. Run omniwarrant to use the dashboard in your browser.");
  const program = electronProgram(directory);
  if (!program) throw new Error("The desktop app is not installed yet. In the OmniWarrant folder, run: bun run desktop:setup (it downloads Electron, about 150 MB).");
  // The app runs the dashboard with the Bun that runs this command.
  const args = [directory, `--ow-bun=${process.execPath}`];
  if (options.port !== undefined) args.push(`--ow-port=${z.coerce.number().int().min(1).max(65535).parse(options.port)}`);
  if (options.home !== undefined) args.push(`--ow-home=${resolve(options.home)}`);
  const env = { ...process.env };
  // Set in some editors' terminals: Electron would then run as plain Node and show no window.
  delete env.ELECTRON_RUN_AS_NODE;
  await (dependencies.launch ?? launchDetached)(program, args, env);
  console.log("Opening the OmniWarrant window. Closing it leaves the dashboard, with its scans and pentests, running.");
}
