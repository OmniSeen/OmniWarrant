import { expect, test } from "bun:test";
import cases from "../../src/harnesses/pentest/engine/tests/compare_cases.json";
import {
  COMPARISON_NOTE, CREDENTIALS_TEXT, IDENTITY_MEANING, PART_TEXT, REQUEST_PARTS, changedFields, compareManifests, identityKindOf, identityText,
} from "../../src/shared/exchange-compare";

/*
 * Two recorded exchanges set side by side. The engine's identity_diff.py and this module run the same cases (engine/tests/compare_cases.json),
 * each with the answer written by hand, so that what the dashboard and the Assistant say of two exchanges is what the engine would say.
 */

test("both implementations return, field for field, what the shared cases say", () => {
  expect(cases.cases.length).toBeGreaterThanOrEqual(20);
  for (const item of cases.cases) expect({ name: item.name, got: compareManifests(item.first, item.second) } as unknown).toEqual({ name: item.name, got: item.expected });
});

test("every shared case says why it exists, and none is run twice", () => {
  expect(new Set(cases.cases.map(item => item.name)).size).toBe(cases.cases.length);
  for (const item of cases.cases) expect(item.why.length).toBeGreaterThan(20);
});

test("a value that is not a manifest compares as nothing and never throws", () => {
  for (const value of [undefined, null, 5, "x", [], [1], { compare: { version: 1 } }, { compare: { version: 1, key: "k", request: [], response: {} } }, { compare: { version: 2, key: "k", request: {}, response: {} } }]) {
    const result = compareManifests(value, value);
    expect(result.body_equal).toBeNull();
    expect(result.request.same).toBeNull();
    expect(result.credentials).toBe("not_comparable");
    expect(result.limitations.length).toBeGreaterThan(0);
  }
});

test("a signature read from a file that was edited by hand is read defensively", () => {
  const odd = {
    id: "x-0123456789", method: "GET", status: 200, identity: "alice", identity_kind: "account", credentials: [{ header: 5 }, null, { header: "authorization", fingerprint: "ab" }],
    compare: {
      version: 1, key: "k-1", request: { target: 5, headers: { accept: 7, "x-a": "h" }, body: [], complete: "yes" },
      response: { kind: "weird", digest: {}, complete: true, reasons: [1, "cut", "nonsense", ["cut"]], redirect: "somewhere", stream: "yes", nodes: { "": "s:00000001", a: "x", b: 4, c: "o:0000000g" }, unlisted: [1, "a"] },
    },
  };
  const result = compareManifests(odd, odd);
  // `complete` is not `true`, so the requests are not called the same; the body is "binary" with an empty digest on both sides, so it is equal.
  expect(result.request).toEqual({ same: false, differs_in: ["incomplete"], headers: [] });
  expect(result.body_equal).toBe(true);
  expect(result.credentials).toBe("same");
});

test("the names of fields are cut and never more than twenty", () => {
  const nodes = (offset: number) => new Map<string, string>([
    ["", `o:${offset.toString(16).padStart(8, "0")}`],
    ...Array.from({ length: 25 }, (_, index): [string, string] => [`field${String(index).padStart(2, "0")}`, `s:${(index + offset).toString(16).padStart(8, "0")}`]),
  ]);
  const result = changedFields(
    { kind: "json", digest: "a", complete: true, reasons: [], redirect: "", stream: false, nodes: nodes(0), unlisted: new Set() },
    { kind: "json", digest: "b", complete: true, reasons: [], redirect: "", stream: false, nodes: nodes(1000), unlisted: new Set() },
  );
  expect(result.names).toHaveLength(20);
  expect(result.truncated).toBe(true);
  expect(result.names[0]).toBe("field00");
});

test("the identity of a manifest from before the kind was kept is read from its label", () => {
  expect(identityKindOf({ identity: "Anonymous" })).toBe("anonymous");
  expect(identityKindOf({ identity: "" })).toBe("anonymous");
  expect(identityKindOf({})).toBe("anonymous");
  for (const label of ["Bearer", "Basic", "Cookie", "API key", "Authorization"]) expect(identityKindOf({ identity: label })).toBe("unknown");
  expect(identityKindOf({ identity: "alice" })).toBe("account");
  expect(identityKindOf({ identity: "alice", identity_kind: "unknown" })).toBe("unknown");
  expect(identityKindOf({ identity: "alice", identity_kind: "admin" })).toBe("account");
});

test("a screen shows an identity by its kind, and says what each kind means", () => {
  expect(identityText("alice", "account")).toBe("alice");
  expect(identityText("", "account")).toBe("Unknown");
  expect(identityText("whatever", "anonymous")).toBe("Anonymous");
  expect(identityText("whatever", "unknown")).toBe("Unknown");
  expect(IDENTITY_MEANING.anonymous).toContain("no Authorization");
  // The headers the owner asked every request to carry are the application's: a request that carries only those is anonymous.
  expect(IDENTITY_MEANING.anonymous).toContain("the headers the owner asked every request to carry");
  expect(IDENTITY_MEANING.unknown).toContain("no account of the engagement owns");
  expect(Object.keys(CREDENTIALS_TEXT).sort()).toEqual(["different", "not_comparable", "not_observed", "same"]);
  expect(REQUEST_PARTS.map(part => PART_TEXT[part])).toEqual(["the method", "the address", "the headers", "the body", "a capture that is not whole"]);
});

test("a comparison gives no verdict, and says so", () => {
  const words = JSON.stringify(cases.cases.map(item => compareManifests(item.first, item.second))).toLowerCase();
  for (const word of ["vulnerable", "vulnerability", "exploit", "authorized", "unauthorized", "bypass", "idor", "bola", "proven", "confirmed", "secure"]) {
    expect(words).not.toContain(word);
  }
  expect(COMPARISON_NOTE).toContain("not a verdict");
  expect(COMPARISON_NOTE).toContain("public page is the same for everyone");
  expect(COMPARISON_NOTE).toContain("different credentials do not prove different people");
});
