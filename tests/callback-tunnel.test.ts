import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareCard, performCard } from "../src/core/chat-approvals";
import { confirmedTools, type ChatActions } from "../src/core/chat-tools";
import { draftMailbox, enableTunnel, readReceivers, receiversView, saveReceiver, viewOf } from "../src/core/receivers";
import { openChannels } from "../src/harnesses/pentest/channels";
import { cloudflaredAsset, isInstalled, type CloudflaredAsset } from "../src/harnesses/pentest/cloudflared";
import { startReceiver } from "../src/harnesses/pentest/receiver";
import { openTunnel } from "../src/harnesses/pentest/tunnel";
import { privacyChannels } from "../src/shared/privacy";
import { providerHosts } from "../src/shared/outbound";
import { callbackPatchSchema, receiversFor } from "../src/shared/receivers";

// cloudflared is never downloaded or started here: the download and the program are fakes.
const bytes = Buffer.from("not really cloudflared");
const asset: CloudflaredAsset = { file: "cloudflared-test", url: "https://example.test/cloudflared-test", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
const served = (body: Buffer) => async () => new Response(new Uint8Array(body));
const at = async (run: (home: string) => Promise<void>) => {
  const home = await mkdtemp(join(tmpdir(), "tunnel-"));
  try { await run(home); } finally { await rm(home, { recursive: true, force: true }); }
};

test("the temporary address is off by default, and the Privacy screen says so", () => at(async home => {
  const view = await receiversView(home);
  expect(view.callback.tunnel).toBeUndefined();
  expect(receiversFor(view, ["shop.example.com"]).names).toEqual([]);
  const channel = privacyChannels({ provider: providerHosts("openai", []), updateCheck: false, updatesConfigured: false }).find(item => item.id === "tunnel")!;
  expect(channel.state).toBe("off");
  // The general change route only switches it off.
  expect(callbackPatchSchema.safeParse({ tunnel: true }).success).toBe(false);
}));

test("every platform's download is pinned to a size and a checksum", () => {
  for (const [platform, arch] of [["win32", "x64"], ["linux", "x64"], ["linux", "arm64"], ["darwin", "x64"], ["darwin", "arm64"]] as const) {
    const found = cloudflaredAsset(platform, arch)!;
    expect(found.url.startsWith("https://github.com/cloudflare/cloudflared/releases/download/")).toBe(true);
    expect(found.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(found.size).toBeGreaterThan(1_000_000);
  }
  expect(cloudflaredAsset("sunos", "x64")).toBeUndefined();
});

test("it is switched on only for the confirmed file, with the published bytes", () => at(async home => {
  await expect(enableTunnel(home, "another-file", served(bytes), asset)).rejects.toThrow("not the one that was confirmed");
  await expect(enableTunnel(home, asset.file, served(Buffer.from("x".repeat(bytes.length))), asset)).rejects.toThrow("checksum");
  await expect(enableTunnel(home, asset.file, served(Buffer.concat([bytes, bytes])), asset)).rejects.toThrow("checksum");
  expect(await isInstalled(home, asset)).toBe(false);
  expect((await receiversView(home)).callback.tunnel).toBeUndefined();

  expect((await enableTunnel(home, asset.file, served(bytes), asset)).callback.tunnel).toBe(true);
  expect(await isInstalled(home, asset)).toBe(true);
  expect(receiversFor(await receiversView(home), ["shop.example.com"]).names).toEqual(["callback tunnel"]);
  expect(receiversFor(await receiversView(home), ["localhost"]).names).toEqual(["callback lab"]);
  await saveReceiver(home, "callback", { tunnel: false });
  expect((await receiversView(home)).callback.tunnel).toBeUndefined();
}));

test("the listener that is published notes calls, and cannot list them, token or not", async () => {
  const receiver = startReceiver({ token: "secret-token-1234", split: true });
  const auth = { headers: { authorization: "Bearer secret-token-1234" } };
  try {
    const published = `http://127.0.0.1:${receiver.port}`, local = `http://127.0.0.1:${receiver.readPort}`;
    expect((await fetch(`${published}/c/abcdefgh12345678`)).status).toBe(200);
    expect((await fetch(`${published}/hits`, auth)).status).toBe(404);
    expect((await fetch(`${published}/hits`, { method: "DELETE", ...auth })).status).toBe(404);
    expect((await fetch(`${local}/c/abcdefgh12345678`)).status).toBe(404);
    expect((await fetch(`${local}/hits`)).status).toBe(401);
    expect(((await (await fetch(`${local}/hits`, auth)).json()) as { hits: unknown[] }).hits).toHaveLength(1);
    let refused = 0;
    for (let call = 0; call < 320; call++) if ((await fetch(`${published}/c/abcdefgh12345678`)).status === 429) refused++;
    expect(refused).toBeGreaterThan(0);
  } finally { receiver.stop(); }
});

const printing = (...lines: string[]) => new ReadableStream<Uint8Array>({ start(out) { for (const line of lines) out.enqueue(new TextEncoder().encode(`${line}\n`)); out.close(); } });

test("the tunnel leads to the one port, with a configuration of its own, and is killed when stopped", async () => {
  let asked: { command: string[]; env: Record<string, string> } | undefined, killed = 0;
  const tunnel = await openTunnel({
    port: 4567, program: async () => "cloudflared",
    spawn: (command, { env }) => {
      asked = { command, env };
      return { stderr: printing('failed to reach https://api.trycloudflare.com/tunnel', "|  https://quiet-red-fox.trycloudflare.com  |"), kill: () => { killed++; } };
    },
  });
  expect(tunnel.url).toBe("https://quiet-red-fox.trycloudflare.com");
  expect(asked!.command).toContain("http://127.0.0.1:4567");
  expect(asked!.command).toContain("--config");
  expect(Object.keys(asked!.env).filter(name => name.startsWith("TUNNEL"))).toEqual([]);
  tunnel.stop();
  expect(killed).toBe(1);
  await expect(openTunnel({ port: 1, program: async () => "cloudflared", spawn: () => ({ stderr: printing("error"), kill: () => {} }) })).rejects.toThrow();
});

test("a run opens a tunnel only when its consent named it, and closes it with the run", async () => {
  const config = { mailbox: {}, callback: { tunnel: true } };
  const opened: number[] = [], stopped: string[] = [], handed: string[] = [];
  const options = {
    targets: ["shop.example.com"], read: async () => config,
    listen: () => ({ port: 4567, readPort: 4568, stop: () => { stopped.push("receiver"); } }),
    tunnel: async ({ port }: { port: number }) => { opened.push(port); return { url: "https://quiet-red-fox.trycloudflare.com", stop: () => { stopped.push("tunnel"); } }; },
    outbound: { handOver: async (reason: string, to: { host: string }) => { handed.push(`${reason} ${to.host}`); } },
  };
  expect((await openChannels({ ...options, consented: ["callback lab"] })).engagement).toEqual({});
  expect(opened).toEqual([]);

  const run = await openChannels({ ...options, consented: receiversFor(viewOf(config), options.targets).names });
  expect(run.engagement.callbacks).toMatchObject({ url: "https://quiet-red-fox.trycloudflare.com", read_url: "http://host.docker.internal:4568" });
  expect(run.controlPorts).toEqual([4567, 4568]);
  expect(handed).toEqual(["tunnel api.trycloudflare.com"]);
  run.close();
  expect(stopped).toEqual(["tunnel", "receiver"]);

  const failed = await openChannels({ ...options, consented: ["callback tunnel"], tunnel: async () => { throw new Error("no"); } });
  expect(failed.engagement).toEqual({});
  expect(failed.notices).toHaveLength(1);
});

test("the Assistant changes these only by card, and never takes a password", () => at(async home => {
  expect(confirmedTools.has("set_callbacks") && confirmedTools.has("fill_mailbox")).toBe(true);
  const saved = { host: "imap.example.com", port: 993, user: "me", address: "me@example.com" };
  await saveReceiver(home, "mailbox", { imap: { ...saved, password: "app pass word" } });
  const downloaded: string[] = [];
  const actions = { receivers: {
    view: () => receiversView(home), save: (kind: "mailbox" | "callback", patch: Parameters<typeof saveReceiver>[2]) => saveReceiver(home, kind, patch),
    draft: (draft: unknown) => draftMailbox(home, draft),
    tunnelProgram: async () => ({ version: "1", file: asset.file, url: asset.url, size: asset.size, installed: false }),
    enableTunnel: async (file: string) => { downloaded.push(file); },
  } } as unknown as ChatActions;

  const asked = { host: "imap.gmail.com", port: 993, user: "someone@gmail.com", address: "someone@gmail.com" };
  const fill = await prepareCard(actions, "fill_mailbox", { ...asked, password: "typed-in-chat" });
  expect(JSON.stringify(fill)).not.toContain("typed-in-chat");
  const done = await performCard(actions, fill as never);
  expect(done).toMatchObject({ link: "#/settings/tools/receivers" });
  // Only a draft: the saved server, and so where the saved password goes, is unchanged.
  expect((await readReceivers(home)).mailbox).toEqual({ imap: { ...saved, password: "app pass word" }, draft: asked });
  expect(JSON.stringify(await receiversView(home))).not.toContain("pass word");

  const card = await prepareCard(actions, "set_callbacks", { lab_receiver: "off", temporary_address: "on" });
  expect(card.detail.join(" ")).toContain(asset.file);
  expect(card.detail.join(" ")).toContain(asset.url);
  expect(downloaded).toEqual([]);
  await performCard(actions, card as never);
  expect(downloaded).toEqual([asset.file]);
  expect((await receiversView(home)).callback.lab).toBe(false);
}));
