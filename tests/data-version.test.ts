import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DATA_VERSION, backupPath } from "../src/core/migrations";
import { LocalWorkspace } from "../src/core/workspace";
import { newReport } from "../src/harnesses/code-scanning/scanner";
import { Store } from "../src/harnesses/code-scanning/store";
import type { AgentClient, AgentOptions } from "../src/harnesses/code-scanning/openai";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import { Docker, type CommandRunner } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher } from "../src/harnesses/pentest/runner";
import type { Chat } from "../src/shared/chat";
import { startDashboard } from "../src/server";

/**
 * Every writer of a versioned file puts the data version on it (first key), and every reader leaves it behind, so a
 * file written today is current and nothing the program shows carries a version number. A new writer of one of these
 * files that forgets `stamp` fails here.
 */

const roots: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function folder() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-stamp-")));
  roots.push(base);
  return { base, home: join(base, "home") };
}
const json = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
const stamped = (document: Record<string, unknown>) => { expect(Object.keys(document)[0]).toBe("schemaVersion"); expect(document.schemaVersion).toBe(DATA_VERSION); };

test("saved settings carry the data version, which is not a setting: reading it neither warns nor shows it", async () => {
  const { home } = await folder();
  const warn = spyOn(console, "error").mockImplementation(() => {});
  try {
    const workspace = new LocalWorkspace({ home });
    await workspace.updateSettings({ steps: 15 });
    stamped(await json(join(home, "settings.json")));
    await workspace.updateSettings({ steps: 16, workers: 3 });
    const saved = await json(join(home, "settings.json"));
    stamped(saved);
    expect(Object.keys(saved).filter(key => key === "schemaVersion")).toHaveLength(1);
    const read = await new LocalWorkspace({ home }).getConfiguration();
    expect(read).toMatchObject({ steps: 16, workers: 3 });
    expect(read).not.toHaveProperty("schemaVersion");
    expect(await workspace.getSettings()).not.toHaveProperty("schemaVersion");
    // The version cannot be set as a setting, from the command line, the API or the Assistant.
    await expect(workspace.updateSettings({ schemaVersion: 99 } as never)).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  } finally { warn.mockRestore(); }
});

test("a chat is saved with the data version, the person sees none, and deleting the chat deletes the copies kept of it", async () => {
  const { home } = await folder();
  const client: AgentClient = { async run<T>(options: AgentOptions<T>) { return options.schema.parse({ answer: "Done." }); } };
  const workspace = new LocalWorkspace({ home, clientFactory: () => client });
  workspaces.push(workspace);
  const created = await workspace.createChat({ message: "Hello", provider: "codex", root: null });
  let chat: Chat = created;
  for (let attempt = 0; attempt < 200 && chat.messages.some(message => message.state === "pending"); attempt++) { await Bun.sleep(10); chat = await workspace.getChat(created.id); }
  expect(chat.messages[1]).toMatchObject({ state: "complete", content: "Done." });
  const path = join(home, "chats", `${created.id}.json`);
  stamped(await json(path));
  expect(JSON.stringify(chat)).not.toContain("schemaVersion");
  expect(JSON.stringify(await workspace.listChats())).not.toContain("schemaVersion");

  // Copies an update kept of this chat, and of another one.
  const mine = [backupPath(path, 0), backupPath(path, 1)], other = join(home, "chats", "1-other.json.v0.bak");
  for (const copy of [...mine, other]) await writeFile(copy, "{}");
  await workspace.deleteChat(created.id);
  expect(await readdir(join(home, "chats"))).toEqual(["1-other.json.v0.bak"]);
});

test("a scan report is saved with the data version, and the program reads it back without one", async () => {
  const { base, home } = await folder();
  const project = join(base, "project");
  await mkdir(project);
  const report = newReport(project, "fixture-model");
  report.state = "complete";
  report.finishedAt = report.startedAt;
  const store = new Store(project, home);
  await store.save(report);
  stamped(await json(join(store.dir, "scans", `${report.id}.json`)));
  const history = await store.history();
  expect(history).toEqual([report]);
  expect(JSON.stringify(history)).not.toContain("schemaVersion");
  // Saving a report that was read back keeps exactly one version number.
  await store.save(history[0]!);
  expect(Object.keys(await json(join(store.dir, "scans", `${report.id}.json`))).filter(key => key === "schemaVersion")).toHaveLength(1);
  // The project marker and the triage are not versioned files.
  expect(await json(join(store.dir, "project.json"))).toEqual({ root: project });
  await store.update(["f1"], { status: "resolved" });
  expect(await json(join(store.dir, "triage.json"))).not.toHaveProperty("schemaVersion");
});

const noDocker: CommandRunner = async () => ({ code: 0, stdout: "", stderr: "" });
/** A stand-in engine that finishes at once with a one-finding report, so no container and no Python are needed. */
const finishing: HarnessLauncher = options => ({
  stop() {},
  done: (async () => {
    await mkdir(options.output, { recursive: true });
    const finding = { id: "F001", title: "Any user can read another user's invoices", vulnerability_class: "idor", endpoint: "GET /api/invoices/2", steps: ["Request invoice 2"], request_evidence: "", response_evidence: "", impact: "", confidence: "high", validation: "validated", validation_reason: "", severity: "high", cwe: "CWE-639", validator_evidence: "", remediation: "" };
    await writeFile(join(options.output, "report.json"), JSON.stringify({ state: "complete", findings: [finding], unproven: [], rejected: [], stop_reason: "done", estimated_cost_usd: 0.1 }));
    options.onEvent({ at: new Date().toISOString(), event: "done", state: "complete" });
    return 0;
  })(),
});

test("an engagement and its run records are saved with the data version, and the dashboard's view of them has none", async () => {
  const { home, base } = await folder();
  const engine = join(base, "engine");
  await mkdir(engine);
  const pentests = new LocalPentests({
    home, root: engine, skipChecks: true, launcher: finishing, docker: new Docker(noDocker),
    model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "fixture-key-1", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
  });
  const created = await pentests.create({ name: "Staging app", targetUrl: "https://staging.example.com", authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true } });
  const engagementFile = join(home, "pentests", created.id, "engagement.json");
  stamped(await json(engagementFile));
  expect(JSON.stringify(created)).not.toContain("schemaVersion");

  const edited = await pentests.update(created.id, { description: "Edited" });
  stamped(await json(engagementFile));
  expect(Object.keys(await json(engagementFile)).filter(key => key === "schemaVersion")).toHaveLength(1);
  expect(JSON.stringify(edited)).not.toContain("schemaVersion");
  expect(JSON.stringify(await pentests.get(created.id))).not.toContain("schemaVersion");

  const started = await pentests.startRun(created.id);
  let run = await pentests.getRun(created.id, started.id);
  for (let attempt = 0; attempt < 200 && run.state === "running"; attempt++) { await Bun.sleep(10); run = await pentests.getRun(created.id, started.id); }
  expect(run.state).toBe("complete");
  stamped(await json(join(home, "pentests", created.id, "runs", `${started.id}.json`)));
  expect(JSON.stringify(run)).not.toContain("schemaVersion");
  expect(JSON.stringify(await pentests.runs(created.id))).not.toContain("schemaVersion");
  // The engine's own report and the triage are not versioned files.
  expect(await json(join(home, "pentests", created.id, "runs", started.id, "report.json"))).not.toHaveProperty("schemaVersion");
  expect(run.report?.findings).toHaveLength(1);
  const triaged = await pentests.updateFinding(`${created.id}:${started.id}:F001`, { status: "resolved" });
  expect(triaged.status).toBe("resolved");
  // The decision is kept under the finding's issue, so that it follows the flaw into the next run (src/harnesses/pentest/issues.ts).
  expect(triaged.issueId).toMatch(/^iss_/);
  expect(await json(join(home, "pentests", created.id, "triage.json"))).toEqual({ [triaged.issueId!]: expect.objectContaining({ status: "resolved" }) });
});

test("the settings API shows the data version", async () => {
  const { home } = await folder();
  const workspace = new LocalWorkspace({ home });
  workspaces.push(workspace);
  await workspace.prepareData();
  await workspace.updateSettings({ steps: 12 });
  const server = startDashboard({ workspace, port: 0 });
  try {
    const { settings } = await fetch(`http://127.0.0.1:${server.port}/api/settings`).then(response => response.json()) as { settings: { data: unknown; steps: number } };
    expect(settings.steps).toBe(12);
    expect(settings.data).toEqual({ version: DATA_VERSION, supported: DATA_VERSION });
  } finally { server.stop(true); }
});

/* ── The command line ── */

async function cli(args: string[], home: string) {
  const child = Bun.spawn([Bun.which("bun")!, resolve(import.meta.dir, "../src/cli/index.ts"), ...args], {
    cwd: home, env: { ...process.env, PATH: home, OMNIWARRANT_HOME: home, OPENAI_API_KEY: "", OPENAI_MODEL: "gpt-5-mini" }, stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}

test("the first command after an update converts the data folder, keeps the copies and prints nothing about it", async () => {
  const { home } = await folder();
  await mkdir(home);
  await writeFile(join(home, "settings.json"), `${JSON.stringify({ provider: "openai", model: "gpt-5-mini", workers: 6, steps: 20, context: "", port: 6969, telemetry: true }, null, 2)}\n`);
  const before = await readFile(join(home, "settings.json"));
  const first = await cli(["config"], home);
  expect(first.code).toBe(0);
  expect(first.err).toBe("");
  expect(JSON.parse(first.out)).toMatchObject({ workers: 6, data: { version: DATA_VERSION, supported: DATA_VERSION, converted: 1 } });
  stamped(await json(join(home, "settings.json")));
  expect(await json(join(home, "settings.json"))).not.toHaveProperty("telemetry");
  expect((await readFile(backupPath(join(home, "settings.json"), 0))).equals(before)).toBe(true);
  // The next command has nothing left to convert.
  const second = await cli(["config"], home);
  expect(second.code).toBe(0);
  expect(JSON.parse(second.out).data).toMatchObject({ converted: 1 });
  expect((await readdir(home)).filter(name => name.endsWith(".bak"))).toEqual(["settings.json.v0.bak"]);
}, 60_000);

test("a command refuses data from a newer OmniWarrant, prints nothing on stdout and changes nothing, but updating and the version still work", async () => {
  const { home } = await folder();
  await mkdir(home);
  await writeFile(join(home, "data-version.json"), `${JSON.stringify({ schemaVersion: DATA_VERSION + 2, program: "9.9.9" })}\n`);
  await writeFile(join(home, "settings.json"), `${JSON.stringify({ provider: "openai", model: "gpt-5-mini", schemaVersion: DATA_VERSION + 2 })}\n`);
  const before = [await readFile(join(home, "data-version.json"), "utf8"), await readFile(join(home, "settings.json"), "utf8")];
  for (const args of [["scans", "--json"], ["config"], ["config", "set", "steps", "9"], ["findings", "--all", "--json"]]) {
    const refused = await cli(args, home);
    expect(refused.code, args.join(" ")).toBe(1);
    expect(refused.out, args.join(" ")).toBe("");
    expect(refused.err, args.join(" ")).toContain("newer OmniWarrant (9.9.9)");
    expect(refused.err, args.join(" ")).toContain("Nothing was changed");
  }
  expect([await readFile(join(home, "data-version.json"), "utf8"), await readFile(join(home, "settings.json"), "utf8")]).toEqual(before);
  expect((await readdir(home)).sort()).toEqual(["data-version.json", "settings.json"]);
  // A dashboard that a newer OmniWarrant started can still be looked at and stopped; starting one is refused.
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = String(probe.port);
  await probe.stop(true);
  const status = await cli(["dashboard", "status", "--json", "--port", port], home);
  expect(status.code).toBe(0);
  expect(JSON.parse(status.out)).toMatchObject({ state: "stopped" });
  const stopped = await cli(["dashboard", "stop", "--json", "--port", port], home);
  expect(stopped.code).toBe(0);
  const started = await cli(["dashboard", "start", "--port", port, "--no-open"], home);
  expect(started.code).toBe(1);
  expect(started.err).toContain("newer OmniWarrant (9.9.9)");
  expect((await readdir(home)).sort()).toEqual(["data-version.json", "settings.json"]);
  // Installing a newer OmniWarrant is the way out, so `update` does not need the data; neither does asking for the version.
  const update = await cli(["update", "check", "--json"], home);
  expect(update.code).toBe(0);
  expect(JSON.parse(update.out)).toMatchObject({ configured: false });
  const version = await cli(["version"], home);
  expect(version.code).toBe(0);
  expect(version.out.trim()).toBe((await import("../package.json")).version);
}, 120_000);
