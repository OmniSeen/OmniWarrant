import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PentestRunActivity, PentestRunSafeguards, PentestSafeguardRefusal } from "../src/shared/pentest";
import { PostureBanner, SafeguardsTab } from "../web/src/pages/pentests/RunSafeguards";
import {
  MARKER_HEADER, REFUSAL_KINDS, RULE_LABELS, WIDE_SCOPE_ENTRIES, filterRefusals, missingRecords, outcomeText, postureOf, ruleLabel, totalRefusals, wideScope,
  type PostureInput,
} from "../web/src/pages/pentests/run-safeguards";
import { savedPentest } from "./pentest-fixture";

/**
 * The run's Safeguards tab: what it says about the safeguards a run was started under, the list of what they
 * refused, and the banner above the run. The tab only reads: these tests also check that nothing on it can
 * approve, retry or override a refusal.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");

const refusal = (extra: Partial<PentestSafeguardRefusal> = {}): PentestSafeguardRefusal => ({
  id: "command:0", kind: "command", at: "2026-12-13T10:00:12.000Z", count: 1, rule: "damage.sql", family: "sql",
  subject: "curl -s 'http://shop.test/?q=1;DROP TABLE users;--'", reason: "this engagement does not allow destructive tests (sql: DROP TABLE users)", stage: "testing", ...extra,
});
const scopeRefusal = (extra: Partial<PentestSafeguardRefusal> = {}): PentestSafeguardRefusal =>
  refusal({ id: "scope:0", kind: "scope", rule: "scope.out-of-scope", family: "scope", subject: "GET evil.example.net:80/steal", reason: "", count: 3, lastAt: "2026-12-13T10:02:00.000Z", stage: undefined, ...extra });
const approvalRefusal = (): PentestSafeguardRefusal =>
  refusal({ id: "approval:1", kind: "approval", rule: "approval.unavailable", family: "approval", subject: "psql -c 'vacuum full'", reason: "nobody can approve during an autonomous run" });

const guarded = (extra: Partial<PentestRunSafeguards> = {}): PentestRunSafeguards => ({
  records: { transcript: true, proxyLog: true }, counts: { scope: 3, command: 1, approval: 1 }, allowedRequests: 40,
  refusals: [scopeRefusal(), refusal(), approvalRefusal()], omitted: 0, ...extra,
});

/** What the run wrote about itself when it started (engagement.public.json, as the engine writes it). */
const recordedSetup = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  target_url: "https://staging.example.com", engagement_id: "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b", scope: ["staging.example.com"],
  authorization: { authorized_by: "Ana Martin", reference: "SOW-12" },
  rules: { destructive: false, scanners: true, accept_invalid_tls: false, max_requests_per_second: 5, notes: "" },
  ...extra,
});

const input = (extra: Partial<PostureInput> = {}): PostureInput => ({ engagementId: "pentest-id", live: false, setup: recordedSetup(), safeguards: guarded(), ...extra });
const fact = (posture: ReturnType<typeof postureOf>, key: string) => posture.facts.find(item => item.key === key)!;

/* ── The list ── */

test("the list can be narrowed by kind and by words in what was refused, the rule's meaning or the reason", () => {
  const list = [scopeRefusal(), refusal(), approvalRefusal()];
  expect(filterRefusals(list, { kind: "all", query: "" })).toHaveLength(3);
  expect(filterRefusals(list, { kind: "command", query: "" }).map(row => row.kind)).toEqual(["command"]);
  expect(filterRefusals(list, { kind: "all", query: "  EVIL.example " }).map(row => row.kind)).toEqual(["scope"]);
  // The words of a rule's meaning are searchable too, not only its code.
  expect(filterRefusals(list, { kind: "all", query: "drops, truncates" }).map(row => row.rule)).toEqual(["damage.sql"]);
  expect(filterRefusals(list, { kind: "all", query: "nobody can approve" }).map(row => row.kind)).toEqual(["approval"]);
  expect(filterRefusals(list, { kind: "scope", query: "vacuum" })).toEqual([]);
});

test("every rule the engine and the proxy write has a meaning, and one that is not known is left to its own name", () => {
  for (const rule of ["scope.out-of-scope", "scope.internal-address", "scope.unresolved", "scope.blocked", "damage.sql", "damage.store", "damage.system",
    "damage.removal", "damage.http-delete", "damage.opaque", "damage.app-files", "guard.error", "guard.unknown-answer", "guard.unclassified", "approval.unavailable"]) {
    expect(ruleLabel(rule)).not.toBe("");
  }
  expect(ruleLabel("damage.something-new")).toBe("");
  expect(REFUSAL_KINDS.map(item => item.kind)).toEqual(["scope", "command", "approval"]);
  expect(totalRefusals({ scope: 3, command: 1, approval: 2 })).toBe(6);
  expect(outcomeText("scope")).toContain("nothing was sent");
  expect(outcomeText("command")).toContain("was not run");
});

test("every rule the tab explains is one the engine or the proxy's reader still writes", () => {
  const engine = source("src/harnesses/pentest/engine/src/ph4/guardrails.py") + source("src/harnesses/pentest/engine/src/ph4/guard.py");
  const proxyReader = source("src/harnesses/pentest/safeguards.ts");
  expect(Object.keys(RULE_LABELS).length).toBeGreaterThan(10);
  for (const rule of Object.keys(RULE_LABELS)) {
    // A label for a rule that no longer exists would explain something that cannot happen.
    expect(rule.startsWith("scope.") ? proxyReader : engine, `${rule} is explained but nothing writes it`).toContain(`"${rule}`);
  }
});

test("a missing record is said so; a record that is there says nothing", () => {
  expect(missingRecords({ transcript: true, proxyLog: true }, false)).toEqual([]);
  expect(missingRecords({ transcript: true, proxyLog: false }, true)).toEqual([expect.stringContaining("when the run ends")]);
  expect(missingRecords({ transcript: true, proxyLog: false }, false)).toEqual([expect.stringContaining("kept no proxy log")]);
  expect(missingRecords({ transcript: false, proxyLog: false }, false)).toHaveLength(2);
  expect(missingRecords({ transcript: false, proxyLog: true }, true)).toEqual([expect.stringContaining("as soon as the run's trace can be read")]);
});

/* ── The posture ── */

test("a run recorded with a named authorizer, a narrow scope and the guard on has nothing to warn about", () => {
  const posture = postureOf(input());
  expect(posture.warnings).toEqual([]);
  expect(posture.facts.map(item => [item.key, item.state])).toEqual([
    ["authorization", "ok"], ["scope", "ok"], ["marker", "ok"], ["pace", "ok"], ["guard", "ok"], ["proxy", "ok"],
  ]);
  expect(fact(posture, "authorization").text).toBe("Confirmed by Ana Martin · SOW-12");
  expect(fact(posture, "scope")).toMatchObject({ text: "1 host", items: ["staging.example.com"], note: "Fixed when the run started." });
  expect(fact(posture, "marker").text).toBe(`${MARKER_HEADER}: 0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b`);
  expect(fact(posture, "pace").text).toBe("5 requests per second at most");
  expect(fact(posture, "guard").text).toBe("Non-destructive");
  expect(fact(posture, "proxy").text).toBe("40 requests allowed · 3 refused");
});

test("a record with nobody named as the authorizer raises the banner, and the run's own record wins over today's settings", () => {
  const posture = postureOf(input({ setup: recordedSetup({ authorization: { authorized_by: "  ", reference: "" } }), pentest: savedPentest() }));
  expect(posture.warnings.map(item => item.key)).toEqual(["authorization"]);
  expect(posture.warnings[0]!.text).toContain("this run");
  expect(fact(posture, "authorization")).toMatchObject({ state: "attention", text: "Not recorded" });
});

test("a pentest saved without its confirmation raises the banner for a run that recorded nothing", () => {
  const unconfirmed = { ...savedPentest(), authorization: { authorizedBy: "Ana Martin", reference: "" } } as unknown as ReturnType<typeof savedPentest>;
  const posture = postureOf(input({ setup: undefined, pentest: unconfirmed }));
  expect(posture.warnings.map(item => item.key)).toEqual(["authorization"]);
  // It is the pentest's settings that are read here, not the run's record, and the words say so.
  expect(posture.warnings[0]!.text).toBe("No authorization is recorded for this pentest: the confirmation that this target may be tested is missing.");
  expect(fact(posture, "authorization")).toMatchObject({ state: "attention", text: "Confirmation missing" });
  expect(fact(posture, "authorization").note).toContain("did not record its own");
  // Nobody named, even with the box ticked, is not an authorization either, and the words differ.
  const nobody = postureOf(input({ setup: undefined, pentest: { ...savedPentest(), authorization: { authorizedBy: "  ", reference: "", confirmed: true } } }));
  expect(nobody.warnings.map(item => item.key)).toEqual(["authorization"]);
  expect(nobody.warnings[0]!.text).toContain("nobody is named");
  expect(fact(nobody, "authorization")).toMatchObject({ state: "attention", text: "Not recorded" });
});

test("a wide scope raises the banner: a wildcard reaches every subdomain, and a long list is a lot of hosts", () => {
  expect(wideScope(["staging.example.com"])).toBe("");
  expect(wideScope(["*.example.com"])).toBe("any subdomain of example.com");
  expect(wideScope(["*.example.com", "*.example.com", "a.test:8080"])).toBe("any subdomain of example.com");
  expect(wideScope(["*.a.test", "*.b.test", "*.c.test", "*.d.test", "x.test"])).toBe("any subdomain of a.test, b.test, c.test and 1 more");
  const hosts = Array.from({ length: WIDE_SCOPE_ENTRIES + 1 }, (_, index) => `h${index}.example.com`);
  expect(wideScope(hosts.slice(0, WIDE_SCOPE_ENTRIES))).toBe("");
  expect(wideScope(hosts)).toBe(`${hosts.length} hosts`);

  const posture = postureOf(input({ setup: recordedSetup({ scope: ["*.example.com", "staging.example.com"] }) }));
  expect(posture.warnings).toEqual([{ key: "scope", text: "Wide scope: this run can reach any subdomain of example.com." }]);
  expect(fact(posture, "scope")).toMatchObject({ state: "attention", text: "2 hosts" });
});

test("destructive tests allowed by the owner are shown as the guard being off, and raise the banner", () => {
  const posture = postureOf(input({ setup: recordedSetup({ rules: { destructive: true, max_requests_per_second: 1 } }) }));
  expect(posture.warnings.map(item => item.key)).toEqual(["destructive"]);
  expect(fact(posture, "guard")).toMatchObject({ state: "attention", text: "Off: destructive tests are allowed" });
  // One request per second reads in the singular.
  expect(fact(posture, "pace").text).toBe("1 request per second at most");
});

test("a run keeps its scope: a pentest that changed since is said so, a default port does not count as a change", () => {
  const changed = postureOf(input({ pentest: { ...savedPentest(), scope: ["staging.example.com", "other.example.com"] } }));
  expect(fact(changed, "scope").note).toContain("has been changed since");
  expect(fact(changed, "scope").items).toEqual(["staging.example.com"]);
  const same = postureOf(input({ pentest: { ...savedPentest(), scope: ["STAGING.example.com:443"] } }));
  expect(fact(same, "scope").note).toBe("Fixed when the run started.");
});

test("what is not recorded reads as not recorded, never as in place, and raises no banner", () => {
  const posture = postureOf({ engagementId: "pentest-id", live: false });
  expect(posture.warnings).toEqual([]);
  expect(posture.facts.map(item => [item.key, item.state])).toEqual([
    ["authorization", "unknown"], ["scope", "unknown"], ["marker", "ok"], ["pace", "unknown"], ["guard", "unknown"], ["proxy", "unknown"],
  ]);
  expect(fact(posture, "proxy").text).toBe("No proxy log was kept for this run");
  expect(postureOf({ engagementId: "pentest-id", live: true }).facts.find(item => item.key === "proxy")!.text).toBe("Counted when the run ends");
});

test("a run still working is read from the pentest's settings and says that the run records them when it ends", () => {
  const posture = postureOf({ engagementId: "pentest-id", live: true, pentest: savedPentest() });
  expect(fact(posture, "authorization")).toMatchObject({ state: "ok", text: "Confirmed by Ana Martin" });
  expect(fact(posture, "authorization").note).toContain("the run records it when it ends");
  expect(fact(posture, "marker").text).toBe(`${MARKER_HEADER}: pentest-id`);
  expect(fact(posture, "pace").text).toBe("20 requests per second at most");
  expect(fact(posture, "scope").items).toEqual(["staging.example.com"]);
});

test("a record with the wrong types is read as far as it can be, and never throws", () => {
  const garbage = { authorization: "Ana", rules: [], scope: "everything", engagement_id: 5 } as Record<string, unknown>;
  const posture = postureOf(input({ setup: garbage }));
  expect(fact(posture, "authorization").state).toBe("attention");
  expect(fact(posture, "marker").text).toBe(`${MARKER_HEADER}: pentest-id`);
  expect(posture.warnings.map(item => item.key)).toEqual(["authorization"]);
  expect(() => postureOf(input({ setup: { scope: [1, null, "ok.example.com"], rules: { destructive: "yes", max_requests_per_second: "fast" } } }))).not.toThrow();
});

test("the header the tab names is the one the engine sets on every request", () => {
  expect(source("src/harnesses/pentest/engine/src/ph4/marker.py")).toContain(`HEADER = "${MARKER_HEADER}"`);
  expect(source("src/harnesses/pentest/engine/docker/egress_proxy.py")).toContain(`MARK = "${MARKER_HEADER}"`);
});

/* ── What the screen can do ── */

const activity = (safeguards: PentestRunSafeguards): PentestRunActivity => ({ available: true, trace: [], assets: [], mappingRequests: 0, safeguards, report: false });
const render = (safeguards: PentestRunSafeguards, live = false, extra: Partial<PostureInput> = {}) =>
  renderToStaticMarkup(createElement(SafeguardsTab, { activity: activity(safeguards), posture: postureOf(input({ safeguards, live, ...extra })), live }));

test("the tab shows each refusal with its kind, rule, host or command and number of times, and counts them", () => {
  const html = render(guarded());
  for (const text of ["Safeguards for this run", "Read only", "What was refused", "damage.sql", "scope.out-of-scope", "approval.unavailable",
    "GET evil.example.net:80/steal", "×3", "Out of scope", "Commands blocked", "Approvals refused"]) {
    expect(html).toContain(text);
  }
  // The total and each kind, as numbers under their labels.
  expect(html).toMatch(/Refused<\/span><span class="pentest-stat-value">5</);
  expect(html).toMatch(/Out of scope<\/span><span class="pentest-stat-value">3</);
  expect(html).toMatch(/Commands blocked<\/span><span class="pentest-stat-value">1</);
  expect(html).toMatch(/Approvals refused<\/span><span class="pentest-stat-value">1</);
  // The shell command is shown as the engine recorded it (HTML-escaped).
  expect(html).toContain("DROP TABLE users");
});

test("a run that refused nothing says so only when both records were read", () => {
  const clean = render(guarded({ counts: { scope: 0, command: 0, approval: 0 }, refusals: [] }));
  expect(clean).toContain("Nothing was refused in this run");
  const noProxyLog = render(guarded({ records: { transcript: true, proxyLog: false }, counts: { scope: 0, command: 0, approval: 0 }, refusals: [], allowedRequests: undefined }));
  expect(noProxyLog).not.toContain("Nothing was refused in this run");
  expect(noProxyLog).toContain("That does not mean nothing was refused.");
  expect(noProxyLog).toContain("kept no proxy log");
  // While the run works, the missing record is still to come.
  const working = render(guarded({ records: { transcript: true, proxyLog: false }, counts: { scope: 0, command: 0, approval: 0 }, refusals: [], allowedRequests: undefined }), true);
  expect(working).toContain("Nothing is listed yet.");
  expect(working).not.toContain("Nothing was refused in this run");
  // A count that was not read is a dash, not a zero.
  expect(noProxyLog).toMatch(/Out of scope<\/span><span class="pentest-stat-value">—</);
  expect(noProxyLog).toMatch(/Commands blocked<\/span><span class="pentest-stat-value">0</);
});

test("rows left out of the list are counted and said so", () => {
  const html = render(guarded({ omitted: 12 }));
  expect(html).toContain("12 older ones are counted above but not listed");
  expect(render(guarded({ omitted: 1 }))).toContain("1 older one is counted above but not listed");
});

test("nothing on the tab can approve, retry or override a refusal: it has no form, no request and no control but the filters", () => {
  const html = render(guarded({ refusals: Array.from({ length: 150 }, (_, index) => scopeRefusal({ id: `scope:${index}`, subject: `GET evil.example.net:80/${index}` })) }));
  expect(html).not.toContain("<form");
  expect(html).not.toContain("<a ");
  // The fields are the search box and the filter's own hidden field (the select keeps one for assistive technology).
  expect(html).not.toMatch(/<input(?![^>]*(?:type="search"|aria-hidden="true"))/);
  expect(html).not.toMatch(/<(?:textarea|select)\b/);
  // The only buttons are the filter's, the page-more button of a long list and (once there is one) the search's clear button.
  const buttons = [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/g)].map(match => match[0]);
  expect(buttons.length).toBeGreaterThan(0);
  for (const button of buttons) expect(button).toMatch(/aria-label="Kind of refusal"|Show \d+ more/);
  expect(html).not.toMatch(/allow anyway|override this|approve this|retry this|run it anyway/i);
  // And the code behind it holds no way to send anything.
  for (const path of ["web/src/pages/pentests/RunSafeguards.tsx", "web/src/pages/pentests/run-safeguards.ts"]) {
    const code = source(path);
    expect(code, `${path} reaches for the network`).not.toMatch(/\bfetch\(|\brequest\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|from "\.\.\/\.\.\/api"/);
    expect(code, `${path} holds a control that acts`).not.toMatch(/<Button\b|controls\/Button|<form\b|onSubmit|method:\s*"(?:POST|PUT|PATCH|DELETE)"/);
  }
});

test("the banner shows its warnings with a link to the tab, and nothing at all when there are none", () => {
  expect(renderToStaticMarkup(createElement(PostureBanner, { warnings: [] }))).toBe("");
  const html = renderToStaticMarkup(createElement(PostureBanner, {
    warnings: [{ key: "scope", text: "Wide scope: this run can reach any subdomain of example.com." }, { key: "destructive", text: "Destructive tests are allowed." }],
    href: "#/pentests/abc/runs/def/safeguards",
  }));
  expect(html).toContain('role="status"');
  expect(html).toContain("Wide scope: this run can reach any subdomain of example.com.");
  expect(html).toContain('<a class="run-posture-link" href="#/pentests/abc/runs/def/safeguards">See the safeguards</a>');
  expect(renderToStaticMarkup(createElement(PostureBanner, { warnings: [{ key: "scope", text: "Wide scope" }] }))).not.toContain("<a ");
});

test("the tab is one of the run's tabs, and reachable by its own address", () => {
  const routes = source("web/src/pages/pentests/routes.ts");
  expect(routes).toContain('["safeguards", "Safeguards"]');
  const page = source("web/src/pages/pentests/PentestRunPage.tsx");
  expect(page).toContain('tab === "safeguards"');
  expect(page).toContain("<PostureBanner");
  // The tab's styles are loaded with the rest of the pentest pages' styles.
  expect(source("web/src/pages/pentests/PentestsPage.tsx")).toContain('import "./run-safeguards.css"');
});
