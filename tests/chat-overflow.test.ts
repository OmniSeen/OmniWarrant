import { afterEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import type { AgentClient, AgentOptions } from "../src/harnesses/code-scanning/openai";
import { ContextOverflowError } from "../src/providers/context-overflow";
import type { Chat, ChatAsk } from "../src/shared/chat";
import { seedChat } from "./chat-seed";
import { Docker } from "../src/harnesses/pentest/docker";

/** No container engine in tests: asking the real one is slow or hangs on some machines. */
const noDocker = () => new Docker(async () => ({ code: 0, stdout: "", stderr: "" }));

/**
 * A provider that refuses a request as longer than the model's window: the Assistant asks again, once, with less of the
 * conversation, and only if nothing else has happened yet in the answer.
 */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

type Handler = (options: AgentOptions<unknown>) => Promise<string> | string;

async function fixture(handler: Handler) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-chat-overflow-")));
  directories.push(root);
  const home = join(root, "home");
  const prompts: string[] = [];
  const client: AgentClient = {
    async run<T>(options: AgentOptions<T>) {
      prompts.push(options.prompt);
      return options.schema.parse({ answer: await handler(options as AgentOptions<unknown>) });
    },
  };
  const workspace = new LocalWorkspace({ home, pentests: { skipChecks: true, docker: noDocker() }, clientFactory: () => client });
  workspaces.push(workspace);
  // The smallest window a person can enter: a budget of 19,200 characters, of which the second try takes a quarter.
  await workspace.updateSettings({ providerContext: { codex: { windowK: 32 } } });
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

async function say(workspace: LocalWorkspace, id: string, message: string): Promise<Chat> {
  const input: ChatAsk = { message, provider: "codex", root: null };
  return settled(workspace, (await workspace.sendChatMessage(id, input)).id);
}

const SIZE = 2200;
const filler = (label: string, length: number) => `${label} ${"w".repeat(length)} END-${label}`;
/** The end of the first question, as the prompt carries it: a message in a list of JSON ends with its closing quote ("END-Q10" starts like it). */
const OLDEST = 'END-Q1"';
const refuse = (): never => { throw new ContextOverflowError("The provider"); };

/** A chat with exchanges of about 4,500 characters each: four of them fit the budget together, so nothing has been shortened. */
const seeded = (app: { home: string }, count = 4) =>
  seedChat(app.home, "1-long", Array.from({ length: count }, (_, index) => ({ question: filler(`Q${index + 1}`, SIZE), answer: filler(`A${index + 1}`, SIZE) })));

test("a request refused as too long is asked again with less of the conversation, and the shorter view is kept", async () => {
  let refusals = 0;
  // Only the whole conversation is too long.
  const app = await fixture(options => {
    if (options.prompt.includes(OLDEST)) { refusals++; refuse(); }
    return filler("A5", SIZE);
  });
  await seeded(app);

  const answered = await say(app.workspace, "1-long", filler("Q5", SIZE));
  expect(refusals).toBe(1);
  expect(app.prompts).toHaveLength(2);
  const [first, second] = app.prompts;
  expect(first).toContain(OLDEST);
  expect(first).not.toContain("[Digest of the shortened messages]");
  expect(second).toContain("[Digest of the shortened messages]");
  expect(second).not.toContain(OLDEST);
  // The newest exchange, and the question, are whole in the second try too.
  expect(second).toContain("END-Q4");
  expect(second).toContain("END-Q5");
  // The answer is an answer like any other, and says what it did.
  expect(answered.messages.at(-1)).toMatchObject({ state: "complete" });
  expect(answered.messages.at(-1)!.steps).toEqual(["The request was longer than the model's context window: asking again with the older messages shortened."]);
  expect(answered.messages.at(-1)!.error).toBeUndefined();
  // Every message is still in the file, whole; only the model's view of them got shorter, and it stays so.
  expect(answered.messages).toHaveLength(10);
  expect(answered.messages[0]!.content).toBe(filler("Q1", SIZE));
  expect(answered.digest!.count).toBe(6);
  const next = await say(app.workspace, "1-long", filler("Q6", SIZE));
  expect(app.prompts.at(-1)).toContain("[Digest of the shortened messages]");
  expect(app.prompts.at(-1)).not.toContain(OLDEST);
  expect(next.digest!.count).toBe(6);
  expect(refusals).toBe(1);
  expect(app.prompts).toHaveLength(3);
});

test("a request that is refused again fails with a plain message, and the chat is left as it was", async () => {
  const app = await fixture(() => refuse());
  await seeded(app);
  const failed = await say(app.workspace, "1-long", filler("Q5", SIZE));
  // One more try, no more.
  expect(app.prompts).toHaveLength(2);
  expect(failed.messages.at(-1)).toMatchObject({
    state: "failed", error: "The provider refused the request because it is longer than the model's context window. Start a new chat, or choose a model with a larger window.",
  });
  // The shorter view of the second try was not kept: nothing worked with it.
  expect(failed.digest).toBeUndefined();
  expect(failed.messages).toHaveLength(10);
  // Asking again is a new try, from the same place.
  const again = await say(app.workspace, "1-long", "Again");
  expect(again.messages.at(-1)).toMatchObject({ state: "failed" });
  expect(app.prompts).toHaveLength(4);
});

test("an answer that has already used a tool is not started over", async () => {
  const app = await fixture(async options => {
    await options.onTool("get_overview", options.tools!.parse("get_overview", {}));
    return refuse();
  });
  await seeded(app);
  const failed = await say(app.workspace, "1-long", filler("Q5", SIZE));
  expect(app.prompts).toHaveLength(1);
  expect(failed.messages.at(-1)).toMatchObject({ state: "failed" });
  expect(failed.digest).toBeUndefined();
});

test("nothing is asked again when there is nothing more to shorten, or when the refusal was for another reason", async () => {
  // A first exchange is already the whole of the conversation: a smaller budget would send the same thing.
  const single = await fixture(() => refuse());
  await seeded(single, 1);
  const stuck = await say(single.workspace, "1-long", filler("Q2", SIZE));
  expect(single.prompts).toHaveLength(1);
  expect(stuck.messages.at(-1)).toMatchObject({ state: "failed" });

  const other = await fixture(() => { throw new Error("Provider HTTP 400. Request rejected; check model support and request parameters."); });
  await seeded(other);
  const failed = await say(other.workspace, "1-long", filler("Q5", SIZE));
  expect(other.prompts).toHaveLength(1);
  expect(failed.messages.at(-1)).toMatchObject({ state: "failed", error: "Provider HTTP 400. Request rejected; check model support and request parameters." });
});
