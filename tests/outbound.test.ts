import { expect, test } from "bun:test";
import {
  API_HOSTS, OutboundRefusedError, engineModelHost, formatBytes, hostLabel, hostnameOf, isLoopbackHost, isOutboundRefusal, normalizeHost,
  outboundEntrySchema, providerHosts, reasonLabel, refusal, summarize, type OutboundEntry, type OutboundPolicy,
} from "../src/shared/outbound";
import { customRef } from "../src/shared/providers";

const policy = (provider: Parameters<typeof providerHosts>[0], strict = true, endpoints: Parameters<typeof providerHosts>[1] = []): OutboundPolicy => ({ strict, provider: providerHosts(provider, endpoints) });
const ENDPOINT = { id: "11111111-1111-4111-8111-111111111111", name: "Local gateway", baseUrl: "https://llm.internal.test:8443/v1" };

test("with strict offline mode off, no connection is ever refused", () => {
  const off = policy("openai", false);
  for (const destination of [
    { host: "api.openai.com", via: "app" as const }, { host: "api.anthropic.com", via: "app" as const }, { host: "example.test", via: "engine" as const },
    { host: "Docker (base images and packages)", via: "docker" as const }, { host: "claude", via: "cli" as const, cli: "claude-code" as const },
  ]) expect(refusal(off, destination)).toBeUndefined();
});

test("strict offline mode lets the chosen API provider through, with this machine, and refuses every other host", () => {
  const on = policy("openai");
  expect(refusal(on, { host: "api.openai.com", via: "app" })).toBeUndefined();
  expect(refusal(on, { host: "API.OpenAI.com.", via: "app" })).toBeUndefined();
  expect(refusal(on, { host: "api.openai.com", via: "engine" })).toBeUndefined();
  for (const loopback of ["localhost", "127.0.0.1", "127.8.9.10", "::1", "[::1]", "::ffff:127.0.0.1", "::ffff:7f00:1"]) expect(refusal(on, { host: loopback, via: "app" })).toBeUndefined();
  const refused = refusal(on, { host: "api.anthropic.com", via: "app" });
  expect(refused).toBe("Strict offline mode is on, so OmniWarrant cannot contact api.anthropic.com. It only connects to api.openai.com. Turn the mode off in Settings, under Privacy, to allow this.");
  // Close lookalikes, other machines on the network and names that merely end in a loopback name are not this machine.
  for (const other of ["api.openai.com.evil.test", "evilapi.openai.com", "openai.com", "192.168.1.5", "0.0.0.0", "10.0.0.1", "x.localhost", "localhost.evil.test", "127.0.0.1.evil.test"]) {
    expect(refusal(on, { host: other, via: "app" }), other).toContain("cannot contact");
  }
});

test("strict offline mode refuses Docker's downloads and any command line that is not the chosen provider", () => {
  const on = policy("openai");
  expect(refusal(on, { host: "Docker (base images and packages)", via: "docker" })).toContain("cannot have Docker download or build the sandbox images");
  expect(refusal(on, { host: "ghcr.io", via: "docker" })).toContain("cannot have Docker download");
  expect(refusal(on, { host: "codex", via: "cli", cli: "codex" })).toBe("Strict offline mode is on, so OmniWarrant cannot run codex, which connects on its own. It only connects to api.openai.com. Turn the mode off in Settings, under Privacy, to allow this.");
  const codex = policy("codex");
  expect(refusal(codex, { host: "codex", via: "cli", cli: "codex" })).toBeUndefined();
  expect(refusal(codex, { host: "claude", via: "cli", cli: "claude-code" })).toContain("It only connects to Codex, which connects on its own.");
  // A command line that is the chosen provider has no host OmniWarrant can see: only this machine is let through.
  expect(refusal(codex, { host: "api.openai.com", via: "app" })).toContain("cannot contact api.openai.com");
  expect(refusal(codex, { host: "127.0.0.1", via: "app" })).toBeUndefined();
  expect(refusal(policy("claude-code"), { host: "claude", via: "cli", cli: "claude-code" })).toBeUndefined();
});

test("Morph is reached at its API and its public price list, a custom endpoint at its own host, and a missing endpoint nowhere", () => {
  const morph = policy("morph");
  expect(API_HOSTS.morph).toEqual(["api.morphllm.com", "morphllm.com"]);
  for (const host of API_HOSTS.morph) expect(refusal(morph, { host, via: "app" })).toBeUndefined();
  expect(refusal(morph, { host: "api.openai.com", via: "app" })).toContain("It only connects to api.morphllm.com, morphllm.com.");
  const custom = policy(customRef(ENDPOINT.id), true, [ENDPOINT]);
  expect(providerHosts(customRef(ENDPOINT.id), [ENDPOINT])).toEqual({ label: "Local gateway", hosts: ["llm.internal.test"] });
  expect(refusal(custom, { host: "llm.internal.test", via: "app" })).toBeUndefined();
  expect(refusal(custom, { host: "api.openai.com", via: "app" })).toContain("cannot contact api.openai.com");
  const gone = policy(customRef(ENDPOINT.id), true, []);
  expect(gone.provider.hosts).toEqual([]);
  expect(refusal(gone, { host: "api.openai.com", via: "app" })).toContain("It only connects to no model provider (none is set up).");
});

test("a refusal carries only the host, and tells the code that threw it apart from any other error", () => {
  const message = refusal(policy("openai"), { host: "api.anthropic.com", via: "app" })!;
  expect(message).not.toMatch(/[?#]|\/v1|key|Bearer/);
  const error = new OutboundRefusedError(message, "api.anthropic.com");
  expect(isOutboundRefusal(error)).toBe(true);
  expect(isOutboundRefusal(new Error(message))).toBe(false);
  expect(isOutboundRefusal("api.anthropic.com")).toBe(false);
  expect(error.host).toBe("api.anthropic.com");
});

test("hosts are read from addresses without keeping a path, a query or a login", () => {
  expect(hostnameOf("https://User:Pass@API.OpenAI.com:8443/v1/models?key=secret#x")).toBe("api.openai.com");
  expect(hostLabel(new URL("https://User:Pass@API.OpenAI.com:8443/v1/models?key=secret"))).toBe("api.openai.com:8443");
  expect(hostLabel(new URL("https://api.openai.com:443/v1"))).toBe("api.openai.com");
  expect(hostLabel(new URL("http://[::1]:11434/v1"))).toBe("[::1]:11434");
  expect(hostnameOf("http://[::1]:11434/v1")).toBe("::1");
  expect(hostnameOf("ftp://example.test/")).toBeUndefined();
  expect(hostnameOf("file:///etc/passwd")).toBeUndefined();
  expect(hostnameOf("not an address")).toBeUndefined();
  expect(normalizeHost(" [::1] ")).toBe("::1");
  expect(isLoopbackHost("LOCALHOST.")).toBe(true);
  expect(isLoopbackHost("169.254.169.254")).toBe(false);
});

test("the engine's model host is the endpoint's own, OpenAI's when there is none, and nothing a policy could allow when it is unreadable", () => {
  expect(engineModelHost(undefined)).toBe("api.openai.com");
  expect(engineModelHost("https://api.morphllm.com/v1")).toBe("api.morphllm.com");
  expect(engineModelHost("http://localhost:11434/v1")).toBe("localhost");
  const unreadable = engineModelHost("not a url");
  expect(refusal(policy("openai"), { host: unreadable, via: "engine" })).toContain("cannot contact");
  expect(refusal(policy("morph"), { host: unreadable, via: "engine" })).toContain("cannot contact");
});

const entry = (patch: Partial<OutboundEntry>): OutboundEntry => ({ at: "2026-12-20T10:00:00.000Z", host: "api.openai.com", reason: "model", via: "app", outcome: "done", ...patch });

test("the record is summed per destination and reason; a refusal is not a connection; sizes count only where measured", () => {
  const totals = summarize([
    entry({ at: "2026-12-20T10:00:00.000Z", status: 200, sent: 100, received: 1000 }),
    entry({ at: "2026-12-20T10:00:05.000Z", outcome: "failed", sent: 50 }),
    entry({ at: "2026-12-20T10:00:09.000Z", outcome: "refused" }),
    entry({ at: "2026-12-20T09:00:00.000Z", host: "api.openai.com", reason: "model-list", status: 200, received: 4096 }),
    entry({ at: "2026-12-20T11:00:00.000Z", host: "codex", reason: "model", via: "cli", outcome: "started" }),
    entry({ at: "2026-12-20T08:00:00.000Z", host: "127.0.0.1:11434", reason: "model", local: true, status: 200, sent: 1, received: 2 }),
  ]);
  expect(totals.map(row => `${row.host}|${row.reason}|${row.via}`)).toEqual([
    "codex|model|cli", "api.openai.com|model|app", "api.openai.com|model-list|app", "127.0.0.1:11434|model|app",
  ]);
  const [, model, list, local] = totals;
  expect(model).toEqual({ host: "api.openai.com", reason: "model", via: "app", local: false, calls: 2, failed: 1, refused: 1, sent: 150, received: 1000, last: "2026-12-20T10:00:09.000Z" });
  expect(list).toMatchObject({ calls: 1, refused: 0, received: 4096 });
  expect(list?.sent).toBeUndefined();
  // A command line is handed work, not measured: it has no size at all, rather than a size of zero.
  expect(totals[0]).toMatchObject({ calls: 1 });
  expect(totals[0]?.sent).toBeUndefined();
  expect(totals[0]?.received).toBeUndefined();
  expect(local).toMatchObject({ local: true, calls: 1 });
  expect(summarize([])).toEqual([]);
});

test("sizes are written the way people read them", () => {
  expect(formatBytes(undefined)).toBe("not measured");
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(1023)).toBe("1023 B");
  expect(formatBytes(1536)).toBe("1.5 KB");
  expect(formatBytes(150 * 1024)).toBe("150 KB");
  expect(formatBytes(3.2 * 1024 * 1024)).toBe("3.2 MB");
  expect(formatBytes(5 * 1024 ** 3)).toBe("5 GB");
  expect(formatBytes(5000 * 1024 ** 3)).toBe("5000 GB");
});

test("a line of the record is read when it is well formed, including a reason this version does not know", () => {
  expect(outboundEntrySchema.safeParse(entry({ reason: "something-new" })).success).toBe(true);
  expect(reasonLabel("model-list")).toBe("Model lists and prices");
  expect(reasonLabel("something-new")).toBe("something-new");
  for (const bad of [{ host: "" }, { reason: "Not A Code" }, { via: "somewhere" }, { outcome: "maybe" }, { status: 42 }, { sent: -1 }, { local: false }]) {
    expect(outboundEntrySchema.safeParse({ ...entry({}), ...bad }).success, JSON.stringify(bad)).toBe(false);
  }
});
