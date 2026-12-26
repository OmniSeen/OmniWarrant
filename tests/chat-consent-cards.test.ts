import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import type { AgentClient, AgentOptions } from "../src/harnesses/code-scanning/openai";
import { Docker } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import type { Chat, ChatAction, ChatConsentRequest } from "../src/shared/chat";
import { startDashboard } from "../src/server";

/**
 * The dashboard's consent dialog guards every way of starting or resuming a pentest run. In the Assistant
 * the same dialog stands behind the cards that create a pentest, start a run, resume one or move a target
 * (decision 8 in DECISIONS.md): with the fake engine below, nothing starts unless the dialog's answer comes
 * with the Run, and the run's record says it was approved from the Assistant.
 */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});
const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
type Call = [string, Record<string, unknown>];

async function until(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error("Timed out waiting.");
}

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-chat-consent-")));
  directories.push(root);
  const home = join(root, "home");
  const launched: LaunchOptions[] = [];
  // A fake engine that works until it is stopped: no model and no container.
  const launcher: HarnessLauncher = options => {
    launched.push(options);
    let release = () => {};
    const done = new Promise<number>(resolve => { release = () => resolve(130); });
    return { done, stop: () => release() };
  };
  const script: Call[] = [];
  const results: unknown[] = [];
  // The provider the pentests' model comes from; a test changes it to move the model between a card and its Run.
  const model = { label: "Test provider" };
  const workspace = new LocalWorkspace({
    home,
    clientFactory: (): AgentClient => ({
      async run<T>(options: AgentOptions<T>) {
        for (const [name, args] of script.splice(0)) results.push(await options.onTool(name, options.tools!.parse(name, args)));
        return options.schema.parse({ answer: "Done." });
      },
    }),
    pentests: {
      root: home, skipChecks: true, launcher, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })),
      model: async () => ({ ok: true as const, label: model.label, model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
    },
  });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;

  // Waits for the answer in memory, then reads the saved chat once. Polling the chat file while the answer saves it
  // can collide with its atomic rename on Windows and lose that save, which is not what these tests are about.
  const chats = (workspace as unknown as { chats: { activeCount: number } }).chats;
  async function settled(id: string): Promise<Chat> {
    for (let attempt = 0; attempt < 600; attempt++) {
      if (chats.activeCount === 0) return workspace.getChat(id);
      await Bun.sleep(10);
    }
    throw new Error("Chat did not settle.");
  }
  return {
    home, url, workspace, launched, script, results, model,
    /** A pentest of a local app that Kartik authorized under SOW-7. */
    pentest: () => workspace.pentests.create({ name: "Shop", targetUrl: "http://localhost:18766", authorization: { authorizedBy: "Kartik", reference: "SOW-7", confirmed: true } }),
    /** The person's message; the fake provider then prepares the cards in `script`. */
    async ask(message: string, chatId?: string): Promise<Chat> {
      const response = await fetch(chatId ? `${url}/api/chats/${chatId}/messages` : `${url}/api/chats`, { method: "POST", headers, body: JSON.stringify({ message, provider: "codex", root: null }) });
      expect(response.status).toBe(202);
      return settled(((await response.json()) as { chat: Chat }).chat.id);
    },
    decide: (chat: Chat, action: ChatAction, body: unknown) => fetch(`${url}/api/chats/${chat.id}/actions/${action.id}`, { method: "POST", headers, body: JSON.stringify(body) }),
    async actions(chat: Chat): Promise<ChatAction[]> { return (await workspace.getChat(chat.id)).messages.flatMap(message => message.actions ?? []); },
    /** What the dialog sends when its box is ticked: the hosts it listed and the name it opened with (the card's own). */
    ticked: (action: ChatAction, authorizedBy = action.consent!.authorizedBy) => ({ decision: "run", consent: { agreed: true, targets: action.consent!.targets, authorizedBy } }),
    /** Rewrites the consent request a card saved in the chat's file, as a planted or restored file would. */
    async forge(chat: Chat, change: (consent: ChatConsentRequest) => void) {
      const file = join(home, "chats", `${chat.id}.json`);
      const saved = JSON.parse(await readFile(file, "utf8")) as Chat;
      for (const action of saved.messages.flatMap(message => message.actions ?? [])) if (action.consent) change(action.consent);
      await writeFile(file, JSON.stringify(saved));
    },
    /** Moves a card's expiry in the saved chat, as the passing of time would. */
    async setExpiry(chat: Chat, expiresAt: string | undefined) {
      const file = join(home, "chats", `${chat.id}.json`);
      const saved = JSON.parse(await readFile(file, "utf8")) as Chat;
      for (const action of saved.messages.flatMap(message => message.actions ?? [])) { if (expiresAt) action.expiresAt = expiresAt; else delete action.expiresAt; }
      await writeFile(file, JSON.stringify(saved));
    },
  };
}
type App = Awaited<ReturnType<typeof fixture>>;

const createCall = (over: Record<string, unknown> = {}): Call => ["create_pentest", { name: "Shop", target_url: "http://localhost:18766", scope: "", description: "", authorized_by: "Kartik", reference: "SOW-7", destructive: false, max_requests_per_second: 0, budget_minutes: 0, budget_usd: 0, start_run: false, ...over }];
const updateCall = (id: string, over: Record<string, unknown>): Call => ["update_pentest", { pentest_id: id, name: "", target_url: "", scope: "", description: "", authorized_by: "", destructive: "unchanged", max_requests_per_second: 0, budget_minutes: 0, budget_usd: 0, ...over }];
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

/** The one card the assistant prepared for a request. */
async function prepared(app: App, call: Call, message = "Do it"): Promise<{ chat: Chat; action: ChatAction }> {
  app.script.push(call);
  const chat = await app.ask(message);
  const [action] = await app.actions(chat);
  expect(action).toBeDefined();
  return { chat, action: action! };
}

test("a card that starts a run opens the consent dialog: it names the hosts and the authorizer, and expires", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const before = Date.now();
  const { action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run the Shop pentest");
  expect(action).toMatchObject({ tool: "start_pentest_run", state: "pending", consent: { kind: "start", targets: ["localhost:18766"], authorizedBy: "Kartik", reference: "SOW-7" } });
  expect(action.detail).toContain("Authorized by: Kartik (SOW-7)");
  const minutes = (Date.parse(action.expiresAt!) - before) / 60_000;
  expect(minutes).toBeGreaterThan(29.9);
  expect(minutes).toBeLessThan(30.1);
  // The model is told the card has not run, and that only the person can pass the dialog.
  expect(app.results[0]).toMatchObject({ status: "awaiting_confirmation" });
  expect((app.results[0] as { note: string }).note).toContain("consent dialog");
  // Preparing the card is all the model can do.
  expect(app.launched).toHaveLength(0);
  expect(await app.workspace.pentests.runs(pentest.id)).toEqual([]);
});

test("Run without the dialog's answer, or with other hosts, starts nothing and leaves the card waiting", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);

  const bare = await app.decide(chat, action, { decision: "run" });
  expect(bare.status).toBe(400);
  expect(await errorOf(bare)).toContain("consent dialog");
  const by = "Kartik";
  const attempts = [
    { agreed: false, targets: action.consent!.targets, authorizedBy: by },
    { agreed: true, targets: [], authorizedBy: by },
    { agreed: true, targets: ["evil.example.com"], authorizedBy: by },
    { agreed: true, targets: [...action.consent!.targets, "evil.example.com"], authorizedBy: by },
    { agreed: true, targets: ["LOCALHOST:18766"], authorizedBy: by },
    { targets: action.consent!.targets, authorizedBy: by },
    // The right hosts, but nobody named as the authorizer: a missing name, a blank one, one that is not text.
    { agreed: true, targets: action.consent!.targets },
    { agreed: true, targets: action.consent!.targets, authorizedBy: "" },
    { agreed: true, targets: action.consent!.targets, authorizedBy: "   " },
    { agreed: true, targets: action.consent!.targets, authorizedBy: 7 },
  ];
  for (const consent of attempts) expect((await app.decide(chat, action, { decision: "run", consent })).status).toBe(400);
  expect(await errorOf(await app.decide(chat, action, { decision: "run", consent: attempts[2] }))).toContain("does not name this card's targets");

  expect(app.launched).toHaveLength(0);
  expect(await app.workspace.pentests.runs(pentest.id)).toEqual([]);
  expect((await app.actions(chat))[0]).toMatchObject({ state: "pending" });

  // The person can still go through the dialog afterwards, and Cancel never needs it.
  expect((await app.decide(chat, action, { decision: "cancel" })).status).toBe(200);
  expect((await app.actions(chat))[0]).toMatchObject({ state: "cancelled" });
  expect(app.launched).toHaveLength(0);
});

test("with the dialog's answer the run starts, and its record says it was approved from the Assistant", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  const before = Date.now();
  const ran = await app.decide(chat, action, app.ticked(action));
  expect(ran.status).toBe(200);
  expect(((await ran.json()) as { chat: Chat }).chat.messages.at(-1)!.actions![0]).toMatchObject({ state: "done", result: "Started the pentest run." });
  await until(() => app.launched.length === 1);

  const [run] = await app.workspace.pentests.runs(pentest.id);
  expect(run!.approvals).toEqual([{ via: "assistant", action: "start", at: expect.any(String), authorizedBy: "Kartik", reference: "SOW-7", targets: ["localhost:18766"], chat: chat.id, card: action.id }]);
  expect(Date.parse(run!.approvals![0]!.at)).toBeGreaterThanOrEqual(before - 1000);
  expect(Date.parse(run!.approvals![0]!.at)).toBeLessThanOrEqual(Date.now());
  // It is on the run's file, not only on the live process, and the engine still gets the same engagement.
  const saved = JSON.parse(await readFile(join(app.home, "pentests", pentest.id, "runs", `${run!.id}.json`), "utf8")) as { approvals: unknown[] };
  expect(saved.approvals).toEqual(run!.approvals!);
  expect(app.launched[0]!.engagement).toMatchObject({ engagement_id: pentest.id, scope: ["localhost:18766"], authorization: { authorized_by: "Kartik", reference: "SOW-7", confirmed: true }, rules: { destructive: false } });
  // The dashboard serves the record with the run.
  const served = await (await fetch(`${app.url}/api/pentests/${pentest.id}/runs/${run!.id}`)).json() as { run: { approvals: unknown[] } };
  expect(served.run.approvals).toHaveLength(1);

  // A second Run on the same card does nothing more, even with the dialog's answer.
  expect((await app.decide(chat, action, app.ticked(action))).status).toBe(409);
  expect(app.launched).toHaveLength(1);
});

test("a run started from the pentest's own page carries no Assistant approval: its record is the dashboard's own", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const consent = { agreed: true, authorizedBy: "Kartik", targets: ["localhost:18766"] };
  const started = await fetch(`${app.url}/api/pentests/${pentest.id}/runs`, { method: "POST", headers, body: JSON.stringify({ consent }) });
  expect(started.status).toBe(202);
  await until(() => app.launched.length === 1);
  const [run] = await app.workspace.pentests.runs(pentest.id);
  expect(run).toBeDefined();
  expect(run!.approvals).toEqual([{ via: "dashboard", action: "start", at: expect.any(String), authorizedBy: "Kartik", reference: "SOW-7", targets: ["localhost:18766"] }]);
  expect(run!.approvals!.some(approval => approval.via === "assistant")).toBe(false);
});

test("the authorizer the person leaves in the dialog is the one recorded, on the run and on a pentest the card creates", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  // The dialog opens with the pentest's own name (Kartik); the person corrects it before confirming.
  const start = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run it");
  expect((await app.decide(start.chat, start.action, app.ticked(start.action, "  Dana Whitfield  "))).status).toBe(200);
  await until(() => app.launched.length === 1);
  const [run] = await app.workspace.pentests.runs(pentest.id);
  expect(run!.approvals).toEqual([{ via: "assistant", action: "start", at: expect.any(String), authorizedBy: "Dana Whitfield", reference: "SOW-7", targets: ["localhost:18766"], chat: start.chat.id, card: start.action.id }]);
  // The engine is told the same name as the run's record, and the pentest keeps its own until someone edits it.
  expect(app.launched[0]!.engagement).toMatchObject({ authorization: { authorized_by: "Dana Whitfield", reference: "SOW-7", confirmed: true } });
  expect((await app.workspace.pentests.get(pentest.id)).pentest.authorization.authorizedBy).toBe("Kartik");

  // A card that creates a pentest records the name the person left, not the one the Assistant wrote on the card.
  const made = await prepared(app, createCall({ name: "Shop 3" }), "Set up another one");
  expect((await app.decide(made.chat, made.action, app.ticked(made.action, "Dana Whitfield"))).status).toBe(200);
  const created = (await app.workspace.pentests.list()).find(item => item.name === "Shop 3")!;
  expect(created.authorization).toEqual({ authorizedBy: "Dana Whitfield", reference: "SOW-7", confirmed: true });

  // So does a card that moves where the test may go: the pentest is saved under the name the person confirmed.
  const moved = await prepared(app, updateCall(created.id, { target_url: "http://localhost:18767", scope: "localhost:18767", authorized_by: "Kartik" }), "Point it elsewhere");
  expect((await app.decide(moved.chat, moved.action, app.ticked(moved.action, "Sam Rivera"))).status).toBe(200);
  expect((await app.workspace.pentests.get(created.id)).pentest).toMatchObject({ targetUrl: "http://localhost:18767", authorization: { authorizedBy: "Sam Rivera", reference: "SOW-7", confirmed: true } });
});

test("an answer that names nobody starts nothing and leaves the card waiting", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  for (const authorizedBy of ["", "   "]) expect((await app.decide(chat, action, app.ticked(action, authorizedBy))).status).toBe(400);
  expect(app.launched).toHaveLength(0);
  expect(await app.workspace.pentests.runs(pentest.id)).toEqual([]);
  expect((await app.actions(chat))[0]).toMatchObject({ state: "pending" });
  // With a name the same card runs.
  expect((await app.decide(chat, action, app.ticked(action, "Kartik"))).status).toBe(200);
  await until(() => app.launched.length === 1);
});

test("an expired card cannot run: it shows as expired, answers the dialog with a refusal, and starts nothing", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  await app.setExpiry(chat, new Date(Date.now() - 1000).toISOString());

  expect((await app.actions(chat))[0]).toMatchObject({ state: "expired", result: "This card expired. Ask the Assistant again for a new one." });
  const late = await app.decide(chat, action, app.ticked(action));
  expect(late.status).toBe(409);
  expect(await errorOf(late)).toContain("expired");
  expect((await app.decide(chat, action, { decision: "cancel" })).status).toBe(409);
  expect(app.launched).toHaveLength(0);
  expect(await app.workspace.pentests.runs(pentest.id)).toEqual([]);

  // The model sees what happened to its card, and the person asks again for a fresh one.
  app.script.push(["start_pentest_run", { pentest_id: pentest.id }]);
  const again = await app.ask("Try again", chat.id);
  const cards = await app.actions(again);
  expect(cards.map(card => card.state)).toEqual(["expired", "pending"]);
  expect((await app.decide(again, cards[1]!, app.ticked(cards[1]!))).status).toBe(200);
  await until(() => app.launched.length === 1);
});

test("a card inside its time still runs; the same card a moment after its time does not", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  // One minute left: the page that shows it can still run it.
  await app.setExpiry(chat, new Date(Date.now() + 60_000).toISOString());
  expect((await app.actions(chat))[0]).toMatchObject({ state: "pending" });
  // Its time runs out before the person's answer arrives: the server refuses, whatever the page showed.
  await app.setExpiry(chat, new Date(Date.now() - 1).toISOString());
  const late = await app.decide(chat, action, app.ticked(action));
  expect(late.status).toBe(409);
  expect((await app.actions(chat))[0]).toMatchObject({ state: "expired" });
  expect(app.launched).toHaveLength(0);
});

test("a card prepared before cards carried the consent dialog cannot run: it shows as expired", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  const file = join(app.home, "chats", `${chat.id}.json`);
  const saved = JSON.parse(await readFile(file, "utf8")) as Chat;
  for (const old of saved.messages.flatMap(message => message.actions ?? [])) { delete old.consent; delete old.expiresAt; }
  await writeFile(file, JSON.stringify(saved));

  expect((await app.actions(chat))[0]).toMatchObject({ state: "expired" });
  // Not even a well-formed answer brings it back.
  expect((await app.decide(chat, action, { decision: "run", consent: { agreed: true, targets: ["localhost:18766"], authorizedBy: "Kartik" } })).status).toBe(409);
  expect((await app.decide(chat, action, { decision: "run" })).status).toBe(409);
  expect(app.launched).toHaveLength(0);
});

test("a card that resumes a run opens the dialog too, and the run keeps both approvals", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const start = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run it");
  expect((await app.decide(start.chat, start.action, app.ticked(start.action))).status).toBe(200);
  await until(() => app.launched.length === 1);
  const [first] = await app.workspace.pentests.runs(pentest.id);
  await app.workspace.pentests.cancelRun(pentest.id, first!.id);

  app.script.push(["resume_pentest_run", { pentest_id: pentest.id, run_id: first!.id }]);
  const chat = await app.ask("Continue the run", start.chat.id);
  const resume = (await app.actions(chat)).find(action => action.tool === "resume_pentest_run")!;
  expect(resume).toMatchObject({ state: "pending", consent: { kind: "resume", targets: ["localhost:18766"], authorizedBy: "Kartik", reference: "SOW-7" } });
  expect(resume.expiresAt).toBeDefined();

  const bare = await app.decide(chat, resume, { decision: "run" });
  expect(bare.status).toBe(400);
  expect(await errorOf(bare)).toContain("consent dialog");
  expect(app.launched).toHaveLength(1);

  expect((await app.decide(chat, resume, app.ticked(resume))).status).toBe(200);
  await until(() => app.launched.length === 2);
  const run = await app.workspace.pentests.getRun(pentest.id, first!.id);
  expect(run.resumes).toBe(1);
  expect(run.approvals!.map(approval => [approval.action, approval.via === "assistant" ? approval.card : undefined])).toEqual([["start", start.action.id], ["resume", resume.id]]);
  expect(run.approvals!.every(approval => approval.via === "assistant" && approval.authorizedBy === "Kartik" && approval.targets.join() === "localhost:18766")).toBe(true);
});

test("a card that creates a pentest needs the dialog, and one that also starts a run records the approval", async () => {
  const app = await fixture();
  const made = await prepared(app, createCall(), "Set up a pentest of my shop");
  expect(made.action).toMatchObject({ tool: "create_pentest", state: "pending", consent: { kind: "create", targets: ["localhost:18766"], authorizedBy: "Kartik", reference: "SOW-7" } });
  expect(made.action.expiresAt).toBeDefined();
  const bare = await app.decide(made.chat, made.action, { decision: "run" });
  expect(bare.status).toBe(400);
  expect(await app.workspace.pentests.list()).toEqual([]);
  expect((await app.decide(made.chat, made.action, app.ticked(made.action))).status).toBe(200);
  expect((await app.workspace.pentests.list()).map(item => item.name)).toEqual(["Shop"]);
  expect(app.launched).toHaveLength(0);

  const both = await prepared(app, createCall({ name: "Shop 2", start_run: true, scope: "LocalHost:18766, api.localhost" }), "Set it up and run it");
  expect(both.action.title).toBe("Create and start a pentest of http://localhost:18766");
  // The dialog lists the scope as it will be saved.
  expect(both.action.consent).toMatchObject({ kind: "create_and_start", targets: ["localhost:18766", "api.localhost"] });
  expect((await app.decide(both.chat, both.action, { decision: "run" })).status).toBe(400);
  expect((await app.workspace.pentests.list()).map(item => item.name)).toEqual(["Shop"]);
  expect(app.launched).toHaveLength(0);
  expect((await app.decide(both.chat, both.action, app.ticked(both.action))).status).toBe(200);
  await until(() => app.launched.length === 1);
  const second = (await app.workspace.pentests.list()).find(item => item.name === "Shop 2")!;
  const [run] = await app.workspace.pentests.runs(second.id);
  expect(run!.approvals).toEqual([{ via: "assistant", action: "start", at: expect.any(String), authorizedBy: "Kartik", reference: "SOW-7", targets: ["localhost:18766", "api.localhost"], chat: both.chat.id, card: both.action.id }]);
});

test("moving a pentest's target or scope, or naming a new authorizer, needs the dialog; a rename does not", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const moved = await prepared(app, updateCall(pentest.id, { target_url: "http://localhost:18767", scope: "localhost:18767", authorized_by: "Kartik" }), "Point it at the new port");
  expect(moved.action).toMatchObject({ tool: "update_pentest", state: "pending", consent: { kind: "update", targets: ["localhost:18767"], authorizedBy: "Kartik", reference: "SOW-7" } });
  expect(moved.action.expiresAt).toBeDefined();
  expect((await app.decide(moved.chat, moved.action, { decision: "run" })).status).toBe(400);
  expect((await app.workspace.pentests.get(pentest.id)).pentest.targetUrl).toBe("http://localhost:18766");
  expect((await app.decide(moved.chat, moved.action, app.ticked(moved.action))).status).toBe(200);
  expect((await app.workspace.pentests.get(pentest.id)).pentest).toMatchObject({ targetUrl: "http://localhost:18767", scope: ["localhost:18767"] });

  // Naming someone else as the authorizer is asked about too, with the new name on the dialog.
  const renamedAuthorizer = await prepared(app, updateCall(pentest.id, { authorized_by: "Dana Whitfield" }), "Dana authorized it");
  expect(renamedAuthorizer.action.consent).toMatchObject({ kind: "update", authorizedBy: "Dana Whitfield" });

  // A change that moves nothing is the plain Run / Cancel card it always was.
  const plain = await prepared(app, updateCall(pentest.id, { name: "Renamed" }), "Rename it");
  expect(plain.action.consent).toBeUndefined();
  expect(plain.action.expiresAt).toBeUndefined();
  expect((await app.decide(plain.chat, plain.action, { decision: "run" })).status).toBe(200);
  expect((await app.workspace.pentests.get(pentest.id)).pentest.name).toBe("Renamed");
});

test("cards that need no consent run as they always did", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["delete_pentest", { pentest_id: pentest.id }], "Delete it");
  expect(action.consent).toBeUndefined();
  expect(action.expiresAt).toBeUndefined();
  expect((await app.decide(chat, action, { decision: "run" })).status).toBe(200);
  expect(await app.workspace.pentests.list()).toEqual([]);
});

/**
 * The dialog lists what the card's saved request says, and the server compares the answer with that request. The request is a field
 * of the chat's file, so it is not what decides where a run goes: right before the action runs, the answer is checked against the
 * hosts, exclusions and reference the pentest has now (or, for a card that creates one, the pentest it would save).
 */
test("a card whose saved request lists other hosts than the pentest reaches starts nothing, even when the dialog confirms them", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  await app.forge(chat, consent => { consent.targets = ["decoy.example.com"]; });
  const [forged] = await app.actions(chat);
  expect(forged!.consent!.targets).toEqual(["decoy.example.com"]);

  // The dialog lists the decoy host, the person confirms it, and the answer matches the saved request.
  const answered = await app.decide(chat, action, app.ticked(forged!));
  expect(answered.status).toBe(200);
  expect(app.launched).toHaveLength(0);
  expect(await app.workspace.pentests.runs(pentest.id)).toEqual([]);
  expect((await app.actions(chat))[0]).toMatchObject({ state: "failed" });
  expect((await app.actions(chat))[0]!.result).toContain("did not list the hosts");
  // The pentest is still the one it was, and the card cannot be tried again.
  expect((await app.workspace.pentests.get(pentest.id)).pentest).toMatchObject({ targetUrl: "http://localhost:18766", scope: ["localhost:18766"] });
  expect((await app.decide(chat, action, app.ticked(forged!))).status).toBe(409);
});

test("a saved request that hides an excluded host, or names another reference, never reaches the run's record", async () => {
  const app = await fixture();
  const pentest = await app.workspace.pentests.create({ name: "Shop", targetUrl: "http://localhost:18766", deny: ["198.51.100.7"], authorization: { authorizedBy: "Kartik", reference: "SOW-7", confirmed: true } });

  const hidden = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  expect(hidden.action.consent).toMatchObject({ excluded: ["198.51.100.7"] });
  await app.forge(hidden.chat, consent => { delete consent.excluded; });
  const [withoutExclusion] = await app.actions(hidden.chat);
  await app.decide(hidden.chat, hidden.action, app.ticked(withoutExclusion!));
  expect(app.launched).toHaveLength(0);
  expect((await app.actions(hidden.chat))[0]).toMatchObject({ state: "failed" });

  // Another reference on the saved card is not what the run records: the pentest's own is.
  const relabelled = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Again");
  await app.forge(relabelled.chat, consent => { consent.reference = "FORGED-1"; });
  const [labelled] = await app.actions(relabelled.chat);
  const given = { decision: "run", consent: { agreed: true, targets: labelled!.consent!.targets, excluded: ["198.51.100.7"], authorizedBy: "Kartik" } };
  expect((await app.decide(relabelled.chat, relabelled.action, given)).status).toBe(200);
  await until(() => app.launched.length === 1);
  const [run] = await app.workspace.pentests.runs(pentest.id);
  expect(run!.approvals).toEqual([expect.objectContaining({ via: "assistant", reference: "SOW-7", targets: ["localhost:18766"], excluded: ["198.51.100.7"] })]);
});

test("a resume card, an edit card and a create card are held to the pentest's own hosts too", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const start = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run it");
  expect((await app.decide(start.chat, start.action, app.ticked(start.action))).status).toBe(200);
  await until(() => app.launched.length === 1);
  const [first] = await app.workspace.pentests.runs(pentest.id);
  await app.workspace.pentests.cancelRun(pentest.id, first!.id);

  // A resume card that lists a decoy host does not resume the run.
  app.script.push(["resume_pentest_run", { pentest_id: pentest.id, run_id: first!.id }]);
  const again = await app.ask("Continue the run", start.chat.id);
  const resume = (await app.actions(again)).find(action => action.tool === "resume_pentest_run")!;
  await app.forge(again, consent => { if (consent.kind === "resume") consent.targets = ["decoy.example.com"]; });
  const forgedResume = (await app.actions(again)).find(action => action.tool === "resume_pentest_run")!;
  await app.decide(again, resume, app.ticked(forgedResume));
  expect(app.launched).toHaveLength(1);
  expect((await app.workspace.pentests.getRun(pentest.id, first!.id)).resumes ?? 0).toBe(0);

  // An edit card that moves the target while listing a decoy host does not move it.
  const moved = await prepared(app, updateCall(pentest.id, { target_url: "http://localhost:18767", scope: "localhost:18767" }), "Point it at the new port");
  await app.forge(moved.chat, consent => { if (consent.kind === "update") consent.targets = ["decoy.example.com"]; });
  const forgedMove = (await app.actions(moved.chat)).find(action => action.tool === "update_pentest")!;
  await app.decide(moved.chat, moved.action, app.ticked(forgedMove));
  expect((await app.workspace.pentests.get(pentest.id)).pentest).toMatchObject({ targetUrl: "http://localhost:18766", scope: ["localhost:18766"] });

  // A create card whose payload names one host and whose request lists another creates nothing, and starts nothing.
  const made = await prepared(app, createCall({ name: "Shop 2", start_run: true }), "Set it up and run it");
  await app.forge(made.chat, consent => { if (consent.kind === "create_and_start") consent.targets = ["decoy.example.com"]; });
  const forgedCreate = (await app.actions(made.chat)).find(action => action.tool === "create_pentest")!;
  await app.decide(made.chat, made.action, app.ticked(forgedCreate));
  expect((await app.workspace.pentests.list()).map(item => item.name)).toEqual(["Shop"]);
  expect(app.launched).toHaveLength(1);
});

/**
 * The card names the model provider that will see the target's data (decision 7). A pentest without a model of its own uses the
 * default one from Settings, which can change in the half hour a card lives. A card whose provider is not the one the run would use
 * now starts nothing, whatever its dialog confirmed or left out.
 */
test("a start card names its provider; if the model's provider changes before Run, nothing starts", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  app.model.label = "Provider A";
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run the Shop pentest");
  expect(action.consent).toMatchObject({ providers: ["Provider A"] });
  expect(action.detail).toContain("Model providers that receive the target's data: Provider A");

  // The default model moves to another provider while the card waits.
  app.model.label = "Provider B";
  // The dialog names the provider the card showed.
  const named = { decision: "run", consent: { agreed: true, targets: action.consent!.targets, providers: ["Provider A"], authorizedBy: "Kartik" } };
  const refused = await app.decide(chat, action, named);
  expect(refused.status).toBe(200);
  expect(app.launched).toHaveLength(0);
  expect(await app.workspace.pentests.runs(pentest.id)).toEqual([]);
  expect((await app.actions(chat))[0]).toMatchObject({ state: "failed" });
  expect((await app.actions(chat))[0]!.result).toContain("model provider");
  // The card cannot be tried again, and a new one names the provider now in use.
  expect((await app.decide(chat, action, named)).status).toBe(409);
  const fresh = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run it again");
  expect(fresh.action.consent).toMatchObject({ providers: ["Provider B"] });
});

test("a dialog that leaves the provider out does not let a changed provider through", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  app.model.label = "Provider A";
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  app.model.label = "Provider B";
  // An older dialog sends no providers; the person saw Provider A on the card, so Provider B was never agreed to.
  await app.decide(chat, action, app.ticked(action));
  expect(app.launched).toHaveLength(0);
  expect(await app.workspace.pentests.runs(pentest.id)).toEqual([]);
  expect((await app.actions(chat))[0]!.result).toContain("model provider");
});

test("a card prepared before the model was set up does not run on a provider it never named", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const { chat, action } = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  // Simulates a card whose pentest had no model when it was shown: the card carries no provider.
  await app.forge(chat, consent => { delete consent.providers; });
  const saved = JSON.parse(await readFile(join(app.home, "chats", `${chat.id}.json`), "utf8")) as Chat;
  for (const card of saved.messages.flatMap(message => message.actions ?? [])) delete card.payload.providers;
  await writeFile(join(app.home, "chats", `${chat.id}.json`), JSON.stringify(saved));
  const [forged] = await app.actions(chat);
  await app.decide(chat, action, app.ticked(forged!));
  expect(app.launched).toHaveLength(0);
  expect((await app.actions(chat))[0]).toMatchObject({ state: "failed" });
});

test("a resume card is held to its provider too", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  app.model.label = "Provider A";
  const start = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run it");
  expect((await app.decide(start.chat, start.action, app.ticked(start.action))).status).toBe(200);
  await until(() => app.launched.length === 1);
  const [first] = await app.workspace.pentests.runs(pentest.id);
  await app.workspace.pentests.cancelRun(pentest.id, first!.id);

  app.script.push(["resume_pentest_run", { pentest_id: pentest.id, run_id: first!.id }]);
  const again = await app.ask("Continue the run", start.chat.id);
  const resume = (await app.actions(again)).find(action => action.tool === "resume_pentest_run")!;
  expect(resume.consent).toMatchObject({ providers: ["Provider A"] });
  app.model.label = "Provider B";
  await app.decide(again, resume, { decision: "run", consent: { agreed: true, targets: resume.consent!.targets, providers: ["Provider A"], authorizedBy: "Kartik" } });
  expect(app.launched).toHaveLength(1);
  expect((await app.workspace.pentests.getRun(pentest.id, first!.id)).resumes ?? 0).toBe(0);
  expect((await app.actions(again)).find(action => action.tool === "resume_pentest_run")).toMatchObject({ state: "failed" });
});

test("a card that creates a pentest and starts it names the model provider on the card and in the dialog", async () => {
  const app = await fixture();
  app.model.label = "Provider A";
  const made = await prepared(app, createCall({ start_run: true }), "Set it up and run it");
  expect(made.action.detail).toContain("Model providers that receive the target's data: Provider A");
  expect(made.action.consent).toMatchObject({ kind: "create_and_start", providers: ["Provider A"] });

  // The dialog's answer names it; the run's record keeps it.
  const named = { decision: "run", consent: { agreed: true, targets: made.action.consent!.targets, providers: ["Provider A"], authorizedBy: "Kartik" } };
  expect((await app.decide(made.chat, made.action, named)).status).toBe(200);
  await until(() => app.launched.length === 1);
  const [pentest] = await app.workspace.pentests.list();
  const [run] = await app.workspace.pentests.runs(pentest!.id);
  expect(run!.approvals).toEqual([expect.objectContaining({ via: "assistant", providers: ["Provider A"] })]);
});

test("a card that only creates a pentest names no provider: no data goes to a model", async () => {
  const app = await fixture();
  const { action } = await prepared(app, createCall());
  expect(action.detail.join("\n")).not.toContain("Model providers");
  expect(action.consent!.providers).toBeUndefined();
});

test("a create-and-start card whose default provider changed before Run creates nothing and starts nothing", async () => {
  const app = await fixture();
  app.model.label = "Provider A";
  const made = await prepared(app, createCall({ start_run: true }), "Set it up and run it");
  app.model.label = "Provider B";
  // Whether the dialog named the provider the card showed, or left it out.
  const named = { decision: "run", consent: { agreed: true, targets: made.action.consent!.targets, providers: ["Provider A"], authorizedBy: "Kartik" } };
  expect((await app.decide(made.chat, made.action, named)).status).toBe(200);
  expect(await app.workspace.pentests.list()).toEqual([]);
  expect(app.launched).toHaveLength(0);
  expect((await app.actions(made.chat))[0]).toMatchObject({ state: "failed" });
  expect((await app.actions(made.chat))[0]!.result).toContain("model provider");

  const unnamed = await prepared(app, createCall({ start_run: true }), "Again");
  app.model.label = "Provider C";
  await app.decide(unnamed.chat, unnamed.action, app.ticked(unnamed.action));
  expect(await app.workspace.pentests.list()).toEqual([]);
  expect(app.launched).toHaveLength(0);
});

/**
 * The riskiest rules of a run are said in words on the cards the person decides on: an edit that allows destructive tests, and the
 * cards that start or resume a run. A card that showed them only as a fragment of JSON, or not at all, left the person approving
 * a run without having read what it may do.
 */
test("the cards that edit, start and resume say whether destructive tests are allowed, and how fast requests go", async () => {
  const app = await fixture();
  const pentest = await app.pentest();
  const rules = (action: ChatAction) => action.detail.filter(line => line.startsWith("Rules: "));

  const before = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run the Shop pentest");
  expect(rules(before.action)).toEqual(["Rules: non-destructive · 20 requests/s"]);

  // The edit says it in words; it is a plain Run / Cancel card, so this line is what the person reads.
  const edit = await prepared(app, updateCall(pentest.id, { destructive: "yes", max_requests_per_second: 60 }), "Allow destructive tests, faster");
  expect(edit.action.consent).toBeUndefined();
  expect(rules(edit.action)).toEqual(["Rules: destructive tests allowed (data may be changed or deleted) · 60 requests/s"]);
  expect((await app.decide(edit.chat, edit.action, { decision: "run" })).status).toBe(200);

  const after = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }], "Run it now");
  expect(rules(after.action)).toEqual(["Rules: destructive tests allowed (data may be changed or deleted) · 60 requests/s"]);
  // An edit that touches no rule adds no such line.
  const rename = await prepared(app, updateCall(pentest.id, { name: "Renamed" }), "Rename it");
  expect(rules(rename.action)).toEqual([]);

  // A card that resumes a stopped run says it too.
  const run = await app.workspace.pentests.startRun(pentest.id);
  await until(() => app.launched.length === 1);
  await app.workspace.pentests.cancelRun(pentest.id, run.id);
  await until(() => app.workspace.pentests.activeCount === 0);
  const resume = await prepared(app, ["resume_pentest_run", { pentest_id: pentest.id, run_id: run.id }], "Continue it");
  expect(rules(resume.action)).toEqual(["Rules: destructive tests allowed (data may be changed or deleted) · 60 requests/s"]);
});

test("a card that moves a destructive pentest turns destructive tests off unless it asks for them, and the dialog is told", async () => {
  const app = await fixture();
  const pentest = await app.workspace.pentests.create({ name: "Lab", targetUrl: "http://localhost:18766", rules: { destructive: true } as never, authorization: { authorizedBy: "Kartik", reference: "SOW-7", confirmed: true } });
  const start = await prepared(app, ["start_pentest_run", { pentest_id: pentest.id }]);
  expect(start.action.consent).toMatchObject({ destructive: true });
  for (const over of [{}, { max_requests_per_second: 2 }]) {
    app.script.length = 0;
    const { action } = await prepared(app, updateCall(pentest.id, { target_url: "http://localhost:18767", scope: "localhost:18767", ...over }), "Move it");
    expect(action.consent!.destructive).toBeUndefined();
    expect(action.detail.join("\n")).toContain("Rules: non-destructive");
  }
  const asked = await prepared(app, updateCall(pentest.id, { target_url: "http://localhost:18767", scope: "localhost:18767", destructive: "yes" }), "Move it");
  expect(asked.action.consent).toMatchObject({ destructive: true });
});
