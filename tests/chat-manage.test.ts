import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { needsCard, performCard, prepareCard, UntrustedReads } from "../src/core/chat-approvals";
import { manageTools } from "../src/core/chat-manage";
import { confirmedTools, type ChatActions } from "../src/core/chat-tools";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import { chatDecisionSchema } from "../src/shared/chat";
import { Docker } from "../src/harnesses/pentest/docker";

/** No container engine in tests: asking the real one is slow or hangs on some machines. */
const noDocker = () => new Docker(async () => ({ code: 0, stdout: "", stderr: "" }));

const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))); });

async function setup() {
  const home = await mkdtemp(join(tmpdir(), "ow-manage-"));
  homes.push(home);
  const pentests = new LocalPentests({ home, docker: noDocker(), model: (async () => undefined) as never });
  const pentest = await pentests.create({ name: "Lab", targetUrl: "http://127.0.0.1:3000", authorization: { confirmed: true, authorizedBy: "me" }, credentials: [{ label: "first", role: "user", username: "a@example.test", password: "old-secret-value" }] });
  return { home, pentests, pentest, actions: { pentests } as unknown as ChatActions };
}

test("every new change waits for the person's Run", () => {
  for (const tool of manageTools) expect(confirmedTools.has(tool) && needsCard(tool, new UntrustedReads())).toBe(true);
});

test("a test account is added with what the person typed on the card, which neither the card nor the pentest view holds", async () => {
  const { home, pentests, pentest, actions } = await setup();
  const card = await prepareCard(actions, "manage_test_account", { pentest_id: pentest.id, action: "add", account: 0, label: "second", role: "admin", change_sign_in: false, one_time_code: false });
  expect(card.payload.fields).toEqual(["username", "password"]);
  await expect(performCard(actions, card)).rejects.toThrow("Fill in every field");
  await performCard(actions, card, undefined, { username: "b@example.test", password: "typed-secret-value" });
  const view = JSON.stringify(await pentests.get(pentest.id));
  expect(view).toContain("second");
  for (const secret of ["b@example.test", "typed-secret-value", "old-secret-value"]) expect(view + JSON.stringify(card)).not.toContain(secret);
  const saved = await readFile(join(home, "pentests", pentest.id, "engagement.json"), "utf8");
  expect(JSON.parse(saved).credentials).toHaveLength(2);
  // The card approved the pentest as it was: it does not run twice.
  await expect(performCard(actions, card, undefined, { username: "c", password: "d" })).rejects.toThrow("changed");
});

test("an account is relabelled and removed without reading its secrets, and the attack plan is changed", async () => {
  const { home, pentests, pentest, actions } = await setup();
  const file = join(home, "pentests", pentest.id, "engagement.json");
  const edit = await prepareCard(actions, "manage_test_account", { pentest_id: pentest.id, action: "edit", account: 1, label: "renamed", role: "", change_sign_in: false, one_time_code: false });
  await performCard(actions, edit);
  expect(JSON.parse(await readFile(file, "utf8")).credentials[0]).toMatchObject({ label: "renamed", role: "user" });
  await performCard(actions, await prepareCard(actions, "manage_test_account", { pentest_id: pentest.id, action: "remove", account: 1, label: "", role: "", change_sign_in: false, one_time_code: false }));
  expect((await pentests.get(pentest.id)).pentest.credentials).toEqual([]);
  await performCard(actions, await prepareCard(actions, "set_attack_plan", { pentest_id: pentest.id, leave_out: ["injection"] }));
  expect((await pentests.get(pentest.id)).pentest.attackPlan).toEqual({ skip: ["injection"] });
});

test("the decision takes only the three typed fields", () => {
  expect(chatDecisionSchema.safeParse({ decision: "run", secrets: { username: "u", password: "p" } }).success).toBe(true);
  expect(chatDecisionSchema.safeParse({ decision: "run", secrets: { apiKey: "k" } }).success).toBe(false);
});
