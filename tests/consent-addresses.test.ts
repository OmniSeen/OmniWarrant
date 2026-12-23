import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkConsent, runApproval } from "../src/core/chat-consent";
import { dashboardApproval } from "../src/core/run-consent";
import { LocalWorkspace } from "../src/core/workspace";
import { Docker } from "../src/harnesses/pentest/docker";
import type { HarnessLauncher, LaunchOptions } from "../src/harnesses/pentest/runner";
import { mergeTraffic } from "../src/harnesses/pentest/traffic";
import { startDashboard } from "../src/server";
import { chatDecisionSchema, type ChatAction } from "../src/shared/chat";
import { plannedRow, plannedRows, withAnswers, type AddressTable } from "../src/shared/pentest-addresses";
import { runRequestSchema } from "../src/shared/pentest-consent";
import { consentGiven } from "../web/src/chat-consent";
import { addressDriftRows } from "../web/src/pages/pentests/address-drift";
import { canLookUp, lookupBody, lookupLabel, openingLookup, shownRows, tableToKeep, type LookupState } from "../web/src/pages/pentests/consent-addresses";
import { approvalRow } from "../web/src/pages/pentests/run-approvals";
import { consentAnswer, runRequestBody } from "../web/src/pages/pentests/run-consent";
import { savedPentest } from "./pentest-fixture";

/**
 * The consent dialog can show where each host points, and the run keeps what the person saw (S25). The first part is the dialog's
 * rules without a screen (the pages are not rendered by the suite); the second is what the server keeps and passes on; the third is the
 * API, a real server on loopback with a fake engine and a fake resolver, so nothing here looks a name up or starts a container.
 */

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const AT = "2026-12-20T12:00:00.000Z";
const TARGETS = ["staging.example.com", "api.staging.example.com:8443", "10.0.0.5", "*.cdn.example.com"];
const looked = (targets: readonly string[] = TARGETS): AddressTable => ({
  at: AT,
  rows: withAnswers(plannedRows(targets), new Map([
    ["staging.example.com", { state: "resolved" as const, addresses: ["93.184.216.34"] }],
    ["api.staging.example.com", { state: "unresolved" as const }],
  ])),
});

describe("the dialog's table", () => {
  test("it opens with nothing looked up: the rows that need no lookup are known, every name waits for the person's button", () => {
    const state = openingLookup();
    expect(state).toEqual({ status: "idle" });
    const rows = shownRows(TARGETS, state);
    expect(rows.map(row => [row.target, row.state])).toEqual([["staging.example.com", "pending"], ["api.staging.example.com:8443", "pending"], ["10.0.0.5", "literal"], ["*.cdn.example.com", "wildcard"]]);
    expect(canLookUp(TARGETS, state)).toBe(true);
    expect(lookupLabel(state)).toBe("Look up addresses");
  });

  test("a dialog whose hosts need no lookup offers none", () => {
    expect(canLookUp(["10.0.0.5", "localhost:3000", "*.example.com"], openingLookup())).toBe(false);
    expect(canLookUp([], openingLookup())).toBe(false);
  });

  test("while it waits there is nothing to press again, and the answer's rows replace the waiting ones", () => {
    expect(canLookUp(TARGETS, { status: "looking" })).toBe(false);
    expect(lookupLabel({ status: "looking" })).toBe("Looking up…");
    const done: LookupState = { status: "done", table: looked() };
    expect(shownRows(TARGETS, done).map(row => row.state)).toEqual(["resolved", "unresolved", "literal", "wildcard"]);
    // Everything was answered, so there is nothing more to ask; a lookup that failed can be asked again.
    expect(canLookUp(TARGETS, done)).toBe(false);
    expect(lookupLabel(done)).toBe("Look up again");
    const failed = { status: "done" as const, table: { at: AT, rows: withAnswers(plannedRows(TARGETS), new Map([["staging.example.com", { state: "failed" as const }]])) } };
    expect(canLookUp(TARGETS, failed)).toBe(true);
    expect(canLookUp(TARGETS, { status: "failed", message: "The local dashboard did not respond in time." })).toBe(true);
  });

  test("a row for a name that is not one (a typo that is not even a host) is never offered a lookup again", () => {
    const targets = ["not a host"];
    expect(canLookUp(targets, { status: "done", table: { at: AT, rows: plannedRows(targets) } })).toBe(false);
  });

  test("the table is kept only when it covers exactly the hosts the dialog lists, in its order", () => {
    const table = looked();
    expect(tableToKeep(TARGETS, { status: "done", table })).toBe(table);
    for (const other of [[...TARGETS].reverse(), TARGETS.slice(1), [...TARGETS, "extra.example.com"], ["other.example.com"]]) {
      expect(tableToKeep(other, { status: "done", table })).toBeUndefined();
      // Hosts that changed under a table: what it shows is what the hosts need, not what an older list had.
      expect(shownRows(other, { status: "done", table }).map(row => row.target)).toEqual(other);
    }
    for (const state of [openingLookup(), { status: "looking" } as const, { status: "failed", message: "x" } as const]) expect(tableToKeep(TARGETS, state)).toBeUndefined();
  });

  test("the request that asks for a lookup carries the hosts the dialog lists, and nothing else", () => {
    expect(JSON.parse(lookupBody(TARGETS))).toEqual({ targets: TARGETS });
  });
});

describe("what the dialog's answer carries", () => {
  const hosts = ["staging.example.com"];

  test("nothing is added for a table nobody asked for, so the answer is what it always was", () => {
    const answer = consentAnswer({ agreed: true, authorizedBy: " Ana Martin " }, hosts);
    expect(answer).toEqual({ authorizedBy: "Ana Martin", targets: hosts });
    expect("addresses" in answer).toBe(false);
    expect(JSON.parse(runRequestBody(answer))).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets: hosts } });
    expect("addresses" in consentGiven(answer)).toBe(false);
  });

  test("the table the person was shown goes with the answer, to a run and to a card, in the exact form the server accepts", () => {
    const table = looked(hosts);
    const answer = consentAnswer({ agreed: true, authorizedBy: "Ana Martin" }, hosts, [], table);
    expect(answer.addresses).toBe(table);
    const body = JSON.parse(runRequestBody(answer)) as unknown;
    expect(body).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets: hosts, addresses: table } });
    expect(runRequestSchema.safeParse(body).success).toBe(true);
    expect(chatDecisionSchema.safeParse({ decision: "run", consent: consentGiven(answer) }).success).toBe(true);
  });

  test("a table that is not in the exact form is refused whole, with the answer it came in", () => {
    const table = looked(hosts);
    const consent = { agreed: true, authorizedBy: "Ana Martin", targets: hosts };
    for (const addresses of [{ ...table, extra: 1 }, { at: AT }, { rows: table.rows }, { at: AT, rows: [{ ...table.rows[0]!, state: "trusted" }] }, "none", 7]) {
      expect(runRequestSchema.safeParse({ consent: { ...consent, addresses } }).success).toBe(false);
      expect(chatDecisionSchema.safeParse({ decision: "run", consent: { ...consent, addresses } }).success).toBe(false);
    }
  });

  test("the dialog looks nothing up by itself: its only lookup is the one its button starts", async () => {
    const source = (await readFile(join(import.meta.dir, "../web/src/pages/pentests/PentestConsent.tsx"), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
    // The request is made in one place, and that place is called from the button's click only, never from an effect or on rendering.
    expect(source.match(/\/pentests\/addresses/g)).toHaveLength(1);
    expect(source.match(/\blookUp\(/g)).toHaveLength(2);
    expect(source).toMatch(/onClick=\{\(\) => \{ void lookUp\(\); \}\}/);
    for (const effect of source.matchAll(/use(?:Layout)?Effect\(([\s\S]*?)\n/g)) expect(effect[1]).not.toContain("lookUp");
    expect(source).not.toMatch(/useEffect/);
  });
});

describe("what the server keeps of the table", () => {
  const pentest = savedPentest({ scope: TARGETS });
  const consent = { agreed: true as const, authorizedBy: "Ana Martin", targets: TARGETS };

  test("a consent without a table keeps none, and one with a table keeps the table, judged again", () => {
    expect(dashboardApproval(consent, "start", pentest, NOW)).toMatchObject({ ok: true });
    expect("addresses" in (dashboardApproval(consent, "start", pentest, NOW) as { approval: object }).approval).toBe(false);
    const table = looked();
    // The client claims the address is public and that another host was looked up; the record has the truth the server can work out.
    const lying: AddressTable = { at: AT, rows: [
      { ...table.rows[0]!, addresses: [{ address: "10.0.0.5", kind: "public" }] },
      ...table.rows.slice(1),
      { target: "evil.example.com", host: "evil.example.com", state: "resolved", addresses: [{ address: "93.184.216.34", kind: "public" }] },
    ] };
    const checked = dashboardApproval({ ...consent, addresses: lying }, "start", pentest, NOW);
    if (!checked.ok) throw new Error(checked.message);
    expect(checked.approval.addresses?.rows.map(row => row.target)).toEqual(TARGETS);
    expect(checked.approval.addresses?.rows[0]).toMatchObject({ state: "resolved", addresses: [{ address: "10.0.0.5", kind: "internal" }] });
    expect(checked.approval.addresses?.at).toBe(AT);
  });

  test("a table with a time that is not a time gets the server's own", () => {
    const checked = dashboardApproval({ ...consent, addresses: { ...looked(), at: "whenever" } }, "start", pentest, NOW);
    expect(checked).toMatchObject({ ok: true, approval: { addresses: { at: AT } } });
  });

  test("an answer from the Assistant keeps the table the same way, and the card's run record has it", () => {
    const action: ChatAction = {
      id: "card-1", tool: "start_pentest_run", title: "Start", detail: [], payload: {}, state: "pending",
      consent: { kind: "start", targets: TARGETS, authorizedBy: "Jordan Lee", reference: "SOW-12" }, expiresAt: new Date(NOW + 600_000).toISOString(),
    };
    const checked = checkConsent(action, { agreed: true, targets: TARGETS, authorizedBy: "Jordan Lee", addresses: looked() }, "chat-1", NOW);
    if (!checked.ok || !checked.consent) throw new Error("the answer was refused");
    expect(checked.consent.addresses?.rows.map(row => row.state)).toEqual(["resolved", "unresolved", "literal", "wildcard"]);
    expect(runApproval(checked.consent, "start")).toMatchObject({ via: "assistant", addresses: { at: AT } });
    const without = checkConsent(action, { agreed: true, targets: TARGETS, authorizedBy: "Jordan Lee" }, "chat-1", NOW);
    if (!without.ok || !without.consent) throw new Error("the answer was refused");
    expect("addresses" in without.consent).toBe(false);
    expect("addresses" in runApproval(without.consent, "start")).toBe(false);
  });

  test("a run's setup says where each host pointed when the person confirmed, and says nothing more when nothing was looked up", () => {
    const approval = { via: "dashboard" as const, action: "start" as const, at: AT, authorizedBy: "Ana Martin", reference: "", targets: TARGETS };
    const plain = approvalRow(approval, () => "then")[1];
    expect(plain).toBe("Start confirmed then for staging.example.com, api.staging.example.com:8443, 10.0.0.5, *.cdn.example.com, authorized by Ana Martin.");
    const shown = approvalRow({ ...approval, addresses: looked() }, () => "then")[1];
    expect(shown.startsWith(plain)).toBe(true);
    expect(shown).toContain("Addresses when confirmed: staging.example.com → 93.184.216.34 (public); api.staging.example.com:8443 → does not resolve; 10.0.0.5 → 10.0.0.5 (internal);");
  });

  test("a run's setup does not say that no name under a wildcard on a local-only suffix can reach an internal address, which the proxy allows", () => {
    const targets = ["*.corp.internal", "*.cdn.example.com"];
    const approval = { via: "dashboard" as const, action: "start" as const, at: AT, authorizedBy: "Ana Martin", reference: "", targets, addresses: { at: AT, rows: plannedRows(targets) } };
    const shown = approvalRow(approval, () => "then")[1];
    expect(shown).toContain("*.corp.internal → every name under it is judged when the test reaches it, and because names ending in .internal are local-only, one that points at a private network or this computer can be reached;");
    expect(shown).toContain("*.cdn.example.com → every name under it is judged when the test reaches it, and none can reach an internal address.");
    expect(shown.match(/none can reach/g)).toHaveLength(1);
  });
});

describe("the report's changes of address", () => {
  const drift = (host: string, outcome: "allowed" | "refused", consented: string[], now: string[]) => ({ host, outcome, consented, now });

  test("a run that was resumed has the changes of both parts, once for each host and outcome", () => {
    const earlier = { requests_allowed: 4, address_drift: [drift("a.example.com", "allowed", ["93.184.216.34"], ["104.18.32.47"]), drift("b.example.com", "refused", ["93.184.216.35"], ["10.0.0.5"])] };
    const continued = { requests_allowed: 2, address_drift: [drift("a.example.com", "allowed", ["93.184.216.36"], ["104.18.32.47", "104.18.32.48"]), drift("c.example.com", "allowed", ["93.184.216.37"], ["104.18.32.49"])] };
    expect(mergeTraffic(earlier, continued).address_drift).toEqual([
      drift("a.example.com", "allowed", ["93.184.216.34", "93.184.216.36"], ["104.18.32.47", "104.18.32.48"]),
      drift("b.example.com", "refused", ["93.184.216.35"], ["10.0.0.5"]),
      drift("c.example.com", "allowed", ["93.184.216.37"], ["104.18.32.49"]),
    ]);
  });

  test("a change to internal addresses in either part is the one the merged row says", () => {
    const earlier = { address_drift: [{ ...drift("lan.example.com", "allowed", ["192.168.1.20"], ["192.168.1.21"]), kind: "internal" }, { ...drift("a.example.com", "allowed", ["93.184.216.34"], ["104.18.32.47"]), kind: "public" }] };
    const continued = { address_drift: [{ ...drift("lan.example.com", "allowed", ["192.168.1.20"], ["192.168.1.22"]), kind: "public" }, { ...drift("a.example.com", "allowed", ["93.184.216.34"], ["10.0.0.5"]), kind: "internal" }, { ...drift("b.example.com", "refused", ["93.184.216.35"], ["10.0.0.5"]), kind: "internal" }] };
    const merged = mergeTraffic(earlier, continued).address_drift!;
    expect(merged.map(row => [row.host, row.outcome, row.kind])).toEqual([["lan.example.com", "allowed", "internal"], ["a.example.com", "allowed", "internal"], ["b.example.com", "refused", undefined]]);
  });

  test("no changes is no key, and a report on disk that is not what the engine writes is read for what it is", () => {
    expect(mergeTraffic({ requests_allowed: 1 }, { requests_allowed: 1 })).not.toHaveProperty("address_drift");
    const odd = { address_drift: [null, 5, "x", { host: 7, outcome: "allowed" }, { host: "a.example.com", outcome: "maybe", now: ["1.2.3.4"] }, drift("ok.example.com", "allowed", ["93.184.216.34", 5 as never], ["104.18.32.47", null as never])] };
    expect(mergeTraffic(odd, undefined).address_drift).toEqual([drift("ok.example.com", "allowed", ["93.184.216.34"], ["104.18.32.47"])]);
    expect(mergeTraffic({ address_drift: "no" }, [])).not.toHaveProperty("address_drift");
  });

  test("the run page says what changed and what the proxy did, in words, and skips what it cannot read", () => {
    const rows = addressDriftRows({ address_drift: [
      drift("a.example.com", "allowed", ["93.184.216.34"], ["104.18.32.47"]),
      drift("b.example.com", "refused", ["93.184.216.35"], ["10.0.0.5"]),
      drift("c.example.com", "allowed", [], ["104.18.32.49"]),
      drift("d.example.com", "allowed", ["93.184.216.36"], []),
      { host: "", outcome: "allowed", consented: [], now: ["1.2.3.4"] }, null as never, { host: "e.example.com", outcome: "other" as never, consented: [], now: ["1.2.3.4"] },
    ] });
    expect(rows.map(row => [row.host, row.outcome])).toEqual([["a.example.com", "allowed"], ["b.example.com", "refused"], ["c.example.com", "allowed"]]);
    expect(rows[0]!.text).toBe("was 93.184.216.34 when you confirmed, now answers 104.18.32.47: public, so the test went on.");
    expect(rows[1]!.text).toBe("was 93.184.216.35 when you confirmed, now answers 10.0.0.5: refused, because that is not where it pointed when you confirmed.");
    expect(rows[2]!.text).toContain("had no address on record when you confirmed");
    // A name that was already an internal host and now answers another internal address is let through, and the page says it is internal.
    const [lan] = addressDriftRows({ address_drift: [{ ...drift("lan.example.com", "allowed", ["192.168.1.20"], ["192.168.1.21"]), kind: "internal" }] });
    expect(lan!.text).toBe("was 192.168.1.20 when you confirmed, now answers 192.168.1.21: also internal, so the test went on.");
    expect(new Set(rows.map(row => row.key)).size).toBe(rows.length);
    expect(addressDriftRows(undefined)).toEqual([]);
    expect(addressDriftRows({})).toEqual([]);
    expect(addressDriftRows({ address_drift: "x" as never })).toEqual([]);
  });
});

/* The API: a real server on loopback, a fake engine and a fake resolver ---------------------------------------------- */

const directories: string[] = [];
const workspaces: LocalWorkspace[] = [];
const servers: Bun.Server<void>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  await Promise.all(workspaces.splice(0).map(workspace => workspace.shutdown()));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

async function until(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error("Timed out waiting.");
}

async function fixture(answers: Record<string, string[]> = {}) {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-addresses-"));
  directories.push(home);
  const launched: LaunchOptions[] = [];
  const asked: string[] = [];
  // A fake engine that works until it is stopped: no model and no container. A fake resolver that records what it is asked.
  const launcher: HarnessLauncher = options => {
    launched.push(options);
    let release = () => {};
    const done = new Promise<number>(resolve => { release = () => resolve(130); });
    return { done, stop: () => release() };
  };
  const workspace = new LocalWorkspace({
    home,
    lookup: async host => { asked.push(host); return answers[host] ?? []; },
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
  const send = (path: string, method: string, value?: unknown, extra: Record<string, string> = {}) => fetch(`${url}${path}`, { method, headers: { ...headers, ...extra }, body: value === undefined ? undefined : JSON.stringify(value) });
  async function pentest(scope: string[] = ["staging.example.com", "10.0.0.5"]) {
    const created = await send("/api/pentests", "POST", { name: "Shop", targetUrl: "https://staging.example.com", scope, authorization: { authorizedBy: "Ana Martin", reference: "SOW-12", confirmed: true } });
    expect(created.status).toBe(201);
    return ((await created.json()) as { pentest: { id: string } }).pentest;
  }
  return { home, url, launched, asked, workspace, send, pentest };
}
const lookupOf = async (response: Response) => ((await response.json()) as { addresses: AddressTable }).addresses;

describe("the lookup the dialog's button asks for", () => {
  test("it answers for the hosts the dialog lists, asks this computer's resolver for the names only, and records each ask", async () => {
    const app = await fixture({ "staging.example.com": ["93.184.216.34", "10.0.0.5"] });
    const response = await app.send("/api/pentests/addresses", "POST", { targets: ["staging.example.com:443", "10.0.0.5", "*.cdn.example.com", "localhost:3000", "gone.example.com"] });
    expect(response.status).toBe(200);
    const table = await lookupOf(response);
    expect(table.rows.map(row => [row.target, row.state])).toEqual([["staging.example.com:443", "resolved"], ["10.0.0.5", "literal"], ["*.cdn.example.com", "wildcard"], ["localhost:3000", "local"], ["gone.example.com", "unresolved"]]);
    expect(table.rows[0]!.addresses).toEqual([{ address: "93.184.216.34", kind: "public" }, { address: "10.0.0.5", kind: "internal" }]);
    expect(app.asked.sort()).toEqual(["gone.example.com", "staging.example.com"]);
    // On the Privacy screen: the name and how it ended, under its own reason. What the resolver answered is not there.
    const privacy = await app.workspace.privacy();
    expect(privacy.totals.map(total => [total.host, total.reason, total.via, total.calls]).sort()).toEqual([["gone.example.com", "target-lookup", "app", 1], ["staging.example.com", "target-lookup", "app", 1]]);
    expect(JSON.stringify(privacy)).not.toContain("93.184.216.34");
  });

  test("strict offline mode refuses it: the resolver is never asked, the rows say so, and the refusal is recorded", async () => {
    const app = await fixture({ "staging.example.com": ["93.184.216.34"] });
    await app.workspace.updateSettings({ strictOffline: true });
    const table = await lookupOf(await app.send("/api/pentests/addresses", "POST", { targets: ["staging.example.com", "10.0.0.5"] }));
    expect(table.rows.map(row => row.state)).toEqual(["refused", "literal"]);
    expect(app.asked).toEqual([]);
    const privacy = await app.workspace.privacy();
    expect(privacy.totals).toMatchObject([{ host: "staging.example.com", reason: "target-lookup", calls: 0, refused: 1 }]);
    // The test itself is not held back by it: a run still starts.
    const { id } = await app.pentest();
    const started = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com", "10.0.0.5"], addresses: table } });
    expect(started.status).toBe(202);
  });

  test("only the dashboard's own POST reaches it, with the hosts in their exact form", async () => {
    const app = await fixture();
    expect((await app.send("/api/pentests/addresses", "GET")).status).toBe(405);
    expect((await app.send("/api/pentests/addresses", "PATCH", { targets: ["a.example.com"] })).status).toBe(405);
    expect((await fetch(`${app.url}/api/pentests/addresses`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targets: ["a.example.com"] }) })).status).toBe(403);
    expect((await fetch(`${app.url}/api/pentests/addresses`, { method: "POST", headers: { "X-OmniWarrant-Client": "dashboard" }, body: JSON.stringify({ targets: ["a.example.com"] }) })).status).toBe(403);
    expect((await app.send("/api/pentests/addresses", "POST", { targets: ["a.example.com"] }, { Origin: "https://evil.example.net" })).status).toBe(403);
    for (const bad of [{}, { targets: [] }, { targets: [1] }, { targets: ["x".repeat(301)] }, { targets: ["a.example.com"], extra: true }, { targets: Array.from({ length: 101 }, (_, index) => `h${index}.example.com`) }]) {
      expect({ bad, status: (await app.send("/api/pentests/addresses", "POST", bad)).status }).toEqual({ bad, status: 400 });
    }
    expect(app.asked).toEqual([]);
  });

  test("nothing is looked up by itself: creating a pentest, starting a run and resuming it ask no resolver, and a new workspace has asked none", async () => {
    const app = await fixture({ "staging.example.com": ["93.184.216.34"] });
    expect(await app.workspace.privacy()).toMatchObject({ totals: [], recent: [] });
    const { id } = await app.pentest();
    const consent = { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com", "10.0.0.5"] };
    const started = await app.send(`/api/pentests/${id}/runs`, "POST", { consent });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { id: string } };
    await until(() => app.launched.length === 1);
    await app.send(`/api/pentests/${id}/runs/${run.id}/cancel`, "POST", {});
    await until(async () => (await app.workspace.pentests.runs(id))[0]!.state === "cancelled");
    expect((await app.send(`/api/pentests/${id}/runs/${run.id}/resume`, "POST", { consent })).status).toBe(202);
    await until(() => app.launched.length === 2);
    expect(app.asked).toEqual([]);
    // What a run records is the hand-over to the model; no name was ever sent to a resolver.
    const privacy = await app.workspace.privacy();
    expect([...privacy.totals, ...privacy.recent].filter(item => item.reason === "target-lookup")).toEqual([]);
  });
});

describe("a run keeps the table the person saw and the engine hears only what it must", () => {
  const consentWith = (addresses?: AddressTable, over: Record<string, unknown> = {}) => ({ agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com", "10.0.0.5"], ...(addresses ? { addresses } : {}), ...over });
  const shown = (): AddressTable => ({ at: AT, rows: withAnswers(plannedRows(["staging.example.com", "10.0.0.5"]), new Map([["staging.example.com", { state: "resolved" as const, addresses: ["93.184.216.34"] }]])) });

  test("with a table: the run's record has it on disk and on the page, and the engine is told where the name pointed", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    const started = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentWith(shown()) });
    expect(started.status).toBe(202);
    const { run } = await started.json() as { run: { id: string; approvals: { addresses: AddressTable }[] } };
    await until(() => app.launched.length === 1);
    expect(run.approvals[0]!.addresses).toEqual(shown());
    const file = JSON.parse(await readFile(join(app.home, "pentests", id, "runs", `${run.id}.json`), "utf8")) as { approvals: { addresses: AddressTable }[] };
    expect(file.approvals[0]!.addresses).toEqual(shown());
    const served = await (await fetch(`${app.url}/api/pentests/${id}/runs/${run.id}`)).json() as { run: { approvals: { addresses: AddressTable }[] } };
    expect(served.run.approvals[0]!.addresses).toEqual(shown());
    // The engine hears the addresses of the name that was looked up, nothing of the record around them, and no name it was not shown.
    expect(app.launched[0]!.engagement.consent_addresses).toEqual({ "staging.example.com": ["93.184.216.34"] });
    expect(JSON.stringify(app.launched[0]!.engagement)).not.toContain("approvals");
  });

  test("without a table: the run starts as it always did, with no key for the engine", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentWith() })).status).toBe(202);
    await until(() => app.launched.length === 1);
    expect(app.launched[0]!.engagement).not.toHaveProperty("consent_addresses");
    const [run] = await app.workspace.pentests.runs(id);
    expect(run!.approvals![0]).not.toHaveProperty("addresses");
  });

  test("a table with nothing that was looked up and answered tells the engine nothing, and a bad table starts nothing", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    const nothing: AddressTable = { at: AT, rows: [plannedRow("staging.example.com"), plannedRow("10.0.0.5")] };
    expect((await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentWith(nothing) })).status).toBe(202);
    await until(() => app.launched.length === 1);
    expect(app.launched[0]!.engagement).not.toHaveProperty("consent_addresses");
    const refused = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentWith({ at: AT, rows: [{ ...shown().rows[0]!, state: "trusted" as never }] }) });
    expect(refused.status).toBe(400);
  });

  test("the table cannot change which hosts the dialog must have listed, and a list of other hosts still starts nothing", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    const other = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentWith(shown(), { targets: ["other.example.com"] }) });
    expect(other.status).toBe(409);
    expect(app.launched).toHaveLength(0);
    expect(await app.workspace.pentests.runs(id)).toEqual([]);
  });

  test("a resume carries the table of that consent to its own part of the run", async () => {
    const app = await fixture();
    const { id } = await app.pentest();
    const started = await app.send(`/api/pentests/${id}/runs`, "POST", { consent: consentWith(shown()) });
    const { run } = await started.json() as { run: { id: string } };
    await until(() => app.launched.length === 1);
    await app.send(`/api/pentests/${id}/runs/${run.id}/cancel`, "POST", {});
    await until(async () => (await app.workspace.pentests.runs(id))[0]!.state === "cancelled");
    const moved: AddressTable = { at: AT, rows: withAnswers(plannedRows(["staging.example.com", "10.0.0.5"]), new Map([["staging.example.com", { state: "resolved" as const, addresses: ["104.18.32.47"] }]])) };
    expect((await app.send(`/api/pentests/${id}/runs/${run.id}/resume`, "POST", { consent: consentWith(moved) })).status).toBe(202);
    await until(() => app.launched.length === 2);
    expect(app.launched[1]!.engagement.consent_addresses).toEqual({ "staging.example.com": ["104.18.32.47"] });
    const [stored] = await app.workspace.pentests.runs(id);
    expect(stored!.approvals!.map(approval => [approval.action, approval.addresses?.rows[0]?.addresses[0]?.address])).toEqual([["start", "93.184.216.34"], ["resume", "104.18.32.47"]]);
  });
});
