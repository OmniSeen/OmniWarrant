import { expect, test } from "bun:test";
import { subscriptionAccounts } from "../src/providers";
import type { CliRunner } from "../src/providers/cli-process";

const claude = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max", email: "person@example.com", orgName: "Example" });
/** Stands for both programs' login status; nothing real is run. */
const status = (codex: string): CliRunner => async request => request.command === "claude"
  ? { stdout: claude, stderr: "", exitCode: 0 } : { stdout: codex, stderr: "", exitCode: 0 };
/** `codex app-server`, answering the handshake and then account/read. */
const appServer = (result: unknown, asked: string[] = []): CliRunner => async request => {
  asked.push(request.args.join(" "));
  const next = request.converse!(JSON.stringify({ id: 1, result: {} }));
  asked.push(String(next));
  request.converse!(JSON.stringify({ id: 2, result }));
  return { stdout: "", stderr: "", exitCode: 0 };
};

test("each signed-in subscription says its email and plan, as its own program gives them", async () => {
  const asked: string[] = [];
  const accounts = await subscriptionAccounts({ status: status("Logged in using ChatGPT"), codex: appServer({ account: { type: "chatgpt", email: "other@example.com", planType: "plus" } }, asked) });
  expect(accounts).toEqual([{ id: "codex", email: "other@example.com", plan: "plus" }, { id: "claude-code", email: "person@example.com", plan: "max" }]);
  expect(asked[0]).toBe("app-server");
  expect(asked[1]).toContain('"method":"account/read","params":{"refreshToken":false}');
});

test("a Codex signed in with an API key has no account to show, and an unreadable answer is left out", async () => {
  const keyed = await subscriptionAccounts({ status: status("Logged in using an API key"), codex: async () => { throw new Error("not asked"); } });
  expect(keyed[0]).toEqual({ id: "codex", keySaved: true });
  const unread = await subscriptionAccounts({ status: status("Logged in using ChatGPT"), codex: appServer({ account: null }) });
  expect(unread.map(account => account.id)).toEqual(["claude-code"]);
});
