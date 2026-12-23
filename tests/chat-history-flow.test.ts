import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import type { AgentClient, AgentOptions } from "../src/harnesses/code-scanning/openai";
import type { Chat, ChatAsk } from "../src/shared/chat";
import { chatUsageTotals } from "../src/shared/chat-usage";
import { costLine, summarySeparator } from "../web/src/chat-notes";
import { seedChat } from "./chat-seed";

/**
 * The Assistant's history and usage, through the real workspace and a fake provider: what the model is given of a long
 * conversation, what stays in the chat's file, what each answer used, and what happens to a card the digest has covered.
 */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const realFetch = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = realFetch;
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

type Handler = (options: AgentOptions<unknown>, turn: number) => Promise<string> | string;

/** A workspace whose provider is a fake that records each prompt and answers with what `handler` returns. */
async function fixture(handler: Handler) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-chat-history-")));
  directories.push(root);
  const home = join(root, "home");
  const prompts: string[] = [];
  let turn = 0;
  const client: AgentClient = {
    async run<T>(options: AgentOptions<T>) {
      prompts.push(options.prompt);
      return options.schema.parse({ answer: await handler(options as AgentOptions<unknown>, ++turn) });
    },
  };
  const workspace = new LocalWorkspace({ home, pentests: { skipChecks: true }, clientFactory: () => client });
  workspaces.push(workspace);
  return { workspace, prompts, home };
}

async function settled(workspace: LocalWorkspace, id: string): Promise<Chat> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const chat = await workspace.getChat(id);
    if (!chat.messages.some(message => message.state === "pending")) return chat;
    await Bun.sleep(10);
  }
  throw new Error("Chat did not settle.");
}

/** Sends a message (a new chat when `id` is absent) and waits for the answer. */
async function say(workspace: LocalWorkspace, id: string | undefined, message: string, extra: Partial<ChatAsk> = {}): Promise<Chat> {
  const input: ChatAsk = { message, provider: "codex", root: null, ...extra };
  const chat = id ? await workspace.sendChatMessage(id, input) : await workspace.createChat(input);
  return settled(workspace, chat.id);
}

const filler = (label: string, length: number) => `${label} ${"w".repeat(length)} END-${label}`;
/** The smallest window a person can enter: 32 thousand tokens, which gives a budget of 19,200 characters. Two of the exchanges below do not fit in it, one does. */
const smallWindow = { providerContext: { codex: { windowK: 32 } } };

test("a long conversation is shortened for the model, never in the file", async () => {
  const app = await fixture((_, turn) => filler(`A${turn + 2}`, 5000));
  await app.workspace.updateSettings(smallWindow);
  // Two exchanges of about 10,000 characters each: one fits the budget, two do not.
  await seedChat(app.home, "1-long", [1, 2].map(n => ({ question: filler(`Q${n}`, 5000), answer: filler(`A${n}`, 5000) })));
  await say(app.workspace, "1-long", filler("Q3", 5000));
  const chat = await say(app.workspace, "1-long", filler("Q4", 5000));

  // The oldest exchange is shortened to a line, and the newest stays whole.
  expect(app.prompts[0]).toContain("[Digest of the shortened messages]");
  expect(app.prompts[0]).toContain('asked "Q1 ');
  expect(app.prompts[0]).not.toContain("END-Q1");
  expect(app.prompts[0]).not.toContain("END-A1");
  expect(app.prompts[0]).toContain("END-Q2");
  expect(app.prompts[0]).toContain("END-A2");
  // A turn later, two exchanges are covered and the third is the newest of the ones given whole.
  expect(app.prompts[1]).toContain('asked "Q1 ');
  expect(app.prompts[1]).toContain('asked "Q2 ');
  expect(app.prompts[1]).not.toContain("END-Q2");
  expect(app.prompts[1]).toContain("END-Q3");
  expect(app.prompts[1]).toContain("END-A3");
  // The question being asked is always whole.
  expect(app.prompts[1]).toContain("END-Q4");

  // The file and the screen keep every message, word for word, and say where the model stopped reading them whole.
  const saved = await app.workspace.getChat(chat.id);
  expect(saved.messages).toHaveLength(8);
  expect(saved.messages[0]!.content).toBe(filler("Q1", 5000));
  expect(saved.messages[1]!.content).toBe(filler("A1", 5000));
  expect(saved.digest).toMatchObject({ count: 4, through: saved.messages[3]!.id, dropped: 0 });
  expect(saved.digest!.lines).toHaveLength(2);
  const raw = JSON.parse(await readFile(join(app.home, "chats", `${chat.id}.json`), "utf8")) as { digest?: { count: number } };
  expect(raw.digest?.count).toBe(4);
  expect(summarySeparator(saved)).toMatchObject({ after: 3, label: "4 earlier messages summarized" });
});

test("the window set in Settings is what the budget follows, and what the digest covers stays covered", async () => {
  const app = await fixture((_, turn) => filler(`A${turn + 3}`, 5000));
  // No window is known for this provider: the default budget holds three of these exchanges whole.
  await seedChat(app.home, "1-long", [1, 2, 3].map(n => ({ question: filler(`Q${n}`, 5000), answer: filler(`A${n}`, 5000) })));
  let chat = await say(app.workspace, "1-long", filler("Q4", 5000));
  expect(app.prompts[0]).not.toContain("[Digest of the shortened messages]");
  expect(app.prompts[0]).toContain("END-Q1");
  expect(chat.digest).toBeUndefined();
  // Told the model's window, the next turn shortens what no longer fits.
  await app.workspace.updateSettings(smallWindow);
  chat = await say(app.workspace, chat.id, filler("Q5", 5000));
  expect(app.prompts[1]).toContain("[Digest of the shortened messages]");
  expect(app.prompts[1]).not.toContain("END-Q1");
  expect(chat.digest!.count).toBe(6);
  // A bigger window later does not bring the shortened messages back: the digest is stable from one turn to the next.
  await app.workspace.updateSettings({ providerContext: { codex: { windowK: 1000 } } });
  chat = await say(app.workspace, chat.id, filler("Q6", 5000));
  expect(app.prompts[2]).toContain("[Digest of the shortened messages]");
  expect(app.prompts[2]).not.toContain("END-Q1");
  expect(app.prompts[2]).toContain("END-Q4");
  expect(chat.digest!.count).toBe(6);
});

test("a card that the digest covers is still in the prompt, in its state right now, and still runs or cancels", async () => {
  const ids: string[] = [];
  const app = await fixture(async (options, turn) => {
    if (turn === 1) for (const id of ids) await options.onTool("delete_pentest", options.tools!.parse("delete_pentest", { pentest_id: id }));
    return filler(`A${turn}`, 5000);
  });
  for (const [name, port] of [["Keep A", 18766], ["Keep B", 18767]] as const) {
    ids.push((await app.workspace.pentests.create({ name, targetUrl: `http://localhost:${port}`, authorization: { authorizedBy: "Kartik", confirmed: true } })).id);
  }
  await app.workspace.updateSettings(smallWindow);

  let chat = await say(app.workspace, undefined, filler("Q1", 5000));
  const [run, cancel] = chat.messages[1]!.actions!;
  expect(chat.messages[1]!.actions).toHaveLength(2);
  for (const n of [2, 3]) chat = await say(app.workspace, chat.id, filler(`Q${n}`, 5000));

  // The exchange that prepared the cards is now a line of the digest, and not one word of that line is about the cards' state.
  expect(chat.digest!.count).toBeGreaterThanOrEqual(2);
  expect(chat.digest!.lines[0]).toContain("prepared 2 action cards (listed with the cards)");
  expect(chat.digest!.lines[0]).not.toMatch(/waiting|pending|cancelled|done/i);
  // The cards are listed ahead of the digest, as they stand, and their own message is still in the file with its Run and Cancel.
  const waiting = (title: string) => `- ${title}: waiting for the user to run or cancel it`;
  const prompt = app.prompts[2]!;
  for (const action of [run!, cancel!]) {
    expect(prompt.indexOf(waiting(action.title))).toBeGreaterThan(prompt.indexOf("[Action cards from the shortened messages]"));
    expect(prompt.indexOf(waiting(action.title))).toBeLessThan(prompt.indexOf("[Digest of the shortened messages]"));
  }
  expect(prompt.indexOf("[Action cards from the shortened messages]")).toBeGreaterThan(-1);
  expect(chat.messages[1]!.actions!.map(action => action.state)).toEqual(["pending", "pending"]);

  // The person runs one card and cancels the other. Both still work, from the file, and the next prompt says what became of each.
  const lines = [...chat.digest!.lines];
  const decided = await app.workspace.decideChatAction(chat.id, run!.id, { decision: "run" });
  expect(decided.messages[1]!.actions![0]).toMatchObject({ state: "done" });
  await app.workspace.decideChatAction(chat.id, cancel!.id, { decision: "cancel" });
  // Cancelling is only a cancel: the pentest of the cancelled card is still there, and the one that was run is gone.
  expect((await app.workspace.pentests.list()).map(item => item.name)).toEqual(["Keep B"]);
  expect((await app.workspace.getChat(chat.id)).digest).toBeDefined();
  chat = await say(app.workspace, chat.id, filler("Q4", 5000));
  const [done, cancelled] = chat.messages[1]!.actions!;
  expect(done!.state).toBe("done");
  expect(cancelled!.state).toBe("cancelled");
  const last = app.prompts.at(-1)!;
  expect(last).toContain(`- ${run!.title}: done (${done!.result})`);
  expect(last).toContain(`- ${cancel!.title}: cancelled`);
  expect(last).not.toContain("waiting for the user to run or cancel it");
  // The digest only grew: the lines it had are still the first ones, unchanged.
  expect(chat.digest!.count).toBeGreaterThan(decided.digest!.count);
  expect(chat.digest!.lines.slice(0, lines.length)).toEqual(lines);
});

test("what each answer used is kept on it, with a total for the conversation", async () => {
  const app = await fixture(async (options, turn) => {
    if (turn === 1) { options.onUsage(1000, 200, 400); options.onUsage(1000, 200, 400); }
    if (turn === 2) options.onUsage(0, 0, 0);
    // The third answer never says what it used.
    return `Answer ${turn}`;
  });
  await app.workspace.updateSettings({ modelPrices: [{ provider: "openai", model: "test-model", input: 3, output: 15 }] });
  const ask = { provider: "openai", model: "test-model" };
  let chat = await say(app.workspace, undefined, "One", ask);
  chat = await say(app.workspace, chat.id, "Two", ask);
  chat = await say(app.workspace, chat.id, "Three", ask);

  const [question, first, , second, , third] = chat.messages;
  // 600 input tokens at $3, 400 cached ones billed like input (no cached price was entered), 200 output tokens at $15, per million.
  const each = (600 * 3 + 400 * 3 + 200 * 15) / 1e6;
  expect(first!.usage).toMatchObject({ requests: 2, reported: 2, inputTokens: 2000, cachedTokens: 800, outputTokens: 400, priceSource: "entered" });
  expect(first!.usage!.costUsd).toBeCloseTo(2 * each, 9);
  // A provider that reports nothing leaves the answer's usage unknown: counted as a request, with no figure invented.
  expect(second!.usage).toEqual({ requests: 1, reported: 0 });
  // An answer that made no request has no usage at all, and neither has a question.
  expect(third!.usage).toBeUndefined();
  expect(question!.usage).toBeUndefined();

  const totals = chatUsageTotals(chat.messages);
  expect(totals).toMatchObject({ answers: 2, requests: 3, reported: 2, unknown: 1, inputTokens: 2000, outputTokens: 400, cost: "known" });
  // One request reported nothing, so the figures are said to be a floor.
  expect(costLine(chat)!.text).toBe("at least 2K in · 400 out · $0.012 estimated");
  // And it is in the file.
  const raw = JSON.parse(await readFile(join(app.home, "chats", `${chat.id}.json`), "utf8")) as { messages: { usage?: { requests: number } }[]; usage?: unknown };
  expect(raw.messages[1]!.usage?.requests).toBe(2);
  // The file says it once more for the whole conversation: the same figures, so that it reads without adding anything up.
  expect(raw.usage).toEqual(totals);
  expect(chat.usage).toEqual(totals);
});

test("a model with no known price has tokens and an unknown cost, never a zero", async () => {
  const app = await fixture(options => { options.onUsage(1500, 300, 0); return "Done."; });
  // Codex runs on a plan and has no price per token.
  const plan = await say(app.workspace, undefined, "Hi");
  expect(plan.messages[1]!.usage).toEqual({ requests: 1, reported: 1, inputTokens: 1500, cachedTokens: 0, outputTokens: 300 });
  expect(costLine(plan)!.text).toBe("1.5K in · 300 out · cost unknown");
  expect(costLine(plan)!.priceHref).toBeUndefined();
  // An API model nobody priced says so too, and points at where its price is set.
  const priced = await say(app.workspace, undefined, "Hi", { provider: "openai", model: "unpriced-model" });
  expect(priced.messages[1]!.usage).not.toHaveProperty("costUsd");
  expect(costLine(priced)!.text).toBe("1.5K in · 300 out · cost unknown");
  expect(costLine(priced)!.priceHref).toBe("#/settings?price=openai&model=unpriced-model");
});

test("an answer that fails, or is stopped, keeps what it spent", async () => {
  let reported: () => void = () => {};
  const spent = new Promise<void>(resolve => { reported = resolve; });
  const app = await fixture(async (options, turn) => {
    options.onUsage(800, 100, 0);
    if (turn === 1) throw new Error("Provider HTTP 500. The provider request failed.");
    reported();
    await new Promise<void>((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    return "never";
  });
  const failed = await say(app.workspace, undefined, "Will fail");
  expect(failed.messages[1]).toMatchObject({ state: "failed", usage: { requests: 1, reported: 1, inputTokens: 800, outputTokens: 100 } });
  await app.workspace.sendChatMessage(failed.id, { message: "Will be stopped", provider: "codex", root: null });
  await spent;
  const stopped = await app.workspace.stopChat(failed.id);
  expect(stopped.messages[3]).toMatchObject({ state: "stopped", usage: { requests: 1, reported: 1, inputTokens: 800, outputTokens: 100 } });
  expect(chatUsageTotals(stopped.messages)).toMatchObject({ answers: 2, inputTokens: 1600, outputTokens: 200 });
});

test("pricing an answer asks no provider for anything, and a price that cannot be read never stops an answer", async () => {
  const fetches: string[] = [];
  globalThis.fetch = (async (input: unknown) => { fetches.push(String(input)); throw new Error("No network in tests."); }) as unknown as typeof fetch;
  const app = await fixture(options => { options.onUsage(1000, 100, 0); return "Done."; });
  await app.workspace.updateSettings({ modelPrices: [{ provider: "morph", model: "test-model", input: 1, output: 2 }] });
  const chat = await say(app.workspace, undefined, "Hi", { provider: "morph", model: "test-model" });
  expect(chat.messages[1]!.usage).toMatchObject({ costUsd: (1000 * 1 + 100 * 2) / 1e6, priceSource: "entered" });
  // Morph publishes a price list, which scans ask for. A chat does not: it adds no connection of its own.
  expect(fetches).toEqual([]);
  expect((await app.workspace.outbound.log()).recent).toEqual([]);

  app.workspace.pentests.builtinPrice = async () => { throw new Error("The price list is damaged."); };
  const again = await say(app.workspace, chat.id, "Again", { provider: "openai", model: "other-model" });
  expect(again.messages.at(-1)).toMatchObject({ state: "complete", content: "Done." });
  expect(again.messages.at(-1)!.usage).toEqual({ requests: 1, reported: 1, inputTokens: 1000, cachedTokens: 0, outputTokens: 100 });
});

test("a digest or a usage record that cannot be read never makes the chat unreadable", async () => {
  const app = await fixture(() => "Fine.");
  await mkdir(join(app.home, "chats"), { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  const chat = {
    version: 1, id: "1-abc", title: "Hi", createdAt: at, updatedAt: at, digest: { count: 0, through: 5, lines: "no" },
    messages: [
      { id: "u", role: "user", content: "Hi", at },
      { id: "a", role: "assistant", content: "Hello.", at, state: "complete", usage: { requests: -1, reported: "many" } },
    ],
  };
  await writeFile(join(app.home, "chats", "1-abc.json"), JSON.stringify(chat));
  const read = await app.workspace.getChat("1-abc");
  expect(read.messages).toHaveLength(2);
  expect(read.digest).toBeUndefined();
  expect(read.messages[1]!.usage).toBeUndefined();
  // And the chat carries on: the next message is answered with the whole conversation, as it fits.
  const next = await say(app.workspace, "1-abc", "And now?");
  expect(next.messages).toHaveLength(4);
  expect(app.prompts[0]).toContain("Hello.");
});
