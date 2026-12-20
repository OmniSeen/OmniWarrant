import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { version as appVersion } from "../package.json";
import { signArchive } from "../scripts/release-signing";
import { REPLACED_SUFFIX, removeReplacedExecutable, signedMessage } from "../src/core/updates";
import { RELEASE_KEYS, RELEASE_REPOSITORY } from "../src/shared/identity";
import { needsPowerShell, needsWindows, powershell } from "./windows";
import { makeZip } from "./zip-fixture";

// install.ps1 is the script Windows users run to install OmniWarrant. These tests run the real script with Windows PowerShell
// (powershell.exe, the oldest one it has to work in) and stand in for the network only: a function named Invoke-WebRequest, which
// PowerShell prefers to its own command, serves the files of a fake release and records every address asked for. The signature
// is checked by the script's own Ed25519 code, which has no outside tool to lean on, so the tests also compare it with Node's.
//
// A run takes a few seconds, because PowerShell compiles that code each time it starts, so what can be checked without a whole
// installation (the check itself, the PATH logic) is checked in one PowerShell that loads the script's functions and nothing else.
const roots: string[] = [];
const installer = resolve(import.meta.dir, "../install.ps1");
// A made-up release repository: the shipped installer names none until OmniWarrant publishes a release.
const repository = "example-owner/example-repo";
const NOTICES = ["LICENSE", "THIRD_PARTY_NOTICES.md", "BUN-LICENSE.md", "FONT-LICENSE.txt", "DEPENDENCY-LICENSES.txt"];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))); });

function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}
const release = makeKey();
const stranger = makeKey();

async function folder(prefix: string): Promise<string> {
  // The long form of the name: PowerShell writes paths that way, and the short one (UTILIS~1) is not what it would print.
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

/** A copy of the installer with the places it is set up in replaced: the release repository and the release keys (empty means none, as shipped). */
async function installerWith(root: string, settings: { repository: string; keys: string }) {
  let text = await readFile(installer, "utf8");
  for (const [variable, value] of [["ReleaseRepository", settings.repository], ["ReleaseKeys", settings.keys]] as const) {
    const line = new RegExp(`^\\$${variable} = '.*'$`, "m");
    expect(text).toMatch(line);
    text = text.replace(line, () => `$${variable} = '${value}'`);
  }
  const copy = join(root, `install-${settings.repository ? "set" : "empty"}.ps1`);
  await writeFile(copy, text);
  return copy;
}

interface Result { code: number; out: string; err: string }
async function runPowerShell(args: string[], env: Record<string, string | undefined>): Promise<Result> {
  // A variable given as undefined is left out of the environment, as the processor variables are on a system that has none.
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...process.env, ...env })) if (value !== undefined) merged[name] = value;
  const child = Bun.spawn([powershell!, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { env: merged, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, out, err };
}

/**
 * One PowerShell that stays up for the whole file, so that the signature check is compiled once instead of in every run. It is sent
 * one request per line and answers one line each: either to run the installer (a real script file, with real parameters, in a scope of
 * its own, as a command line would) or to run a few lines against the functions the script defines. What the script wrote, on the
 * screen and as errors, and the exit code it ended with, come back. Two tests below use a PowerShell of their own instead, for the
 * run of a script that starts from nothing.
 */
const server = `param([string]$Installer)
$ErrorActionPreference = 'Stop'
. $Installer
$global:Fixtures = ''
function Invoke-WebRequest {
    param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing, [int]$MaximumRedirection, [int]$TimeoutSec)
    Add-Content -LiteralPath (Join-Path $global:Fixtures 'urls.log') -Value $Uri
    $source = Join-Path $global:Fixtures $Uri.Substring($Uri.LastIndexOf('/') + 1)
    if ($env:TEST_DOWNLOAD_FAIL -or -not (Test-Path -LiteralPath $source)) { throw 'The remote server returned an error: (404) Not Found.' }
    Copy-Item -LiteralPath $source -Destination $OutFile
}
$stdin = [Console]::In
$stdout = [Console]::Out
$savedError = [Console]::Error
$touched = @{}
while ($true) {
    $line = $stdin.ReadLine()
    if ($null -eq $line) { break }
    $result = [ordered]@{ code = 0; out = ''; err = '' }
    try {
        $request = $line | ConvertFrom-Json
        foreach ($name in @($touched.Keys)) {
            if ($null -eq $touched[$name]) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue } else { Set-Item "Env:$name" $touched[$name] }
        }
        $touched = @{}
        foreach ($property in $request.env.PSObject.Properties) {
            $name = $property.Name
            if (-not $touched.ContainsKey($name)) { $touched[$name] = [Environment]::GetEnvironmentVariable($name) }
            if ($null -eq $property.Value) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue } else { Set-Item "Env:$name" ([string]$property.Value) }
        }
        $errors = New-Object System.IO.StringWriter
        [Console]::SetError($errors)
        $global:LASTEXITCODE = 0
        if ($request.kind -eq 'install') {
            $global:Fixtures = $request.fixtures
            $arguments = @{}
            foreach ($property in $request.params.PSObject.Properties) { $arguments[$property.Name] = $property.Value }
            $text = & $request.installer @arguments 6>&1 | Out-String
            $result.code = $global:LASTEXITCODE
        } else {
            $text = & ([scriptblock]::Create($request.script)) 6>&1 | Out-String
        }
        $result.out = $text
        $result.err = $errors.ToString()
    } catch {
        $result.code = 1
        $result.err = 'harness: ' + $_.Exception.Message
    } finally { [Console]::SetError($savedError) }
    $stdout.WriteLine(($result | ConvertTo-Json -Compress))
    $stdout.Flush()
}
`;

class Session {
  private child?: Bun.Subprocess<"pipe", "pipe", "pipe">;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private pending = "";
  private root?: string;

  private async start(): Promise<void> {
    this.root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-installer-win-session-")));
    const script = join(this.root, "server.ps1");
    await writeFile(script, server);
    const merged: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) if (value !== undefined) merged[name] = value;
    this.child = Bun.spawn([powershell!, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Installer", installer], { env: merged, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    this.reader = this.child.stdout.getReader();
    // What the PowerShell itself says on stderr is read as it comes, so that it can never fill the pipe and stop; it is shown if a request gets no answer.
    void (async () => { const text = new Response(this.child!.stderr).text(); this.problems = await text.catch(() => ""); })();
  }
  problems = "";

  /** Sends one request and waits for the answer: a line of JSON. Escapes everything that is not ASCII, so that no code page can change it. */
  async ask(request: object, timeoutMs = 120_000): Promise<Result> {
    if (!this.child) await this.start();
    const line = JSON.stringify(request).replace(/[\u0080-\uffff]/g, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
    this.child!.stdin.write(`${line}\n`);
    await this.child!.stdin.flush();
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const end = this.pending.indexOf("\n");
      if (end >= 0) {
        const answer = this.pending.slice(0, end);
        this.pending = this.pending.slice(end + 1);
        const parsed = JSON.parse(answer) as { code: number; out: string; err: string };
        return { code: parsed.code, out: parsed.out.replace(/\r\n/g, "\n"), err: parsed.err.replace(/\r\n/g, "\n") };
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`The PowerShell did not answer in time. ${this.problems}`);
      const next = await Promise.race([this.reader!.read(), Bun.sleep(left).then(() => undefined)]);
      if (next === undefined) throw new Error(`The PowerShell did not answer in time. ${this.problems}`);
      if (next.done) throw new Error(`The PowerShell stopped. ${this.problems}`);
      this.pending += new TextDecoder().decode(next.value, { stream: true });
    }
  }

  async stop(): Promise<void> {
    if (!this.child) return;
    try { this.child.stdin.end(); } catch { /* already closed */ }
    await Promise.race([this.child.exited, Bun.sleep(5000)]);
    this.child.kill();
    if (this.root) await rm(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
const session = new Session();
afterAll(async () => { await session.stop(); });

// The same stand-in for the network, for a PowerShell that runs one installation and ends: it serves a file of the fixtures folder by the
// last part of the address, and writes down every address.
const harness = `param([string]$Installer, [string]$Fixtures, [string]$ParamsFile)
$ErrorActionPreference = 'Stop'
function Invoke-WebRequest {
    param([string]$Uri, [string]$OutFile, [switch]$UseBasicParsing, [int]$MaximumRedirection, [int]$TimeoutSec)
    Add-Content -LiteralPath (Join-Path $Fixtures 'urls.log') -Value $Uri
    $source = Join-Path $Fixtures $Uri.Substring($Uri.LastIndexOf('/') + 1)
    if ($env:TEST_DOWNLOAD_FAIL -or -not (Test-Path -LiteralPath $source)) { throw 'The remote server returned an error: (404) Not Found.' }
    Copy-Item -LiteralPath $source -Destination $OutFile
}
$arguments = @{}
(Get-Content -LiteralPath $ParamsFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $arguments[$_.Name] = $_.Value }
& $Installer @arguments
exit $LASTEXITCODE
`;

interface FixtureOptions { keys?: string; arch?: "x64" | "arm64" }
/** A fake release of 2.1.1 for both processors, signed with the same code that signs a real one, and a way to run the installer against it. */
async function fixture(options: FixtureOptions = {}) {
  const { keys = release.publicKey } = options;
  const root = await folder("omniwarrant-installer-win-");
  const fixtures = join(root, "fixtures"), home = join(root, "local app data"), target = join(root, "install dir with spaces");
  await mkdir(fixtures); await mkdir(home);
  const installerCopy = await installerWith(root, { repository, keys });
  const harnessPath = join(root, "harness.ps1");
  await writeFile(harnessPath, harness);
  const names = { x64: "omniwarrant-2.1.1-windows-x64", arm64: "omniwarrant-2.1.1-windows-arm64" };
  const digests = { x64: "", arm64: "" };
  /** Packs the folder of a processor's release, with this program in it (none leaves it out), and publishes the archive and its checksum. */
  async function pack(arch: "x64" | "arm64", program: string | undefined) {
    const name = names[arch];
    const entries = NOTICES.map(notice => ({ name: `${name}/${notice}`, data: Buffer.from("license fixture\n") }));
    if (program !== undefined) entries.unshift({ name: `${name}/omniwarrant.exe`, data: Buffer.from(program) });
    await publish(arch, makeZip(entries, { backslash: true }));
  }
  async function publish(arch: "x64" | "arm64", bytes: Uint8Array) {
    await writeFile(join(fixtures, `${names[arch]}.zip`), bytes);
    digests[arch] = createHash("sha256").update(bytes).digest("hex");
    await writeFile(join(fixtures, `${names[arch]}.zip.sha256`), `${digests[arch]}  ${names[arch]}.zip\n`);
  }
  for (const arch of ["x64", "arm64"] as const) {
    await pack(arch, `fixture ${arch} program; must not be run by installer\n`);
    await signArchive(fixtures, `${names[arch]}.zip`, release.privateKey, [release.publicKey]);
  }
  const base = { LOCALAPPDATA: home, TEST_DOWNLOAD_FAIL: "", PROCESSOR_ARCHITECTURE: "AMD64", PROCESSOR_ARCHITEW6432: undefined as string | undefined };
  let counter = 0;
  /**
   * Runs the installer against this release and gives back what it printed, what it said as errors and the code it ended with. It is
   * the script's own file with its own parameters, in the PowerShell that stays up; `fresh` starts a PowerShell of its own for it.
   */
  async function run(parameters: Record<string, string | boolean> = {}, env: Record<string, string | undefined> = {}, withTarget = true, fresh = false): Promise<Result> {
    const given = { NoPath: true, ...(withTarget ? { InstallDir: target } : {}), ...parameters };
    const variables = { ...base, ...env };
    if (!fresh) {
      const overlay = Object.fromEntries(Object.entries(variables).map(([name, value]) => [name, value ?? null]));
      return session.ask({ kind: "install", installer: installerCopy, fixtures, params: given, env: overlay });
    }
    const file = join(root, `parameters-${++counter}.json`);
    await writeFile(file, JSON.stringify(given));
    return runPowerShell(["-File", harnessPath, "-Installer", installerCopy, "-Fixtures", fixtures, "-ParamsFile", file], variables);
  }
  const signaturePath = (arch: "x64" | "arm64" = "x64") => join(fixtures, `${names[arch]}.zip.sig`);
  return {
    root, fixtures, home, target, names, run,
    /** What was asked of the network, in order, or nothing if no download was attempted. */
    async urls() { return (await readFile(join(fixtures, "urls.log"), "utf8").catch(() => "")).split(/\r?\n/).filter(Boolean); },
    pack, publish, signaturePath,
    /** Replaces the signature with one `key` makes of this archive's name and contents, or of the name and digest given. */
    async signWith(key: KeyObject, signed: { archive?: string; sha256?: string } = {}, arch: "x64" | "arm64" = "x64") {
      const text = sign(null, signedMessage(signed.archive ?? `${names[arch]}.zip`, signed.sha256 ?? digests[arch]), key).toString("base64");
      await writeFile(signaturePath(arch), `${text}\n`);
    },
    async writeSignature(text: string, arch: "x64" | "arm64" = "x64") { await writeFile(signaturePath(arch), text); },
    async writeChecksum(text: string, arch: "x64" | "arm64" = "x64") { await writeFile(join(fixtures, `${names[arch]}.zip.sha256`), text); },
    async unsign(arch: "x64" | "arm64" = "x64") { await rm(signaturePath(arch), { force: true }); },
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Nothing was installed: no installation folder, so no program and no licenses. */
async function expectNothingInstalled(f: Fixture) {
  expect(await stat(f.target).catch(() => undefined)).toBeUndefined();
}

needsPowerShell("the installer checks the checksum and the signature, then installs the x64 release without running it", async () => {
  const f = await fixture();
  // A PowerShell of its own, started from nothing: the run a person makes.
  const result = await f.run({}, {}, true, true);
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  expect(await readFile(join(f.target, "omniwarrant.exe"), "utf8")).toBe("fixture x64 program; must not be run by installer\n");
  for (const notice of NOTICES) expect(await readFile(join(f.target, "omniwarrant-licenses", notice), "utf8"), notice).toBe("license fixture\n");
  // Nothing else is left beside the program: no staged file, no copy of the old one.
  expect((await readdir(f.target)).sort()).toEqual(["omniwarrant-licenses", "omniwarrant.exe"]);
  const base = `https://github.com/${repository}/releases/download/v2.1.1/omniwarrant-2.1.1-windows-x64.zip`;
  const urls = await f.urls();
  // The archive, its checksum and its signature, and nothing else, from the one repository.
  expect(urls).toEqual([base, `${base}.sha256`, `${base}.sig`]);
  expect(result.out).toContain("Checked the SHA-256 and the OmniWarrant signature of omniwarrant-2.1.1-windows-x64.zip.");
  expect(result.out).toContain(`Installed OmniWarrant 2.1.1 to ${join(f.target, "omniwarrant.exe")}`);
  // Without -NoPath it says where to put the folder; with it nothing was changed.
  expect(result.out).toContain(`Add this folder to your PATH to run it by name: ${f.target}`);
  expect(result.out).toContain("License notices are in omniwarrant-licenses");
}, 120_000);

needsPowerShell("the installer picks the release for the processor, and a 32-bit PowerShell on a 64-bit Windows still gets the x64 one", async () => {
  const f = await fixture();
  expect((await f.run({}, { PROCESSOR_ARCHITECTURE: "ARM64" })).code).toBe(0);
  expect(await readFile(join(f.target, "omniwarrant.exe"), "utf8")).toContain("fixture arm64 program");
  expect((await f.urls())[0]).toBe(`https://github.com/${repository}/releases/download/v2.1.1/omniwarrant-2.1.1-windows-arm64.zip`);
  const g = await fixture();
  expect((await g.run({}, { PROCESSOR_ARCHITECTURE: "x86", PROCESSOR_ARCHITEW6432: "AMD64" })).code).toBe(0);
  expect(await readFile(join(g.target, "omniwarrant.exe"), "utf8")).toContain("fixture x64 program");
}, 120_000);

needsPowerShell("the installer refuses a processor it has no release for, and a system that is not Windows, before it downloads anything", async () => {
  const f = await fixture();
  const refused = await f.run({}, { PROCESSOR_ARCHITECTURE: "x86" });
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("Unsupported processor");
  const elsewhere = await f.run({}, { PROCESSOR_ARCHITECTURE: undefined });
  expect(elsewhere.code).not.toBe(0);
  expect(elsewhere.err).toContain("This installer is for Windows. On macOS and Linux use install.sh.");
  expect(await f.urls()).toEqual([]);
  await expectNothingInstalled(f);
}, 120_000);

needsPowerShell("the installer says that nothing was downloaded, and downloads nothing, while no release repository or key is built into it", async () => {
  const root = await folder("omniwarrant-installer-win-empty-");
  const harnessPath = join(root, "harness.ps1");
  await writeFile(harnessPath, harness);
  const fixtures = join(root, "fixtures");
  await mkdir(fixtures);
  const attempt = async (settings: { repository: string; keys: string }, parameters: Record<string, string | boolean> = {}) => {
    const copy = await installerWith(root, settings);
    const file = join(root, "parameters.json");
    await writeFile(file, JSON.stringify({ NoPath: true, InstallDir: join(root, "bin"), ...parameters }));
    return runPowerShell(["-File", harnessPath, "-Installer", copy, "-Fixtures", fixtures, "-ParamsFile", file], { PROCESSOR_ARCHITECTURE: "AMD64" });
  };
  const noRepository = await attempt({ repository: "", keys: release.publicKey });
  expect(noRepository.code).not.toBe(0);
  expect(noRepository.err).toContain("No release has been published yet");
  expect(noRepository.err).toContain("nothing was downloaded");
  const noKey = await attempt({ repository, keys: "" });
  expect(noKey.code).not.toBe(0);
  expect(noKey.err).toContain("no OmniWarrant release signing key");
  expect(noKey.err).toContain("nothing was downloaded");
  // A version or a folder does not change that.
  expect((await attempt({ repository: "", keys: "" }, { Version: "2.1.1" })).err).toContain("No release has been published yet");
  expect(await stat(join(root, "bin")).catch(() => undefined)).toBeUndefined();
  expect(await stat(join(fixtures, "urls.log")).catch(() => undefined)).toBeUndefined();
}, 120_000);

needsPowerShell("the installer refuses a built-in key that is not an Ed25519 public key, before it downloads anything", async () => {
  const other = (type: "rsa" | "x25519") => (type === "rsa" ? generateKeyPairSync("rsa", { modulusLength: 2048 }) : generateKeyPairSync("x25519"))
    .publicKey.export({ type: "spki", format: "der" }).toString("base64");
  // Not a key at all, a key of another kind (RSA, and X25519, which looks like Ed25519 but is not), and a good key kept company by a bad one.
  for (const keys of ["not-a-key", other("rsa"), other("x25519"), `${release.publicKey} not-a-key`, `${release.publicKey.slice(0, -4)}=`]) {
    const f = await fixture({ keys });
    const refused = await f.run();
    expect(refused.code, keys).not.toBe(0);
    expect(refused.err, keys).toContain("not an Ed25519 public key");
    expect(await f.urls(), keys).toEqual([]);
    await expectNothingInstalled(f);
  }
}, 120_000);

needsPowerShell("the installer accepts only a stable version of 2 or newer, a v in front, and an absolute folder", async () => {
  const f = await fixture();
  for (const bad of ["../../evil", "2.1.0\n3.0.0", "0.2.4", "1.9.9", "2.1", "2.1.1-beta.1", "2.1.1 ", "latest"]) {
    const refused = await f.run({ Version: bad });
    expect(refused.code, JSON.stringify(bad)).not.toBe(0);
    expect(refused.err, JSON.stringify(bad)).toContain("Use a stable version such as 2.1.1");
  }
  const relative = await f.run({ InstallDir: "bin" });
  expect(relative.code).not.toBe(0);
  expect(relative.err).toContain("-InstallDir must be an absolute path");
  expect(await f.urls()).toEqual([]);
  await expectNothingInstalled(f);
  // "v2.1.1" is 2.1.1.
  expect((await f.run({ Version: "v2.1.1" })).code).toBe(0);
}, 120_000);

needsPowerShell("the installer installs into a folder of the user's own when none is named", async () => {
  const f = await fixture();
  const result = await f.run({}, {}, false);
  expect(result.code, result.err).toBe(0);
  expect(await readFile(join(f.home, "Programs", "OmniWarrant", "omniwarrant.exe"), "utf8")).toContain("fixture x64 program");
}, 120_000);

needsPowerShell("the installer preserves an existing installation after a bad checksum or a failed download", async () => {
  const f = await fixture();
  await mkdir(f.target);
  const program = join(f.target, "omniwarrant.exe");
  await writeFile(program, "existing");
  await f.writeChecksum(`${"0".repeat(64)}  ${f.names.x64}.zip\n`);
  const mismatch = await f.run();
  expect(mismatch.code).not.toBe(0);
  expect(mismatch.err).toContain("Checksum mismatch");
  expect(await readFile(program, "utf8")).toBe("existing");
  const missing = await f.run({}, { TEST_DOWNLOAD_FAIL: "1" });
  expect(missing.code).not.toBe(0);
  expect(missing.err).toContain("Draft releases are not installable");
  expect(await readFile(program, "utf8")).toBe("existing");
  expect(await readdir(f.target)).toEqual(["omniwarrant.exe"]);
}, 120_000);

needsPowerShell("the installer refuses a checksum file that is not one checksum of the archive it downloaded", async () => {
  const f = await fixture();
  const good = "a".repeat(64);
  for (const [what, text] of [
    ["another file's name", `${good}  unrelated.zip\n`],
    ["no name", `${good}\n`],
    ["two lines", `${good}  ${f.names.x64}.zip\n${good}  ${f.names.x64}.zip\n`],
    ["capital letters", `${"A".repeat(64)}  ${f.names.x64}.zip\n`],
    ["a page that says not found", "<html><body>Not Found</body></html>\n"],
  ] as const) {
    await f.writeChecksum(text);
    const refused = await f.run();
    expect(refused.code, what).not.toBe(0);
    expect(refused.err, what).toContain("Invalid release checksum file");
    await expectNothingInstalled(f);
  }
}, 120_000);

needsPowerShell("the installer refuses a release that has no signature, and installs nothing", async () => {
  const f = await fixture();
  await f.unsign();
  await mkdir(f.target);
  const program = join(f.target, "omniwarrant.exe");
  await writeFile(program, "existing");
  const refused = await f.run();
  expect(refused.code).not.toBe(0);
  expect(refused.err).toContain("has no OmniWarrant signature");
  expect(refused.err).toContain(`${f.names.x64}.zip.sig could not be downloaded`);
  expect(refused.err).toContain("never installed");
  expect(refused.out).not.toContain("Installed OmniWarrant");
  expect(await readFile(program, "utf8")).toBe("existing");
  expect(await stat(join(f.target, "omniwarrant-licenses")).catch(() => undefined)).toBeUndefined();
  // It asked for the signature only after the checksum had been fetched and had matched.
  const base = `https://github.com/${repository}/releases/download/v2.1.1/${f.names.x64}.zip`;
  expect(await f.urls()).toEqual([base, `${base}.sha256`, `${base}.sig`]);
}, 120_000);

needsPowerShell("the installer refuses a signature made by a key that is not built into it, or made for another archive or other contents", async () => {
  const f = await fixture();
  const refusals: [string, () => Promise<void>][] = [
    ["a stranger's signature", () => f.signWith(stranger.privateKey)],
    ["a signature of the other processor's archive", () => f.signWith(release.privateKey, { archive: `${f.names.arm64}.zip` })],
    ["a signature of the tar.gz of the same release", () => f.signWith(release.privateKey, { archive: `${f.names.x64}.tar.gz` })],
    ["a signature of another version", () => f.signWith(release.privateKey, { archive: "omniwarrant-2.1.0-windows-x64.zip" })],
    ["a signature of other contents", () => f.signWith(release.privateKey, { sha256: "0".repeat(64) })],
  ];
  for (const [what, prepare] of refusals) {
    await prepare();
    const refused = await f.run();
    expect(refused.code, what).not.toBe(0);
    expect(refused.err, what).toContain("not signed by OmniWarrant");
    expect(refused.err, what).toContain("nothing was installed");
    expect(refused.out, what).not.toContain("Checked the SHA-256");
    await expectNothingInstalled(f);
  }
  // The genuine signature of the same release still passes, so the refusals above were about what was signed.
  await f.signWith(release.privateKey);
  expect((await f.run()).code).toBe(0);
}, 180_000);

needsPowerShell("the installer refuses an archive changed after it was signed, though the checksum beside it was changed to match, and unpacks nothing before it has checked", async () => {
  const f = await fixture();
  // Whoever can replace the archive can replace its checksum: the signature is what they cannot make.
  await f.pack("x64", "tampered program\n");
  const tampered = await f.run();
  expect(tampered.code).not.toBe(0);
  expect(tampered.err).toContain("not signed by OmniWarrant");
  await expectNothingInstalled(f);
  // Not even an archive: if anything were unpacked first, that is what would have failed.
  await f.publish("x64", Buffer.from("this is not an archive\n"));
  const garbage = await f.run();
  expect(garbage.code).not.toBe(0);
  expect(garbage.err).toContain("not signed by OmniWarrant");
  expect(garbage.err).not.toContain("missing");
  await expectNothingInstalled(f);
}, 120_000);

needsPowerShell("the installer refuses a signature file that is not one signature on one line", async () => {
  const f = await fixture();
  const genuine = (await readFile(f.signaturePath(), "utf8")).trim();
  const bad: [string, string][] = [
    ["an empty file", ""],
    ["words", "this is not a signature\n"],
    ["a signature with something after it", `${genuine} and more\n`],
    ["two signatures", `${genuine}\n${genuine}\n`],
    ["a signature of the right length that is not base64", `${"!".repeat(86)}==\n`],
  ];
  for (const [what, text] of bad) {
    await f.writeSignature(text);
    const refused = await f.run();
    expect(refused.code, what).not.toBe(0);
    expect(refused.err, what).toContain("Invalid release signature file");
    await expectNothingInstalled(f);
  }
  // The signature itself was good: with it back, the same fixture installs. (A final blank line and Windows line endings are fine.)
  await f.writeSignature(`${genuine}\r\n`);
  expect((await f.run()).code).toBe(0);
}, 180_000);

needsPowerShell("the installer refuses a signed release whose archive has no program or no license notice", async () => {
  const f = await fixture();
  const entries = (skip: string) => [...["omniwarrant.exe", ...NOTICES].filter(file => file !== skip).map(file => ({ name: `${f.names.x64}/${file}`, data: Buffer.from("x\n") }))];
  for (const [skip, message] of [["omniwarrant.exe", "missing the executable"], ["BUN-LICENSE.md", "missing BUN-LICENSE.md"]] as const) {
    await f.publish("x64", makeZip(entries(skip)));
    await f.signWith(release.privateKey);
    const refused = await f.run();
    expect(refused.code, skip).not.toBe(0);
    expect(refused.err, skip).toContain(message);
    await expectNothingInstalled(f);
  }
}, 120_000);

needsPowerShell("the installer accepts a release signed by any one of the keys built into it", async () => {
  const f = await fixture({ keys: `${stranger.publicKey} ${release.publicKey}` });
  expect((await f.run()).code).toBe(0);
  // Signed by a key that is not in the list, it is still refused.
  const g = await fixture({ keys: `${stranger.publicKey} ${release.publicKey}` });
  await g.signWith(makeKey().privateKey);
  expect((await g.run()).err).toContain("not signed by OmniWarrant");
}, 120_000);

// A program that is running cannot be overwritten or deleted on Windows, but it can be renamed. An installation over a copy that
// is running (the dashboard is open) must still work, as an update from inside the app does.
needsWindows("an installation over a program that is running replaces it, and what was renamed aside is deleted once it has stopped", async () => {
  const f = await fixture();
  await mkdir(f.target);
  const program = join(f.target, "omniwarrant.exe");
  await copyFile(process.execPath, program);
  const running = Bun.spawn([program, "-e", "setTimeout(() => {}, 60000)"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  try {
    await Bun.sleep(500);
    await expect(writeFile(program, "overwritten")).rejects.toThrow();
    const installed = await f.run();
    expect(installed.err).toBe("");
    expect(installed.code).toBe(0);
    expect(await readFile(program, "utf8")).toBe("fixture x64 program; must not be run by installer\n");
    // The running copy is still there under the name the program itself deletes at its next start.
    const aside = `${program}${REPLACED_SUFFIX}`;
    expect((await stat(aside)).size).toBeGreaterThan(1_000_000);
    expect((await readdir(f.target)).sort()).toEqual(["omniwarrant-licenses", "omniwarrant.exe", `omniwarrant.exe${REPLACED_SUFFIX}`]);
    running.kill();
    await running.exited;
    expect(await removeReplacedExecutable({ execPath: program, standalone: true, platform: "win32", attempts: 5, delayMs: 100, sleep: ms => Bun.sleep(ms) })).toBe(true);
    expect((await readdir(f.target)).sort()).toEqual(["omniwarrant-licenses", "omniwarrant.exe"]);
  } finally { running.kill(); await running.exited; }
}, 120_000);

// What follows calls the script's functions in the PowerShell that stays up, which loaded the script without running it.
async function callFunctions(script: string): Promise<Result> {
  return session.ask({ kind: "eval", script, env: {} });
}

/** A signature check to run in PowerShell: the key (base64 DER), the message and the signature (both base64) and what is expected. */
interface Case { what: string; key: string; message: string; signature: string; expected: boolean }
const der = (key: KeyObject) => createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
/** An Ed25519 key made from a 32-byte seed, as RFC 8032 writes its test keys. */
const fromSeed = (seed: string) => createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
const ORDER = (1n << 252n) + 27742317777372353535851937790883648493n;

needsPowerShell("the installer's own signature check agrees with OpenSSL's: it accepts what a key signed, and nothing else", async () => {
  const cases: Case[] = [];
  const add = (what: string, key: KeyObject, message: Uint8Array, signature: Uint8Array, expected: boolean) =>
    cases.push({ what, key: der(key), message: Buffer.from(message).toString("base64"), signature: Buffer.from(signature).toString("base64"), expected });
  // Tests 1 and 2 of RFC 8032 section 7.1: their public keys are the ones the RFC prints, and what they sign is checked as any other.
  const first = fromSeed("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
  const second = fromSeed("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
  expect(createPublicKey(first).export({ type: "spki", format: "der" }).subarray(12).toString("hex")).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
  expect(createPublicKey(second).export({ type: "spki", format: "der" }).subarray(12).toString("hex")).toBe("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
  add("RFC 8032 test 1: the empty message", first, Buffer.alloc(0), sign(null, Buffer.alloc(0), first), true);
  add("RFC 8032 test 2: the message r", second, Buffer.from("r"), sign(null, Buffer.from("r"), second), true);
  expect(sign(null, Buffer.alloc(0), first).toString("hex")).toBe("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
  // Keys and messages of several sizes: what is signed is accepted, and a change to the message, either half of the signature or the key is not.
  for (const length of [1, 63, 64, 65, 1000]) {
    const pair = makeKey();
    const message = randomBytes(length);
    const good = sign(null, message, pair.privateKey);
    add(`a good signature of ${length} bytes`, pair.privateKey, message, good, true);
    const flipped = Buffer.from(message);
    flipped[length - 1] = flipped[length - 1]! ^ 1;
    add(`one bit of the ${length}-byte message changed`, pair.privateKey, flipped, good, false);
    const r = Buffer.from(good); r[0] = r[0]! ^ 0x10;
    add(`one bit of R changed (${length})`, pair.privateKey, message, r, false);
    const s = Buffer.from(good); s[40] = s[40]! ^ 0x01;
    add(`one bit of S changed (${length})`, pair.privateKey, message, s, false);
    add(`another key (${length})`, stranger.privateKey, message, good, false);
    // S + the group order is the same signature to the equation, and is refused as malleable.
    const bigS = BigInt(`0x${Buffer.from(good.subarray(32)).reverse().toString("hex")}`) + ORDER;
    if (bigS < 1n << 256n) {
      const malleable = Buffer.concat([good.subarray(0, 32), Buffer.from(bigS.toString(16).padStart(64, "0"), "hex").reverse()]);
      add(`S plus the group order (${length})`, pair.privateKey, message, malleable, false);
    }
  }
  add("a signature of zeroes", first, Buffer.from("r"), Buffer.alloc(64), false);
  add("a signature of ones", first, Buffer.from("r"), Buffer.alloc(64, 0xff), false);
  add("a short signature", first, Buffer.from("r"), sign(null, Buffer.from("r"), second).subarray(0, 63), false);
  add("a long signature", first, Buffer.from("r"), Buffer.concat([sign(null, Buffer.from("r"), second), Buffer.alloc(1)]), false);
  // The oracle: every case that is not about malleability is what OpenSSL says too.
  for (const item of cases) {
    if (item.what.startsWith("S plus")) continue;
    const key = createPublicKey({ key: Buffer.from(item.key, "base64"), format: "der", type: "spki" });
    const said = Buffer.from(item.signature, "base64").length === 64 && verify(null, Buffer.from(item.message, "base64"), key, Buffer.from(item.signature, "base64"));
    expect(said, `OpenSSL on ${item.what}`).toBe(item.expected);
  }
  const root = await folder("omniwarrant-installer-win-cases-");
  const file = join(root, "cases.json");
  await writeFile(file, JSON.stringify(cases));
  const result = await callFunctions(`
$cases = Get-Content -LiteralPath '${file.replaceAll("'", "''")}' -Raw | ConvertFrom-Json
$answers = foreach ($case in $cases) { [bool](Test-ReleaseSignature $case.key ([Convert]::FromBase64String($case.message)) $case.signature) }
ConvertTo-Json -InputObject @($answers) -Compress
"selftest=" + (Test-SignatureCheck)
`);
  expect(result.err).toBe("");
  const lines = result.out.trim().split(/\r?\n/);
  const answered = JSON.parse(lines[0]!) as boolean[];
  expect(answered).toHaveLength(cases.length);
  const wrong = cases.filter((item, index) => answered[index] !== item.expected).map(item => item.what);
  expect(wrong).toEqual([]);
  expect(lines[1]).toBe("selftest=True");
}, 180_000);

needsPowerShell("the folder is added to a PATH once, in any case, with the other entries as they were", async () => {
  const result = await callFunctions(`
$dir = 'C:\\Users\\me\\AppData\\Local\\Programs\\OmniWarrant'
$cases = @(
  @('', $dir),
  @('C:\\Windows;C:\\Tools', $dir),
  @('C:\\Windows;C:\\Tools;', $dir),
  @('C:\\Windows;;C:\\Tools', $dir),
  @('%USERPROFILE%\\bin;C:\\Tools', $dir),
  @(('C:\\Windows;' + $dir), ''),
  @(('C:\\Windows;' + $dir + '\\'), ''),
  @(('c:\\windows;' + $dir.ToUpper()), ''),
  @(('"' + $dir + '";C:\\Tools'), '')
)
foreach ($case in $cases) {
  $current = $case[0]
  $merged = Get-MergedPath $current $dir
  if ($null -eq $merged) { 'unchanged' } else { $merged }
}
`);
  expect(result.err).toBe("");
  const dir = "C:\\Users\\me\\AppData\\Local\\Programs\\OmniWarrant";
  expect(result.out.trim().split(/\r?\n/)).toEqual([
    dir,
    `C:\\Windows;C:\\Tools;${dir}`,
    `C:\\Windows;C:\\Tools;${dir}`,
    `C:\\Windows;C:\\Tools;${dir}`,
    `%USERPROFILE%\\bin;C:\\Tools;${dir}`,
    "unchanged", "unchanged", "unchanged", "unchanged",
  ]);
}, 120_000);

// This writes to the registry of the user who runs the tests, so it uses a variable of its own, and deletes it.
needsWindows("a folder is added to a user variable as the registry holds it, and only once", async () => {
  const name = `OMNIWARRANT_TEST_PATH_${randomBytes(6).toString("hex")}`;
  const registry = (action: string) => Bun.spawnSync(["reg.exe", ...action.split(" ")], { stdout: "pipe", stderr: "pipe" });
  const result = await callFunctions(`
$name = '${name}'
try {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $key.SetValue($name, '%USERPROFILE%\\bin;C:\\Tools', [Microsoft.Win32.RegistryValueKind]::ExpandString)
  $key.Dispose()
  "first=" + (Add-ToUserPath 'C:\\Programs\\OmniWarrant' $name)
  "second=" + (Add-ToUserPath 'C:\\Programs\\OmniWarrant\\' $name)
  $read = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
  "value=" + $read.GetValue($name, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  "kind=" + $read.GetValueKind($name)
  $read.Dispose()
} finally {
  $cleanup = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $cleanup.DeleteValue($name, $false)
  $cleanup.Dispose()
}
`);
  try {
    expect(result.err).toBe("");
    expect(result.out.trim().split(/\r?\n/)).toEqual(["first=True", "second=False", "value=%USERPROFILE%\\bin;C:\\Tools;C:\\Programs\\OmniWarrant", "kind=ExpandString"]);
  } finally {
    // The script deletes it itself; this makes sure nothing is left behind even if it stopped early.
    registry(`delete HKCU\\Environment /v ${name} /f`);
  }
  expect(registry(`query HKCU\\Environment /v ${name}`).exitCode).not.toBe(0);
}, 120_000);

test("install.ps1 names the same release repository and trusts the same release keys as the updater, or both name none", async () => {
  const text = await readFile(installer, "utf8");
  const repositoryNamed = /^\$ReleaseRepository = '(.*)'$/m.exec(text)?.[1];
  const keysNamed = /^\$ReleaseKeys = '(.*)'$/m.exec(text)?.[1];
  expect(repositoryNamed).toBeDefined();
  expect(keysNamed).toBeDefined();
  expect(repositoryNamed).toBe(RELEASE_REPOSITORY ?? "");
  // The installer keeps the keys as one text, separated by spaces: the same keys, whatever the order.
  expect(keysNamed!.split(" ").filter(Boolean).sort()).toEqual([...RELEASE_KEYS].sort());
});

test("the installers install the version of this checkout unless asked for another, and are plain ASCII", async () => {
  const text = await readFile(installer, "utf8");
  expect(/^\s*\[string\]\$Version = '([^']*)',$/m.exec(text)?.[1]).toBe(appVersion);
  const sh = await readFile(resolve(import.meta.dir, "../install.sh"), "utf8");
  expect(/^\s*version=(\S+)$/m.exec(sh)?.[1]).toBe(appVersion);
  // Windows PowerShell reads a script with no byte order mark in the system's code page: anything that is not ASCII could be misread.
  expect(/[^\x00-\x7f]/.test(text)).toBe(false);
  // The program must never be started by the installer, and Docker is never installed by it.
  expect(text).not.toMatch(/Start-Process|Invoke-Expression|\biex\b|winget|choco|msiexec/i);
});

test("the installer's self-test is the RFC 8032 test vector: the signature is good for its message and for no other", async () => {
  const text = await readFile(installer, "utf8");
  const key = /^\$SelftestKey = '(.*)'$/m.exec(text)?.[1];
  const signature = /^\$SelftestSignature = '(.*)'$/m.exec(text)?.[1];
  expect(key).toBeDefined();
  expect(signature).toBeDefined();
  const publicKey = createPublicKey({ key: Buffer.from(key!, "base64"), format: "der", type: "spki" });
  expect(publicKey.asymmetricKeyType).toBe("ed25519");
  expect(Buffer.from(key!, "base64").subarray(-32).toString("hex")).toBe("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
  expect(verify(null, Buffer.from("r"), publicKey, Buffer.from(signature!, "base64"))).toBe(true);
  expect(verify(null, Buffer.from("q"), publicKey, Buffer.from(signature!, "base64"))).toBe(false);
  // It is the one install.sh checks too.
  const sh = await readFile(resolve(import.meta.dir, "../install.sh"), "utf8");
  expect(/^selftest_key='(.*)'$/m.exec(sh)?.[1]).toBe(key);
  expect(/^selftest_signature='(.*)'$/m.exec(sh)?.[1]).toBe(signature);
});
