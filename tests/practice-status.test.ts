import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { practiceChecker } from "../src/core/practice-status";
import { LocalWorkspace } from "../src/core/workspace";
import { HOSTED_PRACTICE_TARGETS } from "../src/shared/practice-targets";

const ADDRESSES = HOSTED_PRACTICE_TARGETS.flatMap((entry) => entry.urls).sort();
const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))); });

/** A fake network: no test here reaches a real site. */
function fake(answer: (url: string) => number = () => 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const send = async (input: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const status = answer(String(input));
    if (!status) throw new Error("no answer");
    return new Response("page", { status });
  };
  return { calls, send };
}

async function workspaceWith(send: ReturnType<typeof fake>["send"]) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-practice-"));
  homes.push(home);
  return new LocalWorkspace({ home, practiceFetch: send });
}

test("the check is off in a new workspace, and nothing is sent to any site", async () => {
  const net = fake();
  const workspace = await workspaceWith(net.send);
  expect((await workspace.getConfiguration()).practiceLiveCheck).toBeUndefined();
  expect(await workspace.practiceStatus()).toEqual({ enabled: false, sites: [] });
  expect(net.calls).toEqual([]);
  expect((await workspace.privacy()).channels.find((channel) => channel.id === "practice-check")?.state).toBe("off");
});

test("turned on, it asks the listed addresses and nothing else, once a minute at most, and each ask is recorded", async () => {
  const net = fake();
  const workspace = await workspaceWith(net.send);
  await workspace.updateSettings({ practiceLiveCheck: true });
  const [first, second] = [await workspace.practiceStatus(), await workspace.practiceStatus()];
  expect(second).toEqual(first);
  expect(first.sites.map((site) => site.id)).toEqual(HOSTED_PRACTICE_TARGETS.map((entry) => entry.id));
  expect(net.calls.map((call) => call.url).sort()).toEqual(ADDRESSES);
  for (const { init } of net.calls) {
    expect(init.headers).toEqual({ "user-agent": "Mozilla/5.0 (compatible)" });
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeDefined();
    expect(init.body).toBeUndefined();
  }
  const privacy = await workspace.privacy();
  expect(privacy.totals.filter((total) => total.reason === "practice-check").reduce((sum, total) => sum + total.calls, 0)).toBe(ADDRESSES.length);
  expect(privacy.channels.find((channel) => channel.id === "practice-check")?.state).toBe("on");
});

test("strict offline mode stops the check before anything is sent", async () => {
  const net = fake();
  const workspace = await workspaceWith(net.send);
  await workspace.updateSettings({ practiceLiveCheck: true, strictOffline: true });
  expect(await workspace.practiceStatus()).toEqual({ enabled: true, blocked: true, sites: [] });
  expect(net.calls).toEqual([]);
});

test("a server error or 404 is an error, silence is not answering, the worst address speaks for the entry, and the answer ages out", async () => {
  const answers: Record<string, number> = {
    "https://ginandjuice.shop/": 500, "https://duck-store.escape.tech/": 404, "https://brokencrystals.com/": 0,
    "https://ratchetstation.dev/": 403, "http://aspnet.testinvicti.com/": 503, "http://angular.testinvicti.com/": 0,
  };
  const net = fake((url) => answers[url] ?? 302);
  let at = Date.parse("2026-01-01T00:00:00Z");
  const check = practiceChecker(net.send, () => at);
  const sites = new Map((await check()).map((site) => [site.id, site]));
  expect(sites.get("ginandjuice")).toEqual({ id: "ginandjuice", state: "error", status: 500, checkedAt: "2026-01-01T00:00:00.000Z" });
  expect(sites.get("duck-store")?.state).toBe("error");
  expect(sites.get("brokencrystals")).toEqual({ id: "brokencrystals", state: "down", checkedAt: "2026-01-01T00:00:00.000Z" });
  expect(sites.get("ratchet-station")?.state).toBe("available");
  expect(sites.get("testinvicti-web")?.state).toBe("down");
  expect(sites.get("firing-range")?.state).toBe("available");
  at += 30_000;
  await check();
  expect(net.calls.length).toBe(ADDRESSES.length);
  at += 30_000;
  await check();
  expect(net.calls.length).toBe(ADDRESSES.length * 2);
});
