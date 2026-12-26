import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCli, validateCli, helpFor, help, commandName } from "../src/cli/args";
import { runCli } from "../src/cli/run";
import type { BackupDependencies } from "../src/cli/backup";
import { LocalWorkspace } from "../src/core/workspace";
import { DATA_VERSION } from "../src/core/migrations";
import { BACKUP_FOLDER, DEFAULT_KEEP, backupFileName } from "../src/shared/backup";

/**
 * `omniwarrant backup` and `omniwarrant restore`, run in this process on a temporary data folder. The dashboard is faked: the
 * only thing these commands ask a program is whether one is running, and no test here starts one.
 */

const KEY = "sk-test-CLI-SENTINEL-model-key";
const PASSWORD = "CLI-PASSWORD-SENTINEL";
const ENGAGEMENT = "0f8fad5b-d9cb-469f-a165-70867728950e";
const PROJECT = "0123456789abcdef0123456789abcdef";

// Writing, reading back and swapping real folders takes a while on a busy machine or a slow disk.
setDefaultTimeout(120_000);

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function home(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-backup-cli-")));
  roots.push(path);
  return path;
}
const put = async (root: string, path: string, content: string) => {
  const file = join(root, ...path.split("/"));
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, content);
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
async function data(root: string) {
  await put(root, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "openai", steps: 15 }));
  await put(root, "credentials.json", json({ openai: KEY }));
  await put(root, "chats/1700000000000-ab12.json", json({ schemaVersion: DATA_VERSION, id: "1700000000000-ab12", title: "Chat" }));
  await put(root, `projects/${PROJECT}/scans/s-1.json`, json({ schemaVersion: DATA_VERSION, id: "s-1" }));
  await put(root, `pentests/${ENGAGEMENT}/engagement.json`, json({ schemaVersion: DATA_VERSION, id: ENGAGEMENT, name: "Staging", credentials: [{ label: "a", role: "r", username: "u", password: PASSWORD }], headers: [] }));
}

const stopped: BackupDependencies = { dashboard: async () => ({ state: "stopped", activeScans: 0 }) };
/** Runs a command in this process and returns what it printed and the exit code it set. */
async function run(args: string[], root: string, backup: BackupDependencies = stopped) {
  // Restored with `?? 0` below: Bun ignores `process.exitCode = undefined`, and a code left by the command would make the whole run exit 1.
  const lines: string[] = [], log = console.log, exitCode = process.exitCode;
  console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
  process.exitCode = undefined;
  try {
    await runCli(args, new LocalWorkspace({ home: root }), { backup });
    return { out: lines.join("\n"), code: process.exitCode ?? 0 };
  } finally { console.log = log; process.exitCode = exitCode ?? 0; }
}
const fails = (args: string[], root: string, backup?: BackupDependencies) => run(args, root, backup).then(() => undefined, (error: Error) => error.message);

/** A data folder with a backup of it made while no dashboard runs. */
async function backedUp() {
  const root = await home();
  await data(root);
  await run(["backup"], root);
  const [name] = await readdir(join(root, BACKUP_FOLDER));
  return { root, name: name! };
}

describe("omniwarrant backup", () => {
  test("makes a backup, says what is in it, where it is and what is left out, and prints no key", async () => {
    const root = await home();
    await data(root);
    const result = await run(["backup"], root);
    expect(result.code).toBe(0);
    const [name] = (await readdir(join(root, BACKUP_FOLDER)));
    expect(name).toMatch(/^omniwarrant-backup-\d{8}T\d{6}Z\.tar\.gz$/);
    expect(result.out).toContain("Backed up 1 scan, 1 pentest and 1 chat");
    expect(result.out).toContain(`Archive: ${join(root, BACKUP_FOLDER, name!)}`);
    expect(result.out).toContain("Saved provider keys, test-account passwords, header values, key files and account tokens are never put in a backup.");
    expect(result.out).toContain("1 pentest comes back without its test accounts and header values");
    expect(result.out).toContain("session cookies and tokens");
    expect(result.out).toContain("an archive of encrypted data without its key cannot be used");
    expect(result.out).not.toContain(KEY);
    expect(result.out).not.toContain(PASSWORD);
  });

  test("--json prints the report and nothing else, with no key in it", async () => {
    const root = await home();
    await data(root);
    const result = await run(["backup", "--json"], root);
    const report = JSON.parse(result.out);
    expect(report.info).toMatchObject({ contents: { scans: 1, pentests: 1, chats: 1 }, dataVersion: DATA_VERSION, testAccountsLeftOut: 1 });
    expect(report.path).toContain(BACKUP_FOLDER);
    expect(result.out).not.toContain(KEY);
    expect(result.out).not.toContain(PASSWORD);
  });

  test("--keep N keeps the newest N and says what it removed; no --keep keeps ten", async () => {
    const root = await home();
    await data(root);
    for (let day = 1; day <= 3; day++) await put(root, `${BACKUP_FOLDER}/${backupFileName("backup", new Date(`2026-11-0${day}T08:00:00Z`))}`, "old");
    const result = await run(["backup", "--keep", "2"], root);
    expect(result.out).toContain("Removed 2 older backups; the newest 2 are kept.");
    expect((await readdir(join(root, BACKUP_FOLDER))).length).toBe(2);
    const again = await run(["backup"], root);
    expect(again.out).not.toContain("Removed");
    expect(DEFAULT_KEEP).toBe(10);
  });

  test("--to puts the backup in another folder and lists it there", async () => {
    const root = await home(), elsewhere = join(await home(), "usb");
    await data(root);
    const result = await run(["backup", "--to", elsewhere], root);
    const [name] = await readdir(elsewhere);
    expect(result.out).toContain(`Archive: ${join(elsewhere, name!)}`);
    expect(await readdir(join(root, BACKUP_FOLDER)).catch(() => [])).toEqual([]);
    const listed = await run(["backup", "list", "--to", elsewhere], root);
    expect(listed.out).toContain(name!);
    expect(listed.out).toContain(`Backups in ${elsewhere}`);
  });

  test("list says which are safety copies, and says so when there are none", async () => {
    const root = await home();
    await data(root);
    expect((await run(["backup", "list"], root)).out).toContain("No backups in");
    await run(["backup"], root);
    await put(root, `${BACKUP_FOLDER}/${backupFileName("before-restore", new Date("2026-01-01T00:00:00Z"))}`, "x");
    const listed = await run(["backup", "list"], root);
    expect(listed.out).toContain("(kept before a restore)");
    const parsed = JSON.parse((await run(["backup", "list", "--json"], root)).out);
    expect(parsed.backups.map((entry: { kind: string }) => entry.kind).sort()).toEqual(["backup", "before-restore"]);
  });

  test("is refused while the dashboard is running a scan or a pentest, and writes nothing", async () => {
    const root = await home();
    await data(root);
    const message = await fails(["backup"], root, { dashboard: async () => ({ state: "running", activeScans: 1 }) });
    expect(message).toContain("The dashboard is running a scan or a pentest.");
    expect(await readdir(root)).not.toContain(BACKUP_FOLDER);
    // An idle dashboard is no reason to refuse: a backup only reads.
    expect((await run(["backup"], root, { dashboard: async () => ({ state: "running", activeScans: 0 }) })).code).toBe(0);
  });

  test("a bad --keep, an unknown action and a data folder with nothing in it are refused with a reason", async () => {
    const root = await home();
    await data(root);
    for (const keep of ["0", "abc", "1.5", "-1", "1001", ""]) expect(await fails(["backup", `--keep=${keep}`], root), keep).toContain("--keep takes a whole number from 1 to 1000");
    expect(await fails(["backup", "now"], root)).toContain("Use omniwarrant backup, or omniwarrant backup list.");
    expect(await fails(["backup", "list", "--keep", "2"], root)).toContain("--keep applies to making a backup");
    expect(await fails(["backup", "--yes"], root)).toContain("--yes is not supported here");
    const empty = await home();
    expect(await fails(["backup"], empty)).toContain("There is nothing to back up yet");
  });

  test("refuses data that a newer OmniWarrant wrote, as every command that reads the data does", async () => {
    const root = await home();
    await data(root);
    await put(root, "settings.json", json({ schemaVersion: DATA_VERSION + 1, provider: "openai" }));
    expect(await fails(["backup"], root)).toContain("newer OmniWarrant");
  });
});

describe("omniwarrant restore", () => {
  test("without --yes it checks the archive, says what it would do, and changes nothing", async () => {
    const { root, name } = await backedUp();
    await put(root, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "anthropic" }));
    const before = await readFile(join(root, "settings.json"), "utf8");
    const result = await run(["restore", name], root);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`${name} is an intact OmniWarrant backup`);
    expect(result.out).toContain("It holds 1 scan, 1 pentest and 1 chat");
    expect(result.out).toContain("Your saved provider keys stay as they are");
    expect(result.out).toContain(`Nothing was changed. To restore, run: omniwarrant restore ${name} --yes`);
    expect(await readFile(join(root, "settings.json"), "utf8")).toBe(before);
    expect(JSON.parse((await run(["restore", name, "--json"], root)).out)).toMatchObject({ applied: false, backup: { name } });
  });

  test("with --yes it restores, keeps a copy of what was there, and leaves the saved keys alone", async () => {
    const { root, name } = await backedUp();
    await put(root, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "anthropic" }));
    const result = await run(["restore", name, "--yes"], root);
    expect(result.code).toBe(0);
    expect(JSON.parse(await readFile(join(root, "settings.json"), "utf8"))).toMatchObject({ provider: "openai", steps: 15 });
    expect(result.out).toContain("Restored 1 scan, 1 pentest and 1 chat");
    expect(result.out).toMatch(/What was here before is saved as omniwarrant-before-restore-\d{8}T\d{6}Z\.tar\.gz/);
    expect(result.out).toContain("1 pentest in it needs the test accounts and header values added again.");
    expect(result.out).toContain("Nothing was started: a pentest still asks for its consent when it is run.");
    expect(await readFile(join(root, "credentials.json"), "utf8")).toContain(KEY);
    expect((await readdir(join(root, BACKUP_FOLDER))).filter(file => file.startsWith("omniwarrant-before-restore-"))).toHaveLength(1);
    expect(JSON.parse(await readFile(join(root, "pentests", ENGAGEMENT, "engagement.json"), "utf8")).credentials).toEqual([]);
  });

  test("takes a path as well as a name, and says plainly when there is no such archive", async () => {
    const { root, name } = await backedUp();
    const copy = join(await home(), "carried.tar.gz");
    await writeFile(copy, await readFile(join(root, BACKUP_FOLDER, name)));
    expect((await run(["restore", copy], root)).out).toContain("is an intact OmniWarrant backup");
    expect(await fails(["restore", join(root, "nothing-here.tar.gz")], root)).toContain("There is no backup at");
    expect(await fails(["restore"], root)).toContain("Usage: omniwarrant restore <archive>");
  });

  test("refuses a damaged archive before anything changes, whatever --yes says", async () => {
    const { root, name } = await backedUp();
    const archive = join(root, BACKUP_FOLDER, name);
    const bytes = await readFile(archive);
    await writeFile(archive, bytes.subarray(0, bytes.length - 25));
    const before = await readFile(join(root, "settings.json"), "utf8");
    expect(await fails(["restore", name, "--yes"], root)).toContain("Nothing was changed");
    expect(await fails(["restore", name], root)).toContain("Nothing was changed");
    expect(await readFile(join(root, "settings.json"), "utf8")).toBe(before);
  });

  test("with --yes it is refused while the dashboard is running, even an idle one, and while it runs a pentest", async () => {
    const { root, name } = await backedUp();
    const before = await readFile(join(root, "settings.json"), "utf8");
    expect(await fails(["restore", name, "--yes"], root, { dashboard: async () => ({ state: "running", activeScans: 0 }) })).toContain("Stop it with omniwarrant dashboard stop");
    expect(await fails(["restore", name, "--yes"], root, { dashboard: async () => ({ state: "unmanaged", activeScans: 2 }) })).toContain("The dashboard is running");
    expect(await readFile(join(root, "settings.json"), "utf8")).toBe(before);
    // Looking is still fine with a dashboard up.
    expect((await run(["restore", name], root, { dashboard: async () => ({ state: "running", activeScans: 0 }) })).code).toBe(0);
  });

  test("works on a data folder that this version refuses to start on: that is one of the things it is for", async () => {
    const { root, name } = await backedUp();
    // No marker saying the folder is current, and a settings file from a newer program: nothing else starts on this folder.
    await rm(join(root, "data-version.json"));
    await put(root, "settings.json", json({ schemaVersion: DATA_VERSION + 3, provider: "openai" }));
    expect(await fails(["scans"], root)).toContain("newer OmniWarrant");
    const result = await run(["restore", name, "--yes"], root);
    expect(result.out).toContain("Restored");
    expect((await run(["scans", "--json"], root)).code).toBe(0);
    // What was there is in the copy that was kept.
    const [copy] = (await readdir(join(root, BACKUP_FOLDER))).filter(file => file.startsWith("omniwarrant-before-restore-"));
    expect(copy).toBeDefined();
  });

  test("restores into a folder that does not exist, as on a new machine", async () => {
    const { root, name } = await backedUp();
    const fresh = join(await home(), "new-machine");
    const result = await run(["restore", join(root, BACKUP_FOLDER, name), "--yes"], fresh);
    expect(result.out).toContain("Restored 1 scan, 1 pentest and 1 chat");
    expect(JSON.parse(await readFile(join(fresh, "settings.json"), "utf8")).steps).toBe(15);
    expect(await readdir(fresh)).not.toContain("credentials.json");
  });
});

/**
 * `omniwarrant --port 7001` saves the port nowhere, and neither `backup` nor `restore` takes a --port: the dashboards that may be
 * running are found by the state file each one keeps in the data folder (dashboard-<port>.json), and each port is asked. The port
 * itself is faked here, so that no test asks a real one; tests/backup-dashboards.test.ts asks a real dashboard.
 */
describe("the dashboards a backup or a restore asks about", () => {
  type Answer = { state: "stopped" | "running" | "unmanaged" | "occupied"; activeScans: number };
  const idle: Answer = { state: "running", activeScans: 0 }, busy: Answer = { state: "running", activeScans: 3 };
  /** The state file a dashboard keeps while it runs: only its name is read, since what is in it is a token. */
  const stateFile = (root: string, port: number) => put(root, `dashboard-${port}.json`, json({ version: 1, port }));
  function asking(answers: Record<number, Answer>) {
    const asked: number[] = [];
    const dependencies: BackupDependencies = { portStatus: async (_workspace, port) => { asked.push(port); return answers[port] ?? { state: "stopped", activeScans: 0 }; } };
    return { asked, dependencies };
  }

  test("a dashboard on a port that is not the saved one is seen: a backup is refused while it runs a scan or a pentest", async () => {
    const root = await home();
    await data(root);
    await stateFile(root, 7001);
    const { asked, dependencies } = asking({ 7001: busy });
    expect(await fails(["backup"], root, dependencies)).toContain("The dashboard is running a scan or a pentest.");
    expect([...new Set(asked)].sort()).toEqual([6969, 7001]);
    expect(await readdir(root)).not.toContain(BACKUP_FOLDER);
  });

  test("a restore is refused while a dashboard is up on another port, names the port to stop, and changes nothing", async () => {
    const { root, name } = await backedUp();
    await stateFile(root, 7001);
    await put(root, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "anthropic" }));
    const before = await readFile(join(root, "settings.json"), "utf8");
    for (const answer of [idle, busy, { state: "unmanaged" as const, activeScans: 0 }]) {
      const message = await fails(["restore", name, "--yes"], root, asking({ 7001: answer }).dependencies);
      expect(message, answer.state).toContain("The dashboard on port 7001 is running");
      expect(message).toContain("omniwarrant dashboard stop --port 7001");
    }
    expect(await readFile(join(root, "settings.json"), "utf8")).toBe(before);
    // Looking at an archive changes nothing, so a dashboard is no reason to refuse it; and a backup only reads, so an idle one is none either.
    expect((await run(["restore", name], root, asking({ 7001: idle }).dependencies)).code).toBe(0);
    expect((await run(["backup"], root, asking({ 7001: idle }).dependencies)).code).toBe(0);
    // With the dashboard stopped (its state file left behind by a crash says nothing), the restore goes ahead.
    expect(await fails(["restore", name, "--yes"], root, asking({}).dependencies)).toBeUndefined();
    expect(JSON.parse(await readFile(join(root, "settings.json"), "utf8")).provider).toBe("openai");
  });

  test("the saved port has no --port to name: a dashboard on it is stopped with the plain command", async () => {
    const { root, name } = await backedUp();
    await put(root, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "openai", port: 7005 }));
    const message = await fails(["restore", name, "--yes"], root, asking({ 7005: idle }).dependencies);
    expect(message).toContain("Stop it with omniwarrant dashboard stop, then restore again");
    expect(message).not.toContain("--port");
  });

  test("with two dashboards one busy is enough, wherever it is, and the saved port is asked too", async () => {
    const root = await home();
    await data(root);
    await put(root, "settings.json", json({ schemaVersion: DATA_VERSION, provider: "openai", port: 7005 }));
    await stateFile(root, 7001);
    await stateFile(root, 7002);
    const scenarios: Record<number, Answer>[] = [{ 7001: busy }, { 7002: busy }, { 7005: busy }, { 7001: idle, 7002: busy }, { 7001: busy, 7002: busy }];
    for (const answers of scenarios) {
      const { asked, dependencies } = asking(answers);
      expect(await fails(["backup"], root, dependencies), JSON.stringify(answers)).toContain("The dashboard is running a scan or a pentest.");
      expect([...new Set(asked)].sort()).toEqual([7001, 7002, 7005]);
    }
    expect(await readdir(root)).not.toContain(BACKUP_FOLDER);
    // Two idle dashboards do not stop a backup; a restore, which needs both stopped, says so.
    expect((await run(["backup"], root, asking({ 7001: idle, 7002: idle }).dependencies)).code).toBe(0);
    const [name] = await readdir(join(root, BACKUP_FOLDER));
    const refused = await fails(["restore", name!, "--yes"], root, asking({ 7001: idle, 7002: idle }).dependencies);
    expect(refused).toContain("Dashboards on ports 7001 and 7002 are running");
    expect(refused).toContain("omniwarrant dashboard stop --port 7001");
    expect(refused).toContain("omniwarrant dashboard stop --port 7002");
  });

  test("a port that cannot be asked counts as stopped, as before, and only a state file's own name is taken for a port", async () => {
    const root = await home();
    await data(root);
    for (const name of ["dashboard-0.json", "dashboard-65536.json", "dashboard-07001.json", "dashboard-abc.json", "dashboard-.json", "dashboard-99999999.json", "dashboard-7001.json.tmp", "dashboard-7001.log", "dashboard-7001.state.lock", "dashboard-7001.json.bak", "xdashboard-7001.json"]) await put(root, name, "x");
    await stateFile(root, 7003);
    const asked: number[] = [];
    const failing: BackupDependencies = { portStatus: async (_workspace, port) => { asked.push(port); throw new Error("the port could not be asked"); } };
    expect((await run(["backup"], root, failing)).code).toBe(0);
    expect(asked.sort()).toEqual([6969, 7003]);
  });
});

describe("the commands as the help and the parser describe them", () => {
  const check = (args: string[]) => { const { positionals, values } = parseCli(args); validateCli(positionals, values); };

  test("the overview lists both, and each has a help of its own that keeps the promises of this feature", () => {
    expect(help).toContain("backup [list]");
    expect(help).toContain("restore <archive>");
    expect(commandName("backup")).toBe("backup");
    expect(commandName("restore")).toBe("restore");
    const backup = helpFor("backup");
    expect(backup).toContain("Usage: omniwarrant backup [list] [--keep N] [--to DIRECTORY] [--json]");
    expect(backup).toContain("saved provider keys");
    expect(backup).toContain("there is no option that puts them in");
    expect(backup).toContain("cannot be read without its key");
    expect(backup).toContain("readable by you only");
    expect(backup).toContain("refused while a scan or a pentest runs");
    expect(backup).toContain("whichever port it uses");
    expect(backup).toContain("no scan, pentest run or Assistant answer can be started");
    const restore = helpFor("restore");
    expect(restore).toContain("Usage: omniwarrant restore <archive> [--yes] [--json]");
    expect(restore).toContain("saved provider keys are never touched");
    expect(restore).toContain("Nothing is started: a pentest still asks for its consent");
    expect(restore).toContain("on any port");
    expect(restore).toContain("asks again right before it replaces anything");
  });

  test("each takes its own flags and no others", () => {
    expect(() => check(["backup"])).not.toThrow();
    expect(() => check(["backup", "--keep", "3", "--to", "somewhere", "--json"])).not.toThrow();
    expect(() => check(["backup", "list", "--to", "somewhere"])).not.toThrow();
    expect(() => check(["backup", "--port", "1"])).toThrow("--port is not supported here");
    expect(() => check(["backup", "a", "b"])).toThrow("Usage: omniwarrant backup");
    expect(() => check(["restore", "file", "--yes", "--json"])).not.toThrow();
    expect(() => check(["restore", "file", "--keep", "2"])).toThrow("--keep is not supported here");
    expect(() => check(["restore", "file", "--to", "x"])).toThrow("--to is not supported here");
    expect(() => check(["restore", "a", "b"])).toThrow("Usage: omniwarrant restore <archive>");
    expect(() => check(["scan", "--yes"])).toThrow("--yes is not supported here");
  });
});
