import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONSENT_STALE, CONSENT_STALE_EXCLUDED, dashboardApproval } from "../src/core/run-consent";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { startDashboard } from "../src/server";
import { runConsentSchema, runRequestSchema } from "../src/shared/pentest-consent";
import { consentAnswer, openingState, runRequestBody } from "../web/src/pages/pentests/run-consent";

/**
 * The consent dialog of the dashboard's own pages lists, in red, the hosts the owner excluded, and the server holds the
 * answer to them: a run starts or resumes only when the dialog showed the exclusions the pentest has now, and the run keeps
 * them in the record of that consent. A fake engine stands in for the sandbox, so nothing starts a container.
 */

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const state = { agreed: true, authorizedBy: " Ana Martin " };

describe("what the dialog answers", () => {
  test("lists the excluded hosts it showed, only when it showed some, as a copy", () => {
    const targets = ["staging.example.com"], excluded = ["pay.example.com", "10.0.0.0/8"];
    expect(consentAnswer(state, targets)).toEqual({ authorizedBy: "Ana Martin", targets });
    expect(consentAnswer(state, targets, [])).toEqual({ authorizedBy: "Ana Martin", targets });
    const answer = consentAnswer(state, targets, excluded);
    expect(answer).toEqual({ authorizedBy: "Ana Martin", targets, excluded });
    expect(answer.excluded).not.toBe(excluded);
    // The dialog's state is untouched by what it shows: a yes does not carry over, with or without exclusions.
    expect(openingState("Ana Martin")).toEqual({ agreed: false, authorizedBy: "Ana Martin" });
  });

  test("what the dialog sends is what the server accepts, and the server refuses a list that is not one", () => {
    const withList = JSON.parse(runRequestBody(consentAnswer(state, ["staging.example.com"], ["pay.example.com"]))) as unknown;
    expect(withList).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"], excluded: ["pay.example.com"] } });
    expect(runRequestSchema.safeParse(withList).success).toBe(true);
    const without = JSON.parse(runRequestBody(consentAnswer(state, ["staging.example.com"]))) as unknown;
    expect(without).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] } });
    expect(runRequestSchema.safeParse(without).success).toBe(true);
    const base = { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] };
    for (const excluded of ["pay.example.com", [5], Array.from({ length: 101 }, (_, index) => `h${index}.example.com`), ["x".repeat(301)]]) {
      expect(runConsentSchema.safeParse({ ...base, excluded }).success).toBe(false);
    }
  });
});

describe("the record of one consent", () => {
  const pentest = (deny?: string[]) => ({
    targetUrl: "https://staging.example.com", scope: ["staging.example.com"], authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true as const },
    ...(deny ? { deny } : {}),
  });
  const consent = (excluded?: string[]) => ({ agreed: true as const, authorizedBy: "Ana Martin", targets: ["staging.example.com"], ...(excluded ? { excluded } : {}) });

  test("keeps the excluded hosts the dialog showed, once the pentest has the same ones, in any order", () => {
    const checked = dashboardApproval(consent(["10.0.0.0/8", "pay.example.com"]), "start", pentest(["pay.example.com", "10.0.0.0/8"]), NOW);
    expect(checked).toEqual({
      ok: true,
      approval: { via: "dashboard", action: "start", at: new Date(NOW).toISOString(), authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["staging.example.com"], excluded: ["10.0.0.0/8", "pay.example.com"] },
    });
  });

  test("a pentest that excludes nothing keeps the record as it was, with or without the list in its fields", () => {
    for (const given of [pentest(), pentest([])]) {
      const checked = dashboardApproval(consent(), "resume", given, NOW);
      expect(checked.ok).toBe(true);
      if (checked.ok) expect("excluded" in checked.approval).toBe(false);
      expect(dashboardApproval(consent([]), "resume", given, NOW).ok).toBe(true);
    }
  });

  test("is refused when the dialog showed other exclusions than the pentest has now, and says which kind of change it was", () => {
    const refused = { ok: false as const, message: CONSENT_STALE_EXCLUDED };
    expect(dashboardApproval(consent(), "start", pentest(["pay.example.com"]), NOW)).toEqual(refused);
    expect(dashboardApproval(consent(["pay.example.com"]), "start", pentest(), NOW)).toEqual(refused);
    expect(dashboardApproval(consent(["pay.example.com"]), "start", pentest(["pay.example.com", "10.0.0.0/8"]), NOW)).toEqual(refused);
    expect(dashboardApproval(consent(["pay.example.com", "extra.example.com"]), "start", pentest(["pay.example.com"]), NOW)).toEqual(refused);
    expect(dashboardApproval(consent(["PAY.example.com"]), "start", pentest(["pay.example.com"]), NOW)).toEqual(refused);
    // Other hosts are still said first, and with their own message.
    expect(dashboardApproval({ ...consent(["pay.example.com"]), targets: ["other.example.com"] }, "start", pentest(["pay.example.com"]), NOW)).toEqual({ ok: false as const, message: CONSENT_STALE });
    expect(CONSENT_STALE_EXCLUDED).toContain("excluded hosts");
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

  async function fixture() {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-run-consent-excluded-"));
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
        model: async () => ({ ok: true as const, label: "Test provider", model: "gpt-test", api: "chat_completions" as const, key: "sk-test-key", prices: { input: 1, cachedInput: 0.1, output: 4 } }),
      },
    });
    workspaces.push(workspace);
    const server = startDashboard({ workspace, port: 0 });
    servers.push(server);
    const url = `http://127.0.0.1:${server.port}`;
    const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };
    const send = (path: string, method: string, value?: unknown) => fetch(`${url}${path}`, { method, headers, body: value === undefined ? undefined : JSON.stringify(value) });
    const create = async (deny?: string[]) => {
      const created = await send("/api/pentests", "POST", {
        name: "Shop", targetUrl: "https://staging.example.com", scope: ["staging.example.com", "*.staging.example.com"],
        authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true }, ...(deny ? { deny } : {}),
      });
      expect(created.status).toBe(201);
      return ((await created.json()) as { pentest: { id: string } }).pentest.id;
    };
    return { workspace, launched, send, create };
  }
  const consentFor = (over: Record<string, unknown> = {}) => ({ agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com", "*.staging.example.com"], ...over });
  const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;
  async function until(check: () => boolean) {
    for (let attempt = 0; attempt < 500 && !check(); attempt++) await Bun.sleep(10);
    expect(check()).toBe(true);
  }

  test("a run starts only when the dialog showed the exclusions the pentest has, and keeps them in the record", async () => {
    const app = await fixture();
    const id = await app.create(["PAY.staging.example.com", "10.0.0.0/8"]);
    const path = `/api/pentests/${id}/runs`;
    // The dialog listed none, or others: nothing starts, and the reason is the exclusions.
    for (const excluded of [undefined, [], ["pay.staging.example.com"], ["pay.staging.example.com", "10.0.0.0/8", "extra.example.com"]]) {
      const refused = await app.send(path, "POST", { consent: consentFor(excluded === undefined ? {} : { excluded }) });
      expect(refused.status).toBe(409);
      expect(await errorOf(refused)).toBe(CONSENT_STALE_EXCLUDED);
    }
    expect(app.launched).toHaveLength(0);
    expect(await app.workspace.pentests.runs(id)).toEqual([]);

    const started = await app.send(path, "POST", { consent: consentFor({ excluded: ["10.0.0.0/8", "pay.staging.example.com"] }) });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { id: string; approvals: Record<string, unknown>[] } };
    await until(() => app.launched.length === 1);
    expect(run.approvals).toMatchObject([{ via: "dashboard", action: "start", targets: ["staging.example.com", "*.staging.example.com"], excluded: ["10.0.0.0/8", "pay.staging.example.com"] }]);
    expect((await app.workspace.pentests.runs(id))[0]!.approvals).toMatchObject([{ excluded: ["10.0.0.0/8", "pay.staging.example.com"] }]);
    // The engine is told the exclusions the pentest has, not the dialog's wording of them.
    expect(app.launched[0]!.engagement.deny).toEqual(["pay.staging.example.com", "10.0.0.0/8"]);
  });

  test("a run resumes only when the dialog showed the exclusions, and each consent keeps its own list", async () => {
    const app = await fixture();
    const id = await app.create(["pay.staging.example.com"]);
    const started = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentFor({ excluded: ["pay.staging.example.com"] }) });
    const { run } = await started.json() as { run: { id: string } };
    await until(() => app.launched.length === 1);
    expect((await app.send(`/api/pentests/${id}/runs/${run.id}/cancel`, "POST", {})).status).toBe(200);

    const resume = `/api/pentests/${id}/runs/${run.id}/resume`;
    const refused = await app.send(resume, "POST", { consent: consentFor() });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe(CONSENT_STALE_EXCLUDED);
    expect(app.launched).toHaveLength(1);
    const resumed = await app.send(resume, "POST", { consent: consentFor({ excluded: ["pay.staging.example.com"] }) });
    expect(resumed.status).toBe(202);
    await until(() => app.launched.length === 2);
    const kept = (await app.workspace.pentests.getRun(id, run.id)).approvals;
    expect(kept).toMatchObject([{ action: "start", excluded: ["pay.staging.example.com"] }, { action: "resume", excluded: ["pay.staging.example.com"] }]);
  });

  test("a pentest that excludes nothing is started as before, and a dialog that showed exclusions it does not have is refused", async () => {
    const app = await fixture();
    const id = await app.create();
    const path = `/api/pentests/${id}/runs`;
    const refused = await app.send(path, "POST", { consent: consentFor({ excluded: ["pay.staging.example.com"] }) });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe(CONSENT_STALE_EXCLUDED);
    const started = await app.send(path, "POST", { consent: consentFor() });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { approvals: Record<string, unknown>[] } };
    await until(() => app.launched.length === 1);
    expect("excluded" in run.approvals[0]!).toBe(false);
    expect(app.launched[0]!.engagement.deny).toEqual([]);
  });
});
