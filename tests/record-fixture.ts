import { afterEach } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../src/core/authorization-record";
import { enableSigning } from "../src/core/record-signing";
import { buildReportBundle, recordPaths, recordRunEnd, recordRunStart, verifyRunRecord, type RecordEnvironment, type RecordedEngagement } from "../src/harnesses/pentest/authorization-record";
import { evidenceRedactor } from "../src/harnesses/pentest/redaction";
import type { AuthorizationManifest } from "../src/shared/authorization-record";
import type { PentestRunApproval } from "../src/shared/pentest-consent";

/** What the tests of the authorization record share: a data folder with one run in it, written the way a run writes it. */

export { sha256Hex };
export const ENGAGEMENT = "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b";
export const RUN = "7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
export const PASSWORD = "hunter2-correct-horse";
export const HEADER_VALUE = "tenant-key-abcdef123456";
export const START = "2026-12-23T10:00:00.000Z";

export const engagement: RecordedEngagement = {
  id: ENGAGEMENT, name: "Staging", targetUrl: "https://staging.example.com", scope: ["staging.example.com", "*.api.example.com"], deny: ["admin.staging.example.com"],
  authorization: { authorizedBy: "Jordan Lee", reference: "SOW-12" },
  rules: { destructive: false, scanners: true, acceptInvalidTls: false, maxRequestsPerSecond: 20 },
  budget: { minutes: 120, usd: 200, tokens: 5_000_000 },
  credentials: [{ username: "a@example.com", password: PASSWORD }], headers: [{ name: "X-Tenant", value: HEADER_VALUE }], sourcePath: "",
};

export const consent = (action: "start" | "resume", by = "Jordan Lee", at = "2026-12-23T09:59:00.000Z"): PentestRunApproval => ({
  via: "dashboard", action, at, authorizedBy: by, reference: "SOW-12", targets: ["staging.example.com", "*.api.example.com"], excluded: ["admin.staging.example.com"],
});

const folders: string[] = [];
/** Removes the folders of every world a test made, after each test. Call it once at the top of a test file. */
export function useWorlds(): void {
  afterEach(async () => { await Promise.all(folders.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
}

/**
 * A data folder with one run's folder, and a clock that moves a second at each look. `engagement` changes what the saved pentest says
 * (its address, its name); `expected` on `start` and `verify` is the run's own word that a record was started for it.
 */
export async function world(options: { signing?: boolean; engagement?: Partial<RecordedEngagement> } = {}) {
  const base = await mkdtemp(join(tmpdir(), "omniwarrant-record-"));
  folders.push(base);
  const home = join(base, "home");
  const runs = join(home, "pentests", ENGAGEMENT, "runs");
  const folder = join(runs, RUN);
  await mkdir(folder, { recursive: true });
  let tick = 0;
  const env = { OMNIWARRANT_SIGNING_KEY_FILE: join(base, "keys", "record-signing.key") } as NodeJS.ProcessEnv;
  const record: RecordEnvironment = { home, version: "9.9.9-test", env, now: () => new Date(Date.parse(START) + 1000 * tick++) };
  if (options.signing) await enableSigning(home, env);
  const paths = recordPaths(runs, RUN);
  const files: Record<string, string> = {
    "report.md": `# Report\n\nThe tester signed in with ${PASSWORD} and found nothing else.\n`,
    "report.json": JSON.stringify({ findings: [], note: `password ${PASSWORD}` }),
    "events.jsonl": `${JSON.stringify({ event: "phase", text: "testing" })}\n`,
    "transcript.jsonl": `${JSON.stringify({ event: "tool_started", command: `curl -u a@example.com:${PASSWORD} https://staging.example.com/` })}\n`,
    "proxy-log.jsonl": `${JSON.stringify({ decision: "allowed", host: "staging.example.com" })}\n`,
    "engagement.public.json": JSON.stringify({ target_url: "https://staging.example.com" }),
  };
  const write = async (name: string, text: string) => { await mkdir(join(folder, ...name.split("/").slice(0, -1)), { recursive: true }); await writeFile(join(folder, ...name.split("/")), text); };
  const lay = async () => { for (const [name, text] of Object.entries(files)) await write(name, text); };
  const subject: RecordedEngagement = { ...engagement, ...options.engagement };
  /** `null` is a run started inside the program, with no consent dialog. */
  const start = (action: "start" | "resume" = "start", approval: PentestRunApproval | null = consent(action), expected = false) =>
    recordRunStart(record, runs, { runId: RUN, engagementId: ENGAGEMENT, startedAt: START, action, engagement: subject, ...(approval ? { approval } : {}), ...(expected ? { expected } : {}) });
  const end = (state = "complete") => recordRunEnd(record, runs, { runId: RUN, engagementId: ENGAGEMENT, startedAt: START, state, finishedAt: "2026-12-23T10:30:00.000Z", folder });
  const redact = evidenceRedactor([PASSWORD]);
  const bundle = () => buildReportBundle(record, runs, { runId: RUN, engagementId: ENGAGEMENT, startedAt: START, folder, redact });
  const verify = (expected = false) => verifyRunRecord(home, runs, RUN, env, expected ? { expected } : {});
  const manifest = async () => JSON.parse(await readFile(paths.manifest, "utf8")) as AuthorizationManifest;
  /** A run that started, ended and has its bundle: the usual record. */
  const finished = async () => { await lay(); await start(); await end(); await bundle(); };
  return { base, home, runs, folder, env, record, paths, files, write, lay, start, end, bundle, verify, manifest, finished };
}

