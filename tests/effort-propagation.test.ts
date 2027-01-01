/** The effort chosen in Settings reaches the pentest engine and the Assistant's client, not a fixed or dropped one. */
import { afterEach, expect, test } from "bun:test";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import type { Settings } from "../src/shared/contracts";
import type { ProviderStatus } from "../src/shared/providers";

const homes: string[] = [];
const workspaces: LocalWorkspace[] = [];
// Only the two keys the fixture saves are connected. The real check also asks the Claude Code and Codex programs of the computer,
// which is slow enough on Windows to end these tests on their time limit.
const connected = async (): Promise<ProviderStatus[]> => (["openai", "morph"] as const).map(id => ({ id, ready: true, detail: "" }));
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

async function fixture(settings: Record<string, unknown>, clients: Settings[] = []) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-effort-")));
  homes.push(home);
  await chmod(home, 0o700);
  await writeFile(join(home, "credentials.json"), JSON.stringify({ openai: "fixture-key", morph: "fixture-key" }), { mode: 0o600 });
  await writeFile(join(home, "settings.json"), JSON.stringify({ provider: "openai", model: "gpt-6-sol", workers: 2, steps: 2, context: "", port: 6969, ...settings }));
  const workspace = new LocalWorkspace({ home, providerStatuses: connected, listModels: async () => [], clientFactory: value => { clients.push(value); return { run: async () => { throw new Error("unused"); } }; } });
  workspaces.push(workspace);
  // A Morph pentest's price comes from Morph's public list, over the network: an empty one here, so the tests call nobody.
  Object.assign(workspace, { morphPriceList: async () => [] });
  return workspace;
}
const pentestModel = (workspace: LocalWorkspace, choice?: { provider: string; name: string }) =>
  (workspace as unknown as { pentestModel(choice?: { provider: string; name: string }): Promise<Record<string, unknown>> }).pentestModel(choice);

test("a pentest is handed the chosen effort, also for another model of the same provider", async () => {
  const workspace = await fixture({ reasoning: "max" });
  expect(await pentestModel(workspace)).toMatchObject({ model: "gpt-6-sol", reasoningEffort: "max" });
  expect(await pentestModel(workspace, { provider: "openai", name: "gpt-5.5" })).toMatchObject({ model: "gpt-5.5", reasoningEffort: "xhigh" });
  // Another provider's pentest does not borrow it.
  expect((await pentestModel(workspace, { provider: "morph", name: "morph-dsv41flash" })).reasoningEffort).toBeUndefined();
});

test("Morph is handed an effort only when one is chosen", async () => {
  expect(await pentestModel(await fixture({ provider: "morph", model: "morph-dsv41flash", reasoning: "low" }))).toMatchObject({ reasoningEffort: "low" });
  expect((await pentestModel(await fixture({ provider: "morph", model: "morph-dsv41flash" }))).reasoningEffort).toBeUndefined();
});

test("the Assistant keeps the effort when its chat uses another model of the configured provider", async () => {
  const clients: Settings[] = [];
  const workspace = await fixture({ reasoning: "high" }, clients);
  const chatClient = (workspace as unknown as Record<string, (provider: string, model?: string) => Promise<unknown>>);
  await chatClient.chatClient!.call(workspace, "openai", "gpt-5.5");
  expect(clients.at(-1)).toMatchObject({ model: "gpt-5.5", reasoning: "high" });
});

test("the Assistant's chat takes the effort to another provider too, as far as its model accepts it", async () => {
  const clients: Settings[] = [];
  const workspace = await fixture({ reasoning: "max" }, clients);
  const chats = (workspace as unknown as { chats: { deps: { client(provider: string, model?: string): Promise<unknown> } } }).chats;
  await chats.deps.client("morph", "morph-dsv41flash");
  expect(clients.at(-1)).toMatchObject({ provider: "morph", reasoning: "max" });
});
