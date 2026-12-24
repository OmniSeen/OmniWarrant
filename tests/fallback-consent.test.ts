import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSENT_PROVIDERS_MISMATCH, checkConsent, runApproval } from "../src/core/chat-consent";
import { CONSENT_STALE_PROVIDERS, dashboardApproval } from "../src/core/run-consent";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import type { PentestModel } from "../src/harnesses/pentest/pentests";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { chatConsentGivenSchema, chatConsentRequestSchema, type ChatAction } from "../src/shared/chat";
import { runConsentSchema, runRequestSchema } from "../src/shared/pentest-consent";
import { consentGiven } from "../web/src/chat-consent";
import { consentAnswer, runRequestBody } from "../web/src/pages/pentests/run-consent";

/**
 * A pentest with a fallback sends the target's data to a second provider, so no run of it starts from a consent that did not name
 * that provider (decision 7 in DECISIONS.md): the dashboard's dialog and the Assistant's cards name every provider, and the server
 * holds the answer to what the run would use now. A pentest with one provider is started as before.
 */

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const ONE = ["OpenAI API"];
const TWO = ["OpenAI API", "Morph (fallback)"];
const state = { agreed: true, authorizedBy: "Ana Martin" };

describe("the answer the dialog sends", () => {
  test("names the providers it listed, only when it listed some, as a copy", () => {
    const targets = ["staging.example.com"];
    expect(consentAnswer(state, targets)).toEqual({ authorizedBy: "Ana Martin", targets });
    expect(consentAnswer(state, targets, [], undefined, [])).toEqual({ authorizedBy: "Ana Martin", targets });
    const answer = consentAnswer(state, targets, [], undefined, TWO);
    expect(answer).toEqual({ authorizedBy: "Ana Martin", targets, providers: TWO });
    expect(answer.providers).not.toBe(TWO);
    const body = JSON.parse(runRequestBody(answer)) as unknown;
    expect(body).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets, providers: TWO } });
    expect(runRequestSchema.safeParse(body).success).toBe(true);
    // The Assistant's cards take the same answer.
    expect(consentGiven(answer)).toEqual({ agreed: true, targets, authorizedBy: "Ana Martin", providers: TWO });
    expect(chatConsentGivenSchema.safeParse(consentGiven(answer)).success).toBe(true);
  });

  test("a list that is not a short list of names is refused by the server's schemas", () => {
    const base = { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] };
    for (const providers of ["OpenAI API", [5], ["x".repeat(121)], ["a", "b", "c", "d", "e"]]) {
      expect(runConsentSchema.safeParse({ ...base, providers }).success).toBe(false);
      expect(chatConsentGivenSchema.safeParse({ ...base, providers }).success).toBe(false);
    }
    expect(chatConsentRequestSchema.safeParse({ kind: "start", targets: ["a"], authorizedBy: "x", reference: "", providers: TWO }).success).toBe(true);
  });
});

describe("the record of one consent in the dashboard", () => {
  const pentest = { targetUrl: "https://staging.example.com", scope: ["staging.example.com"], authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true as const } };
  const consent = (providers?: string[]) => ({ agreed: true as const, authorizedBy: "Ana Martin", targets: ["staging.example.com"], ...(providers ? { providers } : {}) });

  test("a pentest with a fallback is started only from a dialog that named both providers, in any order", () => {
    const checked = dashboardApproval(consent([...TWO].reverse()), "start", pentest, NOW, TWO);
    expect(checked).toMatchObject({ ok: true, approval: { via: "dashboard", action: "start", providers: [...TWO].reverse() } });
    const refused = { ok: false as const, message: CONSENT_STALE_PROVIDERS };
    // A dialog that named nothing (an old page, or a call made by hand), only the first provider, another provider, or one too many.
    for (const named of [undefined, [], ONE, ["Morph (fallback)"], ["OpenAI API", "Other (fallback)"], [...TWO, "Third"], ["OpenAI API", "Morph"]]) {
      expect(dashboardApproval(consent(named), "start", pentest, NOW, TWO)).toEqual(refused);
    }
    expect(CONSENT_STALE_PROVIDERS).toContain("model providers");
  });

  test("a pentest with one provider is started as before, and a dialog that names another provider is refused", () => {
    const plain = dashboardApproval(consent(), "start", pentest, NOW, ONE);
    expect(plain).toMatchObject({ ok: true });
    expect("providers" in (plain as { approval: object }).approval).toBe(false);
    expect(dashboardApproval(consent(ONE), "resume", pentest, NOW, ONE)).toMatchObject({ ok: true, approval: { action: "resume", providers: ONE } });
    expect(dashboardApproval(consent(TWO), "start", pentest, NOW, ONE)).toEqual({ ok: false, message: CONSENT_STALE_PROVIDERS });
    expect(dashboardApproval(consent(["Morph"]), "start", pentest, NOW, ONE)).toEqual({ ok: false, message: CONSENT_STALE_PROVIDERS });
  });

  test("a caller that does not know the providers (the model is not set up) is not held to a list, and the dialog's own list is still kept", () => {
    expect(dashboardApproval(consent(), "start", pentest, NOW)).toMatchObject({ ok: true });
    expect(dashboardApproval(consent(TWO), "start", pentest, NOW)).toMatchObject({ ok: true, approval: { providers: TWO } });
  });
});

describe("the Assistant's card", () => {
  const card = (providers?: string[]): ChatAction => ({
    id: "card-1", tool: "start_pentest_run", title: "Start a pentest run", detail: [], payload: { id: "p", revision: "r" }, state: "pending",
    consent: { kind: "start", targets: ["shop.example.com"], authorizedBy: "Jordan Lee", reference: "SOW-12", ...(providers ? { providers } : {}) },
    expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
  });
  const given = (providers?: string[]) => ({ agreed: true as const, targets: ["shop.example.com"], authorizedBy: "Jordan Lee", ...(providers ? { providers } : {}) });

  test("a card that names providers runs only from a dialog that named the same ones, and keeps them on the run", () => {
    const ok = checkConsent(card(TWO), given([...TWO].reverse()), "chat-1", NOW);
    expect(ok).toMatchObject({ ok: true });
    if (!ok.ok || !ok.consent) throw new Error("expected consent");
    // What is kept is what the dialog named, in the order it listed them.
    expect(ok.consent.providers).toEqual([...TWO].reverse());
    expect(runApproval(ok.consent, "start")).toMatchObject({ via: "assistant", action: "start", providers: [...TWO].reverse(), chat: "chat-1", card: "card-1" });
    const refused = { ok: false as const, expired: false, message: CONSENT_PROVIDERS_MISMATCH };
    for (const named of [undefined, [], ONE, ["OpenAI API", "Other (fallback)"], [...TWO, "Third"]]) {
      expect(checkConsent(card(TWO), given(named), "chat-1", NOW)).toEqual(refused);
    }
  });

  test("a card that names none (the model was not set up when it was made) runs as before, and records none", () => {
    const ok = checkConsent(card(), given(), "chat-1", NOW);
    expect(ok).toMatchObject({ ok: true });
    if (!ok.ok || !ok.consent) throw new Error("expected consent");
    expect("providers" in ok.consent).toBe(false);
    expect("providers" in runApproval(ok.consent, "start")).toBe(false);
  });

  test("a card with one provider runs from a dialog that leaves the list out, and records what a dialog that names it says; another provider is refused", () => {
    const plain = checkConsent(card(ONE), given(), "chat-1", NOW);
    expect(plain).toMatchObject({ ok: true });
    if (!plain.ok || !plain.consent) throw new Error("expected consent");
    expect("providers" in plain.consent).toBe(false);
    expect(checkConsent(card(ONE), given(ONE), "chat-1", NOW)).toMatchObject({ ok: true, consent: { providers: ONE } });
    for (const named of [["Somebody else"], TWO]) {
      expect(checkConsent(card(ONE), given(named), "chat-1", NOW)).toEqual({ ok: false, expired: false, message: CONSENT_PROVIDERS_MISMATCH });
    }
  });
});

describe("through the API", () => {
  const directories: string[] = [];
  const servers: ReturnType<typeof startDashboard>[] = [];
  const workspaces: LocalWorkspace[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) server.stop(true);
    for (const workspace of workspaces.splice(0)) await workspace.shutdown();
    for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
  });

  const resolved = (ref: string, label: string): PentestModel => ({ ok: true, ref, label, model: `${ref}-model`, api: "chat_completions", key: `key-of-${ref}` });

  /** `models` stands in for the provider settings: the default is OpenAI's, and a pentest may name Morph's. */
  async function fixture(models: (choice?: { provider: string; name: string }) => Promise<PentestModel> = async choice => (choice?.provider === "morph" ? resolved("morph", "Morph") : resolved("openai", "the OpenAI API"))) {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-fallback-consent-"));
    directories.push(home);
    const launched: LaunchOptions[] = [];
    const launcher: HarnessLauncher = options => {
      launched.push(options);
      let release = () => {};
      const done = new Promise<number>(resolve => { release = () => resolve(130); });
      return { done, stop: () => release() };
    };
    const workspace = new LocalWorkspace({
      home,
      pentests: {
        root: home, skipChecks: true, launcher, docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })),
        model: models,
      },
    });
    workspaces.push(workspace);
    const server = startDashboard({ workspace, port: 0 });
    servers.push(server);
    const url = `http://127.0.0.1:${server.port}`;
    const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
    const send = (path: string, method: string, value?: unknown) => fetch(`${url}${path}`, { method, headers, body: value === undefined ? undefined : JSON.stringify(value) });
    const create = async (extra: Record<string, unknown> = {}) => {
      const created = await send("/api/pentests", "POST", {
        name: "Shop", targetUrl: "https://staging.example.com", scope: ["staging.example.com"],
        authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true }, ...extra,
      });
      expect(created.status).toBe(201);
      return ((await created.json()) as { pentest: { id: string } }).pentest.id;
    };
    return { workspace, launched, send, create };
  }
  const consentFor = (over: Record<string, unknown> = {}) => ({ agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"], ...over });
  const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
  async function until(check: () => boolean) {
    for (let attempt = 0; attempt < 500 && !check(); attempt++) await Bun.sleep(10);
    expect(check()).toBe(true);
  }

  test("the pentest says which providers a run would send the target's data to, for the dialog to name", async () => {
    const app = await fixture();
    const alone = await app.create();
    const backed = await app.create({ fallback: { provider: "morph", name: "morph-model" } });
    const read = async (id: string) => ((await (await app.send(`/api/pentests/${id}`, "GET")).json()) as { providers?: string[] }).providers;
    expect(await read(alone)).toEqual(["OpenAI API"]);
    expect(await read(backed)).toEqual(["OpenAI API", "Morph (fallback)"]);
  });

  test("a run with a fallback starts only when the dialog named both providers, and keeps them in the record of the consent", async () => {
    const app = await fixture();
    const id = await app.create({ fallback: { provider: "morph", name: "morph-model" } });
    const path = `/api/pentests/${id}/runs`;
    for (const providers of [undefined, ["OpenAI API"], ["Morph (fallback)"]]) {
      const refused = await app.send(path, "POST", { consent: consentFor(providers ? { providers } : {}) });
      expect(refused.status).toBe(409);
      expect(await errorOf(refused)).toBe(CONSENT_STALE_PROVIDERS);
    }
    expect(app.launched).toHaveLength(0);
    expect(await app.workspace.pentests.runs(id)).toEqual([]);

    const started = await app.send(path, "POST", { consent: consentFor({ providers: ["Morph (fallback)", "OpenAI API"] }) });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { id: string; approvals: Record<string, unknown>[] } };
    await until(() => app.launched.length === 1);
    expect(run.approvals).toMatchObject([{ via: "dashboard", action: "start", providers: ["Morph (fallback)", "OpenAI API"] }]);
    // The engine got the fallback the consent named, and its key apart from the engagement.
    expect(app.launched[0]!.engagement.model.fallback).toMatchObject({ name: "morph-model", label: "Morph" });
    expect(app.launched[0]!.fallbackKey).toBe("key-of-morph");
    expect(JSON.stringify(app.launched[0]!.engagement)).not.toContain("key-of-");

    // Resuming is a new consent: it names the providers too.
    expect((await app.send(`/api/pentests/${id}/runs/${run.id}/cancel`, "POST", {})).status).toBe(200);
    const resume = `/api/pentests/${id}/runs/${run.id}/resume`;
    const refusedResume = await app.send(resume, "POST", { consent: consentFor() });
    expect(refusedResume.status).toBe(409);
    expect(await errorOf(refusedResume)).toBe(CONSENT_STALE_PROVIDERS);
    expect((await app.send(resume, "POST", { consent: consentFor({ providers: TWO_FOR_API }) })).status).toBe(202);
  });

  test("a dialog opened before the fallback was added is refused, and one opened after it is not", async () => {
    const app = await fixture();
    const id = await app.create();
    // The dialog named the first provider only; then the pentest was given a fallback in another tab.
    expect((await app.send(`/api/pentests/${id}`, "PATCH", { fallback: { provider: "morph", name: "morph-model" } })).status).toBe(200);
    const stale = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ providers: ["OpenAI API"] }) });
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toBe(CONSENT_STALE_PROVIDERS);
    expect(app.launched).toHaveLength(0);
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ providers: TWO_FOR_API }) })).status).toBe(202);
  });

  test("a fallback that shares its name with the model's provider is still named, so a dialog that leaves it out is refused", async () => {
    // Custom endpoints may all be called "Proxy": they are different hosts, and each one receives the target's data.
    const app = await fixture(async choice => (choice?.provider === "custom:two" ? resolved("custom:two", "Proxy") : resolved("custom:one", "Proxy")));
    const id = await app.create({ fallback: { provider: "custom:two", name: "model-two" } });
    const read = async () => ((await (await app.send(`/api/pentests/${id}`, "GET")).json()) as { providers?: string[] }).providers;
    expect(await read()).toEqual(["Proxy", "Proxy (fallback)"]);
    const path = `/api/pentests/${id}/runs`;
    for (const providers of [undefined, [], ["Proxy"], ["Proxy", "Proxy"]]) {
      const refused = await app.send(path, "POST", { consent: consentFor(providers ? { providers } : {}) });
      expect(refused.status).toBe(409);
      expect(await errorOf(refused)).toBe(CONSENT_STALE_PROVIDERS);
    }
    expect(app.launched).toHaveLength(0);
    expect(await app.workspace.pentests.runs(id)).toEqual([]);

    const started = await app.send(path, "POST", { consent: consentFor({ providers: ["Proxy (fallback)", "Proxy"] }) });
    expect(started.status).toBe(202);
    await until(() => app.launched.length === 1);
    expect(app.launched[0]!.fallbackKey).toBe("key-of-custom:two");
  });

  test("a pentest with one provider starts from a dialog that names it, or that names none, as before", async () => {
    const app = await fixture();
    const id = await app.create();
    const first = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor() });
    expect(first.status).toBe(202);
    await until(() => app.launched.length === 1);
    expect(app.launched[0]!.engagement.model).not.toHaveProperty("fallback");
    expect(app.launched[0]!.fallbackKey).toBeUndefined();
    const other = await app.create();
    const refused = await app.send(`/api/pentests/${other}/runs`, "POST", { consent: consentFor({ providers: ["Somebody else"] }) });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe(CONSENT_STALE_PROVIDERS);
  });
});

const TWO_FOR_API = ["OpenAI API", "Morph (fallback)"];
