import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { effectiveCredentials, readCredentials, removeCredential, saveCredential } from "../src/core/credentials";
import {
  SEALED_PREFIX, SecretsLockedError, configDirectory, createKeyFile, isSealed, keyFileFor, keyId, lookupKey, openValue, openVault, parseSecretKey, readMarker, sealValue,
} from "../src/core/secrets";
import { aadCredential, disableSecrets, enableSecrets, resetSecrets, rotateSecrets, secretsReport } from "../src/core/secrets-files";
import { expectMode, needsPosix } from "./platform";
import { API_KEY, COOKIE, HEADER_VALUE, OTHER_KEY, PASSWORD, PLAIN, everything, leaks, populate, useSecretsFolders } from "./secrets-fixture";

/**
 * Secrets at rest: the sealing itself, the key and where it lives, and what turning it on, off, over or away does to the
 * files of a data folder. Nothing here needs a network, a model or a container. The key file of every test is in its own
 * folder (OMNIWARRANT_SECRET_KEY_FILE), never in the account's real configuration folder.
 */

const { folder } = useSecretsFolders();

describe("sealing one value", () => {
  const key = randomBytes(32);
  test("a sealed value hides the text, differs every time, and opens with the same key in the same place", () => {
    const first = sealValue(key, "credentials.openai", API_KEY), second = sealValue(key, "credentials.openai", API_KEY);
    expect(first.startsWith(SEALED_PREFIX)).toBe(true);
    expect(first).not.toContain(API_KEY);
    expect(first).not.toBe(second);
    expect(openValue(key, "credentials.openai", first)).toBe(API_KEY);
    expect(openValue(key, "credentials.openai", second)).toBe(API_KEY);
    expect(isSealed(first)).toBe(true);
    expect(isSealed(API_KEY)).toBe(false);
  });
  test("an empty value stays empty, and unicode survives", () => {
    expect(sealValue(key, "credentials.openai", "")).toBe("");
    const text = "pässwörd-日本語-🔑";
    expect(openValue(key, "x.y", sealValue(key, "x.y", text))).toBe(text);
  });
  test("another key, another place, or a changed byte does not open it, and the error says nothing about the secret", () => {
    const sealed = sealValue(key, "credentials.openai", API_KEY);
    const failures: Error[] = [];
    const attempt = (action: () => unknown) => { try { action(); } catch (error) { failures.push(error as Error); } };
    attempt(() => openValue(randomBytes(32), "credentials.openai", sealed));
    // A key sealed for one provider must not open as another's: the key would go to the wrong host.
    attempt(() => openValue(key, "credentials.anthropic", sealed));
    const bytes = Buffer.from(sealed.slice(SEALED_PREFIX.length), "base64");
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    attempt(() => openValue(key, "credentials.openai", SEALED_PREFIX + bytes.toString("base64")));
    attempt(() => openValue(key, "credentials.openai", `${SEALED_PREFIX}AAAA`));
    attempt(() => openValue(key, "credentials.openai", "plain text"));
    expect(failures).toHaveLength(5);
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(SecretsLockedError);
      expect(failure.message).not.toContain(API_KEY);
      expect(failure.message).not.toContain(sealed);
      expect(failure.message).not.toContain(key.toString("base64"));
    }
  });
  test("a key is 32 bytes in base64 or hex, and a bad one is refused without being repeated", () => {
    const raw = randomBytes(32);
    expect(parseSecretKey(raw.toString("base64")).equals(raw)).toBe(true);
    expect(parseSecretKey(`${raw.toString("hex")}\n`).equals(raw)).toBe(true);
    expect(parseSecretKey(raw.toString("base64url")).equals(raw)).toBe(true);
    for (const bad of ["", "short", "g".repeat(64), randomBytes(16).toString("base64"), randomBytes(33).toString("hex")]) {
      expect(() => parseSecretKey(bad)).toThrow("32 bytes");
      try { parseSecretKey(bad); } catch (error) { if (bad) expect((error as Error).message).not.toContain(bad); }
    }
    expect(keyId(raw)).toMatch(/^[a-f0-9]{8}$/);
    expect(keyId(raw)).toBe(keyId(Buffer.from(raw)));
    expect(keyId(raw)).not.toBe(keyId(randomBytes(32)));
  });
});

describe("where the key lives", () => {
  test("the key file is in the account's configuration folder, outside the data folder", () => {
    const user = "/users/ana", env = {};
    expect(configDirectory(env, "linux", user)).toBe(join(user, ".config", "omniwarrant"));
    expect(configDirectory({ XDG_CONFIG_HOME: "/xdg" }, "linux", user)).toBe(join("/xdg", "omniwarrant"));
    expect(configDirectory(env, "darwin", user)).toBe(join(user, "Library", "Application Support", "omniwarrant"));
    // The machine's own folder, not the roaming one that a company profile may copy to a server.
    expect(configDirectory({ LOCALAPPDATA: "C:\\Users\\Ana\\AppData\\Local" }, "win32", "C:\\Users\\Ana")).toBe(join("C:\\Users\\Ana\\AppData\\Local", "omniwarrant"));
    expect(configDirectory({}, "win32", "C:\\Users\\Ana")).toBe(join("C:\\Users\\Ana", "AppData", "Local", "omniwarrant"));
    const usual = join(user, ".omniwarrant");
    expect(keyFileFor(usual, env, "linux", user)).toBe(join(user, ".config", "omniwarrant", "secret.key"));
    expect(keyFileFor(usual, env, "linux", user).startsWith(usual)).toBe(false);
  });
  test("another data folder has a key file of its own, and the variable names the file when the person wants it elsewhere", () => {
    const user = "/users/ana";
    const a = keyFileFor("/clients/a", {}, "linux", user), b = keyFileFor("/clients/b", {}, "linux", user);
    expect(a).not.toBe(b);
    expect(a).toMatch(/secret-[a-f0-9]{12}\.key$/);
    expect(keyFileFor("/clients/a", {}, "linux", user)).toBe(a);
    expect(keyFileFor("/clients/a", { OMNIWARRANT_SECRET_KEY_FILE: "/usb/key" }, "linux", user)).toBe(resolve("/usb/key"));
    // Windows paths are not case sensitive.
    expect(keyFileFor("C:\\Clients\\A", {}, "win32", "C:\\Users\\Ana")).toBe(keyFileFor("c:\\clients\\a", {}, "win32", "C:\\Users\\Ana"));
    expect(keyFileFor("C:\\Users\\Ana\\.OmniWarrant", {}, "win32", "C:\\Users\\Ana")).toMatch(/secret\.key$/);
  });
  test("a new key file is made once, readable by its owner only, and an existing one is never overwritten", async () => {
    const { keyFile } = await folder();
    const key = await createKeyFile(keyFile);
    expect(key).toHaveLength(32);
    expect((await readFile(keyFile, "utf8")).trim()).toBe(key.toString("base64"));
    await expectMode(keyFile, 0o600);
    await expect(createKeyFile(keyFile)).rejects.toMatchObject({ code: "EEXIST" });
    expect((await readFile(keyFile, "utf8")).trim()).toBe(key.toString("base64"));
  });
  test("the variable wins over the file, and a variable that is not a key is an error, not a reason to use the file", async () => {
    const { home, keyFile } = await folder();
    const fileKey = await createKeyFile(keyFile), envKey = randomBytes(32);
    const fromFile = await lookupKey(home, process.env);
    expect(fromFile).toMatchObject({ kind: "found", found: { source: "file", id: keyId(fileKey) } });
    const fromEnv = await lookupKey(home, { ...process.env, OMNIWARRANT_SECRET_KEY: envKey.toString("base64") });
    expect(fromEnv).toMatchObject({ kind: "found", found: { source: "environment", id: keyId(envKey) } });
    const broken = await lookupKey(home, { ...process.env, OMNIWARRANT_SECRET_KEY: "not-a-key" });
    expect(broken.kind).toBe("unreadable");
    expect(JSON.stringify(broken)).not.toContain("not-a-key");
  });
  needsPosix("a key file that others can read is not used", async () => {
    const { home, keyFile } = await folder();
    await createKeyFile(keyFile);
    await chmod(keyFile, 0o644);
    const lookup = await lookupKey(home, process.env);
    expect(lookup).toMatchObject({ kind: "unreadable" });
    expect((lookup as { reason: string }).reason).toContain("owner only");
  });
  test("a key file that is missing or not a key is reported as such", async () => {
    const { home, keyFile } = await folder();
    expect(await lookupKey(home, process.env)).toEqual({ kind: "missing", file: keyFile });
    await mkdir(join(keyFile, ".."), { recursive: true });
    await writeFile(keyFile, "this is not a key", { mode: 0o600 });
    expect((await lookupKey(home, process.env)).kind).toBe("unreadable");
  });
});

describe("turning encryption on", () => {
  test("seals the saved keys, the pentest secrets and the raw traces, and leaves nothing readable in the folder", async () => {
    const { home, keyFile } = await folder();
    const saved = await populate(home);
    expect(leaks(await everything(home)).sort()).toEqual([...PLAIN].sort());
    const change = await enableSecrets(home);
    expect(change).toMatchObject({ apiKeys: 2, pentestSecrets: 4, traces: 2, failed: [] });
    // Two saved keys; the engagement and its copy hold two secrets each; the transcript and the proxy log.
    expect(leaks(await everything(home))).toEqual([]);
    expect(await readFile(keyFile, "utf8")).not.toContain(API_KEY);
    await expectMode(keyFile, 0o600);
    expect((await readFile(saved.engagementFile, "utf8"))).toContain(SEALED_PREFIX);
    expect(JSON.parse(await readFile(saved.engagementFile, "utf8"))).toMatchObject({ name: "Staging", credentials: [{ label: "user A", username: "a@example.com" }], headers: [{ name: "X-Tenant" }] });
    expect((await readFile(join(saved.folderOfRun, "transcript.jsonl"), "utf8")).startsWith(SEALED_PREFIX)).toBe(true);
    // The report is the deliverable, read by the dashboard and masked on screen: it is left alone.
    expect(await readFile(join(saved.folderOfRun, "report.json"), "utf8")).toBe(JSON.stringify({ findings: [] }));
    expect(await readMarker(home)).toMatchObject({ version: 1, enabled: true, keyId: expect.stringMatching(/^[a-f0-9]{8}$/) });
    // What the program reads is unchanged.
    expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
  });
  test("running it again changes nothing, and seals what was written readable in between", async () => {
    const { home } = await folder();
    await populate(home);
    await enableSecrets(home);
    expect(await enableSecrets(home)).toMatchObject({ apiKeys: 0, pentestSecrets: 0, traces: 0, failed: [] });
    // A trace the engine wrote after encryption was turned on (a crash before the run's own sealing, say).
    const run = crypto.randomUUID(), id = (await readdir(join(home, "pentests")))[0]!;
    await mkdir(join(home, "pentests", id, "runs", run), { recursive: true });
    await writeFile(join(home, "pentests", id, "runs", run, "transcript.jsonl"), `{"cookie":"${COOKIE}"}\n`);
    expect(await enableSecrets(home)).toMatchObject({ apiKeys: 0, pentestSecrets: 0, traces: 1 });
    expect(leaks(await everything(home))).toEqual([]);
  });
  test("keys saved afterwards are sealed too, and a key changed later is sealed again", async () => {
    const { home } = await folder();
    await enableSecrets(home);
    await saveCredential(home, "openai", API_KEY);
    const file = await readFile(join(home, "credentials.json"), "utf8");
    expect(file).not.toContain(API_KEY);
    expect(JSON.parse(file).openai.startsWith(SEALED_PREFIX)).toBe(true);
    await saveCredential(home, "morph", OTHER_KEY);
    expect(await readCredentials(home)).toEqual({ openai: API_KEY, morph: OTHER_KEY });
    expect(leaks(await everything(home))).toEqual([]);
    await removeCredential(home, "openai");
    expect(await readCredentials(home)).toEqual({ morph: OTHER_KEY });
  });
  test("a key in the environment still wins over a saved one, and still works when the saved ones cannot be opened", async () => {
    const { home, keyFile } = await folder();
    await saveCredential(home, "openai", API_KEY);
    await enableSecrets(home);
    expect(effectiveCredentials(await readCredentials(home), { OPENAI_API_KEY: "from-the-environment" }).openai).toBe("from-the-environment");
    expect(effectiveCredentials(await readCredentials(home), {}).openai).toBe(API_KEY);
    await rm(keyFile);
    // The saved key is sealed and the key is gone, but the environment's key needs neither.
    expect(effectiveCredentials(await readCredentials(home), { OPENAI_API_KEY: "from-the-environment" }).openai).toBe("from-the-environment");
    expect(effectiveCredentials(await readCredentials(home), {}).openai).toBeUndefined();
  });
  test("a key sealed for one provider does not open as another's", async () => {
    const { home } = await folder();
    await enableSecrets(home);
    await saveCredential(home, "openai", API_KEY);
    await saveCredential(home, "anthropic", OTHER_KEY);
    const stored = JSON.parse(await readFile(join(home, "credentials.json"), "utf8")) as Record<string, string>;
    // Someone with the file but not the key swaps the two sealed values: the OpenAI key must not be sent to the other provider.
    await writeFile(join(home, "credentials.json"), JSON.stringify({ openai: stored.anthropic, anthropic: stored.openai }), { mode: 0o600 });
    expect(await readCredentials(home)).toEqual({});
    expect((await secretsReport(home)).unreadable).toBe(2);
  });
  test("the key is taken from the variable when it is set, and no key file is made", async () => {
    const { home, keyFile } = await folder();
    const key = randomBytes(32).toString("base64");
    process.env.OMNIWARRANT_SECRET_KEY = key;
    await saveCredential(home, "openai", API_KEY);
    const change = await enableSecrets(home);
    expect(change.key).toMatchObject({ source: "environment" });
    await expect(stat(keyFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readCredentials(home)).toEqual({ openai: API_KEY });
    expect(await everything(home)).not.toContain(key);
    // Without the variable the key is nowhere: locked, not empty.
    delete process.env.OMNIWARRANT_SECRET_KEY;
    expect(await readCredentials(home)).toEqual({});
    expect((await secretsReport(home)).view).toMatchObject({ state: "locked", problem: "key-missing" });
  });
  test("never makes a new key over sealed data, whatever is asked", async () => {
    const { home, keyFile } = await folder();
    await populate(home);
    await enableSecrets(home);
    await rm(keyFile);
    const before = await everything(home);
    for (const action of [enableSecrets, rotateSecrets, disableSecrets]) {
      const failure = await action(home).catch(error => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure.message).toContain("key");
    }
    await expect(stat(keyFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await everything(home)).toBe(before);
    // Not even when only the marker is left, or when only a sealed trace is.
    const lonely = await folder();
    await populate(lonely.home);
    await enableSecrets(lonely.home);
    await rm(lonely.keyFile);
    await rm(join(lonely.home, "credentials.json"));
    await expect(enableSecrets(lonely.home)).rejects.toThrow("key is missing");
  });
  test("a damaged marker stops the next secret from being written readable", async () => {
    const { home } = await folder();
    await enableSecrets(home);
    await writeFile(join(home, "secrets.json"), "{ nonsense");
    await expect(saveCredential(home, "openai", API_KEY)).rejects.toThrow("marker");
    expect(await everything(home)).not.toContain(API_KEY);
  });
});

describe("a key that is missing or wrong", () => {
  test("sealed keys are not returned, saving is refused, removing still works, and nothing is changed or written readable", async () => {
    const { home, keyFile } = await folder();
    await saveCredential(home, "openai", API_KEY);
    await enableSecrets(home);
    await rm(keyFile);
    const before = await readFile(join(home, "credentials.json"), "utf8");
    expect(await readCredentials(home)).toEqual({});
    const refused = await saveCredential(home, "anthropic", OTHER_KEY).catch(error => error);
    expect(refused).toBeInstanceOf(SecretsLockedError);
    expect(refused.problem).toBe("key-missing");
    expect(refused.message).toContain(keyFile);
    expect(refused.message).not.toContain(OTHER_KEY);
    expect(await readFile(join(home, "credentials.json"), "utf8")).toBe(before);
    await removeCredential(home, "openai");
    expect(JSON.parse(await readFile(join(home, "credentials.json"), "utf8"))).toEqual({});
  });
  test("another key than the one that sealed them is told apart from a damaged file", async () => {
    const { home, keyFile } = await folder();
    await saveCredential(home, "openai", API_KEY);
    await enableSecrets(home);
    await writeFile(keyFile, `${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
    const vault = await openVault(home);
    expect(vault.usable()).toMatchObject({ problem: "wrong-key" });
    expect(await readCredentials(home)).toEqual({});
    expect((await secretsReport(home)).view).toMatchObject({ state: "locked", problem: "wrong-key" });
  });
  test("reset forgets only what the key in use cannot open, then encryption can be turned on again with a new key", async () => {
    const { home, keyFile } = await folder();
    const saved = await populate(home);
    await enableSecrets(home);
    await rm(keyFile);
    const change = await resetSecrets(home);
    expect(change).toMatchObject({ apiKeys: 2, pentestSecrets: 4, traces: 2 });
    expect(await readMarker(home)).toBeUndefined();
    expect(await readCredentials(home)).toEqual({});
    const engagement = JSON.parse(await readFile(saved.engagementFile, "utf8"));
    expect(engagement).toMatchObject({ name: "Staging", credentials: [], headers: [] });
    await expect(stat(join(saved.folderOfRun, "transcript.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
    // The report was never sealed and is still there.
    expect(await readFile(join(saved.folderOfRun, "report.json"), "utf8")).toContain("findings");
    await enableSecrets(home);
    await saveCredential(home, "openai", API_KEY);
    expect(await readCredentials(home)).toEqual({ openai: API_KEY });
  });
  test("reset touches nothing that the key opens", async () => {
    const { home } = await folder();
    await populate(home);
    await enableSecrets(home);
    const before = await everything(home);
    expect(await resetSecrets(home)).toMatchObject({ apiKeys: 0, pentestSecrets: 0, traces: 0 });
    expect(await everything(home)).toBe(before);
    expect(await readMarker(home)).toBeDefined();
  });
});

describe("turning encryption off, and changing the key", () => {
  test("off writes everything back readable, drops the marker and keeps the key file", async () => {
    const { home, keyFile } = await folder();
    const saved = await populate(home);
    const before = await readFile(saved.engagementFile, "utf8");
    await enableSecrets(home);
    const change = await disableSecrets(home);
    expect(change).toMatchObject({ apiKeys: 2, pentestSecrets: 4, traces: 2, failed: [] });
    expect(await readMarker(home)).toBeUndefined();
    expect(leaks(await everything(home)).sort()).toEqual([...PLAIN].sort());
    expect(JSON.parse(await readFile(saved.engagementFile, "utf8"))).toEqual(JSON.parse(before));
    expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
    expect((await stat(keyFile)).isFile()).toBe(true);
    // Saved from now on readable again.
    await saveCredential(home, "morph", "morph-key-1");
    expect(JSON.parse(await readFile(join(home, "credentials.json"), "utf8")).morph).toBe("morph-key-1");
  });
  test("off with a key that does not open everything keeps the marker and says which file", async () => {
    const { home, keyFile } = await folder();
    await populate(home);
    await enableSecrets(home);
    await writeFile(keyFile, `${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
    await expect(disableSecrets(home)).rejects.toBeInstanceOf(SecretsLockedError);
    expect(await readMarker(home)).toBeDefined();
    expect(leaks(await everything(home))).toEqual([]);
  });
  test("a new key seals everything again, and the old key no longer opens it", async () => {
    const { home, keyFile } = await folder();
    const saved = await populate(home);
    await enableSecrets(home);
    const oldKey = Buffer.from((await readFile(keyFile, "utf8")).trim(), "base64");
    const oldStored = JSON.parse(await readFile(join(home, "credentials.json"), "utf8")) as Record<string, string>;
    const change = await rotateSecrets(home);
    expect(change).toMatchObject({ apiKeys: 2, pentestSecrets: 4, traces: 2, failed: [] });
    expect(change.key!.id).not.toBe(keyId(oldKey));
    const newKey = Buffer.from((await readFile(keyFile, "utf8")).trim(), "base64");
    expect(newKey.equals(oldKey)).toBe(false);
    await expectMode(keyFile, 0o600);
    await expect(stat(`${keyFile}.next`)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readMarker(home))!.keyId).toBe(keyId(newKey));
    expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
    expect(leaks(await everything(home))).toEqual([]);
    const stored = JSON.parse(await readFile(join(home, "credentials.json"), "utf8")) as Record<string, string>;
    expect(stored.openai).not.toBe(oldStored.openai);
    expect(() => openValue(oldKey, aadCredential("openai"), stored.openai!)).toThrow();
    expect(openValue(newKey, aadCredential("openai"), stored.openai!)).toBe(API_KEY);
    expect((await readFile(join(saved.folderOfRun, "transcript.jsonl"), "utf8")).startsWith(SEALED_PREFIX)).toBe(true);
    expect((await secretsReport(home)).unreadable).toBe(0);
  });
  test("a rotation that stopped part of the way is finished by running it again", async () => {
    const { home, keyFile } = await folder();
    await populate(home);
    await enableSecrets(home);
    const staged = `${keyFile}.next`;
    // The new key waits beside the file and some secrets are under it already; the marker still names the old key.
    const next = await createKeyFile(staged);
    const stored = JSON.parse(await readFile(join(home, "credentials.json"), "utf8")) as Record<string, string>;
    const oldKey = Buffer.from((await readFile(keyFile, "utf8")).trim(), "base64");
    const resealed = { ...stored, openai: sealValue(next, aadCredential("openai"), openValue(oldKey, aadCredential("openai"), stored.openai!)) };
    await writeFile(join(home, "credentials.json"), JSON.stringify(resealed), { mode: 0o600 });
    const finished = await rotateSecrets(home);
    expect(finished.failed).toEqual([]);
    expect(Buffer.from((await readFile(keyFile, "utf8")).trim(), "base64").equals(next)).toBe(true);
    await expect(stat(staged)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
    expect((await secretsReport(home)).unreadable).toBe(0);
    expect(leaks(await everything(home))).toEqual([]);
  });
  test("a rotation that stopped after the marker is read with the waiting key at once, and is finished by running it again", async () => {
    const { home, keyFile } = await folder();
    await populate(home);
    await enableSecrets(home);
    const oldFile = await readFile(keyFile, "utf8");
    await rotateSecrets(home);
    // Put the files back as a stop after the marker leaves them: everything and the marker under the new key, the file still the old one.
    const newFile = await readFile(keyFile, "utf8");
    await writeFile(`${keyFile}.next`, newFile, { mode: 0o600 });
    await writeFile(keyFile, oldFile, { mode: 0o600 });
    expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
    expect((await secretsReport(home)).view.state).toBe("on");
    const finished = await rotateSecrets(home);
    expect(finished.failed).toEqual([]);
    expect(await readFile(keyFile, "utf8")).not.toBe(oldFile);
    await expect(stat(`${keyFile}.next`)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
    expect((await secretsReport(home)).unreadable).toBe(0);
  });
  test("a key from the variable is the person's to change, and encryption off cannot be rotated", async () => {
    const { home } = await folder();
    await expect(rotateSecrets(home)).rejects.toThrow("Turn it on first");
    process.env.OMNIWARRANT_SECRET_KEY = randomBytes(32).toString("base64");
    await enableSecrets(home);
    await expect(rotateSecrets(home)).rejects.toThrow("OMNIWARRANT_SECRET_KEY");
  });
});

describe("what the status says", () => {
  test("counts what is sealed and what is still readable, and never shows a value", async () => {
    const { home, keyFile } = await folder();
    await populate(home);
    const off = await secretsReport(home);
    expect(off.view).toMatchObject({ state: "off", keySource: "file", keyFile });
    expect(off).toMatchObject({ apiKeys: { sealed: 0, plain: 2 }, pentestSecrets: { sealed: 0, plain: 4 }, traces: { sealed: 0, plain: 2 }, unreadable: 0 });
    await enableSecrets(home);
    const on = await secretsReport(home);
    expect(on.view.state).toBe("on");
    expect(on).toMatchObject({ apiKeys: { sealed: 2, plain: 0 }, pentestSecrets: { sealed: 4, plain: 0 }, traces: { sealed: 2, plain: 0 }, unreadable: 0 });
    expect(on.keyId).toMatch(/^[a-f0-9]{8}$/);
    expect(leaks(JSON.stringify(on))).toEqual([]);
  });
});
