import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function run(args: string[], home?: string) {
  const cwd = home ?? await mkdtemp(join(tmpdir(), "omniwarrant-cli-privacy-"));
  if (!home) roots.push(cwd);
  const child = Bun.spawn([Bun.which("bun")!, resolve(import.meta.dir, "../src/cli/index.ts"), ...args], {
    cwd, env: { ...process.env, PATH: cwd, OMNIWARRANT_HOME: cwd, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", MORPH_API_KEY: "", OPENAI_MODEL: "gpt-5-mini" }, stdout: "pipe", stderr: "pipe",
  });
  return { code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text(), home: cwd };
}

test("strict offline mode is a setting the command line turns on and off, and it is off in a new workspace", async () => {
  const fresh = await run(["config"]);
  expect(fresh.code).toBe(0);
  expect(JSON.parse(fresh.out).strictOffline).toBeUndefined();
  const help = await run(["help", "config"]);
  expect(help.out).toContain("strictOffline takes on or off and is off until you turn it on");
  expect(help.out).toContain("only to the chosen model provider");
  const on = await run(["config", "set", "strictOffline", "on"], fresh.home);
  expect(on.code).toBe(0);
  expect(JSON.parse(on.out).strictOffline).toBe(true);
  expect(JSON.parse((await run(["config"], fresh.home)).out).strictOffline).toBe(true);
  const off = await run(["config", "set", "strictOffline", "off"], fresh.home);
  expect(JSON.parse(off.out).strictOffline).toBe(false);
  const unclear = await run(["config", "set", "strictOffline", "maybe"], fresh.home);
  expect(unclear.code).toBe(1);
  expect(unclear.out).toBe("");
  expect(JSON.parse((await run(["config"], fresh.home)).out).strictOffline).toBe(false);
}, 60_000);

test("with strict offline mode on, the command line refuses a scan with a provider that is not the chosen one before it sends anything", async () => {
  const set = await run(["config", "set", "strictOffline", "on"]);
  expect(set.code).toBe(0);
  const refused = await run(["scan", ".", "--anthropic", "--model", "claude-test", "--json"], set.home);
  expect(refused.code).toBe(1);
  expect(refused.out).toBe("");
  expect(refused.err).toContain("Strict offline mode is on, so OmniWarrant cannot contact api.anthropic.com. It only connects to api.openai.com.");
  // The refusal is on the record: the host, the reason, and nothing else.
  const record = await Bun.file(join(set.home, "outbound.jsonl")).text();
  expect(JSON.parse(record.trim())).toMatchObject({ host: "api.anthropic.com", reason: "model", via: "app", outcome: "refused" });
  expect(record).not.toContain("claude-test");
}, 60_000);
