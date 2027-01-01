import { expect, test } from "bun:test";
import { automaticChecksOn, updatesConfigured } from "../src/core/updates";
import { providerHosts, reasonLabel, type OutboundTotal } from "../src/shared/outbound";
import { CHOOSE_PROVIDER_LINE, connectionRows, outcomeLabel, privacyChannels, type ChannelInput } from "../src/shared/privacy";
import { generateKeyPairSync } from "node:crypto";

const input = (patch: Partial<ChannelInput> = {}): ChannelInput => ({ provider: providerHosts("openai"), updateCheck: false, updatesConfigured: true, ...patch });
const channel = (patch: Partial<ChannelInput>, id: string) => privacyChannels(input(patch)).find(item => item.id === id)!;

test("the Privacy screen lists every way out, one line each, and none of them is on by default", () => {
  const channels = privacyChannels(input());
  expect(channels.map(item => item.id)).toEqual(["model", "fallback", "accounts", "model-lists", "connection-test", "updates", "sandbox", "targets", "practice-check", "benchmarks", "labs", "github", "quota", "vuln-lookups", "web-search", "mcp", "mcp-access", "mailbox", "callback", "tunnel", "account"]);
  for (const item of channels) {
    expect(item.line.length, item.id).toBeGreaterThan(20);
    expect(item.title.length, item.id).toBeGreaterThan(3);
    expect(item.line, item.id).not.toContain("\n");
  }
  // Nothing OmniWarrant does on its own is on: what is off is off until the person turns it on.
  expect(channels.filter(item => item.state === "on")).toEqual([]);
  expect(channel({}, "updates")).toMatchObject({ state: "off", stateLabel: "Only when you ask", setting: "updateCheck" });
  expect(channel({}, "account")).toMatchObject({ state: "never", stateLabel: "Never" });
  expect(channel({}, "mcp-access")).toMatchObject({ state: "off", stateLabel: "Off until you turn it on", reasons: ["mcp-access"] });
  expect(channel({ mcpAccess: true }, "mcp-access")).toMatchObject({ state: "on", stateLabel: "On" });
});

test("GitHub is off until the person connects an account, and the screen says what each step sends", () => {
  expect(channel({}, "github")).toMatchObject({ state: "off", stateLabel: "Off until you connect", reasons: ["github-sign-in", "github-list", "github-download"] });
  expect(channel({ github: false }, "github").state).toBe("off");
  expect(channel({ github: true }, "github")).toMatchObject({ state: "used", stateLabel: "When you use the GitHub page" });
  const { line, note } = channel({}, "github");
  expect(line).toContain("client ID of a GitHub App to github.com");
  expect(line).toContain("your GitHub token to api.github.com");
  expect(line).toContain("with the token in a request header");
  expect(line).toContain("with no token and no account");
  expect(note).toContain("No source code, finding or target data is sent to GitHub");
  expect(note).toContain("Strict offline mode refuses all of it");
  expect(reasonLabel("github-download")).toBe("GitHub repository download");
});

test("the provider quota is off until asked, and the screen says who is asked and with what", () => {
  expect(channel({}, "quota")).toMatchObject({ state: "off", stateLabel: "Only when you ask", reasons: ["quota-check"] });
  expect(channel({}, "quota").line).toContain("Only when you press Show my quota");
  expect(channel({}, "quota").line).toContain("with your key for them");
  expect(channel({}, "quota").note).toContain("Strict offline mode refuses it");
  expect(reasonLabel("quota-check")).toBe("Provider quota check");
});

test("a fallback model provider is off until the person chooses one, and the screen says what it would be sent", () => {
  expect(channel({}, "fallback")).toMatchObject({ state: "off", stateLabel: "Off until you choose one", reasons: ["pentest-model"] });
  expect(channel({ fallback: false }, "fallback").state).toBe("off");
  expect(channel({ fallback: true }, "fallback")).toMatchObject({ state: "on", stateLabel: "Chosen in Settings" });
  const { line, note } = channel({}, "fallback");
  expect(line).toContain("Only when you choose a fallback");
  expect(line).toContain("requests, responses and command output from the target");
  expect(line).toContain("every consent names that provider");
  expect(note).toContain("never after a provider declined a request on content grounds");
  expect(note).toContain("Strict offline mode refuses a fallback on any provider but the chosen one");
});

test("the model line names the chosen provider and its host, or the command line that connects by itself", () => {
  expect(channel({}, "model").line).toBe("Source excerpts for scans, and target data for pentests, go to OpenAI API (api.openai.com).");
  expect(channel({ provider: providerHosts("codex") }, "model").line).toContain("Codex, a command line that connects to its own service");
  expect(channel({ provider: providerHosts("custom:11111111-1111-4111-8111-111111111111") }, "model").line).toContain("the model provider you set up");
  expect(CHOOSE_PROVIDER_LINE).toContain("model provider you choose in the next step");
});

test("updates are off, on, or never, and the screen says which; an automatic check shows only when the person turned it on", () => {
  expect(channel({ updatesConfigured: false }, "updates")).toMatchObject({ state: "never", stateLabel: "Never" });
  expect(channel({ updatesConfigured: false }, "updates").setting).toBeUndefined();
  expect(channel({ updatesConfigured: false }, "updates").line).toContain("never asks anyone");
  expect(channel({ updateCheck: false }, "updates").line).toContain("only when you press Check for updates");
  expect(channel({ updateCheck: true }, "updates")).toMatchObject({ state: "on", stateLabel: "Automatic", setting: "updateCheck" });
  expect(channel({ updateCheck: true }, "updates").line).toContain("a few times a day");
  // Nothing about the person is sent either way.
  for (const patch of [{ updateCheck: true }, { updateCheck: false }, { updatesConfigured: false }]) expect(channel(patch, "updates").note).toMatch(/Nothing about you or your work/);
});

test("a fresh copy asks nobody and has no update source, so its default Privacy screen shows updates as never", () => {
  // No release repository and no key are built in yet: this is what a copy of OmniWarrant is today.
  expect(updatesConfigured()).toBe(false);
  expect(automaticChecksOn(undefined, {})).toBe(false);
  const { publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  expect(updatesConfigured("example-owner/example-repo", [key])).toBe(true);
  expect(updatesConfigured("example-owner/example-repo", [])).toBe(false);
  expect(updatesConfigured(undefined, [key])).toBe(false);
  expect(updatesConfigured("not a repository", [key])).toBe(false);
  expect(updatesConfigured("example-owner/example-repo", ["not a key"])).toBe(false);
});

test("pentest traffic is said to be outside strict offline mode, and the engine's own channels are said to be handed over", () => {
  const targets = channel({}, "targets");
  expect(targets.note).toContain("Strict offline mode does not block them");
  expect(targets.line).toContain("egress proxy");
  // The one thing in this channel that OmniWarrant itself asks for: the address lookup the consent dialog's button makes, which strict offline mode does refuse.
  expect(targets.line).toContain("only when you press Look up addresses");
  expect(targets.note).toContain("It does refuse the address lookups");
  expect(targets.reasons).toEqual(["target-lookup"]);
  expect(reasonLabel("target-lookup")).toBe("Target address lookup");
  expect(channel({}, "sandbox").line).toContain("OmniWarrant cannot see inside Docker");
  expect(channel({}, "model").reasons).toEqual(["model", "pentest-model"]);
});

const total = (patch: Partial<OutboundTotal>): OutboundTotal => ({ host: "api.openai.com", reason: "model", via: "app", local: false, calls: 3, failed: 1, refused: 0, sent: 2048, received: 5 * 1024 * 1024, last: "2026-12-20T10:00:00.000Z", ...patch });

test("the table of connections is written as text: a reason people read, who made it, sizes, and a dash where nothing was measured", () => {
  const rows = connectionRows([
    total({}),
    total({ host: "codex", via: "cli", sent: undefined, received: undefined, failed: 0, calls: 2 }),
    total({ host: "127.0.0.1:11434", local: true, reason: "pentest-model", via: "engine", sent: undefined, received: undefined, refused: 4 }),
    total({ reason: "from-the-future" }),
  ]);
  expect(rows[0]).toEqual({ key: "api.openai.com|model|app", destination: "api.openai.com", local: false, why: "Model requests", who: "OmniWarrant", calls: 3, failed: 1, refused: 0, sent: "2 KB", received: "5 MB", last: "2026-12-20T10:00:00.000Z" });
  expect(rows[1]).toMatchObject({ destination: "codex", who: "Command line it runs", sent: "—", received: "—" });
  expect(rows[2]).toMatchObject({ local: true, why: "Pentest model requests", who: "Pentest engine", refused: 4 });
  expect(rows[3]?.why).toBe("from-the-future");
  expect(new Set(rows.map(row => row.key)).size).toBe(rows.length);
  expect(connectionRows([])).toEqual([]);
});

test("how a connection ended is said in words", () => {
  expect(outcomeLabel({ outcome: "done", status: 200 })).toBe("Answered (200)");
  expect(outcomeLabel({ outcome: "done" })).toBe("Answered");
  expect(outcomeLabel({ outcome: "failed" })).toBe("Failed");
  expect(outcomeLabel({ outcome: "failed", status: 502 })).toBe("Failed (502)");
  expect(outcomeLabel({ outcome: "refused" })).toBe("Refused by strict offline mode");
  expect(outcomeLabel({ outcome: "started" })).toBe("Handed over");
});

test("the connection test is listed with what it sends, as something a button does and not a setting, and its reason has a name", () => {
  const item = channel({}, "connection-test");
  expect(item.line).toContain("made-up requests");
  expect(item.line).toContain("stand-in bash tool");
  // The model list is asked for too, to read the context window, and the text says so.
  expect(item.line).toContain("model list");
  expect(item.note).toContain("tokens");
  expect(item.note).toContain("No source code, finding or target data is sent");
  expect(item.note).toContain("Strict offline mode allows it for the chosen provider only");
  expect(item).toMatchObject({ state: "used", stateLabel: "Only when you press Test connection", reasons: ["connection-test"] });
  expect(item.setting).toBeUndefined();
  expect(connectionRows([total({ reason: "connection-test" })])[0]?.why).toBe("Connection test");
});
