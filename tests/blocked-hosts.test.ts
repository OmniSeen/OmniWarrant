import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { blockedHostRows } from "../web/src/pages/pentests/blocked-hosts";
import { Traffic } from "../web/src/pages/pentests/PentestRunPage";
import { scopeRuleOf } from "../src/harnesses/pentest/safeguards";
import type { PentestTraffic } from "../src/shared/pentest";

const SCOPE = "not in the engagement's scope";
const AZURE = "the name resolves to a private or reserved address: 168.63.129.16, the Azure wireserver (168.63.129.16). This address is never opened, not even for a host the engagement names itself.";

test("each blocked host comes with the reason the proxy gave for it, in the report's order", () => {
  const traffic: PentestTraffic = {
    requests_allowed: 40, requests_blocked_out_of_scope: 5,
    blocked_hosts: ["app.example.com", "evil.test"],
    blocked_reasons: { "app.example.com": [AZURE], "evil.test": [SCOPE] },
  };
  expect(blockedHostRows(traffic)).toEqual([
    { host: "app.example.com", reasons: [AZURE] },
    { host: "evil.test", reasons: [SCOPE] },
  ]);
});

test("a report written before reasons were kept still lists its blocked hosts, without a reason", () => {
  expect(blockedHostRows({ blocked_hosts: ["evil.test", "other.test"] })).toEqual([
    { host: "evil.test", reasons: [] }, { host: "other.test", reasons: [] },
  ]);
  // A host the proxy gave no reason for, next to one it did.
  expect(blockedHostRows({ blocked_hosts: ["a.test", "b.test"], blocked_reasons: { "b.test": [SCOPE] } })).toEqual([
    { host: "a.test", reasons: [] }, { host: "b.test", reasons: [SCOPE] },
  ]);
});

test("no traffic, or traffic that blocked nothing, gives no rows", () => {
  expect(blockedHostRows(undefined)).toEqual([]);
  expect(blockedHostRows({})).toEqual([]);
  expect(blockedHostRows({ requests_allowed: 3, blocked_hosts: [], blocked_reasons: {} })).toEqual([]);
  // Reasons for a host the report does not list as blocked are not shown on their own.
  expect(blockedHostRows({ blocked_hosts: [], blocked_reasons: { "ghost.test": [SCOPE] } })).toEqual([]);
});

test("a host listed twice is one row, and a reason repeated is shown once", () => {
  expect(blockedHostRows({ blocked_hosts: ["a.test", "a.test"], blocked_reasons: { "a.test": [SCOPE, SCOPE, AZURE] } })).toEqual([
    { host: "a.test", reasons: [SCOPE, AZURE] },
  ]);
});

test("the report is a file on disk: whatever is not text is left out and never breaks the page", () => {
  const traffic = {
    blocked_hosts: ["ok.test", "", "  ", 7, null, { host: "x" }, "also.test"],
    blocked_reasons: { "ok.test": [SCOPE, "", "  ", 3, null, ["nested"]], "also.test": "not a list" },
  } as unknown as PentestTraffic;
  expect(blockedHostRows(traffic)).toEqual([{ host: "ok.test", reasons: [SCOPE] }, { host: "also.test", reasons: [] }]);
  expect(blockedHostRows({ blocked_hosts: "ok.test", blocked_reasons: ["x"] } as unknown as PentestTraffic)).toEqual([]);
  expect(blockedHostRows({ blocked_hosts: ["a.test"], blocked_reasons: "text" } as unknown as PentestTraffic)).toEqual([{ host: "a.test", reasons: [] }]);
});

test("a host named like something every object has never reads what it does not own", () => {
  const traffic = JSON.parse('{"blocked_hosts":["__proto__","constructor","toString","a.test"],"blocked_reasons":{"a.test":["x"]}}') as PentestTraffic;
  expect(blockedHostRows(traffic)).toEqual([
    { host: "__proto__", reasons: [] }, { host: "constructor", reasons: [] }, { host: "toString", reasons: [] }, { host: "a.test", reasons: ["x"] },
  ]);
  const own = JSON.parse('{"blocked_hosts":["__proto__"],"blocked_reasons":{"__proto__":["its own reason"]}}') as PentestTraffic;
  expect(blockedHostRows(own)).toEqual([{ host: "__proto__", reasons: ["its own reason"] }]);
});

// The table itself, as the run page draws it.
const report = (traffic: PentestTraffic) => ({ findings: [], unproven: [], rejected: [], traffic });
const draw = (traffic: PentestTraffic) => renderToStaticMarkup(createElement(Traffic, { report: report(traffic) }));

test("the run page's traffic table names each blocked host with the reason beside it", () => {
  const html = draw({
    requests_allowed: 12, requests_blocked_out_of_scope: 3,
    blocked_hosts: ["app.example.com", "evil.test"],
    blocked_reasons: { "app.example.com": [AZURE], "evil.test": [SCOPE] },
  });
  expect(html).toContain("Blocked hosts");
  expect(html).toContain("<code>app.example.com</code>");
  expect(html).toContain("the Azure wireserver (168.63.129.16)");
  expect(html).toContain("This address is never opened, not even for a host the engagement names itself.");
  expect(html).toContain("<code>evil.test</code>");
  expect(html).toContain(">not in the engagement&#x27;s scope<");
  expect(html).toContain("12 allowed · 3 blocked");
  // The reason sits in the same entry as its host.
  expect(html).toMatch(/<li><code>evil\.test<\/code><span class="run-blocked-reason">not in the engagement&#x27;s scope<\/span><\/li>/);
});

test("a host with no recorded reason is still listed, and a run that blocked nothing has no such row", () => {
  const html = draw({ requests_allowed: 1, requests_blocked_out_of_scope: 1, blocked_hosts: ["old.test"] });
  expect(html).toContain("<li><code>old.test</code></li>");
  expect(draw({ requests_allowed: 4, requests_blocked_out_of_scope: 0, blocked_hosts: [], blocked_reasons: {} })).not.toContain("Blocked hosts");
});

test("a host name or a reason is shown as text, never as markup", () => {
  const html = draw({ blocked_hosts: ["<img src=x onerror=alert(1)>"], blocked_reasons: { "<img src=x onerror=alert(1)>": ["<script>alert(2)</script>"] } });
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
});

test("the Safeguards tab reads the proxy's reasons for an address as an internal-address refusal, and no reason as out of scope", () => {
  // The sentences the proxy writes (tests/test_egress_addresses.py pins the same words on the proxy's side).
  const internal = "the name now resolves to a private or reserved address: 192.168.1.1, a private network (192.168.0.0/16). A name may reach an internal address only when the engagement names it itself (or it is a local-only name) and it was internal from its first lookup.";
  const metadata = "the name resolves to a private or reserved address: 168.63.129.16, the Azure wireserver (168.63.129.16). This address is never opened, not even for a host the engagement names itself.";
  expect(scopeRuleOf(internal)).toBe("scope.internal-address");
  expect(scopeRuleOf(metadata)).toBe("scope.internal-address");
  expect(scopeRuleOf("the name does not resolve")).toBe("scope.unresolved");
  // A host outside the scope is logged without a reason, and the proxy keeps it that way.
  expect(scopeRuleOf("")).toBe("scope.out-of-scope");
});
