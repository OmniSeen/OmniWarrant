import { expect, test } from "bun:test";
import cases from "../../src/harnesses/pentest/engine/tests/scope_cases.json";
import publicSuffixes from "../../src/harnesses/pentest/engine/src/ph4/assets/public_suffixes.json";
import { engagementInputSchema, scopeError } from "../../src/shared/pentest";
import { broadWildcardError, wildcardBase, wildcardProblem, wildcardScopeError } from "../../src/shared/scope";

const entries = (record: Record<string, string>) => Object.entries(record);

test("every shared case is decided the same way the engine decides it", () => {
  // The engine runs this same table (engine/tests/test_scope.py); a difference between the two would show here or there.
  expect(entries(cases.refused).length).toBeGreaterThan(40);
  const wrong = entries(cases.refused).filter(([entry, kind]) => wildcardProblem(entry) !== kind).map(([entry]) => entry);
  expect(wrong).toEqual([]);
  const refusedAnyway = [...cases.passes, ...cases.not_wildcards].filter(entry => wildcardProblem(entry) !== undefined || wildcardScopeError(entry) !== undefined);
  expect(refusedAnyway).toEqual([]);
  for (const [entry] of entries(cases.refused)) expect(wildcardScopeError(entry)).toBeString();
});

test("a wildcard on a top-level domain or a public suffix is refused, and says what to write instead", () => {
  const tld = wildcardScopeError("*.com")!;
  expect(tld).toContain('"*.com"');
  expect(tld).toContain("every site under .com");
  expect(tld).toContain("*.example.com");
  const suffix = wildcardScopeError("*.co.uk")!;
  expect(suffix).toContain("every site under co.uk");
  expect(suffix).toContain("many different owners");
  expect(suffix).toContain("*.example.co.uk");
  expect(wildcardScopeError("*.github.io")).toContain("*.example.github.io");
  expect(wildcardScopeError("*.10.0.0.1")).toContain("not an address");
  expect(wildcardScopeError("*..com")).toContain("not a valid wildcard");
  // An entry pasted at length is cut, not echoed whole.
  const long = wildcardScopeError(`*.${"a".repeat(5000)}!`)!;
  expect(long).toContain("a".repeat(70));
  expect(long).not.toContain("a".repeat(100));
});

test("the dashboard server turns these messages into a 400, because each says it can't be used or must be written differently", () => {
  // src/server/index.ts reads the status from words in the message; without one of these a refusal would show as a server fault.
  for (const [entry] of entries(cases.refused)) expect(wildcardScopeError(entry)).toMatch(/can't |must /);
});

test("the name behind the wildcard is read without its port, trailing dots or case", () => {
  expect(wildcardBase("*.Example.COM.:8443")).toBe("example.com");
  expect(wildcardBase("  *.co.uk  ")).toBe("co.uk");
  expect(wildcardBase("example.com")).toBeUndefined();
  expect(wildcardBase("*")).toBeUndefined();
});

test("scopeError refuses a broad wildcard before anything else, even when it would contain the target", () => {
  // *.com used to pass: it contains app.example.com, and the proxy would have let all of .com through.
  expect(scopeError("https://app.example.com", ["*.com"])).toContain("every site under .com");
  expect(scopeError("https://app.example.co.uk", ["*.co.uk"])).toContain("every site under co.uk");
  expect(scopeError("https://app.example.com", ["app.example.com", "*.herokuapp.com"])).toContain("every site under herokuapp.com");
  expect(scopeError("https://app.example.com", ["app.example.com", "*.com:443"])).toContain("every site under .com");
  // Before the target is looked at: the wildcard is the first thing to fix.
  expect(scopeError("https://other.org", ["*.com"])).toContain("every site under .com");
});

test("scopeError keeps its other answers", () => {
  expect(scopeError("https://app.example.com", [])).toBeUndefined();
  expect(scopeError("https://app.example.com", ["app.example.com"])).toBeUndefined();
  expect(scopeError("https://app.example.com", ["app.example.com", "*.example.com"])).toBeUndefined();
  expect(scopeError("https://shop.example.com", ["*.example.com"])).toBeUndefined();
  expect(scopeError("https://app.example.co.uk", ["*.example.co.uk"])).toBeUndefined();
  expect(scopeError("https://app.example.com", ["other.example.com"])).toBe("The target's host must be inside the scope.");
  expect(scopeError("not a url", ["app.example.com"])).toBe("The target must be an http or https URL.");
});

test("broadWildcardError reports the first entry that is too broad, and none for a list that is fine", () => {
  expect(broadWildcardError(["app.example.com", "*.example.com"])).toBeUndefined();
  expect(broadWildcardError([])).toBeUndefined();
  expect(broadWildcardError(["app.example.com", "*.com", "*.co.uk"])).toContain('"*.com"');
});

test("the screens build the entry they check the way they will save it", () => {
  // New pentest: a target and its subdomains become `host` and `*.host`. Targets tab: the same, with a port dropped from the wildcard.
  expect(broadWildcardError(["co.uk", "*.co.uk"])).toContain("every site under co.uk");
  expect(broadWildcardError(["example.co.uk", "*.example.co.uk"])).toBeUndefined();
  expect(broadWildcardError(["github.io:443", "*.github.io"])).toContain("every site under github.io");
  expect(wildcardScopeError("*.myapp.herokuapp.com")).toBeUndefined();
  expect(wildcardScopeError("*.herokuapp.com")).toBeString();
});

test("the schema still takes wildcard entries; the check that refuses them is scopeError", () => {
  const base = { name: "Staging", targetUrl: "https://app.example.com", authorization: { authorizedBy: "Jordan", reference: "", confirmed: true as const } };
  expect(engagementInputSchema.parse({ ...base, scope: ["app.example.com", "*.example.com"] }).scope).toEqual(["app.example.com", "*.example.com"]);
  expect(engagementInputSchema.parse({ ...base, scope: ["*.com"] }).scope).toEqual(["*.com"]);
  expect(scopeError(base.targetUrl, ["*.com"])).toBeString();
});

test("the list holds clean, distinct names with two or more labels, and is the one the engine reads", () => {
  // A family is a few patterns filled in with each of its values: the names every customer of a cloud region (or of a blogging platform) shares.
  const families = publicSuffixes.families.flatMap(family => family.patterns.flatMap(pattern => family.values.map(value => pattern.replace("{}", value))));
  const names = [...publicSuffixes.registries, ...publicSuffixes.platforms, ...families];
  expect(new Set(names).size).toBe(names.length);
  expect(publicSuffixes.registries.length).toBeGreaterThan(100);
  expect(publicSuffixes.platforms.length).toBeGreaterThan(20);
  expect(families.length).toBeGreaterThan(100);
  expect(publicSuffixes.families.filter(family => !family.patterns.length || !family.values.length || family.patterns.some(pattern => !pattern.includes("{}")))).toEqual([]);
  expect(names.filter(name => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name))).toEqual([]);
  for (const known of ["co.uk", "com.au", "co.jp", "com.br", "co.in", "github.io", "herokuapp.com", "amazonaws.com",
    "us-east-1.amazonaws.com", "s3.us-east-1.amazonaws.com", "us-east-1.elb.amazonaws.com", "com.ru", "com.cy", "blogspot.co.uk"]) expect(names).toContain(known);
  // Every top-level domain is refused by rule, so none is listed.
  for (const tld of ["com", "org", "net", "io", "dev", "app", "uk", "au", "xn--p1ai", "localhost", "internal"]) expect(wildcardProblem(`*.${tld}`)).toBe("tld");
});

test("the list is partial and says so: a public suffix that is not on it still passes", () => {
  expect(wildcardProblem("*.sch.uk")).toBeUndefined();
  expect(publicSuffixes.note).toContain("partial");
  expect(publicSuffixes.note).toContain("not a copy of the Public Suffix List");
});
