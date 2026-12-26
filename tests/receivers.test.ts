import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readReceivers, receiversView, saveReceiver, viewOf } from "../src/core/receivers";
import { openChannels } from "../src/harnesses/pentest/channels";
import { receiverHandler } from "../src/harnesses/pentest/receiver";
import { privacyChannels } from "../src/shared/privacy";
import { providerHosts } from "../src/shared/outbound";
import { callbackConfigSchema, mailboxConfigSchema, receiversFor, type ReceiversView } from "../src/shared/receivers";
import { ReceiversStatus } from "../web/src/pages/pentests/ReceiversStatus";

const imap = { host: "imap.example.com", port: 993, user: "me", password: "app pass word", address: "me@example.com" };
const config = { mailbox: { trapUrl: "http://127.0.0.1:8025", imap }, callback: { lab: true, own: { url: "https://cb.example.net", token: "t".repeat(32) } } };

test("the mailbox is off until set up, the receiver for labs on until switched off", async () => {
  const home = await mkdtemp(join(tmpdir(), "receivers-"));
  try {
    const view = await receiversView(home);
    expect(view).toEqual({ mailbox: {}, callback: { lab: true } });
    expect(receiversFor(view, ["localhost:8080"]).names).toEqual(["callback lab"]);
    expect(receiversFor(view, ["shop.example.com"]).names).toEqual([]);
    const channels = privacyChannels({ provider: providerHosts("openai", []), updateCheck: false, updatesConfigured: false });
    expect(channels.filter(item => item.id === "mailbox" || item.id === "callback").map(item => item.state)).toEqual(["off", "off"]);

    await saveReceiver(home, "mailbox", config.mailbox);
    expect(JSON.stringify(await receiversView(home))).not.toContain("pass word");
    expect((await readReceivers(home)).mailbox.imap?.password).toBe("app pass word");
    await saveReceiver(home, "mailbox", { trapUrl: null });
    expect((await readReceivers(home)).mailbox).toEqual({ imap: config.mailbox.imap });
    await saveReceiver(home, "mailbox", { imap: null });
    expect((await receiversView(home)).mailbox).toEqual({});

    // Switched off, it stays off, also once a receiver of one's own is added and removed.
    await saveReceiver(home, "callback", { lab: false });
    expect((await receiversView(home)).callback).toEqual({ lab: false });
    await saveReceiver(home, "callback", { own: config.callback.own });
    await saveReceiver(home, "callback", { own: null });
    expect((await receiversView(home)).callback).toEqual({ lab: false });
    expect(receiversFor(await receiversView(home), ["localhost:8080"]).names).toEqual([]);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("a lab uses the local ones, a real target the person's own", () => {
  const view = viewOf(config);
  expect(receiversFor(view, ["127.0.0.1:8888", "host.docker.internal"])).toMatchObject({ mailbox: "trap", callback: "lab" });
  expect(receiversFor(view, ["localhost", "shop.example.com"])).toMatchObject({ mailbox: "imap", callback: "own" });
  expect(mailboxConfigSchema.safeParse({ trapUrl: "http://mail.example.com" }).success).toBe(false);
  expect(callbackConfigSchema.safeParse({ own: { url: "http://cb.example.net", token: "t".repeat(32) } }).success).toBe(false);
});

test("a run uses only what its consent named", async () => {
  const listened: number[] = [], stopped: number[] = [], handed: string[] = [];
  const options = {
    read: async () => config,
    listen: () => { listened.push(1); return { port: 4567, stop: () => { stopped.push(1); } }; },
    outbound: { handOver: async (reason: string, to: { host: string }) => { handed.push(`${reason} ${to.host}`); } },
  };
  const none = await openChannels({ ...options, targets: ["localhost:80"], consented: undefined });
  expect(none.engagement).toEqual({});
  expect(listened).toEqual([]);

  const lab = await openChannels({ ...options, targets: ["localhost:80"], consented: receiversFor(viewOf(config), ["localhost:80"]).names });
  expect(lab.engagement.mailbox).toMatchObject({ kind: "trap", url: "http://host.docker.internal:8025" });
  expect(lab.engagement.callbacks).toMatchObject({ url: "http://host.docker.internal:4567" });
  expect(lab.controlPorts).toEqual([8025, 4567]);
  lab.close();
  expect(stopped).toEqual([1]);

  const real = await openChannels({ ...options, targets: ["shop.example.com"], consented: receiversFor(viewOf(config), ["shop.example.com"]).names });
  expect(real.engagement.mailbox).toMatchObject({ kind: "imap", host: "imap.example.com" });
  expect(real.engagement.mailbox!.addresses.every(address => /^me\+ow[a-f0-9]+\d@example\.com$/.test(address))).toBe(true);
  expect(real.engagement.callbacks).toMatchObject({ url: "https://cb.example.net" });
  expect(handed).toContain("mailbox imap.example.com");
  expect(handed).toContain("callback cb.example.net");

  // Another mailbox than the one named, and a refusal by strict offline mode, leave it off.
  const changed = await openChannels({ ...options, targets: ["shop.example.com"], consented: ["mailbox imap other@example.com imap.example.com"] });
  expect(changed.engagement).toEqual({});
  const refused = await openChannels({ ...options, targets: ["shop.example.com"], consented: receiversFor(viewOf(config), ["shop.example.com"]).names,
    outbound: { handOver: async () => { throw new Error("Strict offline mode is on."); } } });
  expect(refused.engagement).toEqual({});
  expect(refused.notices).toHaveLength(2);
});

test("the receiver gives what it noted only to who holds the token", async () => {
  const handle = receiverHandler("secret-token");
  expect(handle(new Request("http://x/c/abcdefgh12345678/p?d=1", { method: "POST", body: "ignored" })).status).toBe(200);
  expect(handle(new Request("http://x/anything")).status).toBe(404);
  expect(handle(new Request("http://x/hits")).status).toBe(401);
  const listed = await handle(new Request("http://x/hits?since=0", { headers: { authorization: "Bearer secret-token" } })).json() as { hits: { mark: string; path: string }[] };
  expect(listed.hits).toEqual([expect.objectContaining({ mark: "abcdefgh12345678", path: "/c/abcdefgh12345678/p?d=1" })]);
});

test("the status before a run says what is set up, and links to the settings for what is not", () => {
  const status = (saved: ReceiversView, targets: string[]) => renderToStaticMarkup(createElement(ReceiversStatus, { saved, targets }));
  const link = 'href="#/settings/tools/receivers" target="_blank"';
  const count = (page: string, part: string) => page.split(part).length - 1;

  const lab = status({ mailbox: {}, callback: { lab: true } }, ["localhost:8080"]);
  expect([count(lab, "already set up"), count(lab, "· not set up"), count(lab, link)]).toEqual([1, 1, 1]);
  expect(lab).toContain("not tested");

  const real = status({ mailbox: {}, callback: { lab: true } }, ["shop.example.com"]);
  expect([count(real, "already set up"), count(real, link)]).toEqual([0, 2]);
  expect(real).toContain("it needs your own address");

  const all = status(viewOf(config), ["shop.example.com"]);
  expect([count(all, "already set up"), count(all, link)]).toEqual([2, 0]);
  expect(all).not.toContain("not tested");
});
