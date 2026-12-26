import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDashboard, stopDashboard } from "../src/cli/dashboard";
import { runCli } from "../src/cli/run";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker, type CommandRunner } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import { BACKUP_FOLDER } from "../src/shared/backup";

/**
 * A dashboard that was started with `omniwarrant --port 7001` has its port saved nowhere, and neither `backup` nor `restore` takes
 * a --port. These two commands must still see it, and its pentest, which holds no lock file that they could see instead. The dashboard
 * here is a real one, in this process, on a loopback port of this test; its pentest runs a launcher that does nothing.
 */

setDefaultTimeout(120_000);
const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");
const noDocker: CommandRunner = async () => ({ code: 0, stdout: "", stderr: "" });

const roots: string[] = [], dashboards: { workspace: LocalWorkspace; port: number }[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  for (const item of dashboards.splice(0)) await stopDashboard(item.workspace, item.port).catch(() => {});
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

/** A port that nothing answers on right now. */
async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("probe") });
  const port = probe.port!;
  probe.stop(true);
  return port;
}

/** Runs a command in this process, as the terminal does, and returns what it said. */
async function terminal(args: string[], workspace: LocalWorkspace) {
  // Restored with `?? 0` below: Bun ignores `process.exitCode = undefined`, and a code left by the command would make the whole run exit 1.
  const lines: string[] = [], log = console.log, exitCode = process.exitCode;
  console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
  try { await runCli(args, workspace); return lines.join("\n"); }
  finally { console.log = log; process.exitCode = exitCode ?? 0; }
}
const refusal = (args: string[], workspace: LocalWorkspace) => terminal(args, workspace).then(() => undefined, (error: Error) => error.message);

test("a backup and a restore see the dashboard and the pentest it runs on a port that was never saved", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-backup-dashboards-")));
  roots.push(root);
  const home = join(root, "home");
  await mkdir(home);
  await writeFile(join(home, "settings.json"), `${JSON.stringify({ schemaVersion: 1, provider: "openai", steps: 15 }, null, 2)}\n`);

  let stop: (code: number) => void = () => {};
  const launcher: HarnessLauncher = () => ({ done: new Promise<number>(resolve => { stop = resolve; }), stop: () => stop(130) });
  const server = new LocalWorkspace({
    home,
    pentests: {
      root: ENGINE, skipChecks: true, docker: new Docker(noDocker), launcher,
      model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    },
  });
  workspaces.push(server);
  const pentest = await server.pentests.create({ name: "Staging", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "", confirmed: true as const } });

  // The terminal's own copy of the program: its saved port is another one, and nothing answers there.
  const terminalWorkspace = new LocalWorkspace({ home });
  workspaces.push(terminalWorkspace);
  const saved = await freePort();
  await terminalWorkspace.updateSettings({ port: saved });
  const archive = (await terminalWorkspace.backups.create()).path;
  const port = await freePort();
  expect(port).not.toBe(saved);

  // `omniwarrant --port <port>`: a dashboard that the settings know nothing about, and a pentest running in it.
  const log = console.log;
  console.log = () => {};
  try { await runDashboard(server, port, true); } finally { console.log = log; }
  dashboards.push({ workspace: server, port });
  const run = await server.pentests.startRun(pentest.id);
  expect(server.activeScanCount).toBe(1);

  const before = await readFile(join(home, "settings.json"), "utf8");
  const backupsBefore = await readdir(join(home, BACKUP_FOLDER));
  expect(await refusal(["backup"], terminalWorkspace)).toContain("The dashboard is running a scan or a pentest.");
  const restoring = await refusal(["restore", archive, "--yes"], terminalWorkspace);
  expect(restoring).toContain(`The dashboard on port ${port} is running`);
  expect(restoring).toContain(`omniwarrant dashboard stop --port ${port}`);
  // Neither wrote anything: no new archive, no safety copy, no half-done restore, the settings as they were.
  expect(await readdir(join(home, BACKUP_FOLDER))).toEqual(backupsBefore);
  expect((await readdir(home)).filter(name => name.startsWith(".restore"))).toEqual([]);
  expect(await readFile(join(home, "settings.json"), "utf8")).toBe(before);

  // Once the pentest is stopped an idle dashboard no longer stops a backup, which only reads; it still stops a restore.
  await server.pentests.cancelRun(pentest.id, run.id);
  expect(await terminal(["backup"], terminalWorkspace)).toContain("Backed up");
  expect(await refusal(["restore", archive, "--yes"], terminalWorkspace)).toContain(`omniwarrant dashboard stop --port ${port}`);

  // Stopped (with the command the message gave), the restore goes ahead.
  expect((await stopDashboard(server, port)).state).toBe("stopped");
  expect(await terminal(["restore", archive, "--yes"], terminalWorkspace)).toContain("Restored");
});
