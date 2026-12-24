import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkConsent } from "../src/core/chat-consent";
import { dashboardApproval } from "../src/core/run-consent";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import { startDashboard } from "../src/server";
import { isNamedAuthorizer } from "../src/shared/authorizer";
import { chatConsentGivenSchema, type ChatAction } from "../src/shared/chat";
import { AUTHORIZER_REQUIRED, runConsentSchema, resumeRequestSchema, runRequestSchema } from "../src/shared/pentest-consent";
import { scopeInputSchema } from "../src/shared/scope-library";
import { authorizerProblem, consentReady } from "../web/src/pages/pentests/run-consent";
import { draftProblem, initialDraft, type Draft } from "../web/src/pages/pentests/pentest-draft";

/**
 * "Named" means at least one visible letter or digit. A name made of blanks, or of characters that draw nothing, passes a check that only
 * trims, and the run's record would then name an authorizer nobody can read. The same list is refused by the engine
 * (engine/tests/test_authorizer.py).
 */

/** Characters that draw nothing, or only blank space, each of which a plain trim leaves in place. */
const INVISIBLE = [
  "\u200b", "\u200b\u200b\u200b", "\u2800", "\u3164", "\uffa0", "\u00ad", "\u2060", "\u200e", "\u034f", "\u180e", "\u115f", "\u1160",
  "\ufeff", "\u202e", "\ufe0f", "\u{e0041}", "\u2800\u3164\u200b", " \u200b \t\u3164\n",
];
/** What a person would write: names in several scripts, with digits, symbols and invisible characters around them. */
const VISIBLE = ["Ana Martin", "a", "me", "SOW-12", "李雷", "Ωmega", "٣", "①", "\u200bDana\u200b", "\u3164 Sam", "Dana (CISO)"];

describe("the rule", () => {
  test("a name needs a visible letter or digit", () => {
    for (const name of INVISIBLE) expect({ name, named: isNamedAuthorizer(name) }).toEqual({ name, named: false });
    for (const name of VISIBLE) expect({ name, named: isNamedAuthorizer(name) }).toEqual({ name, named: true });
    // Only blanks, punctuation or symbols name nobody either, and a value that is not text names nobody.
    for (const name of ["", " ", "\t\n", "-", "...", "@", "\u{1F642}"]) expect(isNamedAuthorizer(name)).toBe(false);
    for (const value of [undefined, null, 7, {}, [], ["Ana"], true]) expect(isNamedAuthorizer(value)).toBe(false);
  });
});

describe("every place that takes a name refuses one that is not visible", () => {
  const hosts = ["staging.example.com"];

  test("the dashboard's consent answer and the Assistant's", () => {
    for (const authorizedBy of INVISIBLE) {
      expect({ authorizedBy, ok: runConsentSchema.safeParse({ agreed: true, authorizedBy, targets: hosts }).success }).toEqual({ authorizedBy, ok: false });
      expect({ authorizedBy, ok: runRequestSchema.safeParse({ consent: { agreed: true, authorizedBy, targets: hosts } }).success }).toEqual({ authorizedBy, ok: false });
      expect({ authorizedBy, ok: resumeRequestSchema.safeParse({ consent: { agreed: true, authorizedBy, targets: hosts } }).success }).toEqual({ authorizedBy, ok: false });
      expect({ authorizedBy, ok: chatConsentGivenSchema.safeParse({ agreed: true, authorizedBy, targets: hosts }).success }).toEqual({ authorizedBy, ok: false });
    }
    for (const authorizedBy of VISIBLE) {
      expect(runConsentSchema.safeParse({ agreed: true, authorizedBy, targets: hosts }).success).toBe(true);
      expect(chatConsentGivenSchema.safeParse({ agreed: true, authorizedBy, targets: hosts }).success).toBe(true);
    }
    const refused = runConsentSchema.safeParse({ agreed: true, authorizedBy: "\u200b", targets: hosts });
    expect(refused.success ? "" : refused.error.issues.map(issue => issue.message)).toEqual([AUTHORIZER_REQUIRED]);
  });

  test("the server's own check on a consent that did not come through the schema", () => {
    const pentest = { targetUrl: "https://staging.example.com", scope: hosts, authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true as const } };
    for (const authorizedBy of INVISIBLE) {
      expect(dashboardApproval({ agreed: true, authorizedBy, targets: hosts }, "start", pentest, Date.now())).toEqual({ ok: false, message: AUTHORIZER_REQUIRED });
    }
    expect(dashboardApproval({ agreed: true, authorizedBy: "Ana Martin", targets: hosts }, "start", pentest, Date.now()).ok).toBe(true);
    const card: ChatAction = {
      id: "card-1", tool: "start_pentest_run", title: "Start", detail: [], payload: { id: "p", revision: "r" }, state: "pending",
      consent: { kind: "start", targets: hosts, authorizedBy: "\u200b", reference: "" }, expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    for (const authorizedBy of INVISIBLE) expect(checkConsent(card, { agreed: true, targets: hosts, authorizedBy }, "chat-1", Date.now())).toEqual({ ok: false, expired: false, message: AUTHORIZER_REQUIRED });
    expect(checkConsent(card, { agreed: true, targets: hosts, authorizedBy: "Ana Martin" }, "chat-1", Date.now()).ok).toBe(true);
  });

  test("the dialog's button stays off, and the settings form will not save", () => {
    for (const authorizedBy of INVISIBLE) {
      expect(authorizerProblem(authorizedBy)).toBe(AUTHORIZER_REQUIRED);
      expect(consentReady({ agreed: true, authorizedBy }, hosts)).toBe(false);
      const draft: Draft = { ...initialDraft(), name: "Shop", targetUrl: "https://staging.example.com", authorizedBy, confirmed: true };
      expect(draftProblem(draft)).toBe("Name who authorized this test.");
    }
    for (const authorizedBy of VISIBLE) expect(authorizerProblem(authorizedBy)).toBeNull();
    expect(consentReady({ agreed: true, authorizedBy: "Ana Martin" }, hosts)).toBe(true);
  });

  test("a saved scope names its authorizer too", () => {
    const scope = (authorizedBy: string) => scopeInputSchema.safeParse({ name: "Acme", authorizedBy, authorizedOn: "2026-03-02", include: ["app.acme.example"] }).success;
    for (const authorizedBy of INVISIBLE) expect({ authorizedBy, ok: scope(authorizedBy) }).toEqual({ authorizedBy, ok: false });
    expect(scope("Dana Reyes, CISO")).toBe(true);
  });
});

describe("the dashboard's API", () => {
  const roots: string[] = [], servers: Bun.Server<void>[] = [], workspaces: LocalWorkspace[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => server.stop(true)));
    await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  });
  const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };

  async function dashboard() {
    const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-authorizer-")));
    roots.push(home);
    const workspace = new LocalWorkspace({ home, pentests: { docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" })), root: home, skipChecks: true } });
    workspaces.push(workspace);
    const server = startDashboard({ workspace, port: 0 });
    servers.push(server);
    return { url: `http://127.0.0.1:${server.port}`, workspace };
  }
  const body = (authorizedBy: string) => ({ name: "Shop", targetUrl: "http://localhost:18766", authorization: { authorizedBy, reference: "", confirmed: true } });

  test("a pentest saved or edited under an authorizer nobody can read is refused", async () => {
    const { url, workspace } = await dashboard();
    for (const authorizedBy of INVISIBLE) {
      const response = await fetch(`${url}/api/pentests`, { method: "POST", headers, body: JSON.stringify(body(authorizedBy)) });
      expect({ authorizedBy, status: response.status }).toEqual({ authorizedBy, status: 400 });
      expect(((await response.json()) as { error: string }).error).toContain(AUTHORIZER_REQUIRED);
    }
    expect(await workspace.pentests.list()).toEqual([]);

    const created = await fetch(`${url}/api/pentests`, { method: "POST", headers, body: JSON.stringify(body("Ana Martin")) });
    expect(created.status).toBe(201);
    const { pentest } = (await created.json()) as { pentest: { id: string } };
    for (const authorizedBy of INVISIBLE) {
      const response = await fetch(`${url}/api/pentests/${pentest.id}`, { method: "PATCH", headers, body: JSON.stringify({ authorization: { authorizedBy, reference: "", confirmed: true } }) });
      expect({ authorizedBy, status: response.status }).toEqual({ authorizedBy, status: 400 });
    }
    expect((await workspace.pentests.get(pentest.id)).pentest.authorization.authorizedBy).toBe("Ana Martin");
  });

  test("a pentest saved some other way under an authorizer nobody can read records this machine's account, as a blank one does", async () => {
    const { workspace } = await dashboard();
    for (const authorizedBy of ["", "   ", ...INVISIBLE]) {
      const created = await workspace.pentests.create({ name: "Shop", targetUrl: "http://localhost:18766", authorization: { authorizedBy, reference: "", confirmed: true } });
      expect({ authorizedBy, named: isNamedAuthorizer(created.authorization.authorizedBy) }).toEqual({ authorizedBy, named: true });
      expect(created.authorization.authorizedBy).not.toBe(authorizedBy);
    }
  });
});
