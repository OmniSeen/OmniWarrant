import { spawn } from "node:child_process";
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { MAX_LIST_BYTES, readJsonLimited } from "../providers/bounded-json";
import {
  GITHUB_MESSAGES as SAY, appSlug, installUrl, isAppClientId, repositoryLink, repositoryName,
  type GitHubRepository, type GitHubRepositoryList, type GitHubStatus,
} from "../shared/github";
import { spellHiddenCharacters } from "../shared/hidden-text";
import { GITHUB_APP_SLUG, GITHUB_CLIENT_ID } from "../shared/identity";
import { isOutboundRefusal, type OutboundReason } from "../shared/outbound";
import { readGitHubTokens, removeGitHubTokens, saveGitHubTokens } from "./credentials";
import { atomicJson, dataHome, isMissing, privateDirectory, readRegular } from "./files";
import type { Fetcher, Outbound } from "./outbound";

/**
 * The person's GitHub account, connected from the GitHub page so their repositories can be scanned on this machine.
 *
 * Signing in is GitHub's device flow with a GitHub App: only the app's public client ID is sent, there is no client secret
 * and no password, and what the token may do is what the app asks for (read contents and metadata) on the repositories
 * the person installed it on. Nothing is sent until the person asks: reading the status looks at files of this machine only.
 * Every request goes through the outbound record, so strict offline mode refuses it. A repository is downloaded with git,
 * with the token in a header given through the environment, so it is never in an address, a command line or a file of the
 * copy. The code is written to disk and read by the scanner; it is never run.
 */

export class GitHubError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "GitHubError"; }
}

export interface GitRequest { args: string[]; env: NodeJS.ProcessEnv; cwd: string; signal: AbortSignal; onOutput?: (chunk: string) => void }
export type GitRunner = (request: GitRequest) => Promise<{ exitCode: number; stderr: string }>;

export interface GitHubOptions {
  home?: string;
  outbound: Outbound;
  /** What connects for real (through the outbound record); tests give it a fake GitHub. */
  send?: Fetcher;
  /** What runs git; tests give it a fake. */
  git?: GitRunner;
  /** What asks Git for this computer's GitHub login; tests give it a fake. */
  login?: () => Promise<string | undefined>;
  now?: () => number;
  /** The app built into this copy (src/shared/identity.ts); tests replace it. */
  clientId?: string;
  appSlug?: string;
}

const DEVICE_URL = "https://github.com/login/device/code";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const VERIFY_URL = "https://github.com/login/device";
const API = "https://api.github.com";
/** Where downloaded repositories are, inside the data folder. */
export const REPOSITORIES_FOLDER = "repositories";
const REQUEST_TIMEOUT = 20_000;
const CLONE_TIMEOUT = 10 * 60_000;
/** The most installations and pages (of 100 repositories) that are listed. */
const MAX_INSTALLATIONS = 10;
const MAX_PAGES = 5;

const savedSchema = z.object({ clientId: z.string().max(80), appSlug: z.string().max(80), login: z.string().max(64), expiresAt: z.number(), source: z.literal("computer") }).partial();
type Saved = z.infer<typeof savedSchema>;
const codeSchema = z.object({
  device_code: z.string().min(1).max(200), user_code: z.string().min(1).max(40), verification_uri: z.string().max(200).optional(),
  expires_in: z.number().int().positive().max(3600), interval: z.number().int().positive().max(120).optional(),
});
const grantSchema = z.object({ access_token: z.string().min(1).max(8192), refresh_token: z.string().min(1).max(8192).optional(), expires_in: z.number().int().positive().optional() });
type Grant = z.infer<typeof grantSchema>;
const accountSchema = z.object({ login: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });
const installationsSchema = z.object({ installations: z.array(z.object({ id: z.number().int().positive(), app_slug: z.string().optional() })) });
const pageSchema = z.object({ repositories: z.array(z.unknown()) });
const repositorySchema = z.object({ full_name: z.string(), private: z.boolean(), description: z.string().nullish(), pushed_at: z.string().max(40).nullish() });

interface Pending { clientId: string; deviceCode: string; userCode: string; verificationUri: string; expiresAt: number; interval: number; nextAt: number }

/**
 * The environment git runs in: none of this shell's own git settings (a trace would print the header, a URL rewrite would
 * send it elsewhere), no prompt, and a home and global configuration that are empty, so no login saved on this machine
 * (.netrc included) is used. A token, when there is one, is a header for github.com alone.
 */
export function gitEnvironment(source: NodeJS.ProcessEnv, token: string | undefined, emptyHome: string, emptyConfig: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (/^(?:GIT_EXEC_PATH|GIT_SSL_CAINFO|GIT_SSL_CAPATH)$/i.test(key) || !/^(?:GIT_|GCM_|SSH_ASKPASS$)/i.test(key)) env[key] = value;
  }
  return {
    ...env,
    HOME: emptyHome, XDG_CONFIG_HOME: emptyHome, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_LFS_SKIP_SMUDGE: "1", GIT_CONFIG_GLOBAL: emptyConfig,
    ...(token ? {
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    } : {}),
  };
}

/**
 * A shallow copy of one branch, with nothing of the repository able to run or to reach further: no hooks, no submodules,
 * no filters (Git LFS included), symbolic links written as plain files, https only and no redirect followed.
 */
export function cloneArguments(fullName: string, noHooks: string, target: string, branch?: string): string[] {
  const settings = [
    `core.hooksPath=${noHooks}`, "core.symlinks=false", "core.fsmonitor=false", "core.longpaths=true", "core.askPass=", "credential.helper=",
    "filter.lfs.smudge=", "filter.lfs.process=", "filter.lfs.required=false", "protocol.allow=never", "protocol.https.allow=always",
    "http.followRedirects=false", "http.sslVerify=true",
  ];
  return [
    ...settings.flatMap(setting => ["-c", setting]),
    "clone", "--quiet", "--depth", "1", "--single-branch", "--no-tags", "--no-recurse-submodules", `--template=${noHooks}`, ...(branch ? ["--branch", branch] : []),
    "--", `https://github.com/${fullName}.git`, target,
  ];
}

/** git's own words are only read to choose one of OmniWarrant's sentences: they are never shown or logged. */
function cloneFailure(stderr: string, signedIn: boolean): string {
  if (/remote branch .* not found/i.test(stderr)) return SAY.noBranch;
  if (/authentication failed|could not read (?:username|password)|\b40[134]\b|not found|access denied|terminal prompts disabled/i.test(stderr)) return signedIn ? SAY.noAccess : SAY.notPublic;
  if (/could not resolve|failed to connect|unable to access|timed out|connection (?:reset|refused)/i.test(stderr)) return SAY.unreachable;
  if (/no space left|disk full/i.test(stderr)) return SAY.noSpace;
  return SAY.downloadFailed;
}

export const runGit: GitRunner = request => new Promise((resolve, reject) => {
  const child = spawn("git", request.args, { cwd: request.cwd, env: request.env, shell: false, detached: process.platform !== "win32", stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let stderr = "";
  const stop = () => {
    try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); }
    catch { /* it has ended */ }
  };
  request.signal.addEventListener("abort", stop, { once: true });
  if (request.signal.aborted) stop();
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => {
    // A caller that follows the progress keeps the end, where git says why it failed.
    if (request.onOutput) { request.onOutput(chunk); stderr = (stderr + chunk).slice(-16_000); }
    else if (stderr.length < 16_000) stderr += chunk;
  });
  child.on("error", () => reject(new GitHubError(409, SAY.noGit)));
  child.on("close", exitCode => { request.signal.removeEventListener("abort", stop); resolve({ exitCode: exitCode ?? 1, stderr }); });
});

/**
 * The environment Git is asked for this computer's login in: the person's own settings (the login is found through them),
 * without the variables that would redirect or trace the question, and with every prompt off: no login is an answer.
 */
export function credentialEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (/^GIT_EXEC_PATH$/i.test(key) || !/^(?:GIT_|GCM_|SSH_ASKPASS$)/i.test(key)) env[key] = value;
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
}

/** The token Git saved for github.com, or nothing. It is read into memory only: never printed, logged or written down. */
export const readComputerLogin = (cwd: string): Promise<string | undefined> => new Promise(resolve => {
  const child = spawn("git", ["-c", "core.askPass=", "credential", "fill"], { cwd, env: credentialEnvironment(process.env), shell: false, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, timeout: 15_000 });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => { if (out.length < 16_000) out += chunk; });
  child.stdin.on("error", () => {});
  child.on("error", () => resolve(undefined));
  child.on("close", code => resolve(code === 0 ? /^password=(.+)$/m.exec(out)?.[1]?.trim() : undefined));
  child.stdin.end("protocol=https\nhost=github.com\n\n");
});

/** Puts `incoming` where `destination` is, keeping the earlier folder if that does not work. */
async function replaceFolder(destination: string, incoming: string, aside: string): Promise<void> {
  const before = await lstat(destination).catch(error => { if (isMissing(error)) return undefined; throw error; });
  if (before && (!before.isDirectory() || before.isSymbolicLink())) throw new GitHubError(409, SAY.cannotReplace);
  try {
    if (before) await rename(destination, aside);
    try { await rename(incoming, destination); }
    catch (error) { if (before) await rename(aside, destination); throw error; }
  } catch { throw new GitHubError(409, SAY.cannotReplace); }
}

/** Adds one repository of GitHub's answer to the list, when its name can be used. */
function keepRepository(found: Map<string, GitHubRepository>, item: unknown): void {
  const repository = repositorySchema.safeParse(item);
  if (!repository.success || !repositoryName(repository.data.full_name)) return;
  const { full_name: fullName, description, pushed_at: updatedAt } = repository.data;
  found.set(fullName, { fullName, private: repository.data.private, ...(description ? { description: spellHiddenCharacters(description.slice(0, 300)) } : {}), ...(updatedAt ? { updatedAt } : {}) });
}
const newestFirst = (found: Map<string, GitHubRepository>): GitHubRepository[] => [...found.values()].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

export class GitHubConnection {
  private readonly home: string;
  private pending?: Pending;
  private problem?: string;
  private polling?: Promise<void>;
  private renewing?: Promise<string>;
  private readonly downloading = new Set<string>();
  private readonly closing = new AbortController();

  constructor(private readonly options: GitHubOptions) { this.home = dataHome(options.home); }

  private now(): number { return (this.options.now ?? Date.now)(); }
  private get builtInClientId(): string | undefined { return this.options.clientId ?? GITHUB_CLIENT_ID; }

  /** Looks at this machine only: nothing is sent. */
  async status(): Promise<GitHubStatus> {
    const saved = await this.saved(), { access } = await readGitHubTokens(this.home);
    if (this.pending && this.now() >= this.pending.expiresAt) this.end(SAY.codeExpired);
    const slug = saved.appSlug ?? this.options.appSlug ?? GITHUB_APP_SLUG;
    const pending = this.pending;
    const computer = saved.source === "computer", connected = computer || !!access;
    return {
      connected, ...(computer ? { source: "computer" as const } : {}), ...(connected && saved.login ? { login: saved.login } : {}), clientId: saved.clientId ?? this.builtInClientId ?? "",
      ...(slug ? { installUrl: installUrl(slug) } : {}), ...(this.problem ? { problem: this.problem } : {}),
      ...(pending ? { pending: { userCode: pending.userCode, verificationUri: pending.verificationUri, expiresAt: new Date(pending.expiresAt).toISOString(), intervalSeconds: pending.interval } } : {}),
    };
  }

  /** Asks GitHub for a code the person approves on github.com. A client ID or app link typed on the page is remembered. */
  async connect(input: { clientId?: string; appLink?: string } = {}): Promise<GitHubStatus> {
    const saved = await this.saved();
    const typed = input.clientId?.trim(), link = input.appLink?.trim();
    const clientId = typed || saved.clientId || this.builtInClientId;
    if (!clientId) throw new GitHubError(400, SAY.noClientId);
    if (!isAppClientId(clientId)) throw new GitHubError(400, SAY.notAnApp);
    const slug = link ? appSlug(link) : undefined;
    if (link && !slug) throw new GitHubError(400, SAY.badAppLink);
    this.pending = undefined;
    this.problem = undefined;
    const code = codeSchema.safeParse(await this.form(DEVICE_URL, { client_id: clientId }));
    if (!code.success) throw new GitHubError(400, SAY.notAccepted);
    await this.write({ ...saved, ...(typed ? { clientId: typed } : {}), ...(slug ? { appSlug: slug } : {}) });
    const interval = code.data.interval ?? 5, uri = code.data.verification_uri;
    this.pending = {
      clientId, deviceCode: code.data.device_code, userCode: code.data.user_code, interval,
      // The person is only ever sent to github.com.
      verificationUri: uri?.startsWith("https://github.com/") ? uri : VERIFY_URL,
      expiresAt: this.now() + code.data.expires_in * 1000, nextAt: this.now() + interval * 1000,
    };
    return this.status();
  }

  /**
   * Uses the GitHub login Git already has on this computer, because the person asked for it. Unlike their app's token it can
   * usually change repositories; OmniWarrant only lists and copies with it, and keeps no copy: Git is asked again each time.
   */
  async connectFromComputer(): Promise<GitHubStatus> {
    const token = await this.computerToken();
    const account = accountSchema.safeParse(await this.api(token, "/user", "github-sign-in"));
    if (!account.success) throw new GitHubError(502, SAY.unreachable);
    this.pending = undefined;
    this.problem = undefined;
    await removeGitHubTokens(this.home);
    const { expiresAt: _expired, ...saved } = await this.saved();
    await this.write({ ...saved, source: "computer", login: account.data.login });
    return this.status();
  }

  private async computerToken(): Promise<string> {
    await privateDirectory(this.home);
    const token = await (this.options.login ?? (() => readComputerLogin(this.home)))();
    if (!token) throw new GitHubError(409, SAY.noComputerLogin);
    return token;
  }

  /** Looks whether the code was approved, no more often than GitHub asks. The page calls it while it waits. */
  async poll(): Promise<GitHubStatus> {
    const mine = this.pending;
    if (mine && !this.polling && this.now() >= mine.nextAt && this.now() < mine.expiresAt) {
      mine.nextAt = this.now() + mine.interval * 1000;
      this.polling = this.exchange(mine).finally(() => { this.polling = undefined; });
      await this.polling;
    }
    return this.status();
  }

  /** Erases the tokens (and drops a code that was waiting). The app's client ID stays, to connect again. */
  async disconnect(): Promise<GitHubStatus> {
    this.pending = undefined;
    this.problem = undefined;
    await this.polling?.catch(() => {});
    await this.renewing?.catch(() => {});
    await this.forget();
    return this.status();
  }

  /** The repositories the app was installed on (or that this computer's login sees), newest push first. */
  async repositories(): Promise<GitHubRepositoryList> {
    const token = await this.token();
    if ((await this.saved()).source === "computer") return this.ownRepositories(token);
    const installations = installationsSchema.safeParse(await this.api(token, "/user/installations?per_page=100"));
    if (!installations.success) throw new GitHubError(502, SAY.unreachable);
    const found = new Map<string, GitHubRepository>();
    let truncated = installations.data.installations.length > MAX_INSTALLATIONS;
    for (const installation of installations.data.installations.slice(0, MAX_INSTALLATIONS)) {
      for (let page = 1; ; page++) {
        const answer = pageSchema.safeParse(await this.api(token, `/user/installations/${installation.id}/repositories?per_page=100&page=${page}`));
        if (!answer.success) throw new GitHubError(502, SAY.unreachable);
        for (const item of answer.data.repositories) keepRepository(found, item);
        if (answer.data.repositories.length < 100) break;
        if (page === MAX_PAGES) { truncated = true; break; }
      }
    }
    // The app's name as GitHub gives it makes the installation link when none was typed.
    const saved = await this.saved();
    const named = installations.data.installations.map(item => appSlug(item.app_slug ?? "")).find(Boolean);
    if (named && !saved.appSlug) await this.write({ ...saved, appSlug: named });
    const { installUrl: link } = await this.status();
    return {
      repositories: newestFirst(found),
      truncated, installed: installations.data.installations.length > 0, ...(link ? { installUrl: link } : {}),
    };
  }

  /** What this computer's login sees: it belongs to no app, so there is no installation to go through. */
  private async ownRepositories(token: string): Promise<GitHubRepositoryList> {
    const found = new Map<string, GitHubRepository>();
    let truncated = false;
    for (let page = 1; ; page++) {
      const answer = z.array(z.unknown()).safeParse(await this.api(token, `/user/repos?sort=pushed&per_page=100&page=${page}`));
      if (!answer.success) throw new GitHubError(502, SAY.unreachable);
      for (const item of answer.data) keepRepository(found, item);
      if (answer.data.length < 100) break;
      if (page === MAX_PAGES) { truncated = true; break; }
    }
    return { repositories: newestFirst(found), truncated, installed: true };
  }

  /**
   * Copies one of the person's repositories into the data folder, with their token, and gives the folder, ready to scan.
   * A new copy replaces the earlier one only once it is whole. `busy` says whether a scan is reading that folder.
   */
  async download(fullName: string, busy: (folder: string) => Promise<boolean>): Promise<{ path: string }> {
    const repository = repositoryName(fullName);
    if (!repository) throw new GitHubError(400, SAY.badName);
    return this.copy(repository, busy, { token: await this.token() });
  }

  /**
   * The same for a public repository named by a pasted link. No account is needed and no token or saved login is used,
   * so a private repository cannot be read this way. Also gives the link as it is recorded.
   */
  async downloadPublic(link: string, busy: (folder: string) => Promise<boolean>): Promise<{ path: string; link: string }> {
    const found = repositoryLink(link);
    if (!found) throw new GitHubError(400, SAY.badLink);
    const { path } = await this.copy(found, busy, { ...(found.branch ? { branch: found.branch } : {}) });
    return { path, link: `https://github.com/${found.owner}/${found.name}${found.branch ? `/tree/${found.branch}` : ""}` };
  }

  private async copy(repository: { owner: string; name: string }, busy: (folder: string) => Promise<boolean>, how: { token?: string; branch?: string }): Promise<{ path: string }> {
    const host = "github.com";
    await this.permit(() => this.options.outbound.require("github-download", { host, via: "app" }));
    await privateDirectory(this.home);
    await privateDirectory(join(this.home, REPOSITORIES_FOLDER));
    const base = await realpath(join(this.home, REPOSITORIES_FOLDER));
    // GitHub does not tell capitals apart, so one repository is one folder however it was written.
    const owner = join(base, repository.owner.toLowerCase()), destination = join(owner, repository.name.toLowerCase());
    if (this.downloading.has(destination)) throw new GitHubError(409, SAY.downloading);
    this.downloading.add(destination);
    const work = join(base, `.incoming-${crypto.randomUUID()}`), tree = join(work, "tree");
    try {
      if (await busy(destination)) throw new GitHubError(409, SAY.scanning);
      const noHooks = join(work, "no-hooks"), config = join(work, "gitconfig");
      await privateDirectory(work);
      await mkdir(noHooks);
      await writeFile(config, "", { mode: 0o600 });
      await this.permit(() => this.options.outbound.handOver("github-download", { host, via: "cli" }));
      const signal = AbortSignal.any([AbortSignal.timeout(CLONE_TIMEOUT), this.closing.signal]);
      const result = await (this.options.git ?? runGit)({
        args: cloneArguments(`${repository.owner}/${repository.name}`, noHooks, tree, how.branch),
        env: gitEnvironment(process.env, how.token, work, config), cwd: work, signal,
      });
      if (signal.aborted) throw new GitHubError(502, SAY.stopped);
      if (result.exitCode !== 0) throw new GitHubError(502, cloneFailure(result.stderr, !!how.token));
      // Only the files are kept: with no .git folder, no configuration, remote or hook is left behind.
      await rm(join(tree, ".git"), { recursive: true, force: true, maxRetries: 3 });
      if (await busy(destination)) throw new GitHubError(409, SAY.scanning);
      await privateDirectory(owner);
      await replaceFolder(destination, tree, join(work, "previous"));
      return { path: destination };
    } finally {
      this.downloading.delete(destination);
      await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  shutdown(): void { this.closing.abort(); }

  private async exchange(mine: Pending): Promise<void> {
    const answer = await this.form(TOKEN_URL, { client_id: mine.clientId, device_code: mine.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" });
    if (this.pending !== mine) return;
    const grant = grantSchema.safeParse(answer);
    if (grant.success) {
      // The account's name is asked once, with the new token; without it the connection still works.
      const account = accountSchema.safeParse(await this.api(grant.data.access_token, "/user", "github-sign-in").catch(() => undefined));
      if (this.pending !== mine) return;
      await this.save(grant.data, account.success ? account.data.login : undefined);
      if (this.pending === mine) this.pending = undefined;
      return;
    }
    switch (answer.error) {
      case undefined:
      case "authorization_pending": return;
      case "slow_down":
        mine.interval = typeof answer.interval === "number" && answer.interval > mine.interval ? answer.interval : mine.interval + 5;
        mine.nextAt = this.now() + mine.interval * 1000;
        return;
      case "access_denied": return this.end(SAY.declined);
      case "expired_token": return this.end(SAY.codeExpired);
      default: return this.end(SAY.notAccepted);
    }
  }

  private end(problem: string): void { this.pending = undefined; this.problem = problem; }

  /** The token to use now, renewed first when the app's tokens expire and this one has. */
  private async token(): Promise<string> {
    if ((await this.saved()).source === "computer") return this.computerToken();
    const { access, refresh } = await readGitHubTokens(this.home);
    if (!access) throw new GitHubError(409, SAY.notConnected);
    const { expiresAt, clientId } = await this.saved();
    if (!expiresAt || expiresAt - 60_000 > this.now()) return access;
    this.renewing ??= this.renew(clientId ?? this.builtInClientId, refresh).finally(() => { this.renewing = undefined; });
    return this.renewing;
  }

  private async renew(clientId: string | undefined, refresh: string | undefined): Promise<string> {
    if (clientId && refresh) {
      const answer = await this.form(TOKEN_URL, { client_id: clientId, grant_type: "refresh_token", refresh_token: refresh });
      const grant = grantSchema.safeParse(answer);
      if (grant.success) { await this.save(grant.data); return grant.data.access_token; }
      // Not an answer about the token: it is kept for another try.
      if (answer.error === undefined) throw new GitHubError(502, SAY.unreachable);
    }
    await this.forget();
    this.problem = SAY.expired;
    throw new GitHubError(409, SAY.expired);
  }

  private async save(grant: Grant, login?: string): Promise<void> {
    await saveGitHubTokens(this.home, { access: grant.access_token, ...(grant.refresh_token ? { refresh: grant.refresh_token } : {}) });
    const { expiresAt: _expired, login: before, source: _source, ...saved } = await this.saved();
    const name = login ?? before;
    await this.write({ ...saved, ...(name ? { login: name } : {}), ...(grant.expires_in ? { expiresAt: this.now() + grant.expires_in * 1000 } : {}) });
  }

  private async forget(): Promise<void> {
    await removeGitHubTokens(this.home);
    const { login: _login, expiresAt: _expires, source: _source, ...saved } = await this.saved();
    await this.write(saved);
  }

  /** What is remembered beside the tokens: nothing secret. A file that cannot be read counts as empty. */
  private async saved(): Promise<Saved> {
    try { return savedSchema.parse(JSON.parse(await readRegular(join(this.home, "github.json"), 8192))); }
    catch { return {}; }
  }
  private async write(saved: Saved): Promise<void> {
    await privateDirectory(this.home);
    await atomicJson(join(this.home, "github.json"), saved);
  }

  private async permit(check: () => Promise<void>): Promise<void> {
    try { await check(); }
    catch (error) { if (isOutboundRefusal(error)) throw new GitHubError(409, error.message); throw error; }
  }

  /** One request to GitHub, through the outbound record. Redirects are not followed. */
  private async send(reason: OutboundReason, url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.options.outbound.fetch(reason, this.options.send)(url, { ...init, redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT), this.closing.signal]) });
    } catch (error) {
      if (isOutboundRefusal(error)) throw new GitHubError(409, error.message);
      throw new GitHubError(502, SAY.unreachable);
    }
  }

  private async read(response: Response): Promise<unknown> {
    try { return await readJsonLimited(response, MAX_LIST_BYTES, "GitHub"); }
    catch { return undefined; }
  }

  /** A sign-in request. GitHub says what went wrong in an `error` code of the body. */
  private async form(url: string, values: Record<string, string>): Promise<Record<string, unknown>> {
    const response = await this.send("github-sign-in", url, {
      method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "omniwarrant" },
      body: new URLSearchParams(values).toString(),
    });
    if (response.status >= 500) { await response.body?.cancel().catch(() => {}); throw new GitHubError(502, SAY.unreachable); }
    const value = await this.read(response);
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  }

  private async api(token: string, path: string, reason: OutboundReason = "github-list"): Promise<unknown> {
    const response = await this.send(reason, `${API}${path}`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "omniwarrant" },
    });
    if (response.ok) {
      const value = await this.read(response);
      if (value !== undefined) return value;
    } else await response.body?.cancel().catch(() => {});
    if (response.status === 401) throw new GitHubError(409, SAY.revoked);
    if (response.status === 403 || response.status === 429) throw new GitHubError(502, SAY.refused);
    throw new GitHubError(502, SAY.unreachable);
  }
}
