/** Several accounts, the next one at a usage limit, sign-in and install, all with fakes: claude, codex and npm are never started. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cliBridge } from "../../src/harnesses/pentest/cli-bridge";
import { AccountUnavailable, Accounts, AllAccountsLimited, limitWatch, UsageLimited } from "../../src/providers/accounts";
import { installedProgramDirectory, loginScript, PROGRAM_PACKAGES, SubscriptionService, type Installer, type Opener } from "../../src/providers/account-setup";
import type { CliRequest, CliRunner } from "../../src/providers/cli-process";

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "omniwarrant-accounts-")); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

/** An added account whose sign-in was seen. */
async function added(accounts: Accounts, email: string, program: "claude" | "codex" = "claude") {
  const id = await accounts.add(program);
  await accounts.note(program, id, { signedIn: true, email });
  return id;
}

describe("the next account at a usage limit", () => {
  test("goes on in order, remembers the limit until its reset, and says when the first comes back", async () => {
    let now = 1_000_000;
    const accounts = new Accounts(home, () => now);
    const second = await added(accounts, "b@example.test");
    const tried: string[] = [];
    const only = async (limited: Record<string, number>) => accounts.run("claude", async ({ id, env }) => {
      tried.push(id);
      if (limited[id]) throw new UsageLimited(limited[id]);
      return env.CLAUDE_CONFIG_DIR;
    });
    expect(await only({ current: 5_000_000 })).toBe(accounts.folder("claude", second));
    expect(tried).toEqual(["current", second]);
    tried.length = 0;
    await only({});
    expect(tried).toEqual([second]);

    const failure = await only({ [second]: 3_000_000 }).catch(error => error);
    expect(failure).toBeInstanceOf(AllAccountsLimited);
    expect(failure.until).toBe(3_000_000);
    expect(failure.message).toContain("Every Claude Code account");
    tried.length = 0;
    await expect(only({})).rejects.toBeInstanceOf(AllAccountsLimited);
    expect(tried).toEqual([]);
    now = 3_000_001;
    await only({});
    expect(tried).toEqual([second]);
  });

  test("a single account is always tried, and a signed-out one is passed over", async () => {
    const accounts = new Accounts(home);
    let calls = 0;
    const limited = () => accounts.run("codex", async () => { calls++; throw new UsageLimited(); });
    await expect(limited()).rejects.toBeInstanceOf(AllAccountsLimited);
    await expect(limited()).rejects.toBeInstanceOf(AllAccountsLimited);
    expect(calls).toBe(2);
    const second = await added(accounts, "b@example.test");
    expect(await accounts.run("claude", async ({ id }) => { if (id === "current") throw new AccountUnavailable("signed out"); return id; })).toBe(second);
  });

  test("keeps to the accounts a run started with", async () => {
    const accounts = new Accounts(home);
    await added(accounts, "later@example.test");
    await expect(accounts.run("claude", async () => { throw new UsageLimited(); }, new Set(["current"]))).rejects.toMatchObject({ count: 1 });
  });

  test("reads the reset time from either program's words", () => {
    const claude = limitWatch(() => 0);
    claude.line(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1800 } }));
    expect(claude.limited()?.resetsAt).toBe(1_800_000);
    const codex = limitWatch(() => 0);
    codex.line(JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit. Try again in 1 day 2 hours 5 minutes." } }));
    expect(codex.limited()?.resetsAt).toBe((26 * 60 + 5) * 60_000);
    expect(limitWatch().limited("model not found")).toBeUndefined();
  });

  test("removes only the folder it made, never the computer's own login", async () => {
    const accounts = new Accounts(home);
    const id = await added(accounts, "b@example.test");
    const folder = accounts.folder("claude", id);
    expect(existsSync(folder)).toBe(true);
    await expect(accounts.remove("claude", "current")).rejects.toThrow();
    await expect(accounts.remove("claude", "../../x")).rejects.toThrow();
    await accounts.remove("claude", id);
    expect(existsSync(folder)).toBe(false);
  });
});

const status = (email: string) => ({ stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email }), stderr: "", exitCode: 0 });

describe("a pentest on several accounts", () => {
  const request = { cli: "claude-code", messages: [{ role: "user", content: "go" }] };
  const runner = (limited: (call: CliRequest) => boolean): CliRunner => async call => {
    if (call.args.includes("auth")) return status("x@example.test");
    const events = limited(call)
      ? [{ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 4_000_000_000 } }, { type: "result", subtype: "error_during_execution", is_error: true, result: "limit" }]
      : [{ type: "system", subtype: "init", tools: ["StructuredOutput"], mcp_servers: [] }, { type: "result", subtype: "success", is_error: false, structured_output: { response: { kind: "answer", content: "done" } } }];
    for (const event of events) call.onStdoutLine?.(JSON.stringify(event));
    return { stdout: "", stderr: "", exitCode: limited(call) ? 1 : 0 };
  };
  const bridge = (accounts: Accounts, limited: (call: CliRequest) => boolean, stops: unknown[]) => cliBridge({ programs: { "claude-code": { model: "m" } }, endpoints: 1, accounts, runner: runner(limited), onLimit: (_program, limit) => stops.push(limit) });

  test("answers with the next account, and stops only when all are limited", async () => {
    const accounts = new Accounts(home);
    await added(accounts, "b@example.test");
    const stops: unknown[] = [];
    const first = await bridge(accounts, call => !call.env.CLAUDE_CONFIG_DIR?.startsWith(home), stops)(request, new AbortController().signal);
    expect(first).toMatchObject({ ok: true, completion: { content: "done" } });
    expect(stops).toEqual([]);
    const second = await bridge(accounts, () => true, stops)(request, new AbortController().signal);
    expect(second).toMatchObject({ ok: false, error: { code: "insufficient_quota" } });
    expect(stops).toEqual([{ accounts: 2, until: 4_000_000_000_000 }]);
  });
});

describe("what the Settings cards do", () => {
  const opened: string[][] = [];
  const opener: Opener = async (file, args) => { opened.push([file, ...args]); return true; };
  /** Says who each folder is signed in as; a folder with no entry is signed out. */
  const programs = (who: (folder: string | undefined) => string | undefined): CliRunner => async call => {
    if (call.command === "codex") throw new Error("not installed");
    const email = who(call.env.CLAUDE_CONFIG_DIR?.startsWith(home) ? call.env.CLAUDE_CONFIG_DIR : undefined);
    return email ? status(email) : { stdout: "{\"loggedIn\":false}", stderr: "", exitCode: 0 };
  };

  test("refuses an added account whose address is already listed, and keeps a new one", async () => {
    const accounts = new Accounts(home);
    let next = "A@example.test";
    const service = new SubscriptionService({ accounts, opener, runner: programs(folder => folder ? next : "a@example.test") });
    const refused = await service.act("claude-code", { action: "add" });
    expect(refused.refused).toBe("A@example.test");
    expect((await accounts.list("claude")).map(entry => entry.id)).toEqual(["current"]);
    next = "b@example.test";
    const kept = await service.act("claude-code", { action: "add" });
    expect(kept.refused).toBeUndefined();
    expect(kept.programs.find(program => program.id === "claude-code")!.accounts.map(account => [account.email, account.signedIn])).toEqual([["a@example.test", true], ["b@example.test", true]]);
    expect(kept.login?.opened).toBe(true);
    expect((await accounts.usable("claude")).length).toBe(2);
  });

  test("looking at the accounts opens no sign-in and installs nothing", async () => {
    let installs = 0;
    const installer: Installer = async () => { installs++; return 0; };
    opened.length = 0;
    const service = new SubscriptionService({ accounts: new Accounts(home), opener, installer, runner: programs(() => undefined) });
    const view = await service.view();
    await service.stored();
    expect([installs, opened.length]).toEqual([0, 0]);
    expect(view.programs.map(program => [program.id, program.installed])).toEqual([["claude-code", true], ["codex", false]]);
  });

  test("Install fetches the pinned official package from npm into the data folder", async () => {
    const calls: { args: string[]; cwd: string; env: NodeJS.ProcessEnv }[] = [];
    const binary = join(home, "programs", "codex", "node_modules", "@openai", `codex-${process.platform}-x64`, "vendor", "t", "bin", process.platform === "win32" ? "codex.exe" : "codex");
    const installer: Installer = async (_file, args, options) => { calls.push({ args, ...options }); await mkdir(dirname(binary), { recursive: true }); await writeFile(binary, ""); return 0; };
    const path = process.env.PATH;
    try {
      await new SubscriptionService({ accounts: new Accounts(home), installer, runner: programs(() => undefined) }).act("codex", { action: "install" });
    } finally { process.env.PATH = path; }
    const { name, version } = PROGRAM_PACKAGES.codex;
    expect(calls[0]!.args).toEqual(["add", "--exact", "--registry=https://registry.npmjs.org/", `${name}@${version}`]);
    expect(calls[0]!.cwd).toBe(join(home, "programs", "codex"));
    expect(installedProgramDirectory(home, "codex")).toBe(dirname(binary));
  });

  test("the sign-in script points the program at the account's folder, on each system", () => {
    expect(loginScript("claude", { CLAUDE_CONFIG_DIR: "C:\\data\\100%" }, "win32")).toContain('set "CLAUDE_CONFIG_DIR=C:\\data\\100%%"');
    expect(loginScript("claude", {}, "win32")).toContain("call claude auth login");
    const unix = loginScript("codex", { CODEX_HOME: "/h/it's", PATH: "/bin" }, "linux");
    expect(unix).toContain(`export CODEX_HOME='/h/it'\\''s'`);
    expect(unix).toContain("codex login");
    expect(loginScript("codex", {}, "darwin")).toContain("unset CODEX_HOME");
  });
});
