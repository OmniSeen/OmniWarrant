import { expect, test } from "bun:test";
import { CONSENT_CARD_MINUTES, CONSENT_MISMATCH, CONSENT_NOT_CURRENT, CONSENT_PROVIDERS_NOT_CURRENT, CONSENT_REQUIRED, EXPIRED_ERROR, boundConsent, checkConsent, consentExpiry, lapsed, needsConsent, runApproval, type CardConsent } from "../src/core/chat-consent";
import { performAction, type ChatActions } from "../src/core/chat-tools";
import { chatActionSchema, chatDecisionSchema, type ChatAction } from "../src/shared/chat";
import { AUTHORIZER_REQUIRED, consentTargets } from "../src/shared/pentest-consent";
import { cardState, consentButton, consentGiven, decisionBody, runLabel, validUntil } from "../web/src/chat-consent";
import { approvalRow } from "../web/src/pages/pentests/run-approvals";

/**
 * The Assistant's cards that create a pentest, start or resume a run, or move a target run only after the
 * consent dialog's answer (decision 8 in DECISIONS.md). These are the rules, without a server; the same
 * rules through the dashboard's API are in chat-consent-cards.test.ts.
 */

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const minutes = (count: number) => new Date(NOW + count * 60_000).toISOString();

function card(over: Partial<ChatAction> = {}): ChatAction {
  return {
    id: "card-1", tool: "start_pentest_run", title: "Start a pentest run against https://shop.example.com", detail: [],
    payload: { id: "pentest-1", revision: "2026-12-20T11:00:00.000Z" }, state: "pending",
    consent: { kind: "start", targets: ["shop.example.com", "api.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" },
    expiresAt: minutes(10), ...over,
  };
}

test("every card that creates a pentest, starts or resumes a run, or moves a target needs consent; nothing else does", () => {
  for (const tool of ["create_pentest", "start_pentest_run", "resume_pentest_run"]) expect(needsConsent({ tool, payload: {} })).toBe(true);
  for (const key of ["targetUrl", "scope", "authorization"]) expect(needsConsent({ tool: "update_pentest", payload: { patch: { [key]: "x" } } })).toBe(true);
  // An edit that leaves the target, the scope and the authorizer alone is a plain card.
  expect(needsConsent({ tool: "update_pentest", payload: { patch: { name: "Renamed", budget: { minutes: 30, usd: 5 } } } })).toBe(false);
  expect(needsConsent({ tool: "update_pentest", payload: {} })).toBe(false);
  expect(needsConsent({ tool: "delete_pentest", payload: { id: "p" } })).toBe(false);
  expect(needsConsent({ tool: "something_else", payload: {} })).toBe(false);
});

test("a run needs the dialog's answer, naming the hosts the card names", () => {
  const given = { agreed: true as const, targets: ["api.example.com", "shop.example.com"], authorizedBy: "Jordan Lee" };
  // The order the dialog listed them in does not matter; the hosts do.
  const ok = checkConsent(card(), given, "chat-1", NOW);
  expect(ok).toEqual({ ok: true, consent: { at: "2026-12-20T12:00:00.000Z", chat: "chat-1", card: "card-1", targets: ["api.example.com", "shop.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" } });

  expect(checkConsent(card(), undefined, "chat-1", NOW)).toEqual({ ok: false, expired: false, message: CONSENT_REQUIRED });
  for (const targets of [["shop.example.com"], ["shop.example.com", "api.example.com", "evil.example.com"], ["shop.example.com", "evil.example.com"], ["shop.example.com", "shop.example.com"], ["SHOP.example.com", "api.example.com"]]) {
    expect(checkConsent(card(), { agreed: true, targets, authorizedBy: "Jordan Lee" }, "chat-1", NOW)).toEqual({ ok: false, expired: false, message: CONSENT_MISMATCH });
  }
  // A card that needs no consent runs as before, and an answer it did not ask for changes nothing.
  const plain = card({ tool: "delete_pentest", consent: undefined, expiresAt: undefined });
  expect(checkConsent(plain, undefined, "chat-1", NOW)).toEqual({ ok: true });
  expect(checkConsent(plain, given, "chat-1", NOW)).toEqual({ ok: true });
});

test("the authorizer is the name the person left in the dialog, and an answer that names nobody is refused", () => {
  const hosts = ["shop.example.com", "api.example.com"];
  // The dialog opens with the card's own name; the person may correct it, and what they left is what is kept.
  const corrected = checkConsent(card(), { agreed: true, targets: hosts, authorizedBy: "  Sam Rivera  " }, "chat-1", NOW);
  expect(corrected).toMatchObject({ ok: true, consent: { authorizedBy: "Sam Rivera", reference: "SOW-12" } });
  // A blank name is refused whatever the card says: the card's own name does not stand in for it.
  for (const authorizedBy of ["", "   ", "\t\n"]) {
    expect(checkConsent(card(), { agreed: true, targets: hosts, authorizedBy }, "chat-1", NOW)).toEqual({ ok: false, expired: false, message: AUTHORIZER_REQUIRED });
  }
  // A caller inside the process that leaves the name out is held to the same rule as the schema.
  expect(checkConsent(card(), { agreed: true, targets: hosts } as never, "chat-1", NOW)).toEqual({ ok: false, expired: false, message: AUTHORIZER_REQUIRED });
  // A card that has no authorizer of its own still runs once the person names one in the dialog.
  const unnamed = card({ consent: { kind: "start", targets: hosts, authorizedBy: "", reference: "" } });
  expect(checkConsent(unnamed, { agreed: true, targets: hosts, authorizedBy: "Sam Rivera" }, "chat-1", NOW)).toMatchObject({ ok: true, consent: { authorizedBy: "Sam Rivera", reference: "" } });
  expect(checkConsent(unnamed, { agreed: true, targets: hosts, authorizedBy: " " }, "chat-1", NOW)).toEqual({ ok: false, expired: false, message: AUTHORIZER_REQUIRED });
});

test("a card is valid for 30 minutes at most, and a card without an expiry is never valid", () => {
  expect(CONSENT_CARD_MINUTES).toBe(30);
  expect(consentExpiry(NOW)).toBe(minutes(30));
  const given = { agreed: true as const, targets: ["shop.example.com", "api.example.com"], authorizedBy: "Jordan Lee" };

  expect(checkConsent(card({ expiresAt: minutes(0.001) }), given, "chat-1", NOW).ok).toBe(true);
  for (const expiresAt of [minutes(0), minutes(-1), "not a date", undefined]) {
    expect(checkConsent(card({ expiresAt }), given, "chat-1", NOW)).toEqual({ ok: false, expired: true, message: EXPIRED_ERROR });
    expect(lapsed(card({ expiresAt }), NOW)).toBe(true);
  }
  // A card made before cards carried the dialog has no consent request, so no answer can fit it.
  expect(checkConsent(card({ consent: undefined }), given, "chat-1", NOW)).toEqual({ ok: false, expired: true, message: EXPIRED_ERROR });
  expect(lapsed(card({ consent: undefined }), NOW)).toBe(true);
  // Only a waiting card lapses; a card that already ran, or a plain one, never does.
  expect(lapsed(card({ state: "done", expiresAt: minutes(-60) }), NOW)).toBe(false);
  expect(lapsed(card({ tool: "delete_pentest", consent: undefined, expiresAt: undefined }), NOW)).toBe(false);
});

test("a run keeps what the person confirmed, and the hosts as the dialog listed them", () => {
  const consent: CardConsent = { at: "2026-12-20T12:00:00.000Z", chat: "chat-1", card: "card-1", targets: ["shop.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" };
  expect(runApproval(consent, "resume")).toEqual({ via: "assistant", action: "resume", at: "2026-12-20T12:00:00.000Z", authorizedBy: "Jordan Lee", reference: "SOW-12", targets: ["shop.example.com"], chat: "chat-1", card: "card-1" });
  // A copy: changing the record later cannot change what the person was shown.
  expect(runApproval(consent, "start").targets).not.toBe(consent.targets);
});

test("performAction refuses a card that needs consent when nothing carries it, whoever calls it", async () => {
  const calls: unknown[][] = [];
  const pentest = { id: "pentest-1", name: "Shop", updatedAt: "rev-1", targetUrl: "https://shop.example.com", scope: ["shop.example.com"], deny: [], authorization: { authorizedBy: "Jordan Lee", reference: "" } };
  const actions = {
    pentests: {
      get: async () => ({ pentest, runs: [] }),
      create: async () => { calls.push(["create"]); return pentest; },
      update: async () => { calls.push(["update"]); return pentest; },
      startRun: async (...args: unknown[]) => { calls.push(["startRun", ...args]); return { id: "run-1" }; },
      resumeRun: async (...args: unknown[]) => { calls.push(["resumeRun", ...args]); return { id: "run-1" }; },
    },
  } as unknown as ChatActions;
  const cards = [
    { tool: "create_pentest", payload: { input: { name: "Shop", targetUrl: "https://shop.example.com", scope: ["shop.example.com"], authorization: { authorizedBy: "Jordan Lee", reference: "", confirmed: true } }, startRun: true } },
    { tool: "update_pentest", payload: { id: "pentest-1", patch: { scope: ["shop.example.com"] }, revision: "rev-1" } },
    { tool: "start_pentest_run", payload: { id: "pentest-1", revision: "rev-1" } },
    { tool: "resume_pentest_run", payload: { id: "pentest-1", runId: "run-1", revision: "rev-1" } },
  ];
  for (const action of cards) await expect(performAction(actions, action)).rejects.toThrow("requires your confirmation");
  expect(calls).toEqual([]);

  // With the person's consent each goes through, and the runs they start carry it.
  const consent: CardConsent = { at: "2026-12-20T12:00:00.000Z", chat: "chat-1", card: "card-1", targets: ["shop.example.com"], authorizedBy: "Jordan Lee", reference: "" };
  for (const action of cards) await performAction(actions, action, consent);
  expect(calls.map(call => call[0])).toEqual(["create", "startRun", "update", "startRun", "resumeRun"]);
  expect(calls[1]![2]).toMatchObject({ via: "assistant", action: "start", chat: "chat-1", card: "card-1" });
  expect(calls[3]![2]).toMatchObject({ via: "assistant", action: "start" });
  expect(calls[4]![3]).toMatchObject({ via: "assistant", action: "resume" });

  // A consent that lists other hosts than the pentest would reach is refused by each of them, whatever the saved card said.
  const elsewhere: CardConsent = { ...consent, targets: ["decoy.example.com"] };
  for (const action of cards) await expect(performAction(actions, action, elsewhere)).rejects.toThrow(CONSENT_NOT_CURRENT);
  expect(calls).toHaveLength(5);

  // A card that does not say which version of the pentest the person saw cannot start or resume a run.
  await expect(performAction(actions, { tool: "start_pentest_run", payload: { id: "pentest-1" } }, consent)).rejects.toThrow("changed after this card was shown");
  await expect(performAction(actions, { tool: "resume_pentest_run", payload: { id: "pentest-1", runId: "run-1" } }, consent)).rejects.toThrow("changed after this card was shown");
  expect(calls).toHaveLength(5);

  // A card that needs no consent is not affected.
  await expect(performAction({ pentests: { get: async () => ({ pentest, runs: [] }), remove: async () => {} } } as unknown as ChatActions, { tool: "delete_pentest", payload: { id: "pentest-1", revision: "rev-1", runs: 0 } })).resolves.toMatchObject({ result: "Deleted the pentest." });
});

test("the dialog's answer is held to the hosts, exclusions and providers the pentest has now, and the record gets the pentest's reference", () => {
  const consent: CardConsent = { at: "2026-12-20T12:00:00.000Z", chat: "chat-1", card: "card-1", targets: ["shop.example.com"], authorizedBy: "Jordan Lee", reference: "FORGED-1" };
  const live = { kind: "start" as const, targets: ["shop.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12" };
  // The reference is the pentest's own, never the one the card's file carried.
  expect(boundConsent(consent, live)).toEqual({ ...consent, reference: "SOW-12" });

  for (const targets of [["decoy.example.com"], [], ["shop.example.com", "decoy.example.com"], ["SHOP.example.com"]]) expect(() => boundConsent({ ...consent, targets }, live)).toThrow(CONSENT_NOT_CURRENT);
  // An exclusion the answer leaves out, or one the pentest does not have, is another list.
  expect(() => boundConsent(consent, { ...live, excluded: ["198.51.100.7"] })).toThrow(CONSENT_NOT_CURRENT);
  expect(() => boundConsent({ ...consent, excluded: ["198.51.100.7"] }, live)).toThrow(CONSENT_NOT_CURRENT);
  expect(boundConsent({ ...consent, excluded: ["198.51.100.7"] }, { ...live, excluded: ["198.51.100.7"] }).excluded).toEqual(["198.51.100.7"]);

  // A pentest with a fallback is confirmed only by an answer that names both providers; one provider may be left unnamed, but never replaced.
  const both = ["OpenAI API", "Morph (fallback)"];
  expect(() => boundConsent(consent, { ...live, providers: both })).toThrow(CONSENT_PROVIDERS_NOT_CURRENT);
  expect(() => boundConsent({ ...consent, providers: ["OpenAI API"] }, { ...live, providers: both })).toThrow(CONSENT_PROVIDERS_NOT_CURRENT);
  expect(boundConsent({ ...consent, providers: both }, { ...live, providers: both }).providers).toEqual(both);
  expect(boundConsent(consent, { ...live, providers: ["OpenAI API"] }).providers).toBeUndefined();
  expect(() => boundConsent({ ...consent, providers: ["Other"] }, { ...live, providers: ["OpenAI API"] })).toThrow(CONSENT_PROVIDERS_NOT_CURRENT);
  expect(() => boundConsent({ ...consent, providers: ["OpenAI API"] }, live)).toThrow(CONSENT_PROVIDERS_NOT_CURRENT);
});

test("the decision accepts the dialog's answer only in its exact form", () => {
  const ok = { decision: "run", consent: { agreed: true, targets: ["shop.example.com"], authorizedBy: "Jordan Lee" } };
  expect(chatDecisionSchema.safeParse(ok).success).toBe(true);
  expect(chatDecisionSchema.safeParse({ decision: "cancel" }).success).toBe(true);
  const by = "Jordan Lee";
  for (const bad of [
    { decision: "run", consent: { agreed: false, targets: ["shop.example.com"], authorizedBy: by } },
    { decision: "run", consent: { agreed: "yes", targets: ["shop.example.com"], authorizedBy: by } },
    { decision: "run", consent: { targets: ["shop.example.com"], authorizedBy: by } },
    { decision: "run", consent: { agreed: true, targets: [], authorizedBy: by } },
    { decision: "run", consent: { agreed: true, targets: ["x".repeat(301)], authorizedBy: by } },
    { decision: "run", consent: { agreed: true, targets: ["shop.example.com"], authorizedBy: by, by: "model" } },
    { decision: "run", consent: true },
    { decision: "run", agreed: true },
    // Nobody named: the answer is refused (a missing name, a blank one, one that is not text, one that is too long).
    { decision: "run", consent: { agreed: true, targets: ["shop.example.com"] } },
    { decision: "run", consent: { agreed: true, targets: ["shop.example.com"], authorizedBy: "" } },
    { decision: "run", consent: { agreed: true, targets: ["shop.example.com"], authorizedBy: "   " } },
    { decision: "run", consent: { agreed: true, targets: ["shop.example.com"], authorizedBy: 7 } },
    { decision: "run", consent: { agreed: true, targets: ["shop.example.com"], authorizedBy: "x".repeat(201) } },
  ]) expect(chatDecisionSchema.safeParse(bad).success).toBe(false);
  // The name is kept trimmed.
  expect(chatDecisionSchema.parse({ decision: "run", consent: { agreed: true, targets: ["shop.example.com"], authorizedBy: "  Jordan Lee " } }).consent?.authorizedBy).toBe("Jordan Lee");
});

test("a saved card from before the consent dialog still reads, and a new card keeps its consent request", () => {
  const old = { id: "a", tool: "start_pentest_run", title: "t", detail: [], payload: {}, state: "pending" as const };
  expect(chatActionSchema.parse(old)).toEqual(old);
  const fresh = card();
  expect(chatActionSchema.parse(fresh)).toEqual(fresh);
  expect(chatActionSchema.parse({ ...fresh, state: "expired" }).state).toBe("expired");
  expect(chatActionSchema.safeParse({ ...fresh, consent: { ...fresh.consent, kind: "anything" } }).success).toBe(false);
  expect(chatActionSchema.safeParse({ ...fresh, consent: { ...fresh.consent, targets: [] } }).success).toBe(false);
});

test("the dashboard and the Assistant's cards list the same hosts", () => {
  expect(consentTargets("https://shop.example.com/app", [])).toEqual(["shop.example.com"]);
  expect(consentTargets("http://localhost:18766", [])).toEqual(["localhost:18766"]);
  expect(consentTargets("https://shop.example.com", ["shop.example.com", "*.shop.example.com"])).toEqual(["shop.example.com", "*.shop.example.com"]);
  expect(consentTargets("not a url", [])).toEqual(["not a url"]);
});

test("the dialog's button, the card's button and the request body are what the rules above expect", () => {
  expect(["create", "create_and_start", "update", "start", "resume"].map(kind => consentButton(kind as never))).toEqual(["Create pentest", "Create and start", "Save changes", "Start pentest", "Resume run"]);
  // A card that needs consent has no Run of its own: its button opens the dialog.
  expect(runLabel(card())).toBe("Review and run");
  expect(runLabel({ consent: undefined })).toBe("Run");

  const request = card().consent!;
  // What the dialog answers: the hosts it listed and the name it holds (the card's own, or the one the person typed).
  const answer = { authorizedBy: request.authorizedBy, targets: request.targets };
  const given = consentGiven(answer);
  expect(given).toEqual({ agreed: true, targets: request.targets, authorizedBy: "Jordan Lee" });
  expect(given.targets).not.toBe(request.targets);
  expect(consentGiven({ authorizedBy: "  Sam Rivera ", targets: request.targets }).authorizedBy).toBe("Sam Rivera");
  expect(JSON.parse(decisionBody("run", given))).toEqual({ decision: "run", consent: given });
  // Cancelling never carries consent, and a run without the dialog's answer carries none either.
  expect(JSON.parse(decisionBody("cancel", given))).toEqual({ decision: "cancel" });
  expect(JSON.parse(decisionBody("run"))).toEqual({ decision: "run" });
  expect(chatDecisionSchema.safeParse(JSON.parse(decisionBody("run", given))).success).toBe(true);
});

test("a waiting card shows until when it is valid, and as expired once its time is up", () => {
  const format = (date: Date) => date.toISOString().slice(11, 16);
  expect(cardState(card(), NOW)).toBe("pending");
  expect(cardState(card({ expiresAt: minutes(0) }), NOW)).toBe("expired");
  expect(cardState(card({ expiresAt: undefined }), NOW)).toBe("expired");
  expect(cardState(card({ state: "done", expiresAt: minutes(-5) }), NOW)).toBe("done");
  expect(cardState(card({ consent: undefined, expiresAt: undefined }), NOW)).toBe("pending");
  expect(validUntil(card({ expiresAt: minutes(30) }), NOW, format)).toBe("Valid until 12:30.");
  expect(validUntil(card({ expiresAt: minutes(-1) }), NOW, format)).toBeUndefined();
  expect(validUntil(card({ state: "cancelled" }), NOW, format)).toBeUndefined();
  expect(validUntil(card({ consent: undefined, expiresAt: undefined }), NOW, format)).toBeUndefined();
});

test("a run's setup lists each approval given in the Assistant", () => {
  const approval = { via: "assistant" as const, action: "start" as const, at: "2026-12-20T12:00:00.000Z", authorizedBy: "Jordan Lee", reference: "SOW-12", targets: ["shop.example.com", "api.example.com"], chat: "c", card: "k" };
  expect(approvalRow(approval, iso => `at ${iso.slice(11, 16)}`)).toEqual(["Approved from the Assistant", "Start confirmed at 12:00 for shop.example.com, api.example.com, authorized by Jordan Lee, SOW-12."]);
  expect(approvalRow({ ...approval, action: "resume", reference: "" }, () => "then")[1]).toBe("Resume confirmed then for shop.example.com, api.example.com, authorized by Jordan Lee.");
  expect(approvalRow({ ...approval, authorizedBy: "", reference: "" }, () => "then")[1]).toBe("Start confirmed then for shop.example.com, api.example.com.");
});
