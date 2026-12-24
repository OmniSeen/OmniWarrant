import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { helpFor, parseCli, validateCli } from "../src/cli/args";
import { runCli } from "../src/cli/run";
import { credentialsCheck } from "../src/core/doctor";
import { readCredentials, saveCredential } from "../src/core/credentials";
import { SEALED_PREFIX } from "../src/core/secrets";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { SECRET_KEY_VARIABLE, secretsSummary, type SecretsView } from "../src/shared/secrets";
import { API_KEY, OTHER_KEY, PASSWORD, everything, leaks, populate, useSecretsFolders } from "./secrets-fixture";

/**
 * The places a person meets encryption of saved secrets: `omniwarrant secrets`, its help, the dashboard's Settings line
 * and the one request that turns it on. A copy of the data folder is checked for what it would carry.
 */

const { folder } = useSecretsFolders();

/** Runs a command in-process and returns what it printed, or the error it ended with. */
async function cli(home: string, ...args: string[]): Promise<{ out: string; error?: Error }> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => { lines.push(parts.join(" ")); };
  try { await runCli(args, new LocalWorkspace({ home })); return { out: lines.join("\n") }; }
  catch (error) { return { out: lines.join("\n"), error: error as Error }; }
  finally { console.log = log; }
}

test("secrets status says it is off, where the key will be made and what is readable, and changes nothing", async () => {
  const { home, keyFile } = await folder();
  await populate(home);
  // Starting any command brings the data folder to this version first; that is not what is being looked at.
  await new LocalWorkspace({ home }).prepareData();
  const before = await everything(home);
  const { out, error } = await cli(home, "secrets");
  expect(error).toBeUndefined();
  expect(out).toContain("Encryption of saved secrets: off");
  expect(out).toContain(keyFile);
  expect(out).toContain("Saved API keys: 0 sealed, 2 readable");
  expect(out).toContain("Test-account passwords, one-time-code secrets and header values: 0 sealed, 4 readable");
  expect(out).toContain("omniwarrant secrets enable");
  expect(leaks(out)).toEqual([]);
  expect(await everything(home)).toBe(before);
  await expect(stat(keyFile)).rejects.toMatchObject({ code: "ENOENT" });
  const json = await cli(home, "secrets", "status", "--json");
  expect(JSON.parse(json.out)).toMatchObject({ view: { state: "off", keySource: "file", keyFile }, apiKeys: { sealed: 0, plain: 2 } });
  expect(leaks(json.out)).toEqual([]);
});

test("secrets enable seals what is saved, says where the key is and that it is outside the data folder, and never prints a secret", async () => {
  const { home, keyFile } = await folder();
  await populate(home);
  const { out, error } = await cli(home, "secrets", "enable");
  expect(error).toBeUndefined();
  expect(out).toContain("Encryption of saved secrets is on.");
  expect(out).toContain("Sealed 2 saved keys, 4 test-account passwords, one-time-code secrets and header values and 2 raw traces.");
  expect(out).toContain(keyFile);
  expect(out).toContain("outside the data folder");
  expect(out).toContain("Keep a copy of it");
  expect(leaks(out)).toEqual([]);
  expect(leaks(await everything(home))).toEqual([]);
  expect((await readFile(join(home, "credentials.json"), "utf8")).includes(SEALED_PREFIX)).toBe(true);
  const status = await cli(home, "secrets");
  expect(status.out).toContain("Encryption of saved secrets: on (AES-256-GCM)");
  expect(status.out).toContain("Saved API keys: 2 sealed, 0 readable");
  expect(status.out).not.toContain("Turn it on");
});

test("secrets rotate changes the key and keeps the secrets; secrets disable writes them readable and keeps the key file", async () => {
  const { home, keyFile } = await folder();
  await populate(home);
  await cli(home, "secrets", "enable");
  const oldKey = await readFile(keyFile, "utf8");
  const rotated = await cli(home, "secrets", "rotate");
  expect(rotated.error).toBeUndefined();
  expect(rotated.out).toContain("The key was changed");
  expect(rotated.out).toContain("Re-encrypted 2 saved keys");
  expect(await readFile(keyFile, "utf8")).not.toBe(oldKey);
  expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
  const off = await cli(home, "secrets", "disable");
  expect(off.error).toBeUndefined();
  expect(off.out).toContain("Encryption of saved secrets is off.");
  expect(off.out).toContain("The key file was not deleted");
  expect((await stat(keyFile)).isFile()).toBe(true);
  expect(await readCredentials(home)).toEqual({ openai: API_KEY, anthropic: OTHER_KEY });
  expect((await everything(home)).includes(PASSWORD)).toBe(true);
});

test("secrets reset needs --yes, and forgets only what a lost key protected", async () => {
  const { home, keyFile } = await folder();
  await populate(home);
  await cli(home, "secrets", "enable");
  await rm(keyFile);
  const locked = await cli(home, "secrets");
  expect(locked.out).toContain("locked: the key cannot be used");
  expect(locked.out).toContain("omniwarrant secrets reset --yes");
  const refused = await cli(home, "secrets", "reset");
  expect(refused.error?.message).toContain("--yes");
  expect(refused.error?.message).toContain("cannot be undone");
  expect(await readFile(join(home, "secrets.json"), "utf8")).toContain("keyId");
  const done = await cli(home, "secrets", "reset", "--yes");
  expect(done.error).toBeUndefined();
  expect(done.out).toContain("Forgot 2 saved keys");
  expect(done.out).toContain("Enter them again in Settings.");
  expect(await readCredentials(home)).toEqual({});
  await expect(readFile(join(home, "secrets.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("the command refuses what it does not know, and --yes belongs to reset alone", async () => {
  const { home } = await folder();
  expect((await cli(home, "secrets", "explode")).error?.message).toContain("omniwarrant secrets");
  expect((await cli(home, "secrets", "enable", "--yes")).error?.message).toContain("--yes applies to omniwarrant secrets reset");
  expect(() => validateCli(["secrets", "a", "b"], parseCli(["secrets", "a", "b"]).values)).toThrow("Usage");
  expect(() => validateCli(["config"], parseCli(["config", "--yes"]).values)).toThrow("--yes is not supported here");
});

test("the help says it is off until turned on, where the key is, and what it does not protect against", () => {
  const text = helpFor("secrets");
  expect(text).toContain("It is off until you turn it on");
  expect(text).toContain(SECRET_KEY_VARIABLE);
  expect(text).toContain("secret.key");
  expect(text).toContain("not a program running under your account");
  expect(text).toContain("A lost key means entering the secrets again");
  expect(helpFor()).toContain("secrets [status|enable|disable|rotate|reset]");
});

test("Settings says what the state is, where the key is, and what a copy of the folder gets", () => {
  const file = "/home/ana/.config/omniwarrant/secret.key";
  const off: SecretsView = { state: "off", keySource: "file", keyFile: file };
  const on: SecretsView = { state: "on", keySource: "file", keyFile: file };
  expect(secretsSummary(off).value).toBe("Off");
  expect(secretsSummary(off).detail).toContain("stored as readable text");
  expect(secretsSummary(off).detail).toContain("not a program running under your account");
  expect(secretsSummary(on).value).toBe("Encrypted at rest");
  expect(secretsSummary(on).detail).toContain(file);
  expect(secretsSummary(on).detail).toContain("outside the storage directory");
  expect(secretsSummary(on).detail).toContain("have to be entered again");
  expect(secretsSummary({ ...on, keySource: "environment", keyFile: undefined }).detail).toContain(`the ${SECRET_KEY_VARIABLE} variable`);
  for (const problem of ["key-missing", "wrong-key", "unreadable-key"] as const) {
    const locked = secretsSummary({ ...on, state: "locked", problem });
    expect(locked.value).toBe("Locked");
    expect(locked.detail).toContain("cannot be read");
    expect(locked.detail).toContain("omniwarrant secrets reset --yes");
  }
  expect(secretsSummary({ ...on, state: "locked", problem: "wrong-key" }).detail).toContain("not the one that encrypted them");
});

async function api(base: string, path: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}

test("the dashboard shows the state in Settings, turns encryption on with one empty POST, and says why when the key is gone", async () => {
  const { home, keyFile } = await folder();
  await saveCredential(home, "openai", API_KEY);
  // A fake model list, so that saving a key through the API never asks a provider whether it is good.
  const workspace = new LocalWorkspace({ home, listModels: async () => [] });
  const server = startDashboard({ workspace, port: 0 });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const before = await api(base, "/api/settings");
    expect(before.body.settings.secrets).toEqual({ state: "off", keySource: "file", keyFile });
    // It is a change, so it needs the dashboard's header and nothing in the body.
    expect((await fetch(`${base}/api/secrets/enable`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
    expect((await api(base, "/api/secrets/enable", { method: "POST", body: { key: "x" } })).status).toBe(400);
    expect((await api(base, "/api/secrets/enable")).status).toBe(405);
    const turned = await api(base, "/api/secrets/enable", { method: "POST", body: {} });
    expect(turned.status).toBe(200);
    expect(turned.body.settings.secrets).toMatchObject({ state: "on", keySource: "file", keyFile });
    expect(turned.body.sealed).toEqual({ apiKeys: 1, pentestSecrets: 0, traces: 0 });
    expect(turned.body.failed).toBe(0);
    expect(JSON.stringify(turned.body)).not.toContain(API_KEY);
    expect(JSON.stringify(turned.body)).not.toContain(await readFile(keyFile, "utf8").then(text => text.trim()));
    expect((await readFile(join(home, "credentials.json"), "utf8")).includes(API_KEY)).toBe(false);
    // Saving through the API now seals the new key.
    expect((await api(base, "/api/providers/anthropic/credentials", { method: "POST", body: { key: OTHER_KEY } })).status).toBe(200);
    expect((await everything(home)).includes(OTHER_KEY)).toBe(false);
    // The key goes away: Settings still opens and says locked, and saving a key says why it cannot.
    await rm(keyFile);
    const locked = await api(base, "/api/settings");
    expect(locked.status).toBe(200);
    expect(locked.body.settings.secrets).toMatchObject({ state: "locked", problem: "key-missing" });
    expect(locked.body.settings.apiKeyConfigured).toBe(false);
    const refused = await api(base, "/api/providers/morph/credentials", { method: "POST", body: { key: "morph-key-123" } });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("key is missing");
    expect(refused.body.error).not.toContain("morph-key-123");
  } finally { server.stop(true); await workspace.shutdown(); }
});

test("a variable that is not a key is reported, not used as one", async () => {
  const { home } = await folder();
  process.env.OMNIWARRANT_SECRET_KEY = "bogus-value-xyz";
  try {
    const failed = await cli(home, "secrets", "enable");
    expect(failed.error?.message).toContain(SECRET_KEY_VARIABLE);
    expect(failed.error?.message).not.toContain("bogus-value-xyz");
    process.env.OMNIWARRANT_SECRET_KEY = randomBytes(32).toString("hex");
    const ok = await cli(home, "secrets", "enable");
    expect(ok.error).toBeUndefined();
    expect(ok.out).toContain(`the ${SECRET_KEY_VARIABLE} variable`);
  } finally { delete process.env.OMNIWARRANT_SECRET_KEY; }
});

test("the installation check says the saved keys are encrypted, and says why it cannot count them when the key is gone", () => {
  const file = "/home/ana/.config/omniwarrant/secret.key";
  const on: SecretsView = { state: "on", keySource: "file", keyFile: file };
  const sealed = credentialsCheck({ credentials: { count: 2, secrets: on } });
  expect(sealed).toMatchObject({ id: "data.credentials", status: "ok" });
  expect(sealed.detail).toContain("2 provider keys are saved. Their values are never shown.");
  expect(sealed.detail).toContain("They are encrypted at rest.");
  // Without encryption the line is as it always was.
  expect(credentialsCheck({ credentials: { count: 2 } }).detail).not.toContain("encrypted");
  // Sealed keys that cannot be opened read as none saved: that must not be reported as "no key is saved".
  const locked = credentialsCheck({ credentials: { count: 0, secrets: { ...on, state: "locked", problem: "key-missing" } } });
  expect(locked.status).toBe("fail");
  expect(locked.detail).toContain("cannot be read");
  expect(locked.detail).toContain(file);
  expect(locked.detail).not.toContain("No key is saved");
  expect(locked.fix).toContain(SECRET_KEY_VARIABLE);
});
