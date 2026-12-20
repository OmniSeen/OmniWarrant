import { test } from "bun:test";
import { onWindows } from "./platform";

/**
 * What a test needs from Windows itself. As in tests/platform.ts, a test that cannot run on some machine is skipped there for one
 * named cause, with the helper whose name says what is missing.
 */

/**
 * Behaviour that only exists on Windows: it will not overwrite or delete the file of a program that is running (it allows a
 * rename), it has a user PATH in the registry, and Compress-Archive writes its zip files.
 */
export const needsWindows = test.skipIf(!onWindows);

function answers(command: string): boolean {
  try { return Bun.spawnSync([command, "-NoProfile", "-NonInteractive", "-Command", "exit 0"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 30_000 }).exitCode === 0; }
  catch { return false; }
}

/**
 * The PowerShell that install.ps1 is run with in tests: Windows PowerShell 5.1 (powershell.exe), the one every Windows has and the
 * oldest the script has to work in. It is the only one the tests use; the script is written to work in PowerShell 7 as well, but
 * no test has run it there.
 */
export const powershell: string | undefined = onWindows && answers("powershell.exe") ? "powershell.exe" : undefined;
/** A test that runs install.ps1: skipped where there is no Windows PowerShell to run it. */
export const needsPowerShell = test.skipIf(powershell === undefined);
