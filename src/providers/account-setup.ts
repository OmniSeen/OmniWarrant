/**
 * What the two subscription cards of Settings do: list the accounts, add, order and remove them, open the program's own sign-in in a
 * terminal the person types into, and install a missing program from npm into the data folder. Nothing here runs by itself: each
 * action is a button's, and no credential is read or logged.
 */
import { spawn } from "node:child_process";
import { readdirSync, type Dirent } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { z } from "zod";
import { privateDirectory } from "../core/files";
import type { Outbound } from "../core/outbound";
import { ACCOUNT_SENTENCES, type SubscriptionActionInput, type SubscriptionActionResponse, type SubscriptionId, type SubscriptionsResponse, type SubscriptionView } from "../shared/providers";
import { CURRENT_ACCOUNT, type AccountProgram, type Accounts } from "./accounts";
import { runCli, subscriptionEnvironment, withInstallDirectories, type CliRunner } from "./cli-process";
import { askCodex } from "./codex-app-server";
import { probeSubscriptionLogin } from "./subscription";

/** The official packages, at the versions Install fetches. The size is what each takes on disk. */
export const PROGRAM_PACKAGES = {
  codex: { name: "@openai/codex", version: "0.180.0", sizeMb: 515 },
  claude: { name: "@anthropic-ai/claude-code", version: "2.1.356", sizeMb: 320 },
} as const;
const REGISTRY = "https://registry.npmjs.org/";
const PROGRAMS = ["claude", "codex"] as const;
const idOf = (program: AccountProgram): SubscriptionId => program === "codex" ? "codex" : "claude-code";

const programRoot = (home: string, program: AccountProgram) => join(home, "programs", program);

/** The folder of the native binary in an installed package's platform package, or undefined. */
export function installedProgramDirectory(home: string, program: AccountProgram, platform: NodeJS.Platform = process.platform): string | undefined {
  const [scope, base] = PROGRAM_PACKAGES[program].name.split("/") as [string, string];
  const binary = platform === "win32" ? `${program}.exe` : program;
  const entries = (folder: string): Dirent[] => { try { return readdirSync(folder, { withFileTypes: true }); } catch { return []; } };
  const find = (folder: string, depth: number): string | undefined => {
    const found = entries(folder);
    if (found.some(entry => entry.isFile() && entry.name === binary)) return folder;
    if (depth) for (const entry of found) if (entry.isDirectory()) { const inside = find(join(folder, entry.name), depth - 1); if (inside) return inside; }
    return undefined;
  };
  const modules = join(programRoot(home, program), "node_modules", scope);
  // Where a system has a glibc and a musl build, the glibc one is tried first.
  const platforms = entries(modules).map(entry => entry.name).filter(name => name.startsWith(`${base}-`)).sort((a, b) => Number(a.includes("musl")) - Number(b.includes("musl")));
  for (const name of platforms) { const found = find(join(modules, name), 4); if (found) return found; }
  return undefined;
}

/** Puts the programs OmniWarrant installed at the end of PATH, after the person's own, for every part of this process. */
export function useInstalledPrograms(home: string): void {
  for (const program of PROGRAMS) {
    const directory = installedProgramDirectory(home, program);
    const listed = (process.env.PATH ?? "").split(delimiter);
    if (directory && !listed.includes(directory)) process.env.PATH = [...listed.filter(Boolean), directory].join(delimiter);
  }
}

export type Installer = (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<number>;
export type Opener = (file: string, args: string[], options: { env: NodeJS.ProcessEnv; verbatim?: boolean }) => Promise<boolean>;

const runInstaller: Installer = (file, args, options) => new Promise(resolve => {
  const child = spawn(file, args, { cwd: options.cwd, env: options.env, shell: false, stdio: "ignore", windowsHide: true, timeout: 20 * 60_000 });
  child.on("error", () => resolve(1));
  child.on("close", code => resolve(code ?? 1));
});
const openDetached: Opener = (file, args, options) => new Promise(resolve => {
  // Hidden is the starting `cmd` only: `start` gives the sign-in a window of its own.
  const child = spawn(file, args, { env: options.env, shell: false, stdio: "ignore", windowsHide: true, detached: process.platform !== "win32", ...(options.verbatim ? { windowsVerbatimArguments: true } : {}) });
  child.on("error", () => resolve(false));
  child.on("spawn", () => { child.unref(); resolve(true); });
});

/** Downloads the official package with the running Bun (no npm needed), into the data folder. */
export async function installProgram(home: string, program: AccountProgram, installer: Installer = runInstaller): Promise<void> {
  const { name, version } = PROGRAM_PACKAGES[program], directory = programRoot(home, program);
  await privateDirectory(home);
  await privateDirectory(join(home, "programs"));
  await privateDirectory(directory);
  await writeFile(join(directory, "package.json"), `${JSON.stringify({ private: true })}\n`);
  const env: NodeJS.ProcessEnv = { ...subscriptionEnvironment(), BUN_BE_BUN: "1" };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"]) if (process.env[key]) env[key] = process.env[key];
  const code = await installer(process.execPath, ["add", "--exact", `--registry=${REGISTRY}`, `${name}@${version}`], { cwd: directory, env });
  if (code !== 0 || !installedProgramDirectory(home, program)) throw new Error(ACCOUNT_SENTENCES.installFailed);
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const batchValue = (value: string) => value.replaceAll("%", "%%");

/** The script the terminal runs: the program's own sign-in, pointed at the account's folder. */
export function loginScript(program: AccountProgram, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const variable = program === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR", folder = env[variable];
  const command = program === "codex" ? "codex login" : "claude auth login";
  const check = "Your browser may already be signed in: check the e-mail address it shows before you approve.";
  if (platform === "win32") return ["@echo off", "chcp 65001 >nul", "title OmniWarrant sign-in", folder ? `set "${variable}=${batchValue(folder)}"` : `set "${variable}="`,
    `echo ${check.replace(":", " -")}`, `call ${command}`, "echo.", "echo You can close this window.", "pause >nul", ""].join("\r\n");
  return ["#!/bin/sh", `export PATH=${shellQuote(withInstallDirectories(env.PATH))}`, folder ? `export ${variable}=${shellQuote(folder)}` : `unset ${variable}`,
    `echo ${shellQuote(check)}`, command, "echo", "echo 'You can close this window.'", "read -r _", ""].join("\n");
}

/** Opens a visible terminal on the sign-in. When none can be opened, the person runs `command` themselves. */
export async function openLogin(home: string, program: AccountProgram, account: NodeJS.ProcessEnv, options: { platform?: NodeJS.Platform; opener?: Opener } = {}): Promise<{ opened: boolean; command: string }> {
  const platform = options.platform ?? process.platform, opener = options.opener ?? openDetached;
  const env: NodeJS.ProcessEnv = { ...account };
  delete env.TERM; delete env.NO_COLOR; delete env.CLAUDE_CODE_SAFE_MODE;
  // What a graphical terminal and the browser it opens need on Linux.
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY", "BROWSER"]) if (process.env[key]) env[key] = process.env[key];
  const directory = join(home, "accounts");
  await privateDirectory(home);
  await privateDirectory(directory);
  const script = join(directory, `sign-in-${program}.${platform === "win32" ? "cmd" : platform === "darwin" ? "command" : "sh"}`);
  await writeFile(script, loginScript(program, env, platform), { mode: 0o700 });
  if (platform === "win32") return { opened: await opener("cmd.exe", ["/d", "/s", "/c", `"start "OmniWarrant" "${script}""`], { env, verbatim: true }), command: `"${script}"` };
  const command = `sh ${shellQuote(script)}`;
  if (platform === "darwin") return { opened: await opener("open", [script], { env }), command };
  for (const [terminal, flags] of [["x-terminal-emulator", ["-e"]], ["gnome-terminal", ["--"]], ["konsole", ["-e"]], ["xfce4-terminal", ["-x"]], ["xterm", ["-e"]]] as const) {
    if (await opener(terminal, [...flags, "sh", script], { env })) return { opened: true, command };
  }
  return { opened: false, command };
}

const codexAccount = z.object({ account: z.object({ type: z.literal("chatgpt"), email: z.string().max(320).nullish(), planType: z.string().max(60).nullish() }) });
/** Who a Codex folder is signed in as, asked of `codex app-server` without refreshing its token. */
export async function codexIdentity(runner: CliRunner, env: NodeJS.ProcessEnv): Promise<{ email?: string; plan?: string }> {
  const cwd = await mkdtemp(join(tmpdir(), "omniwarrant-account-"));
  try {
    const answer = await askCodex(runner, { cwd, env, signal: new AbortController().signal, timeoutMs: 15_000 }, "account/read", { refreshToken: false });
    const { email, planType } = codexAccount.parse(answer).account;
    return { ...(email ? { email } : {}), ...(planType ? { plan: planType } : {}) };
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

export interface SubscriptionServiceOptions {
  accounts: Accounts;
  outbound?: Outbound;
  /** The programs' status commands, and `codex app-server`. Tests pass fakes. */
  runner?: CliRunner;
  codex?: CliRunner;
  installer?: Installer;
  opener?: Opener;
  platform?: NodeJS.Platform;
}

export class SubscriptionService {
  private readonly installing = new Set<AccountProgram>();
  constructor(private readonly options: SubscriptionServiceOptions) {}

  private async inspect(program: AccountProgram, id: string) {
    const env = this.options.accounts.environment(program, id);
    const login = await probeSubscriptionLogin(program, { runner: this.options.runner ?? runCli, env });
    if (!login.ready) return { installed: login.installed, signedIn: false };
    if (program === "claude") return { installed: true, signedIn: true, ...login.account };
    if (login.authentication === "api-key") return { installed: true, signedIn: true, apiKey: true };
    const who = await codexIdentity(this.options.codex ?? this.options.runner ?? runCli, env).catch(() => ({}) as { email?: string; plan?: string });
    return { installed: true, signedIn: true, ...who };
  }

  /** The accounts of one program as they are now. An added account whose address is already listed is removed, and named. */
  private async program(program: AccountProgram): Promise<{ view: SubscriptionView; refused?: string }> {
    const { accounts } = this.options;
    const entries = await accounts.list(program);
    const seen = await Promise.all(entries.map(async entry => ({ entry, ...await this.inspect(program, entry.id) })));
    const installed = seen.find(item => item.entry.id === CURRENT_ACCOUNT)?.installed ?? false;
    const addresses = new Set<string>();
    let refused: string | undefined;
    // The computer's own login first, then the confirmed accounts, then those waiting: the newcomer is the duplicate.
    const rank = (item: typeof seen[number]) => item.entry.id === CURRENT_ACCOUNT ? 0 : item.entry.signedIn ? 1 : 2;
    for (const item of [...seen].sort((a, b) => rank(a) - rank(b))) {
      if (!item.installed) continue;
      const { entry, signedIn } = item, email = "email" in item ? item.email : undefined, address = email?.toLowerCase();
      const added = entry.id !== CURRENT_ACCOUNT, apiKey = "apiKey" in item;
      if (added && rank(item) === 2 && address && addresses.has(address) && entry.email?.toLowerCase() !== address) {
        await accounts.remove(program, entry.id);
        refused = email;
        continue;
      }
      // An added account is confirmed only once its address could be read (a key has none).
      const confirmed = signedIn && (!added || !!address || apiKey);
      await accounts.note(program, entry.id, { signedIn: confirmed, email, plan: "plan" in item ? item.plan : undefined });
      if (address && confirmed) addresses.add(address);
    }
    const keys = new Set(seen.filter(item => "apiKey" in item).map(item => item.entry.id));
    return { view: await this.listed(program, installed, keys), ...(refused ? { refused } : {}) };
  }

  private async listed(program: AccountProgram, installed: boolean, keys: ReadonlySet<string> = new Set()): Promise<SubscriptionView> {
    const { accounts } = this.options;
    return {
      id: idOf(program), installed, package: { ...PROGRAM_PACKAGES[program] },
      accounts: (await accounts.list(program)).map(entry => ({
        id: entry.id, added: entry.id !== CURRENT_ACCOUNT, signedIn: entry.signedIn === true,
        ...(entry.email ? { email: entry.email } : {}), ...(entry.plan ? { plan: entry.plan } : {}),
        ...(keys.has(entry.id) ? { apiKey: true } : {}),
        ...(accounts.isLimited(entry) ? { limited: true, ...(entry.resetKnown ? { limitedUntil: new Date(entry.limitedUntil!).toISOString() } : {}) } : {}),
      })),
    };
  }

  /** The accounts as last seen, without starting any program: what the consent dialog names. */
  async stored(): Promise<SubscriptionsResponse> {
    return { programs: await Promise.all(PROGRAMS.map(program => this.listed(program, true))) };
  }

  async view(): Promise<SubscriptionsResponse & { refused?: string }> {
    const found = await Promise.all(PROGRAMS.map(program => this.program(program)));
    const refused = found.find(item => item.refused)?.refused;
    return { programs: found.map(item => item.view), ...(refused ? { refused } : {}) };
  }

  async act(id: SubscriptionId, input: SubscriptionActionInput): Promise<SubscriptionActionResponse> {
    const program: AccountProgram = id === "codex" ? "codex" : "claude";
    const { accounts, outbound } = this.options;
    let login: { opened: boolean; command: string } | undefined;
    if (input.action === "remove") await accounts.remove(program, input.account ?? CURRENT_ACCOUNT);
    else if (input.action === "move") await accounts.move(program, input.account ?? CURRENT_ACCOUNT, input.by ?? -1);
    else if (input.action === "install") {
      if ((await this.inspect(program, CURRENT_ACCOUNT)).installed) throw new Error(ACCOUNT_SENTENCES.installed);
      if (this.installing.has(program)) throw new Error(ACCOUNT_SENTENCES.installing);
      this.installing.add(program);
      try {
        await outbound?.handOver("program-install", { host: "registry.npmjs.org", via: "app" });
        await installProgram(accounts.home, program, this.options.installer);
        useInstalledPrograms(accounts.home);
      } finally { this.installing.delete(program); }
    } else {
      // Refused by strict offline mode before any folder is made.
      await outbound?.handOver("account-login", { host: program, via: "cli", cli: id });
      let account = input.account ?? CURRENT_ACCOUNT;
      if (input.action === "add") account = await accounts.add(program);
      else if (!(await accounts.list(program)).some(entry => entry.id === account)) throw new Error("Unknown account.");
      login = await openLogin(accounts.home, program, accounts.environment(program, account), { platform: this.options.platform, opener: this.options.opener });
    }
    return { ...await this.view(), ...(login ? { login } : {}) };
  }
}
