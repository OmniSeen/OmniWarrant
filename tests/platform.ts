import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * What a test needs from the machine it runs on.
 *
 * A test that cannot run on some machine is skipped there for one named cause, with the helper below whose name says
 * what is missing, and everything else still runs: the other tests, and the other assertions of the same test. Do not
 * write `if (windows) return` (it reports a pass that proved nothing) or a bare skipIf(windows). The engine's own tests
 * do the same through tests/portability.py.
 */

export const onWindows = process.platform === "win32";

/**
 * Behaviour that only exists on macOS and Linux: /bin/sh scripts and signals, process groups, O_NOFOLLOW (Windows
 * has no such flag, so a link cannot be refused at open time there), FIFOs, GNU tar, and the shell installer.
 */
export const needsPosix = test.skipIf(onWindows);

function probeSymlink(): boolean {
  let folder: string | undefined;
  try {
    folder = mkdtempSync(join(tmpdir(), "omniwarrant-symlink-probe-"));
    mkdirSync(join(folder, "folder"));
    writeFileSync(join(folder, "file"), "");
    symlinkSync(join(folder, "file"), join(folder, "file-link"), "file");
    symlinkSync(join(folder, "folder"), join(folder, "folder-link"), "dir");
    return true;
  } catch { return false; } finally { if (folder) rmSync(folder, { recursive: true, force: true }); }
}

/**
 * Whether this account may create symbolic links. Always true on macOS and Linux. Windows grants the privilege to
 * administrators and to anyone with Developer Mode on; an ordinary account gets EPERM, and the probe says so.
 */
export const canSymlink = !onWindows || probeSymlink();
/** A test that creates symbolic links. */
export const needsSymlink = test.skipIf(!canSymlink);

/** Creates a symbolic link. Windows must be told whether the target is a folder. */
export async function makeLink(target: string, path: string): Promise<void> {
  if (!onWindows) return symlink(target, path);
  const folder = await stat(target).then(info => info.isDirectory(), () => false);
  return symlink(target, path, folder ? "dir" : "file");
}

const answers = new Map<string, boolean>();
/**
 * True when the command starts and answers `--version` with success. A Windows Store shortcut that only prints an
 * install hint, such as `python3` on a machine with no Python, does not count. Each command is asked once.
 */
export function hasCli(command: string): boolean {
  let answer = answers.get(command);
  if (answer === undefined) {
    try {
      answer = Bun.spawnSync([command, "--version"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 10_000 }).exitCode === 0;
    } catch { answer = false; }
    answers.set(command, answer);
  }
  return answer;
}
/** The first of these commands that works, if any. */
export function findCli(...commands: string[]): string | undefined {
  return commands.find(hasCli);
}
/** A test that runs an outside command (a Python interpreter, for example), skipped where none of these exists. */
export function needsCli(...commands: string[]) {
  return test.skipIf(findCli(...commands) === undefined);
}
/** Python 3 commands to try, in order. On Windows `python3` is often a Store shortcut, so `python` goes first. */
export const pythonCandidates = onWindows ? ["python", "python3"] : ["python3", "python"];

/**
 * Asserts a file or folder's permission bits. Windows has no POSIX bits (access comes from the ACLs a folder
 * hands down), so there it only checks that the path exists.
 */
export async function expectMode(path: string, mode: number): Promise<void> {
  const info = await stat(path);
  if (!onWindows) expect(info.mode & 0o777).toBe(mode);
}
