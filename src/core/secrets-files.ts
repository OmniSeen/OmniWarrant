import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, unlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { SECRET_KEY_VARIABLE, type SecretsView } from "../shared/secrets";
import { atomicJson, atomicText, isMissing, privateDirectory, processLock, readRegular } from "./files";
import {
  SEALED_PREFIX, SecretsLockedError, createKeyFile, isSealed, keyFileFor, lookupKey, openVault, openValue, readMarker, removeMarker,
  sealValue, secretsView, writeMarker, SECRET_KEY_FILE_VARIABLE, type FoundKey, type Vault,
} from "./secrets";

/**
 * The files that hold secrets, and what turning encryption on, off or over does to them (src/core/secrets.ts has the
 * sealing itself). Every place a secret is written belongs here: the saved API keys, the test accounts and header values
 * of each pentest (and the .bak copies an update keeps of them), and the raw traces of each run.
 *
 * Nothing in this file says what a secret is worth: a failure names the file and a fixed reason, never a value.
 */

/** The name of the place a sealed value belongs to; a sealed value only opens in the place it was sealed for. */
export const aadCredential = (slot: string) => `credentials.${slot}`;
export const AAD_PASSWORD = "engagement.credentials.password";
/** The secret behind a test account's one-time codes (src/shared/totp.ts): sealed like the account's password, in a place of its own. */
export const AAD_TOTP = "engagement.credentials.totpSecret";
export const AAD_HEADER = "engagement.headers.value";
export const aadTrace = (name: string) => `trace.${name}`;

/**
 * The raw traces of a run: every command, answer and request, with the cookies and tokens the tester picked up, and the exchanges the
 * egress proxy recorded (exchanges.jsonl: the URLs, headers and body previews of the target's traffic, with what the proxy could not tell
 * from a credential still in it). A new file of the run that holds any of that belongs here, so that it is sealed with the others, swept by
 * every change of the key, opened by every view and fingerprinted as the text it holds.
 */
export const TRACE_FILES = ["transcript.jsonl", "proxy-log.jsonl", "exchanges.jsonl"] as const;
/**
 * The most a trace is read as, in one piece, sealed or not. Sealing makes a trace a third larger (base64), so a trace is kept under three
 * quarters of this: the engine stops one part's exchanges at EXCHANGES_LIMIT (src/harnesses/pentest/exchanges-file.ts), and the parts of a
 * continued run are added up under it.
 */
export const TRACE_LIMIT = 256 * 1024 * 1024;

type Kind = "apiKey" | "pentestSecret" | "trace";
/** What to do with a stored value: the text to store instead, `null` to forget it, `undefined` to leave it. */
type Decision = string | null | undefined;
type Visit = (aad: string, value: string, kind: Kind) => Decision;
export interface Tally { sealed: number; plain: number }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/**
 * An engagement document with every secret in it passed through `change`: each test account's password and one-time-code
 * secret, and each request header's value. A shallow copy; a document of a shape it does not know is returned as it is.
 * `change` answers like a visit: `null` removes the account or header (what a lost key leaves behind; for a one-time-code
 * secret, only the secret: the account stays, without it), `undefined` keeps it as it is.
 */
export function mapEngagementSecrets<T extends object>(document: T, change: (aad: string, value: string) => Decision): T {
  const next: Record<string, unknown> = { ...(document as Record<string, unknown>) };
  const each = (list: unknown, field: string, aad: string): unknown => {
    if (!Array.isArray(list)) return list;
    return list.flatMap(entry => {
      const value = isRecord(entry) ? entry[field] : undefined;
      if (!isRecord(entry) || typeof value !== "string" || value === "") return [entry];
      const decided = change(aad, value);
      if (decided === null) return [];
      return decided === undefined || decided === value ? [entry] : [{ ...entry, [field]: decided }];
    });
  };
  /** A secret that sits beside others in an entry that is worth keeping without it. */
  const optional = (list: unknown, field: string, aad: string): unknown => {
    if (!Array.isArray(list)) return list;
    return list.map(entry => {
      const value = isRecord(entry) ? entry[field] : undefined;
      if (!isRecord(entry) || typeof value !== "string" || value === "") return entry;
      const decided = change(aad, value);
      if (decided === undefined || decided === value) return entry;
      if (decided === null) { const { [field]: _forgotten, ...rest } = entry; return rest; }
      return { ...entry, [field]: decided };
    });
  };
  if ("credentials" in next) next.credentials = optional(each(next.credentials, "password", AAD_PASSWORD), "totpSecret", AAD_TOTP);
  if ("headers" in next) next.headers = each(next.headers, "value", AAD_HEADER);
  return next as T;
}

/** A trace file's text opened, or as it is when it was never sealed. */
export function openTrace(vault: Vault, name: string, text: string): string {
  const trimmed = text.trimEnd();
  return isSealed(trimmed) ? vault.open(aadTrace(name), trimmed) : text;
}

/** Whether a file begins with the sealed prefix. It reads seven bytes, so a trace of any size can be asked. */
async function peekSealed(path: string): Promise<boolean | undefined> {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (isMissing(error)) return undefined; throw error; }
  try {
    const head = Buffer.alloc(SEALED_PREFIX.length);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return bytesRead === head.length && head.toString("utf8") === SEALED_PREFIX;
  } finally { await handle.close(); }
}

/** Seals the raw traces of a run when sealing is on. Best effort per file: a trace that cannot be sealed is left as it was. Returns how many were sealed. */
export async function sealRunTraces(vault: Vault, folder: string): Promise<number> {
  if (!vault.on) return 0;
  let sealed = 0;
  for (const name of TRACE_FILES) {
    const path = join(folder, name);
    try {
      if ((await peekSealed(path)) !== false) continue;
      const text = await readRegular(path, TRACE_LIMIT);
      if (!text) continue;
      await atomicText(path, `${vault.sealAlways(aadTrace(name), text)}\n`);
      sealed++;
    } catch { /* the trace stays readable, and `omniwarrant secrets enable` seals it later */ }
  }
  return sealed;
}

/* ── Walking every place a secret is stored ── */

export interface SweepResult {
  seen: Record<Kind, Tally>;
  changed: Record<Kind, number>;
  /** Files that could not be read or written, with a fixed reason. Never a value. */
  failed: { path: string; reason: string }[];
}
interface SweepOptions {
  /** Rewrite what the visit changes; false only looks. */
  write: boolean;
  /** Which traces are read in full: those that are readable text, those that are sealed, both, or none (a trace is only counted). */
  traces: "plain" | "sealed" | "both" | "none";
}
const empty = (): SweepResult => ({ seen: { apiKey: { sealed: 0, plain: 0 }, pentestSecret: { sealed: 0, plain: 0 }, trace: { sealed: 0, plain: 0 } }, changed: { apiKey: 0, pentestSecret: 0, trace: 0 }, failed: [] });

const ID = /^[a-f0-9-]{36}$/;
async function names(folder: string): Promise<string[]> {
  try { return (await readdir(folder)).sort(); } catch (error) { if (isMissing(error)) return []; throw error; }
}

async function whileLocked<T>(lock: string, action: () => Promise<T>): Promise<T> {
  // Another OmniWarrant saving a key holds this for a few milliseconds.
  for (let attempt = 0; ; attempt++) {
    const release = await processLock(lock).catch(error => {
      if (attempt >= 40 || !(error instanceof Error && /Another process owns|recovery is busy/.test(error.message))) throw error;
      return undefined;
    });
    if (!release) { await new Promise(resolve => setTimeout(resolve, 50)); continue; }
    try { return await action(); } finally { await release(); }
  }
}

async function sweepApiKeys(home: string, visit: Visit, options: SweepOptions, result: SweepResult): Promise<void> {
  const path = join(home, "credentials.json");
  const shown = relative(home, path).split(sep).join("/");
  const run = async () => {
    let entries: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(await readRegular(path, 256 * 1024));
      if (!isRecord(parsed)) throw new Error("not an object");
      entries = parsed;
    } catch (error) {
      if (isMissing(error)) return;
      result.failed.push({ path: shown, reason: "It cannot be read." });
      return;
    }
    const next: Record<string, unknown> = { ...entries };
    let changed = 0;
    for (const [slot, value] of Object.entries(entries)) {
      if (typeof value !== "string" || value === "") continue;
      result.seen.apiKey[isSealed(value) ? "sealed" : "plain"]++;
      let decided: Decision;
      try { decided = visit(aadCredential(slot), value, "apiKey"); }
      catch { result.failed.push({ path: `${shown} (${slot})`, reason: "It cannot be opened with this key." }); continue; }
      if (decided === undefined || decided === value) continue;
      if (decided === null) delete next[slot]; else next[slot] = decided;
      changed++;
    }
    if (!changed) return;
    if (options.write) await atomicJson(path, next, { durable: true });
    result.changed.apiKey += changed;
  };
  if (options.write) await whileLocked(join(home, "credentials.lock"), run); else await run();
}

async function sweepEngagements(home: string, visit: Visit, options: SweepOptions, result: SweepResult): Promise<void> {
  for (const id of (await names(join(home, "pentests"))).filter(name => ID.test(name))) {
    const folder = join(home, "pentests", id);
    // The engagement, and the copies an update kept beside it (engagement.json.v0.bak): they hold the same passwords.
    const files = (await names(folder)).filter(name => name === "engagement.json" || /^engagement\.json\.v\d+\.bak$/.test(name));
    for (const name of files) {
      const path = join(folder, name), shown = relative(home, path).split(sep).join("/");
      try {
        const document: unknown = JSON.parse(await readRegular(path, 64 * 1024 * 1024));
        if (!isRecord(document)) throw new Error("not an object");
        let failed = false, changed = 0;
        const next = mapEngagementSecrets(document, (aad, value) => {
          result.seen.pentestSecret[isSealed(value) ? "sealed" : "plain"]++;
          let decided: Decision;
          try { decided = visit(aad, value, "pentestSecret"); } catch { failed = true; return undefined; }
          if (decided !== undefined && decided !== value) changed++;
          return decided;
        });
        if (failed) result.failed.push({ path: shown, reason: "A secret in it cannot be opened with this key." });
        if (!changed) continue;
        if (options.write) await atomicText(path, `${JSON.stringify(next, null, 2)}\n`, { durable: true });
        result.changed.pentestSecret += changed;
      } catch (error) {
        if (!isMissing(error)) result.failed.push({ path: shown, reason: "It cannot be read." });
      }
    }
    for (const run of (await names(join(folder, "runs"))).filter(name => ID.test(name))) {
      for (const name of TRACE_FILES) {
        const path = join(folder, "runs", run, name), shown = relative(home, path).split(sep).join("/");
        try {
          const sealed = await peekSealed(path);
          if (sealed === undefined) continue;
          result.seen.trace[sealed ? "sealed" : "plain"]++;
          if (options.traces === "none" || (options.traces === "plain" && sealed) || (options.traces === "sealed" && !sealed)) continue;
          const text = await readRegular(path, TRACE_LIMIT);
          let decided: Decision;
          try { decided = visit(aadTrace(name), sealed ? text.trimEnd() : text, "trace"); }
          catch { result.failed.push({ path: shown, reason: "It cannot be opened with this key." }); continue; }
          if (decided === undefined) continue;
          if (options.write) {
            // A trace is forgotten by deleting it. A sealed one is a single line; one that was opened is the text it was.
            if (decided === null) await unlink(path); else await atomicText(path, isSealed(decided) ? `${decided}\n` : decided);
          }
          result.changed.trace++;
        } catch { result.failed.push({ path: shown, reason: "It cannot be read." }); }
      }
    }
  }
}

/** Visits every stored secret: the saved API keys, each engagement's accounts and headers, each run's raw traces. */
async function sweep(home: string, visit: Visit, options: SweepOptions): Promise<SweepResult> {
  const result = empty();
  await sweepApiKeys(home, visit, options, result);
  await sweepEngagements(home, visit, options, result);
  return result;
}

const sealedIn = (result: SweepResult) => result.seen.apiKey.sealed + result.seen.pentestSecret.sealed + result.seen.trace.sealed;

/* ── Turning encryption on, off, or over ── */

export interface SecretsChange {
  /** How many were sealed (on), opened (off), re-sealed (rotate) or forgotten (reset). */
  apiKeys: number;
  pentestSecrets: number;
  traces: number;
  failed: SweepResult["failed"];
  /** The id of the key in use afterwards, and where it is. */
  key?: { id: string; source: "environment" | "file"; file?: string };
}
const changeOf = (result: SweepResult, key?: SecretsChange["key"]): SecretsChange => ({
  apiKeys: result.changed.apiKey, pentestSecrets: result.changed.pentestSecret, traces: result.changed.trace, failed: result.failed, ...(key ? { key } : {}),
});
const describe = (found: FoundKey): NonNullable<SecretsChange["key"]> => ({ id: found.id, source: found.source, ...(found.file ? { file: found.file } : {}) });

async function exclusive<T>(home: string, action: () => Promise<T>): Promise<T> {
  await privateDirectory(home);
  return whileLocked(join(home, "secrets.lock"), action);
}

/**
 * Seals what is saved in readable text and makes everything saved from now on sealed. The key is the variable's, else the
 * key file, which is made if there is none and the folder holds nothing sealed (a new key could not open that). Running it
 * again seals whatever is still readable, such as a trace that was not sealed when its run ended.
 */
export async function enableSecrets(home: string, env: NodeJS.ProcessEnv = process.env): Promise<SecretsChange> {
  return exclusive(home, async () => {
    const marker = await readMarker(home);
    let lookup = await lookupKey(home, env, marker?.keyId);
    if (lookup.kind === "missing") {
      const before = await sweep(home, () => undefined, { write: false, traces: "none" });
      if (marker || sealedIn(before) > 0) {
        throw new SecretsLockedError("key-missing", `This folder holds encrypted secrets, and the key is missing, so a new key was not made: it could not open them. Restore the key file ${lookup.file}, or set ${SECRET_KEY_VARIABLE}. If the key is lost, omniwarrant secrets reset --yes forgets what it protected.`);
      }
      try { await createKeyFile(lookup.file, randomBytes(32), { tighten: !env[SECRET_KEY_FILE_VARIABLE]?.trim() }); }
      // Another OmniWarrant made it first; that is the key.
      catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error; }
      lookup = await lookupKey(home, env, undefined);
    }
    if (lookup.kind === "unreadable") throw new SecretsLockedError("unreadable-key", `The key cannot be used${lookup.file ? ` (${lookup.file})` : ""}. ${lookup.reason}`);
    if (lookup.kind === "missing") throw new SecretsLockedError("key-missing", `The key could not be made: ${lookup.file}.`);
    const found = lookup.found;
    if (marker && marker.keyId !== found.id) throw new SecretsLockedError("wrong-key", `This folder's secrets were encrypted with key ${marker.keyId}, and the key found is ${found.id}. Use the right key.`);
    await writeMarker(home, { version: 1, enabled: true, keyId: found.id, since: marker?.since ?? new Date().toISOString() });
    const vault = await openVault(home, env);
    const swept = await sweep(home, (aad, value) => (isSealed(value) ? undefined : vault.sealAlways(aad, value)), { write: true, traces: "plain" });
    return changeOf(swept, describe(found));
  });
}

/** Opens every sealed secret and writes it back as readable text, then drops the marker. The key file stays: an older backup may need it. */
export async function disableSecrets(home: string, env: NodeJS.ProcessEnv = process.env): Promise<SecretsChange> {
  return exclusive(home, async () => {
    const vault = await openVault(home, env);
    const before = await sweep(home, () => undefined, { write: false, traces: "none" });
    if (sealedIn(before) > 0) {
      const found = vault.usable();
      if ("problem" in found) throw new SecretsLockedError(found.problem, `${found.message} If the key is lost, omniwarrant secrets reset --yes forgets what it protected.`);
    }
    const swept = await sweep(home, (aad, value) => (isSealed(value) ? vault.open(aad, value) : undefined), { write: true, traces: "sealed" });
    // A secret that could not be opened stays sealed, and so does the marker: nothing is left readable by mistake.
    if (!swept.failed.length) await removeMarker(home);
    return changeOf(swept);
  });
}

/**
 * Seals everything again under a new key. The key file is the only kind that can be changed here (a variable is the
 * person's to change). The new key waits beside the old one as `<file>.next` until every secret is under it and the marker
 * says so, then it takes the file's place; a rotation that stops half way is finished by running it again.
 *
 * It does not start what it cannot finish. Every secret is opened first, without writing anything, and if one cannot be
 * opened with the key in use or the waiting one, nothing at all is changed: a secret under the new key is not read until the
 * marker names that key, so a rotation that stopped with some of them there would leave those unreadable. If a write fails
 * after that, what was already written is put back under the key in use, and the error says if that could not be done.
 */
export async function rotateSecrets(home: string, env: NodeJS.ProcessEnv = process.env): Promise<SecretsChange> {
  return exclusive(home, async () => {
    const marker = await readMarker(home);
    if (!marker?.enabled) throw new Error("Encryption is off, so there is no key to change. Turn it on first: omniwarrant secrets enable.");
    if (env[SECRET_KEY_VARIABLE]?.trim()) {
      throw new Error(`The key comes from ${SECRET_KEY_VARIABLE}, which OmniWarrant cannot change. To use another key: omniwarrant secrets disable, set ${SECRET_KEY_VARIABLE} to the new key, then omniwarrant secrets enable.`);
    }
    const file = keyFileFor(home, env), staged = `${file}.next`;
    const lookup = await lookupKey(home, env, marker.keyId);
    if (lookup.kind !== "found") throw new SecretsLockedError(lookup.kind === "missing" ? "key-missing" : "unreadable-key", lookup.kind === "missing" ? `The key file ${lookup.file} is missing, so the secrets cannot be re-encrypted.` : `The key cannot be used (${lookup.file ?? file}). ${lookup.reason}`);
    const current = lookup.found;
    // The new key is the one a stopped rotation left waiting beside the file, or a new one. When the marker already names the
    // waiting key (the rotation stopped after the marker, before the file was replaced), that key is the one found above.
    const waiting = { ...env, [SECRET_KEY_FILE_VARIABLE]: staged };
    let next: FoundKey;
    // A waiting key that was already there may seal secrets (a rotation that stopped): only one made by this run is known to be empty.
    let made = false;
    if (current.file === staged) next = current;
    else {
      let candidate = await lookupKey(home, waiting);
      if (candidate.kind === "missing") {
        await createKeyFile(staged, randomBytes(32), { tighten: !env[SECRET_KEY_FILE_VARIABLE]?.trim() });
        made = true;
        candidate = await lookupKey(home, waiting);
      }
      if (candidate.kind !== "found") throw new SecretsLockedError("unreadable-key", `The new key ${staged} cannot be used. ${candidate.kind === "unreadable" ? candidate.reason : ""} Delete it to start the rotation again.`.replace(/ {2,}/g, " "));
      next = candidate.found;
    }
    // What the errors say. They name files and slots, never a value.
    const cannot = (failed: SweepResult["failed"]) => `${failed.length} secret${failed.length === 1 ? "" : "s"} could not be re-encrypted`;
    const where = (failed: SweepResult["failed"]) => failed.slice(0, 3).map(item => item.path).join(", ");
    const refused = (failed: SweepResult["failed"]) => new Error(`${cannot(failed)}, so nothing was replaced: ${where(failed)}. Fix that, then run omniwarrant secrets rotate again.`);
    const stopped = (failed: SweepResult["failed"]) => new Error(`The rotation stopped part of the way${failed.length ? `: ${cannot(failed)} (${where(failed)})` : ""}. Some secrets are already under the new key, which waits in ${staged}, and cannot be read until it is finished. Fix the problem, then run omniwarrant secrets rotate again.`);
    const forgetWaitingKey = async () => { if (made) await unlink(staged).catch(() => {}); };

    /** A secret as readable text: it is sealed with the key in use, or already with the new one (a rotation that stopped part of the way and is being finished). */
    const plainOf = (aad: string, value: string): string => {
      if (!isSealed(value)) return value;
      try { return openValue(current.key, aad, value); }
      catch { return openValue(next.key, aad, value); }
    };
    /** Whether the key in use opens every sealed secret. Only reads. */
    const keyInUseOpensAll = async (): Promise<boolean> => {
      try {
        const check = await sweep(home, (aad, value) => { if (isSealed(value)) openValue(current.key, aad, value); return undefined; }, { write: false, traces: "sealed" });
        return check.failed.length === 0;
      } catch { return false; }
    };
    /**
     * After a rotation that did not finish: puts every secret that is under the new key back under the key in use. True when the
     * key in use opens everything again, which is read back rather than taken from the walk that writes (that walk may not have
     * been needed, as when nothing was written, or may itself have stopped).
     */
    const putBack = async (): Promise<boolean> => {
      if (next.id !== current.id && !(await keyInUseOpensAll())) {
        await sweep(home, (aad, value) => {
          if (!isSealed(value)) return undefined;
          let plain: string;
          // A secret the new key does not open is not under it, and stays as it is.
          try { plain = openValue(next.key, aad, value); } catch { return undefined; }
          return sealValue(current.key, aad, plain);
        }, { write: true, traces: "sealed" }).catch(() => undefined);
        if (!(await keyInUseOpensAll())) return false;
      }
      await forgetWaitingKey();
      return true;
    };

    // Look before writing: the same walk as the one below, which only opens.
    const rehearsal = await sweep(home, (aad, value) => { plainOf(aad, value); return undefined; }, { write: false, traces: "both" });
    if (rehearsal.failed.length) {
      await forgetWaitingKey();
      throw refused(rehearsal.failed);
    }
    let swept: SweepResult;
    try { swept = await sweep(home, (aad, value) => sealValue(next.key, aad, plainOf(aad, value)), { write: true, traces: "both" }); }
    catch (error) {
      if (await putBack()) throw error;
      throw stopped([]);
    }
    if (swept.failed.length) throw (await putBack()) ? refused(swept.failed) : stopped(swept.failed);
    await writeMarker(home, { ...marker, keyId: next.id });
    await atomicText(file, `${next.key.toString("base64")}\n`, { durable: true });
    await unlink(staged).catch(() => {});
    // Everything is read back with the new key, in case something was saved with the old one while this ran.
    const check = await sweep(home, (aad, value, kind) => { if (isSealed(value) && kind !== "trace") openValue(next.key, aad, value); return undefined; }, { write: false, traces: "none" });
    return { ...changeOf(swept, { id: next.id, source: "file", file }), failed: check.failed };
  });
}

/**
 * For a key that is lost: forgets every sealed secret that the key in use cannot open (saved API keys, a pentest's test
 * accounts and headers, sealed traces) and, when nothing sealed is left, turns encryption off. A secret the key opens is
 * never touched. What is forgotten must be entered again.
 */
export async function resetSecrets(home: string, env: NodeJS.ProcessEnv = process.env): Promise<SecretsChange> {
  return exclusive(home, async () => {
    const vault = await openVault(home, env);
    const swept = await sweep(home, (aad, value) => (isSealed(value) && vault.tryOpen(aad, value) === undefined ? null : undefined), { write: true, traces: "sealed" });
    const after = await sweep(home, () => undefined, { write: false, traces: "none" });
    if (sealedIn(after) === 0) await removeMarker(home);
    return changeOf(swept);
  });
}

/* ── What Settings and `omniwarrant secrets` show ── */

export interface SecretsReport {
  view: SecretsView;
  /** The id of the key in use, when there is one. */
  keyId?: string;
  apiKeys: Tally;
  pentestSecrets: Tally;
  traces: Tally;
  /** Sealed API keys and pentest secrets that the key in use does not open. */
  unreadable: number;
  failed: SweepResult["failed"];
}

/** Counts what is sealed and what is still readable, and which sealed secrets the key in use does not open. Changes nothing. */
export async function secretsReport(home: string, env: NodeJS.ProcessEnv = process.env): Promise<SecretsReport> {
  const [view, vault] = await Promise.all([secretsView(home, env), openVault(home, env)]);
  let unreadable = 0;
  const swept = await sweep(home, (aad, value, kind) => {
    if (isSealed(value) && kind !== "trace" && vault.tryOpen(aad, value) === undefined) unreadable++;
    return undefined;
  }, { write: false, traces: "none" });
  const found = vault.usable();
  return { view, ...("key" in found ? { keyId: found.id } : {}), apiKeys: swept.seen.apiKey, pentestSecrets: swept.seen.pentestSecret, traces: swept.seen.trace, unreadable, failed: swept.failed };
}
