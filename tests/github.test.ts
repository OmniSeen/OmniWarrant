import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCredentials } from "../src/core/credentials";
import { performCard, prepareCard } from "../src/core/chat-approvals";
import { runChatTool, type ChatActions } from "../src/core/chat-tools";
import { GitHubError, cloneArguments, gitEnvironment, type GitRequest, type GitRunner } from "../src/core/github";
import { LocalWorkspace, type WorkspaceOptions } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { appSlug, isAppClientId, repositoryLink, repositoryName } from "../src/shared/github";
import { GITHUB_APP_SLUG, GITHUB_CLIENT_ID } from "../src/shared/identity";

/**
 * The GitHub connection, against a fake GitHub and a fake git: nothing here reaches a network or runs git.
 * The token is a made-up word, so a test can look for it everywhere it must not be.
 */

const CLIENT_ID = "Iv23liFakeClientId00";
const TOKEN = "ghu_fakeAccessToken0001", RENEWED = "ghu_fakeAccessToken0002", REFRESH = "ghr_fakeRefreshToken001";
const HEADER = `Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;

const homes: string[] = [], workspaces: LocalWorkspace[] = [], servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

interface Seen { url: string; method: string; body: string; authorization: string | null }
function fakeGitHub(answers: { tokens?: object[]; repositories?: object[]; installations?: object[] } = {}) {
  const seen: Seen[] = [];
  const tokens = [...answers.tokens ?? [{ access_token: TOKEN }]];
  const send = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push({ url: url.href, method: init.method ?? "GET", body: String(init.body ?? ""), authorization: new Headers(init.headers).get("authorization") });
    const at = `${url.host}${url.pathname}`;
    if (at === "github.com/login/device/code") return Response.json({ device_code: "device-code-1", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 });
    if (at === "github.com/login/oauth/access_token") return Response.json(tokens.shift() ?? { error: "authorization_pending" });
    if (at === "api.github.com/user") return Response.json({ login: "octocat" });
    if (at === "api.github.com/user/installations") return Response.json({ installations: answers.installations ?? [{ id: 7, app_slug: "my-omniwarrant" }] });
    if (at === "api.github.com/user/installations/7/repositories") {
      const all = answers.repositories ?? [{ full_name: "octocat/hello", private: true, pushed_at: "2026-01-02T00:00:00Z" }];
      const page = Number(url.searchParams.get("page"));
      return Response.json({ repositories: all.slice((page - 1) * 100, page * 100) });
    }
    return new Response("not found", { status: 404 });
  };
  return { seen, send };
}

/** A git that writes a small project where it is told to clone, with the .git folder a real clone leaves. */
function fakeGit(result: { exitCode: number; stderr: string } = { exitCode: 0, stderr: "" }, source = "export const answer = 42;\n") {
  const runs: GitRequest[] = [];
  const git: GitRunner = async request => {
    runs.push(request);
    const target = request.args.at(-1)!;
    if (result.exitCode === 0) {
      await mkdir(join(target, ".git"), { recursive: true });
      await writeFile(join(target, ".git", "config"), "[core]\n");
      await writeFile(join(target, "app.ts"), source);
    }
    return result;
  };
  return { runs, git };
}

async function start(options: WorkspaceOptions = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-github-"));
  homes.push(home);
  let now = 1_000_000;
  const github = fakeGitHub(), git = fakeGit();
  // No app built in unless a test gives one, whatever src/shared/identity.ts holds.
  const workspace = new LocalWorkspace({ home, ...options, github: { send: github.send, git: git.git, now: () => now, clientId: "", appSlug: "", ...options.github } });
  workspaces.push(workspace);
  return { home, workspace, github, git, wait: (seconds: number) => { now += seconds * 1000; } };
}
type Setup = Awaited<ReturnType<typeof start>>;
async function connected(options: WorkspaceOptions = {}): Promise<Setup> {
  const setup = await start(options);
  await setup.workspace.github.connect({ clientId: CLIENT_ID });
  setup.wait(6);
  await setup.workspace.github.poll();
  return setup;
}

/** Every file of the data folder, as text. */
async function everyFile(folder: string): Promise<{ path: string; text: string }[]> {
  const found: { path: string; text: string }[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...await everyFile(path));
    // A lock of the outbound record may vanish between the listing and the read: there is nothing in it to look at.
    else found.push({ path, text: await readFile(path, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; }) });
  }
  return found;
}

test("off by default: no account, no app built in, and looking sends nothing", async () => {
  const { home, workspace, github, git } = await start();
  // The owner may build an app in; that connects nothing by itself.
  expect(GITHUB_CLIENT_ID === undefined || isAppClientId(GITHUB_CLIENT_ID)).toBe(true);
  expect(GITHUB_APP_SLUG === undefined || appSlug(GITHUB_APP_SLUG) === GITHUB_APP_SLUG).toBe(true);
  expect(await workspace.github.status()).toEqual({ connected: false, clientId: "" });
  expect((await workspace.github.poll()).connected).toBe(false);
  const view = await workspace.privacy();
  expect(view.channels.find(channel => channel.id === "github")).toMatchObject({ state: "off", stateLabel: "Off until you connect" });
  expect(view.recent).toEqual([]);
  await expect(workspace.github.repositories()).rejects.toThrow("Connect your GitHub account first.");
  await expect(workspace.analyzeRepository("octocat/hello")).rejects.toThrow();
  expect(github.seen).toEqual([]);
  expect(git.runs).toEqual([]);
  expect(await readdir(home)).not.toContain("credentials.json");
});

describe("connecting", () => {
  test("uses the app built into this copy when none is typed", async () => {
    const { workspace, github } = await start({ github: { clientId: CLIENT_ID, appSlug: "built-in-app" } });
    expect(await workspace.github.status()).toEqual({ connected: false, clientId: CLIENT_ID, installUrl: "https://github.com/apps/built-in-app/installations/new" });
    expect(github.seen).toEqual([]);
    expect((await workspace.github.connect()).pending?.userCode).toBe("ABCD-1234");
  });

  test("sends only the public client ID, shows GitHub's code and waits as long as GitHub asks", async () => {
    const tokens = [{ error: "authorization_pending" }, { error: "slow_down", interval: 10 }, { access_token: TOKEN }];
    const fake = fakeGitHub({ tokens });
    const { workspace, wait } = await start({ github: { send: fake.send } });
    const first = await workspace.github.connect({ clientId: CLIENT_ID, appLink: "https://github.com/apps/my-omniwarrant" });
    expect(first).toMatchObject({ connected: false, pending: { userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", intervalSeconds: 5 }, installUrl: "https://github.com/apps/my-omniwarrant/installations/new" });
    expect(JSON.stringify(first)).not.toContain("device-code-1");
    expect(fake.seen).toHaveLength(1);
    expect(fake.seen[0]).toMatchObject({ method: "POST", body: `client_id=${CLIENT_ID}`, authorization: null });
    // Asked again too soon: GitHub is left alone.
    await workspace.github.poll();
    expect(fake.seen).toHaveLength(1);
    wait(6);
    expect((await workspace.github.poll()).pending).toBeDefined();
    wait(6);
    expect((await workspace.github.poll()).pending?.intervalSeconds).toBe(10);
    wait(6);
    await workspace.github.poll();
    expect(fake.seen).toHaveLength(3);
    wait(6);
    const done = await workspace.github.poll();
    expect(done).toEqual({ connected: true, login: "octocat", clientId: CLIENT_ID, installUrl: "https://github.com/apps/my-omniwarrant/installations/new" });
    expect(new URLSearchParams(fake.seen[3]!.body).get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code");
    expect(fake.seen.some(request => request.body.includes("client_secret"))).toBe(false);
  });

  test("the token is kept with the saved keys and nowhere else, never handed to a model provider, and Disconnect erases it", async () => {
    const { home, workspace } = await connected();
    const files = await everyFile(home);
    expect(files.filter(file => file.text.includes(TOKEN)).map(file => file.path)).toEqual([join(home, "credentials.json")]);
    if (process.platform !== "win32") expect((await stat(join(home, "credentials.json"))).mode & 0o077).toBe(0);
    expect(await readCredentials(home)).toEqual({});
    expect(JSON.stringify([await workspace.getSettings(), await workspace.github.status(), await workspace.privacy()])).not.toContain(TOKEN);
    expect((await workspace.privacy()).channels.find(channel => channel.id === "github")?.state).toBe("used");
    expect(await workspace.github.disconnect()).toEqual({ connected: false, clientId: CLIENT_ID });
    expect((await everyFile(home)).filter(file => file.text.includes(TOKEN))).toEqual([]);
  });

  test("with encryption of saved secrets on, the token is sealed like a provider key and still works", async () => {
    const saved = process.env.OMNIWARRANT_SECRET_KEY;
    process.env.OMNIWARRANT_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
    try {
      const setup = await connected();
      await setup.workspace.enableSecrets();
      expect(await readFile(join(setup.home, "credentials.json"), "utf8")).not.toContain(TOKEN);
      expect((await setup.workspace.github.repositories()).repositories).toHaveLength(1);
    } finally {
      if (saved === undefined) delete process.env.OMNIWARRANT_SECRET_KEY; else process.env.OMNIWARRANT_SECRET_KEY = saved;
    }
  });

  test("an OAuth App's client ID is refused before anything is sent", async () => {
    const { workspace, github } = await start();
    for (const clientId of ["Ov23liAnOAuthApp0000", "0123456789abcdef0123", "not a client id"]) {
      await expect(workspace.github.connect({ clientId })).rejects.toThrow("not a GitHub App's client ID");
    }
    await expect(workspace.github.connect()).rejects.toThrow("client ID first");
    await expect(workspace.github.connect({ clientId: CLIENT_ID, appLink: "https://evil.example.com/apps/x" })).rejects.toThrow("public link");
    expect(github.seen).toEqual([]);
  });

  test("a request declined or expired on GitHub connects nothing", async () => {
    for (const [error, sentence] of [["access_denied", "declined"], ["expired_token", "expired"]]) {
      const fake = fakeGitHub({ tokens: [{ error }] });
      const { workspace, wait } = await start({ github: { send: fake.send } });
      await workspace.github.connect({ clientId: CLIENT_ID });
      wait(6);
      const status = await workspace.github.poll();
      expect(status.connected).toBe(false);
      expect(status.pending).toBeUndefined();
      expect(status.problem).toContain(sentence!);
    }
  });

  test("strict offline mode refuses it before anything is sent, and the refusal is recorded", async () => {
    const { workspace, github } = await start();
    await workspace.updateSettings({ strictOffline: true });
    await expect(workspace.github.connect({ clientId: CLIENT_ID })).rejects.toThrow("Strict offline mode is on");
    expect(github.seen).toEqual([]);
    expect((await workspace.privacy()).recent[0]).toMatchObject({ host: "github.com", reason: "github-sign-in", outcome: "refused" });
  });

  test("a token that expires is renewed without a secret; a refused renewal erases the connection", async () => {
    const fake = fakeGitHub({ tokens: [{ access_token: TOKEN, refresh_token: REFRESH, expires_in: 28_800 }, { access_token: RENEWED, refresh_token: REFRESH, expires_in: 28_800 }, { error: "bad_refresh_token" }] });
    const setup = await connected({ github: { send: fake.send } });
    await setup.workspace.github.repositories();
    expect(fake.seen.at(-1)!.authorization).toBe(`Bearer ${TOKEN}`);
    setup.wait(30_000);
    await setup.workspace.github.repositories();
    const renewal = new URLSearchParams(fake.seen.filter(request => request.url.endsWith("access_token"))[1]!.body);
    expect(Object.fromEntries(renewal)).toEqual({ client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: REFRESH });
    expect(fake.seen.at(-1)!.authorization).toBe(`Bearer ${RENEWED}`);
    setup.wait(30_000);
    await expect(setup.workspace.github.repositories()).rejects.toThrow("expired");
    expect(await setup.workspace.github.status()).toMatchObject({ connected: false, problem: expect.stringContaining("expired") });
  });
});

test("the repositories are the ones the app was installed on, page by page, each with a name fit for a folder", async () => {
  const repositories = [
    ...Array.from({ length: 101 }, (_, index) => ({ full_name: `octocat/repo-${index}`, private: false, pushed_at: "2026-01-01T00:00:00Z" })),
    { full_name: "octocat/newest", private: true, description: "Latest", pushed_at: "2026-03-01T00:00:00Z" },
    { full_name: "octocat/../../etc", private: false }, { full_name: "-c/x", private: false },
  ];
  const fake = fakeGitHub({ repositories });
  const { workspace } = await connected({ github: { send: fake.send } });
  const list = await workspace.github.repositories();
  expect(list.repositories).toHaveLength(102);
  expect(list.repositories[0]).toEqual({ fullName: "octocat/newest", private: true, description: "Latest", updatedAt: "2026-03-01T00:00:00Z" });
  expect(list).toMatchObject({ installed: true, truncated: false, installUrl: "https://github.com/apps/my-omniwarrant/installations/new" });
  expect((await workspace.privacy()).recent.every(entry => ["github-sign-in", "github-list"].includes(entry.reason))).toBe(true);
});

describe("downloading a repository", () => {
  test("a shallow clone that can run nothing, with the token in the environment only, and no .git left", async () => {
    const { home, workspace, git } = await connected();
    const { path } = await workspace.github.download("octocat/hello", async () => false);
    expect(path.replaceAll("\\", "/")).toEndWith("/repositories/octocat/hello");
    expect(await readdir(path)).toEqual(["app.ts"]);
    expect(await readdir(join(home, "repositories"))).toEqual(["octocat"]);
    const run = git.runs[0]!;
    for (const flag of ["core.symlinks=false", "protocol.allow=never", "protocol.https.allow=always", "http.followRedirects=false", "credential.helper=", "--depth", "--no-recurse-submodules"]) expect(run.args).toContain(flag);
    expect(run.args.find(arg => arg.startsWith("core.hooksPath="))).toContain("no-hooks");
    expect(run.args.at(-2)).toBe("https://github.com/octocat/hello.git");
    expect(run.args.join(" ")).not.toContain(TOKEN);
    expect(run.args.join(" ")).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
    expect(run.env.GIT_CONFIG_VALUE_0).toBe(HEADER);
    expect(run.env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraHeader");
    expect((await workspace.privacy()).recent[0]).toMatchObject({ host: "github.com", reason: "github-download", via: "cli", outcome: "started" });
    expect(await readFile(join(home, "outbound.jsonl"), "utf8")).not.toContain(TOKEN);
  });

  test("a twisted name is refused and nothing is run", async () => {
    const { workspace, git } = await connected();
    for (const name of ["hello", "a/b/c", "../x", "a/..", "a/.", "-x/y", "a/b.git", "a/b.", "a/con", "a/b c", "a/b?x=1", "a/b\n", "https://github.com/a/b"]) {
      await expect(workspace.github.download(name, async () => false)).rejects.toThrow("cannot be used");
    }
    expect(git.runs).toEqual([]);
    expect(repositoryName("octocat/.github")).toEqual({ owner: "octocat", name: ".github" });
  });

  test("a new copy replaces the old one only when it is whole; a failure says nothing git said", async () => {
    let source = "const first = 1;\n", fail = false;
    const git: GitRunner = request => (fail ? fakeGit({ exitCode: 128, stderr: `fatal: Authentication failed for ${TOKEN}` }) : fakeGit(undefined, source)).git(request);
    const { home, workspace } = await connected({ github: { git } });
    const { path } = await workspace.github.download("octocat/hello", async () => false);
    fail = true;
    const failure = await workspace.github.download("octocat/hello", async () => false).then(() => undefined, (error: Error) => error);
    expect(failure).toBeInstanceOf(GitHubError);
    expect(failure!.message).toContain("GitHub refused access");
    expect(failure!.message).not.toContain(TOKEN);
    expect(await readFile(join(path, "app.ts"), "utf8")).toBe("const first = 1;\n");
    fail = false;
    source = "const second = 2;\n";
    await workspace.github.download("octocat/hello", async () => false);
    expect(await readFile(join(path, "app.ts"), "utf8")).toBe("const second = 2;\n");
    await expect(workspace.github.download("octocat/hello", async () => true)).rejects.toThrow("A scan of this repository is running");
    expect(await readdir(join(home, "repositories"))).toEqual(["octocat"]);
  });

  test("strict offline mode refuses it and git is not run", async () => {
    const { workspace, git } = await connected();
    await workspace.updateSettings({ strictOffline: true });
    await expect(workspace.github.download("octocat/hello", async () => false)).rejects.toThrow("Strict offline mode is on");
    expect(git.runs).toEqual([]);
  });

  test("git gets none of the shell's own git settings or saved logins, and asks nobody for a password", () => {
    const shell = { PATH: "/bin", HOME: "/home/me", HTTPS_PROXY: "http://proxy.example", GIT_TRACE_CURL: "1", GIT_SSL_NO_VERIFY: "1", GIT_CONFIG_PARAMETERS: "x", GIT_CONFIG_COUNT: "9", GIT_ASKPASS: "a", SSH_ASKPASS: "b", GIT_SSL_CAINFO: "/ca" };
    const env = gitEnvironment(shell, TOKEN, "/empty-home", "/empty");
    expect(Object.keys(env).sort()).toEqual(["GCM_INTERACTIVE", "GIT_CONFIG_COUNT", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_LFS_SKIP_SMUDGE", "GIT_SSL_CAINFO", "GIT_TERMINAL_PROMPT", "HOME", "HTTPS_PROXY", "PATH", "XDG_CONFIG_HOME"]);
    expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", HOME: "/empty-home", GIT_CONFIG_COUNT: "1" });
    const anonymous = gitEnvironment(shell, undefined, "/empty-home", "/empty");
    expect(Object.keys(anonymous).filter(key => /^GIT_CONFIG_(?:COUNT|KEY|VALUE)/.test(key))).toEqual([]);
    expect(cloneArguments("a/b", "/none", "/to")).toContain("--template=/none");
    expect(cloneArguments("a/b", "/none", "/to")).not.toContain("--branch");
  });

  test("Analyze scans the copy like any folder, with the provider chosen in Settings", async () => {
    const silent = (() => ({ responses: { create: async () => { throw new Error("No model in this test."); } } })) as unknown as WorkspaceOptions["clientFactory"];
    const { workspace } = await connected({ clientFactory: silent });
    const scan = await workspace.analyzeRepository("octocat/hello");
    expect(scan.root.replaceAll("\\", "/")).toEndWith("/repositories/octocat/hello");
    expect(scan.project).toBe("hello");
    await workspace.waitForScan(scan.id).catch(() => {});
  });

  test("with no AI connected, Analyze downloads nothing", async () => {
    const saved = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const { workspace, git } = await connected();
      await expect(workspace.analyzeRepository("octocat/hello")).rejects.toThrow("API key");
      expect(git.runs).toEqual([]);
    } finally { if (saved !== undefined) process.env.OPENAI_API_KEY = saved; }
  });
});

const silent = (() => ({ responses: { create: async () => { throw new Error("No model in this test."); } } })) as unknown as WorkspaceOptions["clientFactory"];

describe("auditing a public repository from its link", () => {
  test("asks for no authorization, and takes a link and nothing else: otherwise nothing is downloaded, sent or scanned", async () => {
    const { workspace, git, github } = await start({ clientFactory: silent });
    const link = "https://github.com/someone/project";
    for (const input of [{}, { link: 7 }, { link, extra: true }, { link, authorization: { confirmed: true, authorizedBy: "Ada" } }])
      await expect(workspace.auditPublicRepository(input)).rejects.toThrow("Other sites are not accepted");
    expect(git.runs).toEqual([]);
    expect(github.seen).toEqual([]);
    expect(await workspace.listScans()).toEqual([]);
    expect((await workspace.privacy()).recent).toEqual([]);
  });

  test("accepts only a repository on github.com, with or without .git, a branch or a query", async () => {
    expect(repositoryLink("https://github.com/Owner/Repo")).toEqual({ owner: "Owner", name: "Repo" });
    expect(repositoryLink(" https://github.com/owner/repo.git ")).toEqual({ owner: "owner", name: "repo" });
    expect(repositoryLink("https://github.com/owner/repo/")).toEqual({ owner: "owner", name: "repo" });
    expect(repositoryLink("https://github.com/owner/repo?tab=readme-ov-file#top")).toEqual({ owner: "owner", name: "repo" });
    expect(repositoryLink("https://github.com/owner/repo/tree/main")).toEqual({ owner: "owner", name: "repo", branch: "main" });
    expect(repositoryLink("https://github.com/owner/repo.git/tree/release/1.2")).toEqual({ owner: "owner", name: "repo", branch: "release/1.2" });
    expect(repositoryLink("https://github.com/owner/owner.github.io")).toEqual({ owner: "owner", name: "owner.github.io" });
    const { workspace, git } = await start({ clientFactory: silent });
    for (const link of [
      "http://github.com/a/b", "https://gitlab.com/a/b", "https://github.com.evil.example/a/b", "https://evil.example/https://github.com/a/b", "https://user@github.com/a/b",
      "https://github.com:444/a/b", "git@github.com:a/b.git", "file:///etc/passwd", "https://github.com/a", "https://github.com/a/b/blob/main/x", "https://github.com/a/b/pull/1",
      "https://github.com/../b", "https://github.com/a/..", "https://github.com/a/%2e%2e", "https://github.com/-a/b", "https://github.com/a/con",
      "https://github.com/a/b/tree/-x", "https://github.com/a/b/tree/--upload-pack=evil", "https://github.com/a/b/tree/a..b", "https://github.com/a/b/tree/x.lock", "https://github.com/a/b c",
    ]) await expect(workspace.auditPublicRepository({ link }), link).rejects.toThrow("Other sites are not accepted");
    expect(git.runs).toEqual([]);
  });

  test("needs no account, sends no token even when one is connected, and keeps the link with the scan", async () => {
    for (const signIn of [false, true]) {
      const setup = signIn ? await connected({ clientFactory: silent }) : await start({ clientFactory: silent });
      const { workspace, git, home } = setup;
      const scan = await workspace.auditPublicRepository({ link: "https://github.com/Someone/Project.git/tree/dev?x=1" });
      await workspace.waitForScan(scan.id).catch(() => {});
      const run = git.runs[0]!;
      expect(run.env.GIT_CONFIG_VALUE_0).toBeUndefined();
      expect(JSON.stringify([run.args, run.env.GIT_CONFIG_COUNT ?? null])).not.toContain(TOKEN);
      expect(run.args.slice(run.args.indexOf("--branch"), run.args.indexOf("--branch") + 2)).toEqual(["--branch", "dev"]);
      expect(run.args.at(-2)).toBe("https://github.com/Someone/Project.git");
      expect(scan.root.replaceAll("\\", "/")).toEndWith("/repositories/someone/project");
      const kept = (await new LocalWorkspace({ home }).getScan(scan.id)).audit!;
      expect(kept).toEqual({ link: "https://github.com/Someone/Project/tree/dev" });
      // Only the code is read: no pentest is created or started, so nothing is tested online.
      expect(await workspace.pentests.list()).toEqual([]);
      expect((await workspace.privacy()).recent.filter(entry => entry.reason === "github-download").map(entry => entry.host)).toEqual(["github.com"]);
    }
  });

  test("a private or missing repository, and a branch that is not there, say so", async () => {
    for (const [stderr, sentence] of [
      ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "No public repository was found there"],
      ["fatal: Remote branch nope not found in upstream origin", "That branch was not found"],
    ]) {
      const { workspace } = await connected({ clientFactory: silent, github: { git: fakeGit({ exitCode: 128, stderr: stderr! }).git } });
      await expect(workspace.auditPublicRepository({ link: "https://github.com/someone/secret" })).rejects.toThrow(sentence!);
      expect(await workspace.listScans()).toEqual([]);
    }
  });

  test("the route takes the link alone, and strict offline mode refuses it", async () => {
    const { workspace, git } = await start({ clientFactory: silent });
    const server = startDashboard({ workspace, port: 0, webDir: "/nowhere" });
    servers.push(server);
    const post = async (body: object) => {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/github/audit`, { method: "POST", headers: { "X-OmniWarrant-Client": "dashboard", "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    expect(await post({})).toMatchObject({ status: 400, body: { error: expect.stringContaining("Other sites are not accepted") } });
    const started = await post({ link: "https://github.com/a/b" });
    expect(started).toMatchObject({ status: 202, body: { scan: { audit: { link: "https://github.com/a/b" } } } });
    await workspace.waitForScan(started.body.scan.id).catch(() => {});
    await workspace.updateSettings({ strictOffline: true });
    expect(await post({ link: "https://github.com/a/b" })).toMatchObject({ status: 409, body: { error: expect.stringContaining("Strict offline mode") } });
    expect(git.runs).toHaveLength(1);
  });
});

test("the dashboard's routes: reading is local, the rest needs the dashboard's own requests, and no answer holds a token", async () => {
  const { workspace, github, wait } = await start();
  const server = startDashboard({ workspace, port: 0, webDir: "/nowhere" });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}/api/github`;
  const call = async (path: string, method = "GET", body?: object, headers: Record<string, string> = { "X-OmniWarrant-Client": "dashboard", "Content-Type": "application/json" }) => {
    const response = await fetch(base + path, { method, ...(body ? { body: JSON.stringify(body), headers } : {}) });
    const text = await response.text();
    expect(text).not.toContain(TOKEN);
    return { status: response.status, body: JSON.parse(text) as Record<string, any> };
  };
  expect((await call("")).body).toEqual({ github: { connected: false, clientId: "" } });
  expect(github.seen).toEqual([]);
  expect((await call("/connect", "POST", { clientId: CLIENT_ID }, { "Content-Type": "text/plain" })).status).toBe(403);
  expect((await call("/repositories")).status).toBe(405);
  expect(github.seen).toEqual([]);
  expect((await call("/connect", "POST", { clientId: CLIENT_ID })).body.github.pending.userCode).toBe("ABCD-1234");
  wait(6);
  expect((await call("/connect/poll", "POST", {})).body.github).toMatchObject({ connected: true, login: "octocat" });
  expect((await call("/repositories", "POST", {})).body.repositories[0].fullName).toBe("octocat/hello");
  expect((await call("/analyze", "POST", { repository: "../etc" })).status).toBe(400);
  expect((await call("/connection", "DELETE", {})).body.github.connected).toBe(false);
  expect((await call("/repositories", "POST", {})).status).toBe(409);
});

test("what counts as an app's client ID and name", () => {
  expect(isAppClientId("Iv1.0123456789abcdef")).toBe(true);
  expect(isAppClientId("Ov23liAnOAuthApp0000")).toBe(false);
  expect(appSlug("https://github.com/apps/my-app/")).toBe("my-app");
  expect(appSlug("https://github.com/settings/apps/my-app")).toBeUndefined();
});

/* ── The login Git saved on this computer ───────────────────────────────── */

const COMPUTER_TOKEN = "gho_fakeComputerToken01";

/** A GitHub that knows this computer's token and lists the account's own repositories. */
function computerGitHub() {
  const seen: { url: string; authorization: string | null }[] = [];
  const send = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push({ url: url.href, authorization: new Headers(init.headers).get("authorization") });
    if (url.pathname === "/user") return Response.json({ login: "octocat" });
    if (url.pathname === "/user/repos") return Response.json([{ full_name: "octocat/mine", private: true, pushed_at: "2026-02-01T00:00:00Z" }]);
    return new Response("not found", { status: 404 });
  };
  return { seen, send };
}

test("this computer's login is used only when asked, is never written down, and disconnecting forgets it", async () => {
  const fake = computerGitHub();
  let asked = 0;
  const { home, workspace } = await start({ github: { send: fake.send, login: async () => { asked++; return COMPUTER_TOKEN; } } });
  // Off until the person asks: reading the status does not even ask Git.
  expect((await workspace.github.status()).connected).toBe(false);
  expect(asked).toBe(0);
  expect(fake.seen).toHaveLength(0);

  const status = await workspace.github.connectFromComputer();
  expect(status).toMatchObject({ connected: true, source: "computer", login: "octocat" });
  const list = await workspace.github.repositories();
  expect(list.repositories.map(item => item.fullName)).toEqual(["octocat/mine"]);
  expect(fake.seen.every(request => request.authorization === `Bearer ${COMPUTER_TOKEN}`)).toBe(true);
  expect((await everyFile(home)).filter(file => file.text.includes(COMPUTER_TOKEN))).toEqual([]);

  const after = await workspace.github.disconnect();
  expect(after.connected).toBe(false);
  expect(after.source).toBeUndefined();
});

test("without a saved login on this computer, nothing is connected and nothing is sent", async () => {
  const fake = computerGitHub();
  const { workspace } = await start({ github: { send: fake.send, login: async () => undefined } });
  await expect(workspace.github.connectFromComputer()).rejects.toBeInstanceOf(GitHubError);
  expect((await workspace.github.status()).connected).toBe(false);
  expect(fake.seen).toHaveLength(0);
});

test("the Assistant connects and scans a repository only from a card", async () => {
  const fake = computerGitHub();
  const { workspace } = await start({ github: { send: fake.send, login: async () => COMPUTER_TOKEN } });
  const actions = (workspace as unknown as { chats: { deps: { actions: ChatActions } } }).chats.deps.actions;
  await expect(runChatTool(actions, "connect_github", { method: "this_computer" })).rejects.toThrow("Run / Cancel card");
  const card = await prepareCard(actions, "connect_github", { method: "this_computer" });
  expect(card.detail.join(" ")).toContain("can usually change your repositories");
  expect((await workspace.github.status()).connected).toBe(false);
  expect((await performCard(actions, card)).result).toBe("Connected GitHub as octocat with this computer's login.");
  expect((await runChatTool(actions, "list_github_repositories", { query: "mine", limit: 10 })).result).toMatchObject({ total: 1 });
  await expect(runChatTool(actions, "scan_github_repository", { repository: "octocat/mine" })).rejects.toThrow("Run / Cancel card");
  await expect(prepareCard(actions, "scan_github_repository", { repository: "https://gitlab.com/a/b" })).rejects.toThrow("owner/name");
  expect((await prepareCard(actions, "scan_github_repository", { repository: "octocat/mine" })).detail.join(" ")).toContain("Source excerpts are sent to");
});
