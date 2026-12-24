import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processLock } from "../src/core/files";
import { LocalWorkspace } from "../src/core/workspace";
import { startDashboard } from "../src/server";
import { Docker } from "../src/harnesses/pentest/docker";
import type { Client, LibraryResponse, Scope } from "../src/shared/scope-library";
import type { PentestEngagement } from "../src/shared/pentest";

/**
 * The dashboard's routes for the library of saved clients and scopes, and the pentest routes that name them. The library is a record kept
 * on this machine: none of these routes starts a run, ticks a consent or sends anything anywhere.
 */

const ENGINE = join(import.meta.dir, "../src/harnesses/pentest/engine");
const roots: string[] = [], servers: Bun.Server<void>[] = [], workspaces: LocalWorkspace[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop(true)));
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const headers = { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" };

async function dashboard() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-library-server-")));
  roots.push(home);
  const workspace = new LocalWorkspace({
    home,
    pentests: {
      docker: new Docker(async () => ({ code: 0, stdout: "", stderr: "" }), { platform: "linux", exists: () => false }), root: ENGINE, skipChecks: true,
      model: async () => ({ ok: true, label: "the OpenAI API", ref: "openai", model: "gpt-test", api: "responses", key: "sk-test-key" }),
    },
  });
  workspaces.push(workspace);
  const server = startDashboard({ workspace, port: 0 });
  servers.push(server);
  const url = `http://127.0.0.1:${server.port}`;
  const call = async (method: string, path: string, body?: unknown, extra: Record<string, string> = headers) => {
    const response = await fetch(`${url}${path}`, { method, headers: extra, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { home, url, call, workspace };
}

const scopeBody = (patch: Record<string, unknown> = {}) => ({
  name: "Acme production", authorizedBy: "Dana Reyes, CISO", authorizedOn: "2026-03-02", reference: "SOW-2026-14",
  include: ["*.acme.example"], exclude: ["pay.acme.example"], ...patch,
});
const pentestBody = (patch: Record<string, unknown> = {}) => ({
  name: "Acme staging", targetUrl: "https://app.acme.example", scope: ["app.acme.example"],
  authorization: { authorizedBy: "Dana Reyes, CISO", reference: "SOW-2026-14", confirmed: true }, ...patch,
});

describe("saving and reading clients and scopes", () => {
  test("a client and a scope are saved, listed together and read back", async () => {
    const { call } = await dashboard();
    expect(await call("GET", "/api/scopes")).toEqual({ status: 200, body: { clients: [], scopes: [] } });
    const client = (await call("POST", "/api/clients", { name: "Acme Corp", notes: "Contact Dana" }));
    expect(client.status).toBe(201);
    const clientId = (client.body.client as Client).id;
    const scope = await call("POST", "/api/scopes", scopeBody({ clientId }));
    expect(scope.status).toBe(201);
    expect(scope.body.scope).toMatchObject({ name: "Acme production", clientId, authorizedBy: "Dana Reyes, CISO", include: ["*.acme.example"], exclude: ["pay.acme.example"] });
    const listed = (await call("GET", "/api/scopes")).body as unknown as LibraryResponse;
    expect(listed.clients.map(item => item.name)).toEqual(["Acme Corp"]);
    expect(listed.scopes.map(item => item.name)).toEqual(["Acme production"]);
    expect(((await call("GET", "/api/clients")).body as { clients: Client[] }).clients).toHaveLength(1);
  });

  test("an edit changes only what it sends, and a delete removes the scope", async () => {
    const { call } = await dashboard();
    const id = ((await call("POST", "/api/scopes", scopeBody())).body.scope as Scope).id;
    const edited = await call("PATCH", `/api/scopes/${id}`, { validUntil: "2026-12-31", reference: "SOW-2026-15" });
    expect(edited.status).toBe(200);
    expect(edited.body.scope).toMatchObject({ id, validUntil: "2026-12-31", reference: "SOW-2026-15", authorizedBy: "Dana Reyes, CISO" });
    expect(await call("DELETE", `/api/scopes/${id}`, {})).toEqual({ status: 200, body: { deleted: true } });
    expect((await call("DELETE", `/api/scopes/${id}`, {})).status).toBe(404);
    expect(((await call("GET", "/api/scopes")).body as unknown as LibraryResponse).scopes).toEqual([]);
  });

  test("says what is wrong, with the status that fits", async () => {
    const { call } = await dashboard();
    const bad = await call("POST", "/api/scopes", scopeBody({ authorizedBy: "" }));
    expect(bad).toMatchObject({ status: 400, body: { error: expect.stringContaining("who authorized") } });
    expect((await call("POST", "/api/scopes", scopeBody({ include: ["*.co.uk"] }))).body.error).toContain("can't be used");
    expect((await call("POST", "/api/scopes", scopeBody({ clientId: "99999999-9999-4999-8999-999999999999" }))).status).toBe(400);
    expect((await call("PATCH", "/api/scopes/99999999-9999-4999-8999-999999999999", { name: "x" })).status).toBe(404);
    expect((await call("PATCH", "/api/scopes/..%2F..%2Fsettings", { name: "x" })).status).toBe(404);
    await call("POST", "/api/scopes", scopeBody());
    expect((await call("POST", "/api/scopes", scopeBody())).status).toBe(409);
    expect((await call("POST", "/api/clients", { name: "" })).status).toBe(400);
  });

  test("a client that still has scopes is not deleted", async () => {
    const { call } = await dashboard();
    const clientId = ((await call("POST", "/api/clients", { name: "Acme" })).body.client as Client).id;
    const scopeId = ((await call("POST", "/api/scopes", scopeBody({ clientId }))).body.scope as Scope).id;
    const refused = await call("DELETE", `/api/clients/${clientId}`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("still has 1 saved scope");
    await call("DELETE", `/api/scopes/${scopeId}`, {});
    expect((await call("DELETE", `/api/clients/${clientId}`, {})).status).toBe(200);
  });

  test("only the dashboard's own requests change anything, and the routes keep to their methods", async () => {
    const { call, home } = await dashboard();
    const plain = { "Content-Type": "application/json" };
    expect((await call("POST", "/api/scopes", scopeBody(), plain)).status).toBe(403);
    expect((await call("POST", "/api/clients", { name: "Acme" }, plain)).status).toBe(403);
    expect((await call("POST", "/api/scopes", scopeBody(), { "X-OmniWarrant-Client": "dashboard", "Content-Type": "text/plain" })).status).toBe(403);
    const id = ((await call("POST", "/api/scopes", scopeBody())).body.scope as Scope).id;
    expect((await call("PATCH", `/api/scopes/${id}`, { name: "Renamed" }, plain)).status).toBe(403);
    expect((await call("DELETE", `/api/scopes/${id}`, {}, plain)).status).toBe(403);
    expect((await call("PUT", "/api/scopes", scopeBody())).status).toBe(405);
    expect((await call("GET", `/api/scopes/${id}`)).status).toBe(405);
    expect((await call("POST", `/api/scopes/${id}`, {})).status).toBe(405);
    expect((await call("DELETE", `/api/scopes/${id}`, { force: true })).status).toBe(400);
    expect(await readdir(join(home, "library", "scopes"))).toEqual([`${id}.json`]);
  });

  test("a saved scope has no field that stands for consent", async () => {
    const { call } = await dashboard();
    for (const extra of [{ consent: { agreed: true } }, { confirmed: true }, { agreed: true }, { authorization: { confirmed: true } }]) {
      const refused = await call("POST", "/api/scopes", scopeBody(extra));
      expect(refused.status, JSON.stringify(extra)).toBe(400);
    }
  });

  test("is not written while a backup or a restore works on the data folder", async () => {
    const { call, home } = await dashboard();
    const release = await processLock(join(home, "backup.lock"));
    try {
      const refused = await call("POST", "/api/clients", { name: "Acme" });
      expect(refused.status).toBe(409);
      expect(String(refused.body.error)).toContain("backup");
      expect(await readdir(home)).not.toContain("library");
    } finally { await release(); }
    expect((await call("POST", "/api/clients", { name: "Acme" })).status).toBe(201);
  });
});

describe("a pentest that names a saved scope", () => {
  test("is created when its scope is inside, and keeps the client and the scope it came from", async () => {
    const { call } = await dashboard();
    const clientId = ((await call("POST", "/api/clients", { name: "Acme Corp" })).body.client as Client).id;
    const scopeId = ((await call("POST", "/api/scopes", scopeBody({ clientId }))).body.scope as Scope).id;
    const created = await call("POST", "/api/pentests", pentestBody({ scopeId }));
    expect(created.status).toBe(201);
    expect(created.body.pentest).toMatchObject({ client: { id: clientId, name: "Acme Corp" }, savedScope: { id: scopeId, name: "Acme production" }, scope: ["app.acme.example"] });
  });

  test("is refused when a host is outside, when the scope expired and when it is not there", async () => {
    const { call, home } = await dashboard();
    const scopeId = ((await call("POST", "/api/scopes", scopeBody())).body.scope as Scope).id;
    const outside = await call("POST", "/api/pentests", pentestBody({ scopeId, scope: ["app.acme.example", "app.other.example"] }));
    expect(outside.status).toBe(400);
    expect(outside.body.error).toContain('"app.other.example" is outside the saved scope');
    const expiredId = ((await call("POST", "/api/scopes", scopeBody({ name: "Old", validUntil: "2026-03-03" }))).body.scope as Scope).id;
    const expired = await call("POST", "/api/pentests", pentestBody({ scopeId: expiredId }));
    expect(expired.status).toBe(400);
    expect(expired.body.error).toContain("expired on 2026-03-03");
    expect((await call("POST", "/api/pentests", pentestBody({ scopeId: "99999999-9999-4999-8999-999999999999" }))).status).toBe(404);
    expect((await call("POST", "/api/pentests", pentestBody({ scopeId: "not-an-id" }))).status).toBe(400);
    expect(await readdir(join(home, "pentests")).catch(() => [])).toEqual([]);
  });

  test("still needs the authorization it always needed: a saved scope names the authorizer and confirms nothing", async () => {
    const { call } = await dashboard();
    const scopeId = ((await call("POST", "/api/scopes", scopeBody())).body.scope as Scope).id;
    const unnamed = await call("POST", "/api/pentests", pentestBody({ scopeId, authorization: { authorizedBy: "", reference: "", confirmed: true } }));
    expect(unnamed.status).toBe(400);
    const unconfirmed = await call("POST", "/api/pentests", pentestBody({ scopeId, authorization: { authorizedBy: "Dana Reyes, CISO", reference: "SOW-2026-14", confirmed: false } }));
    expect(unconfirmed.status).toBe(400);
    const missing = pentestBody({ scopeId }) as Record<string, unknown>;
    delete missing.authorization;
    expect((await call("POST", "/api/pentests", missing)).status).toBe(400);
  });

  test("cannot be started without the consent dialog's answer, and nothing starts", async () => {
    const { call } = await dashboard();
    const scopeId = ((await call("POST", "/api/scopes", scopeBody())).body.scope as Scope).id;
    const id = ((await call("POST", "/api/pentests", pentestBody({ scopeId }))).body.pentest as PentestEngagement).id;
    for (const body of [{}, { consent: { agreed: false, authorizedBy: "Dana Reyes, CISO", targets: ["app.acme.example"] } }, { consent: { authorizedBy: "Dana Reyes, CISO", targets: ["app.acme.example"] } }]) {
      const refused = await call("POST", `/api/pentests/${id}/runs`, body);
      expect(refused.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
      expect(refused.status).toBeLessThan(500);
    }
    expect(((await call("GET", `/api/pentests/${id}/runs`)).body as { runs: unknown[] }).runs).toEqual([]);
  });

  test("takes a client later, and has it taken off, with no new confirmation", async () => {
    const { call } = await dashboard();
    const clientId = ((await call("POST", "/api/clients", { name: "Acme Corp" })).body.client as Client).id;
    const id = ((await call("POST", "/api/pentests", pentestBody())).body.pentest as PentestEngagement).id;
    const set = await call("PATCH", `/api/pentests/${id}`, { clientId });
    expect(set.status).toBe(200);
    expect(set.body.pentest).toMatchObject({ client: { id: clientId, name: "Acme Corp" } });
    expect(((await call("GET", "/api/pentests")).body as { pentests: PentestEngagement[] }).pentests[0]?.client?.name).toBe("Acme Corp");
    const cleared = await call("PATCH", `/api/pentests/${id}`, { clientId: null });
    expect((cleared.body.pentest as PentestEngagement).client).toBeUndefined();
    // The saved scope is chosen at creation only.
    const scopeId = ((await call("POST", "/api/scopes", scopeBody())).body.scope as Scope).id;
    expect((await call("PATCH", `/api/pentests/${id}`, { scopeId })).status).toBe(400);
  });
});
