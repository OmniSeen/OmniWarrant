import { spawn } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, chmod, mkdir, mkdtemp, lstat, open, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { atomicJson, isMissing, privateDirectory, readRegular } from "./files";
import { standalone as builtStandalone } from "../server/embedded";
import { version as builtVersion } from "../../package.json";
import type { UpdateView } from "../shared/updates";
import { RELEASE_KEYS, RELEASE_REPOSITORY, releaseSource, type ReleaseSource } from "../shared/identity";
import { hostnameOf, isOutboundRefusal } from "../shared/outbound";
import type { Fetcher, Outbound } from "./outbound";
import { extractZipMember } from "./zip";

const NOTICES = ["LICENSE", "THIRD_PARTY_NOTICES.md", "BUN-LICENSE.md", "FONT-LICENSE.txt", "DEPENDENCY-LICENSES.txt"] as const;
// Where releases come from and which keys sign them are in src/shared/identity.ts, empty until the owner publishes
// a release. An update is installed only when one of those keys signed it, so a release changed by anyone else is
// refused even if its checksum was changed to match.
/** What a release signature covers: the archive's name, so one release cannot stand in for another, and its SHA-256. */
export const signedMessage = (archive: string, sha256: string) => Buffer.from(`${archive}\n${sha256}\n`);

/** True for an Ed25519 public key in base64 DER (SPKI) form. */
export function isReleaseKey(key: string): boolean {
  try { return createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }).asymmetricKeyType === "ed25519"; }
  catch { return false; }
}

/** The SHA-256 (hex) of a release key's DER bytes: what people compare to check they hold the same key. */
export const keyFingerprint = (key: string) => createHash("sha256").update(Buffer.from(key, "base64")).digest("hex");

/**
 * Whether the person has turned automatic checks on. They are off unless the setting says true, and
 * OMNIWARRANT_NO_UPDATE_CHECK=1 turns them off whatever the setting says. A check the person asks for always runs.
 */
export const automaticChecksOn = (setting: boolean | undefined, env: NodeJS.ProcessEnv = process.env): boolean =>
  env.OMNIWARRANT_NO_UPDATE_CHECK !== "1" && setting === true;

/** Whether this build knows where releases are published and holds a key that signs them. Without both it never asks anyone. */
export function updatesConfigured(repository: string | undefined = RELEASE_REPOSITORY, keys: readonly string[] = RELEASE_KEYS): boolean {
  try { return !!releaseSource(repository) && keys.some(isReleaseKey); } catch { return false; }
}

/** The key (base64 DER) among `keys` that signed this archive name and digest, or undefined when none of them did. */
export function signingKey(archive: string, sha256: string, signature: string, keys: readonly string[] = RELEASE_KEYS): string | undefined {
  if (!/^[A-Za-z0-9+/]{86}==$/.test(signature.trim())) return undefined;
  const bytes = Buffer.from(signature.trim(), "base64");
  return keys.find(key => {
    try { return verify(null, signedMessage(archive, sha256), createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }), bytes); }
    catch { return false; }
  });
}

/** True when one of the keys signed this archive name and digest. */
export function signedByOmniWarrant(archive: string, sha256: string, signature: string, keys: readonly string[] = RELEASE_KEYS): boolean {
  return signingKey(archive, sha256, signature, keys) !== undefined;
}

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const MAX_ARCHIVE_BYTES = 400 * 1024 * 1024;
const stable = /^(\d+)\.(\d+)\.(\d+)$/;
// The repository is saved with the answer: an answer is only reused for the repository it came from.
const cacheSchema = z.object({ checkedAt: z.string(), latest: z.string().regex(stable).optional(), repository: z.string().optional() }).strict();
// What an update leaves behind once it has checked a release's signature, for Settings to show as "Signed version": which version, the
// key (its fingerprint) whose signature held, the SHA-256 of the executable it installed, and when. The executable's digest ties the note
// to those bytes: an executable that was replaced afterwards is not the one that was checked, so it does not carry the label.
const installedSchema = z.object({
  version: z.string().regex(stable),
  key: z.string().regex(/^[0-9a-f]{64}$/),
  executable: z.string().regex(/^[0-9a-f]{64}$/),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/),
}).strict();

/** True when `candidate` is a later stable release than `current`. */
export function newer(candidate: string, current: string): boolean {
  const a = stable.exec(candidate), b = stable.exec(current);
  if (!a || !b) return false;
  for (let index = 1; index <= 3; index++) {
    const difference = Number(a[index]) - Number(b[index]);
    if (difference) return difference > 0;
  }
  return false;
}

/**
 * The release download for this machine, or undefined where none is published. Windows is called "windows" in the names of the
 * downloads, as in Bun's own build targets, not "win32" as Node calls it.
 */
export function releaseTarget(platform: string = process.platform, arch: string = process.arch): string | undefined {
  if (arch !== "arm64" && arch !== "x64") return undefined;
  if (platform === "win32") return `windows-${arch}`;
  if (platform === "darwin" || platform === "linux") return `${platform}-${arch}`;
  return undefined;
}

/**
 * The archive a release holds for a download target, and the executable inside it. Windows releases are a .zip (the kind of archive
 * Windows writes and opens itself) holding omniwarrant.exe; the others are a .tar.gz holding omniwarrant. The names are the ones
 * scripts/package-standalone.ts gives them (tests/updates.test.ts compares the two for every target).
 */
export function releaseArchive(version: string, target: string): { name: string; file: string; executable: string; zip: boolean } {
  const zip = target.startsWith("windows-");
  const name = `omniwarrant-${version}-${target}`;
  return { name, file: `${name}.${zip ? "zip" : "tar.gz"}`, executable: zip ? "omniwarrant.exe" : "omniwarrant", zip };
}

/** What an update on Windows renames the running program to: the new one takes its place, and this is deleted once nothing runs it. */
export const REPLACED_SUFFIX = ".old";
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
const COULD_NOT_REPLACE = "OmniWarrant could not replace its own program file. Close any other OmniWarrant window or terminal, then try again.";
const hasCode = (error: unknown, codes: ReadonlySet<string>) => !!error && typeof error === "object" && "code" in error && typeof error.code === "string" && codes.has(error.code);
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Runs a file operation that Windows refuses for a moment while something else holds the file (a virus scanner reading what was
 * just written, say). It tries again a few times, and any other error, or the last one, is the answer.
 */
export async function whileBusy<T>(operation: () => Promise<T>, options: { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const attempts = options.attempts ?? 12, delayMs = options.delayMs ?? 150, sleep = options.sleep ?? wait;
  for (let attempt = 1; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (attempt >= attempts || !hasCode(error, BUSY)) throw error;
      await sleep(delayMs);
    }
  }
}

/**
 * Puts the new program where the installed one is. Elsewhere that is one rename over it. Windows refuses to overwrite or delete
 * the file of a program that is running, which is this one, but it lets it be renamed: so the running program is renamed aside,
 * the new one takes its name, and the old one is deleted the next time OmniWarrant starts (removeReplacedExecutable). If the new one
 * cannot be put in place, the old one is put back.
 */
export async function replaceExecutable(executable: string, staged: string, moveAside: boolean): Promise<void> {
  if (!moveAside) return rename(staged, executable);
  const aside = `${executable}${REPLACED_SUFFIX}`;
  // Left by an earlier update: it can be deleted once the copy that was running then has stopped, and if it has not, the rename below says so.
  await rm(aside, { force: true }).catch(() => {});
  try { await whileBusy(() => rename(executable, aside)); }
  catch { throw new Error(COULD_NOT_REPLACE); }
  try { await whileBusy(() => rename(staged, executable)); }
  catch {
    await rename(aside, executable).catch(() => {});
    throw new Error(COULD_NOT_REPLACE);
  }
}

/**
 * Deletes the old program an update on Windows renamed aside. It cannot be deleted while the copy that was running is still
 * running, and that copy may take a moment to stop after it has started the new one, so this tries again for a while. It does
 * nothing for a copy that is not a release executable, and nothing where no update renames a program aside. It never keeps the
 * program alive and never throws.
 */
export async function removeReplacedExecutable(options: { execPath?: string; standalone?: boolean; platform?: string; attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<boolean> {
  if (!(options.standalone ?? builtStandalone) || (options.platform ?? process.platform) !== "win32") return false;
  const aside = `${options.execPath ?? process.execPath}${REPLACED_SUFFIX}`;
  const attempts = options.attempts ?? 15, delayMs = options.delayMs ?? 1000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); }));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      if (!(await lstat(aside).catch(error => { if (isMissing(error)) return undefined; throw error; }))) return true;
      await rm(aside, { force: true });
      return true;
    } catch { if (attempt < attempts) await sleep(delayMs); }
  }
  return false;
}

export interface UpdaterOptions {
  home: string;
  version?: string;
  /** Only a release executable can replace itself; a source checkout is updated with git. */
  standalone?: boolean;
  execPath?: string;
  target?: string;
  fetch?: Fetcher;
  /** Records every connection this makes (the update check and the downloads), and refuses them while strict offline mode is on. */
  outbound?: Outbound;
  /** The GitHub repository releases come from ("owner/name"). Without one this copy never asks anyone about updates. */
  repository?: string;
  /** The public keys a release may be signed with. Without any, nothing is checked or installed. */
  keys?: readonly string[];
  /** Whether the person turned automatic checks on. They are off unless this says so; a check the person asks for still runs. */
  automatic?: () => Promise<boolean>;
  /** Runs once the new executable is in place: the dashboard restarts itself on it. */
  afterInstall?: () => Promise<void>;
}

export class Updater {
  private readonly home: string;
  readonly current: string;
  private readonly standalone: boolean;
  private readonly execPath: string;
  private readonly target?: string;
  private readonly fetcher: Fetcher;
  private readonly outbound?: Outbound;
  private readonly source?: ReleaseSource;
  private readonly keys: readonly string[];
  private readonly automatic: () => Promise<boolean>;
  private readonly afterInstall?: () => Promise<void>;
  private latest?: string;
  private checkedAt?: string;
  private loaded = false;
  private checking?: Promise<boolean>;
  private state: UpdateView["state"] = "idle";
  private progress?: number;
  private error?: string;
  /** Why the last attempt to reach the release repository was refused by strict offline mode, if it was. */
  private refused?: string;

  constructor(options: UpdaterOptions) {
    this.home = options.home;
    this.current = options.version ?? builtVersion;
    this.standalone = options.standalone ?? builtStandalone;
    this.execPath = options.execPath ?? process.execPath;
    this.target = "target" in options ? options.target : releaseTarget();
    // Looked up at each call, so the runtime's fetch is the one in place when a request is made.
    this.fetcher = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.outbound = options.outbound;
    this.source = releaseSource("repository" in options ? options.repository : RELEASE_REPOSITORY);
    // A key that is not a real Ed25519 public key can verify nothing, so it does not count.
    this.keys = (options.keys ?? RELEASE_KEYS).filter(isReleaseKey);
    this.automatic = options.automatic ?? (async () => false);
    this.afterInstall = options.afterInstall;
  }

  private get cachePath(): string { return join(this.home, "updates.json"); }
  private get installedPath(): string { return join(this.home, "installed-update.json"); }
  /** The SHA-256 of the running executable, worked out once and only when a note names this very version. */
  private executableDigest?: Promise<string | undefined>;

  /** The fetch for one kind of connection: recorded, and refused in strict offline mode, when there is a record to write to. */
  private request(reason: "update-check" | "update-download"): Fetcher {
    return this.outbound ? this.outbound.fetch(reason, this.fetcher) : this.fetcher;
  }

  /** Whether this copy knows both where releases are published and a key that signs them. Without both it stays silent. */
  get configured(): boolean { return !!this.source && this.keys.length > 0; }

  private get unconfiguredReason(): string {
    const missing = !this.source && !this.keys.length ? "release repository and no signing key" : !this.source ? "release repository" : "signing key";
    return `Updates are off: this copy of OmniWarrant has no ${missing} yet, so it neither looks for updates nor installs one.`;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.configured) return;
    try {
      const parsed = cacheSchema.safeParse(JSON.parse(await readRegular(this.cachePath, 4096)));
      // An answer saved for another repository, or before the repository was saved with it, is not trusted.
      if (parsed.success && parsed.data.repository === this.source?.repository) { this.latest = parsed.data.latest; this.checkedAt = parsed.data.checkedAt; }
    } catch { /* no earlier check, or an unreadable one: check again */ }
  }

  /** Asks GitHub for the newest release and says whether it answered. A failed check keeps the last known answer. */
  private check(): Promise<boolean> {
    const source = this.source;
    if (!source || !this.configured) return Promise.resolve(false);
    this.checking ??= (async () => {
      try {
        const response = await this.request("update-check")(source.latestUrl, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "omniwarrant-updater" },
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) { await response.body?.cancel(); throw new Error(`status ${response.status}`); }
        const text = await small(response, 2 * 1024 * 1024);
        const tag = z.object({ tag_name: z.string() }).parse(JSON.parse(text)).tag_name.replace(/^v/, "");
        if (!stable.test(tag)) throw new Error("not a stable release");
        this.latest = tag;
        this.checkedAt = new Date().toISOString();
        this.refused = undefined;
        if (!this.busy) this.error = undefined;
        await privateDirectory(this.home);
        await atomicJson(this.cachePath, { checkedAt: this.checkedAt, latest: this.latest, repository: source.repository });
        return true;
      } catch (error) {
        // Strict offline mode is not a connection problem: say what it is and how to change it.
        this.refused = isOutboundRefusal(error) ? error.message : undefined;
        if (!this.busy && this.state !== "failed") this.error = this.refused ?? "Could not check for updates. Check your connection and try again.";
        return false;
      } finally { this.checking = undefined; }
    })();
    return this.checking;
  }

  private async installable(): Promise<{ ok: true; source: ReleaseSource } | { ok: false; reason: string }> {
    const source = this.source;
    if (!source || !this.keys.length) return { ok: false, reason: this.unconfiguredReason };
    if (!this.standalone) return { ok: false, reason: "This copy runs from source. Update it with git." };
    if (!this.target) return { ok: false, reason: "There is no release download for this system." };
    try { await access(dirname(await realpath(this.execPath)), constants.W_OK); }
    catch { return { ok: false, reason: "OmniWarrant cannot write to the folder it is installed in. Update it by hand." }; }
    return { ok: true, source };
  }

  /**
   * The current state. `check` asks GitHub now; otherwise it asks only when the person turned automatic checks on and
   * the last answer is old. A copy with no repository or no signing key asks nobody, whatever is requested.
   */
  async view(options: { check?: boolean } = {}): Promise<UpdateView> {
    await this.load();
    // If the setting cannot be read, the answer is no.
    const automatic = await this.automatic().catch(() => false);
    const due = !this.checkedAt || Date.now() - Date.parse(this.checkedAt) > CHECK_EVERY_MS;
    // A check the person asks for always runs, and is refused with the reason when strict offline mode is on. An automatic one
    // does not even try then, so the record is not filled with refusals.
    const allowed = !this.outbound || !this.source || await this.outbound.permits({ host: hostnameOf(this.source.latestUrl) ?? "", via: "app" });
    if (this.configured && !this.busy && (options.check || (automatic && due && allowed))) await this.check();
    const installable = await this.installable();
    const verified = await this.verifiedInstall();
    return {
      current: this.current,
      ...(this.latest ? { latest: this.latest } : {}),
      available: this.configured && !!this.latest && newer(this.latest, this.current),
      configured: this.configured,
      ...(this.source ? { repository: this.source.repository } : {}),
      keys: this.keys.map(keyFingerprint),
      ...(verified ? { verified } : {}),
      canInstall: installable.ok,
      ...(installable.ok ? {} : { reason: installable.reason }),
      ...(this.checkedAt ? { checkedAt: this.checkedAt } : {}),
      automatic,
      state: this.state,
      ...(this.progress !== undefined ? { progress: this.progress } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /**
   * Writes the note that this executable came from an update whose signature was checked, just before it is swapped in (a rename
   * keeps its bytes, so the digest taken here is the installed file's). It is only something for Settings to show: if it cannot be
   * written the update still goes ahead, and the copy then has no record, which is what Settings says of a copy it knows nothing about.
   */
  private async remember(version: string, key: string, staged: string): Promise<void> {
    try {
      const note = { version, key: keyFingerprint(key), executable: await digestOf(staged), at: new Date().toISOString() };
      await privateDirectory(this.home);
      await atomicJson(this.installedPath, note);
    } catch { /* no note: nothing is shown as signed */ }
  }

  /**
   * The check of the update this executable came from, when this copy has a note of it and the note is about this very version and
   * these very bytes. Anything else gives nothing: a source checkout, a version the note is not about, a note that is not exactly what
   * is written above, or an executable that has changed since. Nothing is asked of anyone.
   */
  private async verifiedInstall(): Promise<UpdateView["verified"]> {
    if (!this.standalone || !this.configured) return undefined;
    try {
      const note = installedSchema.parse(JSON.parse(await readRegular(this.installedPath, 4096)));
      if (note.version !== this.current) return undefined;
      this.executableDigest ??= realpath(this.execPath).then(digestOf).catch(() => undefined);
      if (note.executable !== await this.executableDigest) return undefined;
      return { version: note.version, key: note.key, at: note.at };
    } catch { return undefined; }
  }

  get busy(): boolean { return this.state === "downloading" || this.state === "installing" || this.state === "restarting"; }

  /**
   * Downloads the newest release, checks it against its published SHA-256 and OmniWarrant's signature,
   * confirms the new executable runs and reports that version, then swaps it in for this one: in a single rename, or on Windows by renaming
   * the running one aside first (see replaceExecutable).
   * Anything that fails leaves the installed copy as it was.
   */
  async install(): Promise<UpdateView> {
    if (this.busy) return this.view();
    // Set before the first wait, so a second request made at once sees the first one running.
    this.state = "downloading"; this.progress = 0; this.error = undefined;
    let work: string | undefined;
    try {
      const installable = await this.installable();
      if (!installable.ok) throw new Error(installable.reason);
      const { source } = installable;
      await this.load();
      if (!(await this.check())) throw new Error(this.refused ?? "Could not reach GitHub (network).");
      const latest = this.latest;
      if (!latest || !newer(latest, this.current)) throw new Error("OmniWarrant is already up to date.");
      const executable = await realpath(this.execPath);
      const directory = dirname(executable);
      if (!this.target) throw new Error("There is no release download for this system.");
      const release = releaseArchive(latest, this.target);
      // Staged beside the executable so the final rename stays on one filesystem.
      work = await mkdtemp(join(directory, ".omniwarrant-update-"));
      const archive = join(work, release.zip ? "archive.zip" : "archive.tar.gz");
      const actual = await this.download(`${source.downloadBase}/v${latest}/${release.file}`, archive);
      const listed = await this.request("update-download")(`${source.downloadBase}/v${latest}/${release.file}.sha256`, { signal: AbortSignal.timeout(30_000) });
      if (!listed.ok) { await listed.body?.cancel(); throw new Error("Could not download the release checksum."); }
      const expected = /^([0-9a-f]{64})\s+(\S+)\s*$/.exec(await small(listed, 4096));
      if (!expected || expected[2] !== release.file) throw new Error("The release checksum file is not valid.");
      if (expected[1] !== actual) throw new Error("The download did not match its published checksum.");
      // The checksum sits beside the download, so it only catches a damaged file. The signature is what
      // says OmniWarrant published it.
      const signed = await this.request("update-download")(`${source.downloadBase}/v${latest}/${release.file}.sig`, { signal: AbortSignal.timeout(30_000) });
      if (!signed.ok) { await signed.body?.cancel(); throw new Error("This release has no OmniWarrant signature, so it was not installed."); }
      const signer = signingKey(release.file, actual, await small(signed, 512), this.keys);
      if (signer === undefined) throw new Error("The download is not signed by OmniWarrant, so it was not installed.");
      this.state = "installing"; this.progress = undefined;
      // Only named members are read out of the archive; nothing is extracted by its own path.
      const staged = join(work, release.executable);
      await extract(archive, `${release.name}/${release.executable}`, staged, release.zip);
      await chmod(staged, 0o755);
      for (const notice of NOTICES) await extract(archive, `${release.name}/${notice}`, join(work, notice), release.zip);
      const reported = await run(staged, ["--version"], 30_000);
      if (reported.trim() !== latest) throw new Error("The downloaded OmniWarrant did not start on this system.");
      const notices = join(directory, "omniwarrant-licenses");
      const existing = await lstat(notices).catch(error => { if (isMissing(error)) return undefined; throw error; });
      if (existing?.isSymbolicLink()) throw new Error("The license folder must not be a link.");
      await mkdir(notices, { recursive: true });
      for (const notice of NOTICES) await rename(join(work, notice), join(notices, notice));
      await this.remember(latest, signer, staged);
      await replaceExecutable(executable, staged, release.zip);
      this.state = this.afterInstall ? "restarting" : "installed";
    } catch (error) {
      this.state = "failed"; this.progress = undefined;
      this.error = error instanceof Error && (isOutboundRefusal(error) || !/fetch|ECONN|ENOTFOUND|timed? ?out|abort|socket|network/i.test(error.message)) ? error.message : "The download failed. Check your connection and try again.";
      throw new Error(this.error);
    } finally {
      // Windows may hold the unpacked program for a moment (a virus scan): wait, so that the folder does not stay beside the executable.
      if (work) await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    }
    if (this.afterInstall) void this.afterInstall().catch(() => { this.state = "installed"; });
    return this.view();
  }

  /** Streams a release file to disk and returns its SHA-256. */
  private async download(url: string, destination: string): Promise<string> {
    const response = await this.request("update-download")(url, { signal: AbortSignal.timeout(15 * 60_000) });
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error("Could not download this release for your system."); }
    const total = Number(response.headers.get("content-length")) || 0;
    if (total > MAX_ARCHIVE_BYTES) { await response.body.cancel(); throw new Error("The release download is larger than expected."); }
    const hash = createHash("sha256");
    const file = await open(destination, "wx", 0o600);
    let received = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        received += chunk.byteLength;
        if (received > MAX_ARCHIVE_BYTES) throw new Error("The release download is larger than expected.");
        hash.update(chunk);
        await file.write(chunk);
        if (total) this.progress = Math.min(1, received / total);
      }
    } finally { await file.close(); }
    return hash.digest("hex");
  }
}

/** The SHA-256 (hex) of a file, read in pieces. */
async function digestOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Reads a short text file from a release and stops as soon as it is longer than it should be, so an
 * oversized checksum or signature is never held in memory.
 */
async function small(response: Response, maxBytes: number): Promise<string> {
  if (Number(response.headers.get("content-length")) > maxBytes) { await response.body?.cancel(); throw new Error("A release file is larger than expected."); }
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) throw new Error("A release file is larger than expected.");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString("utf8");
}

/** Writes one archive member to a new file: from a .zip with the reader in zip.ts, from a .tar.gz with the system tar. */
async function extract(archive: string, member: string, destination: string, zip: boolean): Promise<void> {
  if (zip) {
    await extractZipMember(archive, member, destination, { maxBytes: MAX_ARCHIVE_BYTES });
    if (!(await lstat(destination)).size) throw new Error("The release download is missing a file.");
    return;
  }
  const file = await open(destination, "wx", 0o600);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("tar", ["-xOzf", archive, member], { stdio: ["ignore", file.fd, "ignore"], windowsHide: true });
      child.once("error", () => reject(new Error("OmniWarrant needs the tar command to update.")));
      child.once("exit", code => code === 0 ? resolve() : reject(new Error("The release download is missing a file.")));
    });
  } finally { await file.close(); }
  if (!(await lstat(destination)).size) throw new Error("The release download is missing a file.");
}

function run(command: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], timeout: timeoutMs, windowsHide: true });
    let output = "";
    child.stdout.on("data", chunk => { if (output.length < 4096) output += String(chunk); });
    child.once("error", () => reject(new Error("The downloaded OmniWarrant did not start on this system.")));
    child.once("exit", code => code === 0 ? resolve(output) : reject(new Error("The downloaded OmniWarrant did not start on this system.")));
  });
}
