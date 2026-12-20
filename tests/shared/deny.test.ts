import { expect, test } from "bun:test";
import cases from "../../src/harnesses/pentest/engine/tests/deny_cases.json";
import {
  MAX_DENY_RULES, denyError, denyMatch, denyMatchAddress, denyTarget, normalizeDeny, parseDenyList, parseDenyRule, splitDeny,
} from "../../src/shared/deny";

// The engine, the proxy's own copy and this file all run the same table (engine/tests/deny_cases.json and test_deny.py).

const stored = (typed: string) => {
  const parsed = parseDenyRule(typed);
  return parsed.error === undefined ? parsed.rule.text : `ERROR: ${parsed.error}`;
};
const rulesOf = (entries: string[]) => {
  const parsed = parseDenyList(entries);
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return parsed.rules;
};

test("every valid entry is stored in the one normalized form the engine stores", () => {
  const wrong = Object.entries(cases.valid).filter(([typed, normalized]) => stored(typed) !== normalized).map(([typed]) => `${JSON.stringify(typed)} -> ${stored(typed)}`);
  expect(wrong).toEqual([]);
  expect(Object.keys(cases.valid).length).toBeGreaterThan(40);
  // What is stored reads back as itself.
  for (const normalized of Object.values(cases.valid)) expect(stored(normalized)).toBe(normalized);
});

test("every invalid entry is refused with a sentence, and a list holding one is refused whole", () => {
  expect(cases.invalid.length).toBeGreaterThan(60);
  const accepted = cases.invalid.filter(entry => parseDenyRule(entry).error === undefined);
  expect(accepted).toEqual([]);
  for (const entry of cases.invalid) {
    const parsed = parseDenyRule(entry);
    expect(parsed.error).toBeString();
    // The dashboard server turns a message into a 400 when it says the entry can't be used or must be written differently.
    expect(parsed.error).toMatch(/can't |must /);
    expect(parseDenyList(["pay.example.com", entry]).error).toBe(parsed.error);
  }
});

test("every request is excluded or not the way the engine and the proxy decide", () => {
  const wrong = cases.matches.filter(item => (denyMatch(item.host, item.port, rulesOf(item.rules))?.text ?? null) !== item.by).map(item => `${item.rules} | ${item.host}:${item.port}`);
  expect(wrong).toEqual([]);
  expect(cases.matches.length).toBeGreaterThan(40);
});

test("the target of an engagement is checked the same way, and the error names the entry", () => {
  const wrong = cases.targets.filter(item => (denyTarget(item.url, rulesOf(item.rules))?.text ?? null) !== item.by).map(item => `${item.url} | ${item.rules}`);
  expect(wrong).toEqual([]);
  for (const item of cases.targets) {
    const message = denyError(item.url, item.rules);
    if (item.by) {
      expect(message).toContain(`(${item.by})`);
      expect(message).toContain("nothing could be tested");
      expect(message).toMatch(/must /);
    } else expect(message).toBeUndefined();
  }
});

test("a refusal says what is wrong with the entry and what to write instead", () => {
  const message = (entry: string) => parseDenyRule(entry).error!;
  expect(message("https://pay.example.com")).toContain("A path or a URL can't be excluded");
  expect(message("pay.example.com/admin")).toContain('"pay.example.com/admin"');
  expect(message("10.0.0.0/0")).toContain("would cover every address");
  expect(message("::/0")).toContain("would cover every address");
  expect(message("127.1")).toContain("complete address");
  expect(message("2130706433")).toContain("complete address");
  expect(message("pay.example.com:99999")).toContain("between 1 and 65535");
  expect(message("pay example")).toContain("one host");
  expect(message("a,b")).toContain("one host");
  expect(message("[example.com]")).toContain("brackets");
  expect(message("пример.рф")).toContain("punycode");
  expect(message("")).toContain("can't be empty");
  // An entry pasted at length is cut, not echoed whole.
  const long = message("x".repeat(5000));
  expect(long).toContain("x".repeat(70));
  expect(long).not.toContain("x".repeat(100));
});

test("the limits are the engine's: one label up to 63 characters, a name up to 253, an entry up to 300, a list up to 100", () => {
  expect(parseDenyRule(`${"a".repeat(63)}.example.com`).error).toBeUndefined();
  expect(parseDenyRule(`${"a".repeat(64)}.example.com`).error).toBeString();
  expect(parseDenyRule(Array(4).fill("a".repeat(63)).join(".")).error).toBeString();
  expect(parseDenyRule("a".repeat(301)).error).toBeString();
  expect(MAX_DENY_RULES).toBe(100);
  const many = (count: number) => Array.from({ length: count }, (_, index) => `h${index}.example.com`);
  expect(parseDenyList(many(100)).rules).toHaveLength(100);
  expect(parseDenyList(many(101)).error).toContain("more than 100 entries");
});

test("a list keeps each entry once, in the order written, and anything that is not a list of text is refused", () => {
  expect(normalizeDeny(["PAY.example.com", "10.0.0.0/8", "pay.example.com.", "10.9.9.9/8", "*.api.example.com"])).toEqual(["pay.example.com", "10.0.0.0/8", "*.api.example.com"]);
  expect(normalizeDeny(undefined)).toEqual([]);
  expect(normalizeDeny([])).toEqual([]);
  for (const value of ["pay.example.com", { host: "pay.example.com" }, 5, true]) expect(parseDenyList(value).error).toContain("must be a list");
  for (const entry of [null, 5, 1.5, true, ["pay.example.com"], { host: "x" }]) expect(parseDenyRule(entry).error).toContain("must be written as text");
  expect(() => normalizeDeny(["pay.example.com", "10.0.0.0/33"])).toThrow("address range");
});

test("splitting what a person types reads commas, spaces and line breaks", () => {
  expect(splitDeny("pay.example.com, 10.0.0.0/8\n*.billing.example.com  localhost:3000")).toEqual(["pay.example.com", "10.0.0.0/8", "*.billing.example.com", "localhost:3000"]);
  expect(splitDeny("  ,, ")).toEqual([]);
  expect(splitDeny("")).toEqual([]);
});

test("an address written another way is still the address that is excluded", () => {
  const rules = rulesOf(["10.0.0.0/8", "[2001:db8::1]"]);
  expect(denyMatchAddress("::ffff:10.1.2.3", 80, rules)?.text).toBe("10.0.0.0/8");
  expect(denyMatchAddress("[::ffff:a01:203]", 80, rules)?.text).toBe("10.0.0.0/8");
  expect(denyMatchAddress("64:ff9b::a01:203", 80, rules)?.text).toBe("10.0.0.0/8");
  expect(denyMatchAddress("2001:0db8:0:0:0:0:0:1", 80, rules)?.text).toBe("[2001:db8::1]");
  expect(denyMatchAddress("2001:DB8::1", 80, rules)?.text).toBe("[2001:db8::1]");
  expect(denyMatchAddress("11.0.0.1", 80, rules)).toBeUndefined();
  expect(denyMatchAddress("not an address", 80, rules)).toBeUndefined();
});

test("an exclusion beside the target leaves the target alone, and a list without exclusions is fine", () => {
  expect(denyError("https://app.example.com/", undefined)).toBeUndefined();
  expect(denyError("https://app.example.com/", [])).toBeUndefined();
  expect(denyError("https://app.example.com/", ["admin.app.example.com", "app.example.com:8443", "10.0.0.0/8"])).toBeUndefined();
  expect(denyError("not a url", ["pay.example.com"])).toBeUndefined();
  expect(denyError("https://app.example.com/", ["app.example.com"])).toContain("The target's host app.example.com is on the excluded list (app.example.com)");
  // An unreadable entry is the first thing to fix, before the target is looked at.
  expect(denyError("https://app.example.com/", ["app.example.com", "10.0.0.0/33"])).toContain("address range");
});

test("a zero is not mistaken for no address: 0.0.0.0 and :: are addresses like any other", () => {
  expect(stored("0.0.0.0")).toBe("0.0.0.0");
  expect(stored("::")).toBe("[::]");
  expect(denyMatchAddress("0.0.0.0", 80, rulesOf(["0.0.0.0"]))?.text).toBe("0.0.0.0");
  expect(denyMatchAddress("::", 80, rulesOf(["::"]))?.text).toBe("[::]");
  expect(denyMatchAddress("0.0.0.1", 80, rulesOf(["0.0.0.0/1"]))?.text).toBe("0.0.0.0/1");
});
