import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DataBackups } from "../src/core/backup";
import { DATA_VERSION, DataTooNewError, backupPath, migrateData } from "../src/core/migrations";
import { LibraryError, ScopeLibrary } from "../src/core/scope-library";
import type { Client, Scope } from "../src/shared/scope-library";

/**
 * The library of saved clients and scopes, on a real folder in a temporary place: how it is kept, what it refuses, how a data update
 * and a backup treat it. Nothing here starts a pentest or reads a consent: the library is a record, and these tests look at the bytes.
 */

setDefaultTimeout(120_000);

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function temp(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-library-")));
  roots.push(root);
  return root;
}
const library = (home: string, options: Partial<ConstructorParameters<typeof ScopeLibrary>[0]> = {}) => new ScopeLibrary({ home, ...options });

const scopeInput = (patch: Record<string, unknown> = {}) => ({
  name: "Acme production", authorizedBy: "Dana Reyes, CISO", authorizedOn: "2026-03-02", reference: "SOW-2026-14",
  include: ["*.acme.example", "203.0.113.0/24"], exclude: ["pay.acme.example"], ...patch,
});
const refusal = async (promise: Promise<unknown>): Promise<LibraryError> => {
  try { await promise; } catch (error) { if (error instanceof LibraryError) return error; throw error; }
  throw new Error("Expected the library to refuse.");
};
const folder = (home: string, kind: "clients" | "scopes") => join(home, "library", kind);

describe("keeping clients and scopes", () => {
  test("a client and a scope are one file each, numbered by the data version, readable back as they were saved", async () => {
    const home = await temp();
    const books = library(home, { now: () => new Date("2026-12-23T10:00:00.000Z") });
    const client = await books.createClient({ name: " Acme Corp ", notes: "Contact: Dana" });
    expect(client).toMatchObject({ name: "Acme Corp", notes: "Contact: Dana", createdAt: "2026-12-23T10:00:00.000Z", updatedAt: "2026-12-23T10:00:00.000Z" });
    const scope = await books.createScope(scopeInput({ clientId: client.id, include: ["App.Acme.Example", "*.ACME.example:8443"] }));
    // The hosts are kept in their normalized form, as excluded hosts are.
    expect(scope.include).toEqual(["app.acme.example", "*.acme.example:8443"]);
    expect(scope).toMatchObject({ clientId: client.id, authorizedBy: "Dana Reyes, CISO", authorizedOn: "2026-03-02", validUntil: null, reference: "SOW-2026-14", proof: "", exclude: ["pay.acme.example"] });

    const written = JSON.parse(await readFile(join(folder(home, "scopes"), `${scope.id}.json`), "utf8")) as Record<string, unknown>;
    expect(written).toMatchObject({ schemaVersion: DATA_VERSION, id: scope.id, name: "Acme production" });
    expect(Object.keys(JSON.parse(await readFile(join(folder(home, "clients"), `${client.id}.json`), "utf8")) as object)[0]).toBe("schemaVersion");

    const again = await library(home).list();
    expect(again).toEqual({ clients: [client], scopes: [scope] });
    expect(await readdir(folder(home, "scopes"))).toEqual([`${scope.id}.json`]);
  });

  test("a name is used once among clients, and once among the scopes of a client, whatever the capitals", async () => {
    const books = library(await temp());
    const acme = await books.createClient({ name: "Acme" });
    const globex = await books.createClient({ name: "Globex" });
    expect((await refusal(books.createClient({ name: "  ACME  " }))).problem).toBe("conflict");
    await books.createScope(scopeInput({ clientId: acme.id }));
    expect((await refusal(books.createScope(scopeInput({ clientId: acme.id, name: "acme PRODUCTION" })))).problem).toBe("conflict");
    // The same name for another client, or for none, is another scope.
    await books.createScope(scopeInput({ clientId: globex.id }));
    await books.createScope(scopeInput({ clientId: null }));
    expect((await refusal(books.createScope(scopeInput({ clientId: null })))).problem).toBe("conflict");
    expect((await books.scopes())).toHaveLength(3);
  });

  test("refuses what cannot stand, and says why, without writing anything", async () => {
    const home = await temp();
    const books = library(home);
    const cases: [string, Record<string, unknown>, RegExp][] = [
      ["no authorizer", { authorizedBy: " " }, /who authorized/],
      ["an impossible day", { authorizedOn: "2026-02-30" }, /YYYY-MM-DD/],
      ["an end before the start", { validUntil: "2026-01-01" }, /before the day/],
      ["no hosts", { include: [] }, /at least one/],
      ["a path", { include: ["acme.example/admin"] }, /host|range/i],
      ["a whole public suffix", { include: ["*.co.uk"] }, /can't be used/],
      ["a range far too wide", { include: ["10.0.0.0/4"] }, /too wide/],
      ["an exclusion that cannot be read", { exclude: ["a b"] }, /host/i],
      ["a client that is not there", { clientId: "99999999-9999-4999-8999-999999999999" }, /no longer exists|not found/],
      ["a client id that is no id", { clientId: "../../settings" }, /not valid/],
      ["a key it does not know", { consent: true }, /./],
    ];
    for (const [title, patch, message] of cases) {
      const error = await refusal(books.createScope(scopeInput(patch)));
      expect(error.problem, title).toBe("invalid");
      expect(error.message, title).toMatch(message);
    }
    expect(await readdir(home)).toEqual([]);
  });

  test("changes only what an edit sends, checks the whole result, and leaves the file alone when it refuses", async () => {
    const home = await temp();
    let clock = Date.parse("2026-12-23T10:00:00.000Z");
    const books = library(home, { now: () => new Date(clock) });
    const scope = await books.createScope(scopeInput({ proof: "Signed letter, safe in the legal drawer" }));
    const before = await readFile(join(folder(home, "scopes"), `${scope.id}.json`), "utf8");
    clock += 60_000;

    const edited = await books.updateScope(scope.id, { reference: "SOW-2026-15", validUntil: "2026-12-31" });
    expect(edited).toMatchObject({ id: scope.id, reference: "SOW-2026-15", validUntil: "2026-12-31", proof: "Signed letter, safe in the legal drawer", include: scope.include, createdAt: scope.createdAt, updatedAt: "2026-12-23T10:01:00.000Z" });

    const kept = await readFile(join(folder(home, "scopes"), `${scope.id}.json`), "utf8");
    // An edit that makes the whole invalid is refused although each field alone looks fine.
    expect((await refusal(books.updateScope(scope.id, { validUntil: "2026-01-01" }))).problem).toBe("invalid");
    expect((await refusal(books.updateScope(scope.id, { include: [] }))).problem).toBe("invalid");
    expect((await refusal(books.updateScope(scope.id, { id: "other" }))).problem).toBe("invalid");
    expect(await readFile(join(folder(home, "scopes"), `${scope.id}.json`), "utf8")).toBe(kept);
    expect(kept).not.toBe(before);

    expect((await refusal(books.updateScope("99999999-9999-4999-8999-999999999999", { name: "x" }))).problem).toBe("missing");
    const client = await books.createClient({ name: "Acme" });
    expect(await books.updateClient(client.id, { notes: "Contact: Dana" })).toMatchObject({ name: "Acme", notes: "Contact: Dana" });
    expect((await refusal(books.createClient({ name: "Other" }).then(other => books.updateClient(other.id, { name: "acme" })))).problem).toBe("conflict");
  });

  test("a client that still has scopes is not deleted, and nothing is deleted behind the person's back", async () => {
    const home = await temp();
    const books = library(home);
    const client = await books.createClient({ name: "Acme" });
    const first = await books.createScope(scopeInput({ clientId: client.id }));
    const second = await books.createScope(scopeInput({ clientId: client.id, name: "Acme staging" }));
    const error = await refusal(books.removeClient(client.id));
    expect(error.problem).toBe("conflict");
    expect(error.message).toContain("2 saved scopes");
    expect((await books.list()).scopes).toHaveLength(2);
    await books.removeScope(first.id);
    expect((await refusal(books.removeClient(client.id))).message).toContain("1 saved scope.");
    await books.removeScope(second.id);
    await books.removeClient(client.id);
    expect(await books.list()).toEqual({ clients: [], scopes: [] });
    expect((await refusal(books.removeScope(first.id))).problem).toBe("missing");
  });

  test("deleting a scope also deletes the copies a data update kept of it", async () => {
    const home = await temp();
    const books = library(home);
    const scope = await books.createScope(scopeInput());
    const file = join(folder(home, "scopes"), `${scope.id}.json`);
    await writeFile(backupPath(file, 0), "an old copy of the same scope");
    await books.removeScope(scope.id);
    expect(await readdir(folder(home, "scopes"))).toEqual([]);
  });

  test("an id names a file only when it is the shape of an id: nothing outside the library can be reached", async () => {
    const home = await temp();
    await writeFile(join(home, "settings.json"), '{"secret":"do-not-touch"}');
    const books = library(home);
    for (const id of ["../../settings", "..", "../library/clients/x", "a/b", "settings", ""]) {
      expect((await refusal(books.getScope(id))).problem, id).toBe("missing");
      expect((await refusal(books.updateScope(id, { name: "x" }))).problem, id).toBe("missing");
      expect((await refusal(books.removeScope(id))).problem, id).toBe("missing");
      expect((await refusal(books.removeClient(id))).problem, id).toBe("missing");
    }
    expect(await readFile(join(home, "settings.json"), "utf8")).toBe('{"secret":"do-not-touch"}');
  });

  test("a damaged or misplaced file is left out of the list, and the rest of the library still works", async () => {
    const home = await temp();
    const books = library(home);
    const good = await books.createScope(scopeInput());
    const other = "0f8fad5b-d9cb-469f-a165-70867728950e";
    await writeFile(join(folder(home, "scopes"), `${other}.json`), "{ this is not json");
    await writeFile(join(folder(home, "scopes"), "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed.json"), JSON.stringify({ ...good, name: "A copy under another name" }));
    await writeFile(join(folder(home, "scopes"), "notes.txt"), "not a scope");
    expect((await books.scopes()).map(scope => scope.id)).toEqual([good.id]);
    // And it can still be written to.
    expect((await books.createScope(scopeInput({ name: "Second" }))).name).toBe("Second");
  });

  test("a scope whose client was deleted by hand still reads, and is offered no client", async () => {
    const home = await temp();
    const books = library(home);
    const client = await books.createClient({ name: "Acme" });
    const scope = await books.createScope(scopeInput({ clientId: client.id }));
    await rm(join(folder(home, "clients"), `${client.id}.json`));
    expect((await books.list()).scopes[0]).toMatchObject({ id: scope.id, clientId: client.id });
    expect((await books.list()).clients).toEqual([]);
    // Such a scope names a client that is gone: using it for a pentest says so instead of pretending.
    expect((await refusal(books.resolve({ scopeId: scope.id }))).problem).toBe("missing");
  });

  test("nothing is written while a backup or a restore works on the folder", async () => {
    const home = await temp();
    let busy = true;
    const books = library(home, { beforeWrite: () => { if (busy) throw new Error("A backup of your data is running."); } });
    await expect(books.createClient({ name: "Acme" })).rejects.toThrow("backup");
    expect(await readdir(home)).toEqual([]);
    busy = false;
    const client = await books.createClient({ name: "Acme" });
    busy = true;
    await expect(books.updateClient(client.id, { notes: "x" })).rejects.toThrow("backup");
    await expect(books.removeClient(client.id)).rejects.toThrow("backup");
    expect((await books.getClient(client.id)).notes).toBe("");
  });

  test("holds at most 500 of each kind", async () => {
    const home = await temp();
    const books = library(home);
    await mkdir(folder(home, "clients"), { recursive: true });
    await Promise.all(Array.from({ length: 500 }, (_, index) => {
      const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      return writeFile(join(folder(home, "clients"), `${id}.json`), JSON.stringify({ id, name: `Client ${index}`, notes: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }));
    }));
    expect((await refusal(books.createClient({ name: "One too many" }))).problem).toBe("limit");
  });
});

describe("what a pentest is set up from", () => {
  test("a scope brings its client, with the names the library holds", async () => {
    const books = library(await temp());
    const client = await books.createClient({ name: "Acme" });
    const scope = await books.createScope(scopeInput({ clientId: client.id }));
    const resolved = await books.resolve({ scopeId: scope.id });
    expect(resolved.client).toEqual({ id: client.id, name: "Acme" });
    expect(resolved.scope?.id).toBe(scope.id);
    expect(await books.resolve({ clientId: client.id })).toEqual({ client: { id: client.id, name: "Acme" } });
    expect(await books.resolve({})).toEqual({});
    expect(await books.resolve({ clientId: null, scopeId: null })).toEqual({});
  });

  test("another client than the scope's is refused, and an id that is not there is not found", async () => {
    const books = library(await temp());
    const acme = await books.createClient({ name: "Acme" });
    const globex = await books.createClient({ name: "Globex" });
    const scope = await books.createScope(scopeInput({ clientId: acme.id }));
    expect((await refusal(books.resolve({ scopeId: scope.id, clientId: globex.id }))).message).toContain("can't be used");
    expect((await refusal(books.resolve({ clientId: "99999999-9999-4999-8999-999999999999" }))).problem).toBe("missing");
    expect((await refusal(books.resolve({ scopeId: "99999999-9999-4999-8999-999999999999" }))).problem).toBe("missing");
    // A scope with no client may be given one by the pentest.
    const free = await books.createScope(scopeInput({ name: "Free", clientId: null }));
    expect((await books.resolve({ scopeId: free.id, clientId: globex.id })).client).toEqual({ id: globex.id, name: "Globex" });
  });
});

describe("data updates", () => {
  const v0Scope = {
    id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Old scope", clientId: null, authorizedBy: "Dana", authorizedOn: "2026-03-02", validUntil: null,
    reference: "", proof: "", include: ["app.acme.example"], exclude: [], notes: "", createdAt: "2026-03-02T09:00:00.000Z", updatedAt: "2026-03-02T09:00:00.000Z",
  };

  test("a file without a version is numbered, a copy of it is kept beside it, and it reads back the same", async () => {
    const home = await temp();
    await mkdir(folder(home, "scopes"), { recursive: true });
    const file = join(folder(home, "scopes"), `${v0Scope.id}.json`);
    await writeFile(file, `${JSON.stringify(v0Scope, null, 2)}\n`);
    const report = await migrateData(home);
    expect(report).toMatchObject({ state: "converted", converted: 1, skipped: [] });
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ schemaVersion: DATA_VERSION, id: v0Scope.id });
    expect(JSON.parse(await readFile(backupPath(file, 0), "utf8"))).toEqual(v0Scope);
    expect((await library(home).scopes())[0]).toEqual(v0Scope as Scope);
  });

  test("a library written by a newer OmniWarrant stops the start, before any file is changed", async () => {
    const home = await temp();
    await mkdir(folder(home, "clients"), { recursive: true });
    await mkdir(folder(home, "scopes"), { recursive: true });
    const old = join(folder(home, "scopes"), `${v0Scope.id}.json`);
    await writeFile(old, JSON.stringify(v0Scope));
    const client = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";
    await writeFile(join(folder(home, "clients"), `${client}.json`), JSON.stringify({ schemaVersion: DATA_VERSION + 5, id: client, name: "From the future" }));
    await expect(migrateData(home)).rejects.toBeInstanceOf(DataTooNewError);
    expect(JSON.parse(await readFile(old, "utf8"))).toEqual(v0Scope);
    expect(await readdir(folder(home, "scopes"))).toEqual([`${v0Scope.id}.json`]);
  });
});

describe("backups", () => {
  const members = (tar: Buffer): string[] => {
    const names: string[] = [];
    for (let at = 0; at + 512 <= tar.length;) {
      const header = tar.subarray(at, at + 512);
      if (header.every(byte => byte === 0)) break;
      const text = (from: number, to: number) => { const part = header.subarray(from, to); const end = part.indexOf(0); return part.subarray(0, end === -1 ? part.length : end).toString("utf8"); };
      names.push(text(345, 500) ? `${text(345, 500)}/${text(0, 100)}` : text(0, 100));
      at += 512 + Math.ceil(Number.parseInt(text(124, 136), 8) / 512) * 512;
    }
    return names;
  };

  test("a backup holds the library, and a restore brings it back", async () => {
    const home = await temp();
    const books = library(home);
    const client = await books.createClient({ name: "Acme" });
    const scope = await books.createScope(scopeInput({ clientId: client.id }));
    const report = await new DataBackups({ home }).create();
    const names = members(gunzipSync(await readFile(report.path))).filter(name => name.startsWith("data/library/")).map(name => name.slice(5)).sort();
    expect(names).toEqual([`library/clients/${client.id}.json`, `library/scopes/${scope.id}.json`].sort());

    const target = await temp();
    await new DataBackups({ home: target }).restore(report.path);
    const restored = await library(target).list();
    expect(restored.clients.map((item: Client) => item.name)).toEqual(["Acme"]);
    expect(restored.scopes[0]).toEqual(scope);
  });
});

describe("changes that arrive together", () => {
  test("two creations of the same client name at once make one client, and the other is refused as a duplicate", async () => {
    const home = await temp();
    const books = library(home);
    const results = await Promise.allSettled([books.createClient({ name: "Acme" }), books.createClient({ name: "acme" })]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const failed = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(LibraryError);
    expect((failed.reason as LibraryError).problem).toBe("conflict");
    expect(await books.clients()).toHaveLength(1);
    expect(await readdir(home)).not.toContain("library.lock");
  });

  test("two libraries on one folder (two processes) do not both take the same name, and two scopes of one name at once make one", async () => {
    const home = await temp();
    const [one, two] = [library(home), library(home)];
    const clients = await Promise.allSettled([one.createClient({ name: "Beta" }), two.createClient({ name: "Beta" })]);
    expect(clients.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const scopes = await Promise.allSettled([one.createScope(scopeInput()), two.createScope(scopeInput({ name: "acme PRODUCTION" }))]);
    expect(scopes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect((await one.list()).scopes).toHaveLength(1);
  });
});
