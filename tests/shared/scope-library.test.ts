import { describe, expect, test } from "bun:test";
import {
  LIBRARY_ID, clientInputSchema, clientNameOf, entriesOutside, entryInside, filterScopes, includeError, isDay, localDay, normalizeEntries,
  scopeInputSchema, scopeStatus, scopeUseProblem, splitEntries, type Client, type Scope,
} from "../../src/shared/scope-library";

/**
 * What a saved scope may hold, and what it may and may not do to a pentest. The rules here are the ones the dashboard and the
 * server share: a saved scope only ever narrows (a pentest made from it must stay inside, an expired one cannot be used), and it
 * is never read as consent.
 */

const good = {
  name: "Acme production", authorizedBy: "Dana Reyes, CISO", authorizedOn: "2026-03-02", reference: "SOW-2026-14",
  include: ["*.acme.example", "203.0.113.0/24"], exclude: ["pay.acme.example"],
};
const scope = (patch: Partial<Scope> = {}): Scope => ({
  id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Acme production", clientId: null, authorizedBy: "Dana Reyes", authorizedOn: "2026-03-02", validUntil: null,
  reference: "", proof: "", include: ["*.acme.example", "203.0.113.0/24"], exclude: [], notes: "", createdAt: "2026-03-02T09:00:00.000Z", updatedAt: "2026-03-02T09:00:00.000Z", ...patch,
});

describe("days", () => {
  test("only a real calendar day written year-month-day is a day", () => {
    for (const day of ["2026-03-02", "2024-02-29", "2026-12-31"]) expect(isDay(day), day).toBe(true);
    for (const day of ["2026-02-30", "2026-13-01", "2025-02-29", "26-03-02", "2026-3-2", "2026/03/02", "", "2026-03-02T00:00", "tomorrow"]) expect(isDay(day), day).toBe(false);
  });

  test("today is read from the computer's own calendar", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    expect(localDay(new Date(2026, 11, 31, 0, 0))).toBe("2026-12-31");
  });
});

describe("a client", () => {
  test("is a name and notes, and the name is required", () => {
    expect(clientInputSchema.parse({ name: "  Acme Corp  " })).toEqual({ name: "Acme Corp", notes: "" });
    expect(clientInputSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(clientInputSchema.safeParse({ name: "Acme", logo: "x" }).success).toBe(false);
  });
});

describe("a saved scope", () => {
  test("holds who authorized it, the day, a reference, the hosts and what is excluded", () => {
    const parsed = scopeInputSchema.parse(good);
    expect(parsed).toMatchObject({ name: "Acme production", clientId: null, authorizedBy: "Dana Reyes, CISO", authorizedOn: "2026-03-02", validUntil: null, reference: "SOW-2026-14", proof: "", notes: "" });
  });

  test("cannot be saved without a named authorizer, a real date or a host", () => {
    expect(scopeInputSchema.safeParse({ ...good, authorizedBy: "   " }).success).toBe(false);
    expect(scopeInputSchema.safeParse({ ...good, authorizedBy: undefined }).success).toBe(false);
    expect(scopeInputSchema.safeParse({ ...good, authorizedOn: "2026-02-30" }).success).toBe(false);
    expect(scopeInputSchema.safeParse({ ...good, authorizedOn: undefined }).success).toBe(false);
    const empty = scopeInputSchema.safeParse({ ...good, include: [] });
    expect(empty.success).toBe(false);
    expect(JSON.stringify(empty.error?.issues)).toContain("at least one");
  });

  test("an end date before the day of the authorization is refused", () => {
    expect(scopeInputSchema.safeParse({ ...good, validUntil: "2026-03-01" }).success).toBe(false);
    expect(scopeInputSchema.safeParse({ ...good, validUntil: "2026-03-02" }).success).toBe(true);
    expect(scopeInputSchema.safeParse({ ...good, validUntil: "next year" }).success).toBe(false);
  });

  test("refuses an entry that cannot be read instead of dropping it", () => {
    for (const include of [["acme.example/admin"], ["not a host"], ["https://acme.example"], ["203.0.113"], ["*.acme.example", "10.0.0.0/33"]]) {
      expect(scopeInputSchema.safeParse({ ...good, include }).success, include.join(",")).toBe(false);
    }
    expect(scopeInputSchema.safeParse({ ...good, exclude: ["pay.acme.example", "also bad"] }).success).toBe(false);
  });

  test("refuses a wildcard on a whole top-level domain or public suffix, as a pentest's scope does", () => {
    for (const entry of ["*.com", "*.co.uk", "*.github.io"]) {
      expect(includeError([entry]), entry).toContain("can't be used");
      expect(scopeInputSchema.safeParse({ ...good, include: [entry] }).success, entry).toBe(false);
    }
    expect(includeError(["*.acme.example"])).toBeUndefined();
    // An exclusion may be as wide as the owner likes: it only narrows.
    expect(scopeInputSchema.safeParse({ ...good, exclude: ["*.com"] }).success).toBe(true);
  });

  test("refuses a range too wide to be an authorization, and accepts the widest allowed one", () => {
    for (const range of ["10.0.0.0/7", "0.0.0.0/1", "2001:db8::/31", "128.0.0.0/1"]) expect(includeError([range]), range).toContain("too wide");
    for (const range of ["10.0.0.0/8", "203.0.113.0/24", "2001:db8::/32", "2001:db8:1::/48"]) expect(includeError([range]), range).toBeUndefined();
    // Every address is refused as the deny list refuses it.
    expect(includeError(["0.0.0.0/0"])).toContain("every address");
  });

  test("keeps entries in the form excluded hosts have: lower case, once each", () => {
    expect(normalizeEntries(["App.Acme.Example", "app.acme.example", "*.ACME.example:8443", "203.0.113.0/24"])).toEqual(["app.acme.example", "*.acme.example:8443", "203.0.113.0/24"]);
    expect(() => normalizeEntries(["acme.example/x"])).toThrow();
    expect(splitEntries("a.example, b.example\n*.c.example  10.0.0.0/8")).toEqual(["a.example", "b.example", "*.c.example", "10.0.0.0/8"]);
  });

  test("ids are the shape of a file name that cannot leave its folder", () => {
    expect(LIBRARY_ID.test("0f8fad5b-d9cb-469f-a165-70867728950e")).toBe(true);
    for (const id of ["../etc", "..", "a/b", "0f8fad5b-d9cb-469f-a165-70867728950e.json", ""]) expect(LIBRARY_ID.test(id), id).toBe(false);
  });
});

describe("what lies inside a scope", () => {
  const covered = (include: string[], entry: string) => entriesOutside(include, [entry]).length === 0;

  test("a name covers that name only, and a suffix covers the name and everything under it", () => {
    expect(covered(["app.acme.example"], "app.acme.example")).toBe(true);
    expect(covered(["app.acme.example"], "api.acme.example")).toBe(false);
    expect(covered(["app.acme.example"], "x.app.acme.example")).toBe(false);
    expect(covered(["*.acme.example"], "acme.example")).toBe(true);
    expect(covered(["*.acme.example"], "api.acme.example")).toBe(true);
    expect(covered(["*.acme.example"], "a.b.acme.example")).toBe(true);
    // A longer name that merely ends the same way is another owner's.
    expect(covered(["*.acme.example"], "evilacme.example")).toBe(false);
    expect(covered(["*.acme.example"], "acme.example.evil.test")).toBe(false);
  });

  test("a wildcard of a pentest is inside only when a suffix of the scope covers the whole domain", () => {
    expect(covered(["*.acme.example"], "*.acme.example")).toBe(true);
    expect(covered(["*.acme.example"], "*.api.acme.example")).toBe(true);
    expect(covered(["acme.example"], "*.acme.example")).toBe(false);
    expect(covered(["*.api.acme.example"], "*.acme.example")).toBe(false);
    expect(covered(["203.0.113.0/24"], "*.acme.example")).toBe(false);
  });

  test("a port narrows what an entry covers, and an entry with no port means every port", () => {
    expect(covered(["app.acme.example"], "app.acme.example:8443")).toBe(true);
    expect(covered(["app.acme.example:8443"], "app.acme.example:8443")).toBe(true);
    expect(covered(["app.acme.example:8443"], "app.acme.example:9000")).toBe(false);
    // Every port is more than one port.
    expect(covered(["app.acme.example:8443"], "app.acme.example")).toBe(false);
    expect(covered(["*.acme.example:8443"], "*.acme.example")).toBe(false);
    expect(covered(["*.acme.example:8443"], "*.acme.example:8443")).toBe(true);
  });

  test("an address is inside a range or an address of the scope, and a name never is because of where it points", () => {
    expect(covered(["203.0.113.0/24"], "203.0.113.17")).toBe(true);
    expect(covered(["203.0.113.0/24"], "203.0.113.255:8080")).toBe(true);
    expect(covered(["203.0.113.0/24"], "203.0.114.1")).toBe(false);
    expect(covered(["203.0.113.5"], "203.0.113.5")).toBe(true);
    expect(covered(["203.0.113.5"], "203.0.113.6")).toBe(false);
    // Names are never resolved: this one may point inside the range, and is not named.
    expect(covered(["203.0.113.0/24"], "app.acme.example")).toBe(false);
  });

  test("an entry that cannot be told apart from nothing is outside", () => {
    expect(covered(["*.acme.example"], "")).toBe(false);
    expect(covered(["*.acme.example"], "*.")).toBe(false);
    expect(covered([], "app.acme.example")).toBe(false);
    expect(entryInside("app.acme.example", [])).toBe(false);
  });

  test("an entry of the scope that cannot be read covers nothing: skipping it is the strict way", () => {
    expect(covered(["acme.example/admin", "app.acme.example"], "acme.example")).toBe(false);
    expect(covered(["acme.example/admin", "app.acme.example"], "app.acme.example")).toBe(true);
  });

  test("the entries outside come back in the order given", () => {
    expect(entriesOutside(["*.acme.example"], ["api.acme.example", "other.example", "acme.example", "evil.test:8443"])).toEqual(["other.example", "evil.test:8443"]);
  });
});

describe("using a saved scope for a pentest", () => {
  const today = "2026-12-23";

  test("a scope with no end date, or one still running, is current; one that ended is expired", () => {
    expect(scopeStatus({ validUntil: null }, today)).toBe("current");
    expect(scopeStatus({ validUntil: "2026-12-23" }, today)).toBe("current");
    expect(scopeStatus({ validUntil: "2026-12-24" }, today)).toBe("current");
    expect(scopeStatus({ validUntil: "2026-12-22" }, today)).toBe("expired");
  });

  test("an expired scope cannot be used, and the sentence says when it ended", () => {
    const problem = scopeUseProblem(scope({ validUntil: "2026-06-30" }), ["app.acme.example"], today);
    expect(problem).toContain("expired on 2026-06-30");
    expect(problem).toContain("can't be used");
  });

  test("a pentest whose scope is inside is accepted, and one with a host outside is refused by name", () => {
    expect(scopeUseProblem(scope(), ["app.acme.example", "*.acme.example", "203.0.113.9"], today)).toBeUndefined();
    const problem = scopeUseProblem(scope(), ["app.acme.example", "other.example"], today);
    expect(problem).toContain('"other.example" is outside');
    expect(problem).toContain("can't");
    expect(problem).not.toContain("app.acme.example");
    expect(scopeUseProblem(scope(), ["a.test", "b.test", "c.test", "d.test", "e.test", "f.test"], today)).toContain("and 2 more");
  });

  test("a scope whose own hosts cover nothing allows nothing", () => {
    expect(scopeUseProblem(scope({ include: [] }), ["app.acme.example"], today)).toContain("outside");
  });
});

describe("finding a scope", () => {
  const clients: Client[] = [
    { id: "11111111-1111-4111-8111-111111111111", name: "Acme Corp", notes: "", createdAt: "", updatedAt: "" },
    { id: "22222222-2222-4222-8222-222222222222", name: "Globex", notes: "", createdAt: "", updatedAt: "" },
  ];
  const scopes = [
    scope({ id: "a0000000-0000-4000-8000-000000000001", name: "Acme production", clientId: clients[0]!.id, authorizedOn: "2026-03-02", reference: "SOW-14" }),
    scope({ id: "a0000000-0000-4000-8000-000000000002", name: "Acme staging", clientId: clients[0]!.id, authorizedOn: "2026-05-10", include: ["staging.acme.example"] }),
    scope({ id: "a0000000-0000-4000-8000-000000000003", name: "Globex intranet", clientId: clients[1]!.id, authorizedOn: "2026-01-01", authorizedBy: "Lee Park", include: ["10.0.0.0/8"] }),
    scope({ id: "a0000000-0000-4000-8000-000000000004", name: "Own lab", clientId: null, authorizedOn: "2026-02-01", include: ["lab.test"] }),
    scope({ id: "a0000000-0000-4000-8000-000000000005", name: "Orphan", clientId: "33333333-3333-4333-8333-333333333333", authorizedOn: "2025-01-01", include: ["orphan.test"] }),
  ];
  const names = (items: Scope[]) => items.map(item => item.name);

  test("lists the newest authorization first", () => {
    expect(names(filterScopes(scopes, clients))).toEqual(["Acme staging", "Acme production", "Own lab", "Globex intranet", "Orphan"]);
  });

  test("searches the name, the client, the authorizer, the reference and the hosts, every word in any order", () => {
    expect(names(filterScopes(scopes, clients, { query: "globex" }))).toEqual(["Globex intranet"]);
    expect(names(filterScopes(scopes, clients, { query: "lee park" }))).toEqual(["Globex intranet"]);
    expect(names(filterScopes(scopes, clients, { query: "sow-14" }))).toEqual(["Acme production"]);
    expect(names(filterScopes(scopes, clients, { query: "10.0.0.0" }))).toEqual(["Globex intranet"]);
    expect(names(filterScopes(scopes, clients, { query: "STAGING acme" }))).toEqual(["Acme staging"]);
    expect(filterScopes(scopes, clients, { query: "nothing like this" })).toEqual([]);
    expect(names(filterScopes(scopes, clients, { query: "   " }))).toHaveLength(5);
  });

  test("filters by client, by none, and treats a deleted client as none", () => {
    expect(names(filterScopes(scopes, clients, { client: clients[0]!.id }))).toEqual(["Acme staging", "Acme production"]);
    expect(names(filterScopes(scopes, clients, { client: "none" }))).toEqual(["Own lab", "Orphan"]);
    expect(names(filterScopes(scopes, clients, { client: "all", query: "acme" }))).toEqual(["Acme staging", "Acme production"]);
    expect(names(filterScopes(scopes, clients, { client: clients[1]!.id, query: "acme" }))).toEqual([]);
    expect(clientNameOf(scopes[4]!, clients)).toBeUndefined();
    expect(clientNameOf(scopes[0]!, clients)).toBe("Acme Corp");
  });
});
