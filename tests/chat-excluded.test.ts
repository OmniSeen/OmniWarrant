import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSENT_MISMATCH, checkConsent, needsConsent, runApproval, type CardConsent } from "../src/core/chat-consent";
import { performAction, prepareAction, type ChatActions } from "../src/core/chat-tools";
import { Docker } from "../src/harnesses/pentest/docker";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import { chatActionSchema, chatConsentGivenSchema, chatConsentRequestSchema, chatDecisionSchema, type ChatAction } from "../src/shared/chat";
import { consentGiven } from "../web/src/chat-consent";
import { approvalRow } from "../web/src/pages/pentests/run-approvals";

/**
 * The hosts the owner excluded from a pentest's scope, in the Assistant: the cards that start or resume a run list them,
 * the consent dialog lists them in red and the server checks that it did, a card can add some (never take one off), and
 * a run keeps them with the approval. These are the rules without a chat; the dialog itself is in the web app.
 */

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const authorization = { authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true as const };

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-chat-deny-"));
  const pentests = new LocalPentests({
    home, root: home, skipChecks: true, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })),
    launcher: () => ({ done: Promise.resolve(0), stop() {} }),
    model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key" }),
  });
  const ready = { ready: true, docker: { state: "ready" as const, detail: "", canStart: false }, sandbox: { state: "ready" as const, detail: "" }, model: { ok: true, detail: "", priced: true } };
  const stoppedRun = { id: "run-1", state: "cancelled" as const, paused: undefined };
  const actions = {
    getSettings: async () => { throw new Error("no settings in this test"); },
    pentests: {
      get: (id: string) => pentests.get(id), create: (value: Parameters<LocalPentests["create"]>[0]) => pentests.create(value),
      update: (id: string, patch: Parameters<LocalPentests["update"]>[1]) => pentests.update(id, patch),
      getRun: async () => stoppedRun, setup: async () => ready,
    },
  } as unknown as ChatActions;
  return { pentests, actions, cleanup: async () => { await pentests.shutdown(); await rm(home, { recursive: true, force: true }); } };
}

const createArgs = (extra: Record<string, unknown> = {}) => ({
  name: "Shop", target_url: "https://app.example.com", scope: "app.example.com, *.example.com", description: "", authorized_by: "Jordan Lee", reference: "SOW-12",
  destructive: false, max_requests_per_second: 0, budget_minutes: 0, budget_usd: 0, start_run: false, ...extra,
});
const updateArgs = (id: string, extra: Record<string, unknown> = {}) => ({
  pentest_id: id, name: "", target_url: "", scope: "", description: "", authorized_by: "", destructive: "unchanged", max_requests_per_second: 0, budget_minutes: 0, budget_usd: 0, ...extra,
});
const consentOf = (card: { consent?: ChatAction["consent"] }): CardConsent => ({
  at: new Date(NOW).toISOString(), chat: "chat-1", card: "card-1", targets: [...card.consent!.targets], ...(card.consent!.excluded ? { excluded: [...card.consent!.excluded] } : {}),
  authorizedBy: card.consent!.authorizedBy, reference: card.consent!.reference,
});

test("a card that creates a pentest lists the excluded hosts, normalized, and the dialog is asked to list them", async () => {
  const { actions, cleanup } = await fixture();
  try {
    const card = await prepareAction(actions, "create_pentest", createArgs({ excluded_hosts: "PAY.example.com, 10.1.2.3/8\n*.billing.example.com pay.example.com" }));
    expect(card.consent).toEqual({ kind: "create", targets: ["app.example.com", "*.example.com"], excluded: ["pay.example.com", "10.0.0.0/8", "*.billing.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" });
    expect(card.detail).toContain("Excluded, never reached even inside the scope: pay.example.com, 10.0.0.0/8, *.billing.example.com");
    expect((card.payload.input as { deny: string[] }).deny).toEqual(["pay.example.com", "10.0.0.0/8", "*.billing.example.com"]);
    expect(chatActionSchema.safeParse({ id: "c", tool: card.tool, title: card.title, detail: card.detail, payload: card.payload, state: "pending", consent: card.consent }).success).toBe(true);
  } finally { await cleanup(); }
});

test("a card for a pentest that excludes nothing is what it was: no excluded line and no excluded key", async () => {
  const { actions, pentests, cleanup } = await fixture();
  try {
    for (const excluded_hosts of [undefined, "", "  , "]) {
      const card = await prepareAction(actions, "create_pentest", createArgs(excluded_hosts === undefined ? {} : { excluded_hosts }));
      expect(card.consent).toEqual({ kind: "create", targets: ["app.example.com", "*.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" });
      expect(card.detail.some(line => line.startsWith("Excluded"))).toBe(false);
      expect("deny" in (card.payload.input as object)).toBe(false);
    }
    const saved = await pentests.create({ name: "Shop", targetUrl: "https://app.example.com", authorization });
    const start = await prepareAction(actions, "start_pentest_run", { pentest_id: saved.id });
    expect(start.consent).toEqual({ kind: "start", targets: ["app.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" });
    expect(start.detail.some(line => line.startsWith("Excluded"))).toBe(false);
  } finally { await cleanup(); }
});

test("the Assistant cannot prepare a pentest whose excluded hosts cannot be read or cover its own target", async () => {
  const { actions, pentests, cleanup } = await fixture();
  try {
    await expect(prepareAction(actions, "create_pentest", createArgs({ excluded_hosts: "pay.example.com, https://x.example.com" }))).rejects.toThrow('"https://x.example.com"');
    await expect(prepareAction(actions, "create_pentest", createArgs({ excluded_hosts: "10.0.0.0/33" }))).rejects.toThrow("address range");
    await expect(prepareAction(actions, "create_pentest", createArgs({ excluded_hosts: "*.example.com" }))).rejects.toThrow("is on the excluded list");
    expect(await pentests.list()).toEqual([]);
  } finally { await cleanup(); }
});

test("a card that starts or resumes a run lists what the pentest excludes, and the dialog must list it too", async () => {
  const { actions, pentests, cleanup } = await fixture();
  try {
    const saved = await pentests.create({ name: "Shop", targetUrl: "https://app.example.com", scope: ["app.example.com", "*.example.com"], deny: ["pay.example.com", "10.0.0.0/8"], authorization });
    for (const [tool, args, kind] of [["start_pentest_run", { pentest_id: saved.id }, "start"], ["resume_pentest_run", { pentest_id: saved.id, run_id: "run-1" }, "resume"]] as const) {
      const card = await prepareAction(actions, tool, args);
      expect(card.consent).toMatchObject({ kind, excluded: ["pay.example.com", "10.0.0.0/8"] });
      expect(card.detail).toContain("Excluded, never reached even inside the scope: pay.example.com, 10.0.0.0/8");
      // The dialog's answer must name the same exclusions as the card: without them, or with others, nothing runs.
      const action: ChatAction = { id: "card-1", tool, title: card.title, detail: card.detail, payload: card.payload, state: "pending", consent: card.consent, expiresAt: new Date(NOW + 600_000).toISOString() };
      const targets = [...card.consent!.targets];
      for (const excluded of [undefined, [], ["pay.example.com"], ["pay.example.com", "10.0.0.0/8", "extra.example.com"], ["PAY.example.com", "10.0.0.0/8"]]) {
        expect(checkConsent(action, { agreed: true, targets, authorizedBy: "Jordan Lee", ...(excluded ? { excluded } : {}) }, "chat-1", NOW)).toEqual({ ok: false, expired: false, message: CONSENT_MISMATCH });
      }
      const ok = checkConsent(action, { agreed: true, targets, authorizedBy: "Jordan Lee", excluded: ["10.0.0.0/8", "pay.example.com"] }, "chat-1", NOW);
      expect(ok).toEqual({ ok: true, consent: { at: new Date(NOW).toISOString(), chat: "chat-1", card: "card-1", targets, excluded: ["10.0.0.0/8", "pay.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" } });
    }
  } finally { await cleanup(); }
});

test("a card that excludes nothing is answered as before, and a dialog that lists exclusions the card does not have is refused", () => {
  const plain: ChatAction = {
    id: "card-1", tool: "start_pentest_run", title: "t", detail: [], payload: { id: "p", revision: "r" }, state: "pending",
    consent: { kind: "start", targets: ["app.example.com"], authorizedBy: "Jordan Lee", reference: "" }, expiresAt: new Date(NOW + 600_000).toISOString(),
  };
  expect(checkConsent(plain, { agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee" }, "chat-1", NOW)).toEqual({
    ok: true, consent: { at: new Date(NOW).toISOString(), chat: "chat-1", card: "card-1", targets: ["app.example.com"], authorizedBy: "Jordan Lee", reference: "" },
  });
  expect(checkConsent(plain, { agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee", excluded: [] }, "chat-1", NOW).ok).toBe(true);
  expect(checkConsent(plain, { agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee", excluded: ["pay.example.com"] }, "chat-1", NOW)).toEqual({ ok: false, expired: false, message: CONSENT_MISMATCH });
});

test("an edit that adds excluded hosts keeps the ones already there, needs the dialog, and is saved once it is confirmed", async () => {
  const { actions, pentests, cleanup } = await fixture();
  try {
    const saved = await pentests.create({ name: "Shop", targetUrl: "https://app.example.com", scope: ["app.example.com", "*.example.com"], deny: ["pay.example.com"], authorization });
    const card = await prepareAction(actions, "update_pentest", updateArgs(saved.id, { excluded_hosts: "10.0.0.0/8, PAY.example.com" }));
    const patch = card.payload.patch as { deny: string[]; authorization: { confirmed: boolean; authorizedBy: string } };
    expect(patch.deny).toEqual(["pay.example.com", "10.0.0.0/8"]);
    expect(patch.authorization).toMatchObject({ confirmed: true, authorizedBy: "Jordan Lee" });
    expect(needsConsent(card)).toBe(true);
    expect(card.consent).toMatchObject({ kind: "update", excluded: ["pay.example.com", "10.0.0.0/8"] });
    // Nothing is saved until the card runs, and it cannot run without the dialog's answer.
    expect((await pentests.get(saved.id)).pentest.deny).toEqual(["pay.example.com"]);
    await expect(performAction(actions, card)).rejects.toThrow("requires your confirmation");
    const done = await performAction(actions, card, consentOf(card));
    expect(done.result).toContain("Saved changes");
    expect((await pentests.get(saved.id)).pentest.deny).toEqual(["pay.example.com", "10.0.0.0/8"]);
  } finally { await cleanup(); }
});

test("an edit through the Assistant never takes an excluded host off the list, and refuses what cannot be read or covers the target", async () => {
  const { actions, pentests, cleanup } = await fixture();
  try {
    const saved = await pentests.create({ name: "Shop", targetUrl: "https://app.example.com", scope: ["app.example.com", "*.example.com"], deny: ["pay.example.com", "10.0.0.0/8"], authorization });
    // Asking for the hosts that are already there changes nothing.
    await expect(prepareAction(actions, "update_pentest", updateArgs(saved.id, { excluded_hosts: "pay.example.com 10.1.1.1/8" }))).rejects.toThrow("Nothing to change");
    // Asking for one other host adds it; the two that were there stay.
    const card = await prepareAction(actions, "update_pentest", updateArgs(saved.id, { excluded_hosts: "*.billing.example.com" }));
    expect((card.payload.patch as { deny: string[] }).deny).toEqual(["pay.example.com", "10.0.0.0/8", "*.billing.example.com"]);
    await expect(prepareAction(actions, "update_pentest", updateArgs(saved.id, { excluded_hosts: "pay.example.com/admin" }))).rejects.toThrow("path or a URL");
    await expect(prepareAction(actions, "update_pentest", updateArgs(saved.id, { excluded_hosts: "*.example.com" }))).rejects.toThrow("is on the excluded list");
    // Moving the target into what the pentest already excludes is refused too.
    await expect(prepareAction(actions, "update_pentest", updateArgs(saved.id, { target_url: "https://pay.example.com/", scope: "pay.example.com, *.example.com", authorized_by: "Jordan Lee" }))).rejects.toThrow("is on the excluded list");
    expect((await pentests.get(saved.id)).pentest.deny).toEqual(["pay.example.com", "10.0.0.0/8"]);
  } finally { await cleanup(); }
});

test("an edit that leaves the excluded hosts alone is still the plain card it was", async () => {
  const { actions, pentests, cleanup } = await fixture();
  try {
    const saved = await pentests.create({ name: "Shop", targetUrl: "https://app.example.com", deny: ["pay.example.com"], authorization });
    const card = await prepareAction(actions, "update_pentest", updateArgs(saved.id, { name: "Renamed shop" }));
    expect(needsConsent(card)).toBe(false);
    expect(card.consent).toBeUndefined();
    expect("deny" in (card.payload.patch as object)).toBe(false);
  } finally { await cleanup(); }
});

test("the dialog's answer lists the exclusions only when the card has some, and a run keeps them with the approval", () => {
  // What the dialog sends is what it showed: the hosts, the person's name for the authorizer, and the excluded hosts in red.
  const answer = { authorizedBy: " Jordan Lee ", targets: ["app.example.com"] };
  expect(consentGiven(answer)).toEqual({ agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee" });
  expect(consentGiven({ ...answer, excluded: [] })).toEqual({ agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee" });
  const given = consentGiven({ ...answer, excluded: ["pay.example.com"] });
  expect(given).toEqual({ agreed: true, targets: ["app.example.com"], excluded: ["pay.example.com"], authorizedBy: "Jordan Lee" });
  expect(chatDecisionSchema.safeParse({ decision: "run", consent: given }).success).toBe(true);

  const consent: CardConsent = { at: "2026-12-20T12:00:00.000Z", chat: "chat-1", card: "card-1", targets: ["app.example.com"], excluded: ["pay.example.com"], authorizedBy: "Jordan Lee", reference: "" };
  const approval = runApproval(consent, "start");
  expect(approval).toEqual({ via: "assistant", action: "start", at: "2026-12-20T12:00:00.000Z", authorizedBy: "Jordan Lee", reference: "", targets: ["app.example.com"], excluded: ["pay.example.com"], chat: "chat-1", card: "card-1" });
  expect(approval.excluded).not.toBe(consent.excluded);
  // A pentest that excluded nothing leaves the record as it was.
  expect("excluded" in runApproval({ ...consent, excluded: [] }, "start")).toBe(false);
  expect("excluded" in runApproval({ ...consent, excluded: undefined }, "start")).toBe(false);
});

test("the chat contract accepts a list of excluded hosts and nothing else in its place", () => {
  const base = { kind: "start", targets: ["app.example.com"], authorizedBy: "Jordan Lee", reference: "" };
  expect(chatConsentRequestSchema.safeParse({ ...base, excluded: ["pay.example.com"] }).success).toBe(true);
  expect(chatConsentRequestSchema.safeParse(base).success).toBe(true);
  for (const excluded of ["pay.example.com", [5], Array.from({ length: 101 }, (_, index) => `h${index}.example.com`)]) {
    expect(chatConsentRequestSchema.safeParse({ ...base, excluded }).success).toBe(false);
    expect(chatConsentGivenSchema.safeParse({ agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee", excluded }).success).toBe(false);
  }
  expect(chatConsentGivenSchema.safeParse({ agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee", excluded: ["x".repeat(301)] }).success).toBe(false);
  expect(chatConsentGivenSchema.safeParse({ agreed: true, targets: ["app.example.com"], authorizedBy: "Jordan Lee", extra: true }).success).toBe(false);
});

test("the run's setup says which hosts the dialog showed as excluded when the person approved it in the Assistant", () => {
  const approval = { via: "assistant" as const, action: "start" as const, at: "2026-12-20T12:00:00.000Z", authorizedBy: "Jordan Lee", reference: "SOW-12", targets: ["shop.example.com"], chat: "chat-1", card: "card-1" };
  const at = (iso: string) => `at ${iso.slice(11, 16)}`;
  expect(approvalRow(approval, at)[1]).toBe("Start confirmed at 12:00 for shop.example.com, authorized by Jordan Lee, SOW-12.");
  expect(approvalRow({ ...approval, excluded: [] }, at)[1]).toBe("Start confirmed at 12:00 for shop.example.com, authorized by Jordan Lee, SOW-12.");
  expect(approvalRow({ ...approval, excluded: ["pay.example.com", "10.0.0.0/8"] }, at)[1])
    .toBe("Start confirmed at 12:00 for shop.example.com, authorized by Jordan Lee, SOW-12. Excluded: pay.example.com, 10.0.0.0/8.");
});
