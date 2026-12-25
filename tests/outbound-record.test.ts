import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTBOUND_FILE, OUTBOUND_LOCK, Outbound, type Fetcher } from "../src/core/outbound";
import { processLock } from "../src/core/files";
import type { CliRunner } from "../src/providers/cli-process";
import { expectMode, makeLink, needsPosix } from "./platform";
import { OutboundRefusedError, providerHosts, type OutboundEntry, type OutboundPolicy } from "../src/shared/outbound";

const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))); });
async function home() {
  const directory = await mkdtemp(join(tmpdir(), "omniwarrant-outbound-"));
  homes.push(directory);
  return directory;
}

const OPEN: OutboundPolicy = { strict: false, provider: providerHosts("openai") };
const STRICT: OutboundPolicy = { strict: true, provider: providerHosts("openai") };
/** The lines the record holds, as the file has them. */
async function lines(directory: string): Promise<OutboundEntry[]> {
  const text = await readFile(join(directory, OUTBOUND_FILE), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map(line => JSON.parse(line) as OutboundEntry);
}
function gate(directory: string, base: Fetcher, policy: () => OutboundPolicy = () => OPEN, extra: Partial<ConstructorParameters<typeof Outbound>[0]> = {}) {
  return new Outbound({ home: directory, policy: async () => policy(), fetch: base, now: () => new Date("2026-12-20T10:00:00.000Z"), abandonedMs: 40, ...extra });
}

test("a connection is recorded with its host, reason, time, status and the size of the bodies, and nothing else", async () => {
  const directory = await home();
  const seen: { url: string; method?: string; authorization: string | null }[] = [];
  const outbound = gate(directory, async (url, init) => {
    seen.push({ url: String(url), method: init?.method, authorization: new Headers(init?.headers).get("authorization") });
    return new Response("abcdef", { status: 200 });
  });
  const response = await outbound.fetch("model")("https://api.openai.com/v1/responses?secret=query-value#frag", {
    method: "POST", headers: { Authorization: "Bearer fixture-live-key" }, body: "hello",
  });
  // The caller gets exactly what the provider sent, and the provider got exactly what was asked.
  expect(await response.text()).toBe("abcdef");
  expect(response.status).toBe(200);
  expect(seen).toEqual([{ url: "https://api.openai.com/v1/responses?secret=query-value#frag", method: "POST", authorization: "Bearer fixture-live-key" }]);
  await outbound.flush();
  expect(await lines(directory)).toEqual([{ at: "2026-12-20T10:00:00.000Z", host: "api.openai.com", reason: "model", via: "app", outcome: "done", status: 200, sent: 5, received: 6 }]);
  // No path, query, header, key or content reaches the file.
  const text = await readFile(join(directory, OUTBOUND_FILE), "utf8");
  for (const secret of ["v1/responses", "secret", "query-value", "frag", "fixture-live-key", "Bearer", "hello", "abcdef"]) expect(text, secret).not.toContain(secret);
});

test("a request without a body records zero bytes sent, a stream records none, and a body read in pieces is counted whole", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(1000)); controller.enqueue(new Uint8Array(24)); controller.close(); },
  })));
  const get = await outbound.fetch("model-list")("https://api.openai.com/v1/models");
  const reader = get.body!.getReader();
  let total = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.byteLength; }
  expect(total).toBe(1024);
  const upload = await outbound.fetch("model")("https://api.openai.com/v1/responses", { method: "POST", body: new ReadableStream() as unknown as BodyInit });
  await upload.text();
  await outbound.flush();
  const [first, second] = await lines(directory);
  expect(first).toMatchObject({ reason: "model-list", sent: 0, received: 1024 });
  expect(second).toMatchObject({ reason: "model" });
  expect(second?.sent).toBeUndefined();
});

test("a body the caller cancels is recorded when it is cancelled, with the bytes read so far", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(100)); },
  })));
  const response = await outbound.fetch("model-list")("https://api.openai.com/v1/models");
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel();
  await outbound.flush();
  const [entry] = await lines(directory);
  expect(entry).toMatchObject({ outcome: "done", status: 200 });
  expect(entry!.received).toBeGreaterThanOrEqual(100);
});

test("a response nobody reads or cancels is still on the record, without a size, and is not recorded twice if it is read later", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response("late answer"));
  const response = await outbound.fetch("model-list")("https://api.openai.com/v1/models");
  expect(response.status).toBe(200);
  await Bun.sleep(150);
  await outbound.flush();
  const [entry, ...rest] = await lines(directory);
  expect(entry).toMatchObject({ host: "api.openai.com", reason: "model-list", outcome: "done", status: 200, sent: 0 });
  expect(entry?.received).toBeUndefined();
  expect(rest).toEqual([]);
  // Read afterwards, it is the same connection: one line, not two.
  expect(await response.text()).toBe("late answer");
  await outbound.flush();
  expect(await lines(directory)).toHaveLength(1);
  // A body that is being read is never recorded early, however slowly it comes.
  const slow = gate(directory, async () => new Response(new ReadableStream<Uint8Array>({
    async pull(controller) { await Bun.sleep(120); controller.enqueue(new Uint8Array(8)); controller.close(); },
  })));
  const slowAnswer = await slow.fetch("model")("https://api.openai.com/v1/responses");
  expect((await slowAnswer.arrayBuffer()).byteLength).toBe(8);
  await slow.flush();
  expect((await lines(directory)).at(-1)).toMatchObject({ reason: "model", received: 8 });
});

test("a connection that fails is recorded as failed, and the caller gets the same error", async () => {
  const directory = await home();
  const failure = new TypeError("fetch failed");
  const outbound = gate(directory, async () => { throw failure; });
  await expect(outbound.fetch("model")("https://api.openai.com/v1/responses", { method: "POST", body: "12345" })).rejects.toBe(failure);
  await outbound.flush();
  expect(await lines(directory)).toEqual([{ at: "2026-12-20T10:00:00.000Z", host: "api.openai.com", reason: "model", via: "app", outcome: "failed", sent: 5 }]);
});

test("a body that breaks while it is read is recorded as failed, with what arrived", async () => {
  const directory = await home();
  let sent = false;
  const outbound = gate(directory, async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) { if (sent) controller.error(new Error("connection reset")); else { sent = true; controller.enqueue(new Uint8Array(10)); } },
  })));
  const response = await outbound.fetch("model")("https://api.openai.com/v1/responses");
  await expect(response.text()).rejects.toThrow("connection reset");
  await outbound.flush();
  expect((await lines(directory))[0]).toMatchObject({ outcome: "failed", status: 200, received: 10 });
});

test("strict offline mode refuses a host before anything is sent, and the refusal is recorded", async () => {
  const directory = await home();
  let calls = 0;
  const outbound = gate(directory, async () => { calls++; return new Response("{}"); }, () => STRICT);
  const refusal = await outbound.fetch("model-list")("https://api.anthropic.com/v1/models?limit=100", { headers: { "x-api-key": "fixture-ant-secret" } }).then(() => undefined, error => error);
  expect(refusal).toBeInstanceOf(OutboundRefusedError);
  expect(refusal.message).toBe("Strict offline mode is on, so OmniWarrant cannot contact api.anthropic.com. It only connects to api.openai.com. Turn the mode off in Settings, under Privacy, to allow this.");
  expect(calls).toBe(0);
  await outbound.flush();
  expect(await lines(directory)).toEqual([{ at: "2026-12-20T10:00:00.000Z", host: "api.anthropic.com", reason: "model-list", via: "app", outcome: "refused", sent: 0 }]);
  expect(await readFile(join(directory, OUTBOUND_FILE), "utf8")).not.toContain("fixture-ant");
  // The chosen provider, and this machine, still work.
  const chosenAnswer = await outbound.fetch("model")("https://api.openai.com/v1/responses");
  expect(chosenAnswer.status).toBe(200);
  await chosenAnswer.text();
  const localAnswer = await outbound.fetch("model")("http://127.0.0.1:11434/api/tags");
  expect(localAnswer.status).toBe(200);
  await localAnswer.text();
  await outbound.flush();
  const [, chosen, local] = await lines(directory);
  expect(chosen).toMatchObject({ host: "api.openai.com", outcome: "done" });
  expect(local).toMatchObject({ host: "127.0.0.1:11434", outcome: "done", local: true });
  expect(calls).toBe(2);
});

test("the policy is read at every connection, so switching the mode applies at once", async () => {
  const directory = await home();
  let policy = OPEN;
  const outbound = gate(directory, async () => new Response("ok"), () => policy);
  const ask = async () => { const answer = await outbound.fetch("update-check")("https://api.github.com/repos/o/r/releases/latest"); await answer.text(); return answer.status; };
  expect(await ask()).toBe(200);
  policy = STRICT;
  await expect(ask()).rejects.toBeInstanceOf(OutboundRefusedError);
  policy = OPEN;
  expect(await ask()).toBe(200);
  await outbound.flush();
  expect((await lines(directory)).map(entry => entry.outcome)).toEqual(["done", "refused", "done"]);
});

test("a redirect is followed one hop at a time: every host reached is recorded, and a refused one is never reached", async () => {
  const directory = await home();
  const requested: string[] = [];
  const seenInit: (RequestInit | undefined)[] = [];
  const base: Fetcher = async (url, init) => {
    requested.push(String(url)); seenInit.push(init);
    if (String(url) === "https://github.com/o/r/releases/download/v1/a.tar.gz") return new Response(null, { status: 302, headers: { Location: "https://objects.example-cdn.test/a.tar.gz?token=abc" } });
    return new Response("archive");
  };
  const outbound = gate(directory, base);
  const response = await outbound.fetch("update-download")("https://github.com/o/r/releases/download/v1/a.tar.gz", { headers: { Authorization: "Bearer x", Accept: "text/plain" } });
  expect(await response.text()).toBe("archive");
  expect(requested).toEqual(["https://github.com/o/r/releases/download/v1/a.tar.gz", "https://objects.example-cdn.test/a.tar.gz?token=abc"]);
  // The runtime is told to leave redirects to the gate; a login is not carried to another origin.
  expect(seenInit.map(init => init?.redirect)).toEqual(["manual", "manual"]);
  expect(new Headers(seenInit[0]?.headers).get("authorization")).toBe("Bearer x");
  expect(new Headers(seenInit[1]?.headers).get("authorization")).toBeNull();
  expect(new Headers(seenInit[1]?.headers).get("accept")).toBe("text/plain");
  await outbound.flush();
  expect((await lines(directory)).map(entry => `${entry.host} ${entry.status} ${entry.received}`)).toEqual(["github.com 302 0", "objects.example-cdn.test 200 7"]);
  expect(await readFile(join(directory, OUTBOUND_FILE), "utf8")).not.toContain("token=abc");

  // In strict mode the first host is the chosen provider, whose redirect leads somewhere else: that hop is refused.
  const strict = gate(directory, async url => { requested.push(String(url)); return new Response(null, { status: 307, headers: { Location: "https://elsewhere.example-cdn.test/x" } }); }, () => STRICT);
  requested.length = 0;
  await expect(strict.fetch("model-list")("https://api.openai.com/v1/models")).rejects.toThrow("cannot contact elsewhere.example-cdn.test");
  expect(requested).toEqual(["https://api.openai.com/v1/models"]);
});

test("against real servers on this machine: redirects followed by hand, and bodies counted as they stream", async () => {
  const directory = await home();
  const target = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async request => new Response(`${request.method}:${"x".repeat(5000)}`) });
  const origin = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.redirect(`http://127.0.0.1:${target.port}/final?token=abc`, 302) });
  try {
    // The runtime's own fetch is used when none is given, and this machine is allowed even in strict mode.
    const outbound = new Outbound({ home: directory, policy: async () => STRICT, now: () => new Date("2026-12-20T10:00:00.000Z") });
    const response = await outbound.fetch("model")(`http://127.0.0.1:${origin.port}/start?key=abc`, { method: "POST", body: "12345" });
    // A 302 after a POST is followed with a GET, as fetch does.
    expect((await response.text()).startsWith("GET:")).toBe(true);
    await outbound.flush();
    expect(await lines(directory)).toEqual([
      { at: "2026-12-20T10:00:00.000Z", host: `127.0.0.1:${origin.port}`, reason: "model", via: "app", outcome: "done", local: true, sent: 5, status: 302, received: 0 },
      { at: "2026-12-20T10:00:00.000Z", host: `127.0.0.1:${target.port}`, reason: "model", via: "app", outcome: "done", local: true, sent: 0, status: 200, received: 5004 },
    ]);
    const text = await readFile(join(directory, OUTBOUND_FILE), "utf8");
    expect(text).not.toContain("abc");
    expect(text).not.toContain("/start");
  } finally { origin.stop(true); target.stop(true); }
});

test("a redirect that turns a POST into a GET drops the body, and a loop of redirects ends", async () => {
  const directory = await home();
  const seen: { method?: string; body?: unknown; type: string | null }[] = [];
  const outbound = gate(directory, async (url, init) => {
    seen.push({ method: init?.method, body: init?.body, type: new Headers(init?.headers).get("content-type") });
    return String(url).endsWith("/a") ? new Response(null, { status: 303, headers: { Location: "/b" } }) : new Response("done");
  });
  await outbound.fetch("model")("https://api.openai.com/a", { method: "POST", body: "payload", headers: { "Content-Type": "text/plain" } });
  expect(seen[0]).toMatchObject({ method: "POST", body: "payload", type: "text/plain" });
  expect(seen[1]).toMatchObject({ method: "GET", type: null });
  expect(seen[1]?.body).toBeUndefined();
  const loop = gate(directory, async () => new Response(null, { status: 302, headers: { Location: "https://api.openai.com/again" } }));
  await expect(loop.fetch("model")("https://api.openai.com/again")).rejects.toThrow("Too many redirects");
});

test("a caller that forbids redirects gets the runtime's own behavior, untouched", async () => {
  const directory = await home();
  let init: RequestInit | undefined;
  const outbound = gate(directory, async (_url, given) => { init = given; return new Response(null, { status: 302, headers: { Location: "https://elsewhere.test/" } }); });
  const response = await outbound.fetch("model")("https://api.openai.com/v1/models", { redirect: "error" });
  expect(init?.redirect).toBe("error");
  expect(response.status).toBe(302);
});

test("an address that is not http or https is passed on without a record, and an unreadable one is left for fetch to refuse", async () => {
  const directory = await home();
  const seen: string[] = [];
  const outbound = gate(directory, async url => { seen.push(String(url)); return new Response("x"); });
  await outbound.fetch("model")("data:text/plain,hello");
  await outbound.fetch("model")("not an address");
  expect(seen).toEqual(["data:text/plain,hello", "not an address"]);
  await outbound.flush();
  expect(await lines(directory)).toEqual([]);
});

test("programs it hands work to are checked and recorded without a size, and refused in strict mode", async () => {
  const directory = await home();
  let strict = false;
  const outbound = gate(directory, async () => new Response("x"), () => (strict ? STRICT : OPEN));
  await outbound.handOver("pentest-model", { host: "api.openai.com", via: "engine" });
  await outbound.handOver("image-build", { host: "Docker (base images and packages)", via: "docker" });
  await outbound.handOver("pentest-model", { host: "localhost", via: "engine" });
  strict = true;
  await outbound.handOver("pentest-model", { host: "api.openai.com", via: "engine" });
  await expect(outbound.handOver("pentest-model", { host: "api.morphllm.com", via: "engine" })).rejects.toBeInstanceOf(OutboundRefusedError);
  await expect(outbound.handOver("image-pull", { host: "ghcr.io", via: "docker" })).rejects.toThrow("cannot have Docker download or build the sandbox images");
  await outbound.flush();
  expect((await lines(directory)).map(entry => `${entry.via}|${entry.host}|${entry.reason}|${entry.outcome}|${entry.local ?? ""}|${entry.sent ?? ""}`)).toEqual([
    "engine|api.openai.com|pentest-model|started||", "docker|Docker (base images and packages)|image-build|started||", "engine|localhost|pentest-model|started|true|",
    "engine|api.openai.com|pentest-model|started||", "engine|api.morphllm.com|pentest-model|refused||", "docker|ghcr.io|image-pull|refused||",
  ]);
});

test("a check that nothing is wrong records only a refusal, and asking whether a host is allowed records nothing", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response("x"), () => STRICT);
  await outbound.require("model", { host: "api.openai.com", via: "app" });
  await expect(outbound.require("model", { host: "api.anthropic.com", via: "app" })).rejects.toBeInstanceOf(OutboundRefusedError);
  expect(await outbound.permits({ host: "api.openai.com", via: "app" })).toBe(true);
  expect(await outbound.permits({ host: "api.anthropic.com", via: "app" })).toBe(false);
  await outbound.flush();
  expect((await lines(directory)).map(entry => `${entry.host} ${entry.outcome}`)).toEqual(["api.anthropic.com refused"]);
});

test("a command-line runner hands over before it runs, and does not run at all when strict mode refuses it", async () => {
  const directory = await home();
  let strict = false;
  const outbound = gate(directory, async () => new Response("x"), () => (strict ? { strict: true, provider: providerHosts("codex") } : OPEN));
  const ran: string[] = [];
  const runner: CliRunner = async request => { ran.push(request.command); return { stdout: "", stderr: "", exitCode: 0 }; };
  const wrapped = outbound.cliRunner("model", runner);
  const request = (command: "codex" | "claude") => ({ command, args: [], cwd: ".", env: {}, signal: new AbortController().signal });
  await wrapped(request("codex"));
  await wrapped(request("claude"));
  strict = true;
  await wrapped(request("codex"));
  await expect(wrapped(request("claude"))).rejects.toThrow("cannot run claude, which connects on its own");
  expect(ran).toEqual(["codex", "claude", "codex"]);
  await outbound.flush();
  expect((await lines(directory)).map(entry => `${entry.host} ${entry.outcome}`)).toEqual(["codex started", "claude started", "codex started", "claude refused"]);
});

test("the record is kept small: the oldest lines are dropped, the newest stay, and the screen is told", async () => {
  const directory = await home();
  let tick = 0;
  const outbound = gate(directory, async () => new Response("x"), () => OPEN, { maxBytes: 900, keep: 3, now: () => new Date(Date.UTC(2026, 11, 20, 10, 0, tick++)) });
  for (let index = 0; index < 12; index++) outbound.record({ host: `host-${index}.test`, reason: "model", via: "app", outcome: "done" });
  await outbound.flush();
  const text = await readFile(join(directory, OUTBOUND_FILE), "utf8");
  expect(text.length).toBeLessThan(1500);
  const log = await outbound.log();
  expect(log.trimmed).toBe(true);
  const hosts = log.recent.map(entry => entry.host);
  // Newest first, and the newest of all is there.
  expect(hosts[0]).toBe("host-11.test");
  // Only the newest are left: a few at least (what is kept), and far fewer than were written.
  expect(hosts.length).toBeGreaterThanOrEqual(3);
  expect(hosts.length).toBeLessThan(9);
  expect(hosts).not.toContain("host-0.test");
  expect(hosts).toEqual(hosts.map((_, index) => `host-${11 - index}.test`));
  expect(log.totals.map(row => row.host)).toEqual(hosts);
  expect(text.split("\n")[0]).toMatch(/^\{"trimmedAt":"/);
});

test("the record opens even when it holds garbage, a line from a newer version, or nothing at all", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response("x"));
  expect(await outbound.log()).toEqual({ totals: [], recent: [], trimmed: false });
  const good = { at: "2026-12-20T09:00:00.000Z", host: "api.openai.com", reason: "model", via: "app", outcome: "done", status: 200 };
  await writeFile(join(directory, OUTBOUND_FILE), [
    "not json", JSON.stringify(good), JSON.stringify({ ...good, reason: "from-the-future", extra: { a: 1 } }), JSON.stringify({ host: "no-time.test" }), "", JSON.stringify(["array"]), JSON.stringify(null),
  ].join("\n"));
  const log = await outbound.log();
  expect(log.recent.map(entry => entry.reason)).toEqual(["from-the-future", "model"]);
  expect(log.recent[0]).not.toHaveProperty("extra");
  expect(log.trimmed).toBe(false);
  expect(log.problem).toBeUndefined();
});

test("a record that cannot be written never stops the work it describes", async () => {
  const directory = await home();
  // A file where the data folder should be: nothing can be written there.
  const blocked = join(directory, "not-a-folder");
  await writeFile(blocked, "x");
  const outbound = gate(blocked, async () => new Response("answer"));
  const response = await outbound.fetch("model")("https://api.openai.com/v1/responses", { method: "POST", body: "{}" });
  expect(await response.text()).toBe("answer");
  await outbound.flush();
  const log = await outbound.log();
  expect(log.totals).toEqual([]);
  expect((await stat(blocked)).isFile()).toBe(true);
  // A strict refusal still refuses when the record cannot be written.
  const strict = gate(blocked, async () => new Response("x"), () => STRICT);
  await expect(strict.fetch("model")("https://api.anthropic.com/v1/messages")).rejects.toBeInstanceOf(OutboundRefusedError);
});

test("the record is private to its owner", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response("x"));
  outbound.record({ host: "api.openai.com", reason: "model", via: "app", outcome: "done" });
  await outbound.flush();
  await expectMode(join(directory, OUTBOUND_FILE), 0o600);
  // A record that was cut is as private as one that was not.
  const small = gate(directory, async () => new Response("x"), () => OPEN, { maxBytes: 100, keep: 1 });
  for (let index = 0; index < 4; index++) small.record({ host: `host-${index}.test`, reason: "model", via: "app", outcome: "done" });
  await small.flush();
  await expectMode(join(directory, OUTBOUND_FILE), 0o600);
});

needsPosix("a link where the record should be is never written through, and is said to be unreadable", async () => {
  const directory = await home();
  const elsewhere = join(await home(), "elsewhere.txt");
  await writeFile(elsewhere, "keep");
  await makeLink(elsewhere, join(directory, OUTBOUND_FILE));
  const outbound = gate(directory, async () => new Response("x"));
  outbound.record({ host: "api.openai.com", reason: "model", via: "app", outcome: "done" });
  await outbound.flush();
  expect(await readFile(elsewhere, "utf8")).toBe("keep");
  expect((await outbound.log()).problem).toBe("The record of connections could not be read.");
});

test("a value that does not fit the record is left out instead of breaking it", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response("x"));
  outbound.record({ host: "", reason: "model", via: "app", outcome: "done" });
  outbound.record({ host: "x".repeat(300), reason: "model", via: "app", outcome: "done" });
  outbound.record({ host: "ok.test", reason: "model", via: "app", outcome: "done", sent: -5 });
  await outbound.flush();
  expect(await lines(directory)).toEqual([]);
});

test("two processes that cut the record at the same time lose no line, and leave no lock behind", async () => {
  const directory = await home();
  // Two instances on one folder stand for the command line and the dashboard, which share the record. The cut keeps more lines than
  // are ever written and the limit is small, so every line past the first few cuts the record again: nothing may be dropped but by a race.
  const make = () => gate(directory, async () => new Response("x"), () => OPEN, { maxBytes: 2000, keep: 1000 });
  const [first, second] = [make(), make()];
  const total = 60, written: string[] = [];
  for (let index = 0; index < total; index++) {
    for (const [prefix, outbound] of [["a", first], ["b", second]] as const) {
      const host = `${prefix}${index}.example.com`;
      written.push(host);
      outbound.record({ host, reason: "model", via: "app", outcome: "done" });
    }
  }
  await Promise.all([first.flush(), second.flush()]);
  // The cut writes a first line that says older lines were dropped; it is not a connection.
  const hosts = (await lines(directory)).map(entry => entry.host).filter(Boolean);
  expect(written.filter(host => !hosts.includes(host))).toEqual([]);
  expect(hosts).toHaveLength(written.length);
  expect((await readdir(directory)).sort()).toEqual([OUTBOUND_FILE]);
}, 60_000);

test("a line waits while another process holds the record's lock, so a cut that is in progress never loses it", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response("x"));
  outbound.record({ host: "first.test", reason: "model", via: "app", outcome: "done" });
  await outbound.flush();
  // The other process (the dashboard, say) is cutting the record: it holds the lock until it is done.
  const release = await processLock(join(directory, OUTBOUND_LOCK));
  outbound.record({ host: "second.test", reason: "model", via: "app", outcome: "done" });
  await new Promise(resolve => setTimeout(resolve, 150));
  expect((await lines(directory)).map(entry => entry.host)).toEqual(["first.test"]);
  await release();
  await outbound.flush();
  expect((await lines(directory)).map(entry => entry.host)).toEqual(["first.test", "second.test"]);
  expect((await readdir(directory)).sort()).toEqual([OUTBOUND_FILE]);
});

test("a lock that is never let go does not stop the record: the line is written without it", async () => {
  const directory = await home();
  const outbound = gate(directory, async () => new Response("x"));
  const release = await processLock(join(directory, OUTBOUND_LOCK));
  try {
    outbound.record({ host: "stuck.test", reason: "model", via: "app", outcome: "done" });
    await outbound.flush();
    expect((await lines(directory)).map(entry => entry.host)).toEqual(["stuck.test"]);
  } finally { await release(); }
}, 20_000);
