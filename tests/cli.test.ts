import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { stopDashboard } from "../src/cli/dashboard";
const roots: string[] = [];
afterEach(async () => {await Promise.all(roots.splice(0).map(root => rm(root,{recursive:true,force:true})));});
async function run(args: string[], home?: string) {
  const cwd=home ?? await mkdtemp(join(tmpdir(),"omniwarrant-cli-"));
  if (!home) roots.push(cwd);
  const child = Bun.spawn([Bun.which("bun")!,resolve(import.meta.dir,"../src/cli/index.ts"),...args],{cwd,env:{...process.env,PATH:cwd,OMNIWARRANT_HOME:cwd,OPENAI_API_KEY:"",OPENAI_MODEL:"gpt-5-mini",OPENAI_REASONING_EFFORT:"high"},stdout:"pipe",stderr:"pipe"});
  return {code:await child.exited,out:await new Response(child.stdout).text(),err:await new Response(child.stderr).text(),home:cwd};
}
test("CLI works outside its source directory and keeps JSON stdout clean",async()=>{
  const result=await run(["scans","--json"]);
  expect(result.code).toBe(0);expect(JSON.parse(result.out)).toEqual([]);expect(result.err).toBe("");
}, 30_000);
test("default command starts and reuses the dashboard without a terminal menu",async()=>{
  const home=await mkdtemp(join(tmpdir(),"omniwarrant-default-")); roots.push(home);
  const probe=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response()});
  const port=probe.port!; await probe.stop(true);
  const workspace=new LocalWorkspace({home});
  try {
    const first=await run(["--no-open","--port",String(port)],home);
    expect(first.code).toBe(0);expect(first.out).toContain(`OmniWarrant dashboard: http://127.0.0.1:${port}`);
    expect(first.out).not.toContain("What would you like");expect(first.err).toBe("");
    // With no browser opened, the way in is a sign-in link that works once; the dashboard answers its owner only.
    const link=/Sign in \(this link works once, for two minutes\): (\S+)/.exec(first.out)?.[1];
    expect(link).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/\\?session=[a-f0-9]{48}$`));
    expect((await fetch(`http://127.0.0.1:${port}/api/scans`,{headers:{"X-OmniWarrant-Client":"dashboard"}})).status).toBe(401);
    const signedIn=await fetch(link!,{redirect:"manual"});expect(signedIn.status).toBe(303);
    const cookie=signedIn.headers.get("set-cookie")!.split(";")[0]!;
    expect((await fetch(`http://127.0.0.1:${port}/api/scans`,{headers:{"X-OmniWarrant-Client":"dashboard",Cookie:cookie}})).status).toBe(200);
    expect((await fetch(link!,{redirect:"manual"})).status).toBe(401);
    const initial=await fetch(`http://127.0.0.1:${port}/api/health`).then(r=>r.json());
    const second=await run(["--no-open","--port",String(port)],home);
    expect(second.code).toBe(0);expect(second.out.split("\n")[0]).toBe(first.out.split("\n")[0]);
    // Each run asks for a link of its own: a code is never given twice.
    expect(/Sign in \(this link works once, for two minutes\): (\S+)/.exec(second.out)?.[1]).not.toBe(link);
    const reused=await fetch(`http://127.0.0.1:${port}/api/health`).then(r=>r.json());
    expect(reused.instanceId).toBe(initial.instanceId);
  } finally { await stopDashboard(workspace,port); }
}, 30_000);
test("CLI settings persist and explicit default reasoning overrides the environment",async()=>{
  const first=await run(["config","set","workers","3"]);
  expect(first.code).toBe(0);expect(JSON.parse(first.out).workers).toBe(3);
  const next=await run(["config","set","reasoning","default"],first.home);
  expect(next.code).toBe(0);expect(JSON.parse(next.out).reasoning).toBeUndefined();
  const saved=await run(["config"],first.home);expect(JSON.parse(saved.out).workers).toBe(3);expect(JSON.parse(saved.out).reasoning).toBeUndefined();
}, 30_000);
test("CLI missing credentials and invalid flags fail without emitting a false report",async()=>{
  const result=await run(["scan",".","--json"]);
  expect(result.code).toBe(1);expect(result.out).toBe("");expect(result.err).toContain("OPENAI_API_KEY");
  const invalid=await run(["scan",".","--workers","0","--json"]);
  expect(invalid.code).toBe(1);expect(invalid.out).toBe("");
}, 30_000);

test("help topics, aliases and version work without initializing a workspace", async () => {
  for (const args of [["help", "scan"], ["scan", "--help"], ["help", "history"]]) {
    const result = await run(args);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Usage: omniwarrant");
    expect(result.err).toBe("");
  }
  const version = await run(["version"]);
  expect(version.out.trim()).toBe((await import("../package.json")).version);
  expect((await run(["help", "missing"])).code).toBe(1);
}, 30_000);

test("ignored options, conflicting providers and extra arguments fail before scanning", async () => {
  const invalid = [
    ["scan", "--codex", "--claude-code"],
    ["scan", "--codex", "--provider", "codex"],
    ["scan", ".", "extra"],
    ["scan", "--all"],
    ["scans", ".", "--all"],
    ["scans", "--codex"],
    ["resume", "missing", "--codex"],
    ["dashboard", "bad-action"],
    ["dashboard", "stop", "--no-open"],
    ["config", "set", "model", "test", "extra"],
  ];
  for (const args of invalid) {
    const result = await run(args);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain("OmniWarrant:");
    expect(await new LocalWorkspace({ home: result.home }).listScans()).toEqual([]);
  }
}, 30_000);

test("the telemetry setting is gone: setting it says so, and the help promises no event", async () => {
  const result = await run(["config", "set", "telemetry", "off"]);
  expect(result.code).toBe(1);
  expect(result.out).toBe("");
  expect(result.err).toContain("OmniWarrant has no telemetry, so there is nothing to turn off.");
  const help = await run(["help"]);
  expect(help.code).toBe(0);
  expect(help.out).toContain("no account, no telemetry and no automatic update check unless you turn on the optional one (it is off by default)");
  expect(help.out).not.toMatch(/anonymous event|config set telemetry/);
  // The update check is a setting the person turns on, never one they must turn off.
  const config = await run(["help", "config"]);
  expect(config.out).toContain("updateCheck takes on or off and is off until you turn it on");
  const saved = await run(["config", "set", "updateCheck", "on"], help.home);
  expect(saved.code).toBe(0);
  expect(JSON.parse(saved.out).updateCheck).toBe(true);
  expect(JSON.parse((await run(["config"], saved.home)).out).updateCheck).toBe(true);
  expect(JSON.parse((await run(["config"])).out).updateCheck).toBeUndefined();
}, 60_000);
