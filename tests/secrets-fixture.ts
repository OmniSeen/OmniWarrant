import { afterEach, beforeEach } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveCredential } from "../src/core/credentials";
import { SEALED_PREFIX } from "../src/core/secrets";

/**
 * What the tests of secrets at rest share: values that must never be found in a file once encryption is on, a data folder
 * that holds all of them, and a key file of each test's own (OMNIWARRANT_SECRET_KEY_FILE), never in the account's real
 * configuration folder.
 */

export const API_KEY = "sk-test-api-key-0123456789";
export const OTHER_KEY = "sk-ant-other-key-9876543210";
export const PASSWORD = "hunter2-correct-horse";
export const HEADER_VALUE = "tenant-key-abcdef123456";
export const COOKIE = "session=deadbeefcafe0123";
export const PLAIN = [API_KEY, OTHER_KEY, PASSWORD, HEADER_VALUE, COOKIE];

const VARIABLES = ["OMNIWARRANT_SECRET_KEY", "OMNIWARRANT_SECRET_KEY_FILE"] as const;

/** Registers, for the test file that calls it, the setup and clean-up of the environment and the folders; returns the folder maker. */
export function useSecretsFolders() {
  let original: Record<string, string | undefined> = {};
  const folders: string[] = [];
  beforeEach(() => { original = Object.fromEntries(VARIABLES.map(name => [name, process.env[name]])); delete process.env.OMNIWARRANT_SECRET_KEY; });
  afterEach(async () => {
    for (const name of VARIABLES) { if (original[name] === undefined) delete process.env[name]; else process.env[name] = original[name]; }
    await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true })));
  });
  async function folder() {
    const base = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-secrets-test-")));
    folders.push(base);
    const home = join(base, "home"), keyFile = join(base, "keys", "secret.key");
    await mkdir(home, { recursive: true, mode: 0o700 });
    process.env.OMNIWARRANT_SECRET_KEY_FILE = keyFile;
    return { base, home, keyFile };
  }
  return { folder };
}

/** A data folder as it is before encryption: saved keys, a pentest with an account and a header, and one run's traces. */
export async function populate(home: string) {
  await saveCredential(home, "openai", API_KEY);
  await saveCredential(home, "anthropic", OTHER_KEY);
  const id = crypto.randomUUID(), run = crypto.randomUUID();
  const engagement = join(home, "pentests", id);
  await mkdir(join(engagement, "runs", run), { recursive: true });
  const document = {
    schemaVersion: 1, id, name: "Staging", targetUrl: "https://staging.example.com", scope: ["staging.example.com"],
    credentials: [{ label: "user A", role: "user", username: "a@example.com", password: PASSWORD }],
    headers: [{ name: "X-Tenant", value: HEADER_VALUE }],
  };
  await writeFile(join(engagement, "engagement.json"), `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  // The copy an update keeps beside the file holds the same password.
  await writeFile(join(engagement, "engagement.json.v0.bak"), `${JSON.stringify({ ...document, schemaVersion: undefined }, null, 2)}\n`, { mode: 0o600 });
  const folderOfRun = join(engagement, "runs", run);
  await writeFile(join(folderOfRun, "transcript.jsonl"), `${JSON.stringify({ event: "tool_started", command: `curl -b '${COOKIE}' https://staging.example.com/` })}\n`, { mode: 0o600 });
  await writeFile(join(folderOfRun, "proxy-log.jsonl"), `${JSON.stringify({ decision: "allowed", path: `/a;${COOKIE}` })}\n`, { mode: 0o600 });
  await writeFile(join(folderOfRun, "report.json"), JSON.stringify({ findings: [] }), { mode: 0o600 });
  return { id, run, engagementFile: join(engagement, "engagement.json"), backup: join(engagement, "engagement.json.v0.bak"), folderOfRun };
}

/** A sealed value with one byte of its tag changed: what a damaged file leaves behind, and what no key opens. */
export function damaged(sealed: string): string {
  const bytes = Buffer.from(sealed.slice(SEALED_PREFIX.length), "base64");
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
  return SEALED_PREFIX + bytes.toString("base64");
}

/** Every byte of every file under a folder, as text: what a copy of the folder would carry. */
export async function everything(path: string): Promise<string> {
  const parts: string[] = [];
  // Sorted: a folder is not listed in the same order every time on every system.
  for (const name of (await readdir(path, { recursive: true })).sort()) {
    const full = join(path, name);
    if ((await stat(full)).isFile()) parts.push(await readFile(full, "utf8"));
  }
  return parts.join("\n");
}
/** Which of the secrets above a text still holds. */
export const leaks = (text: string) => PLAIN.filter(secret => text.includes(secret));
