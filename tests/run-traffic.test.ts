import { expect, test } from "bun:test";
import { readLinkedTraffic, type PentestExchangeDetail } from "../src/shared/exchanges";
import {
  MESSAGE_PREVIEW, PAGE_SIZE, ROLE_LABEL, bodyText, cardState, comparablePairs, comparisonFacts, emptyTrafficText, fieldsText, identityShown, identityTitle, linkLine,
  linkedTo, messageFacts, messagePreview, requestText, roleMeaning, shortHash, tabCount, trafficSummary, verificationText,
} from "../web/src/pages/pentests/run-traffic";
import type { ExchangeComparison } from "../src/shared/exchange-compare";
import { PENTEST_TABS, RUN_TABS } from "../web/src/pages/pentests/routes";

const HASH = "0123456789abcdef".repeat(4);
const link = (exchange: string, role: string, status = 200) => ({ exchange, role, run: "attack", method: "GET", url: "http://shop.test/api/orders/1", status, request_sha256: HASH, response_sha256: HASH });

test("the run has a Traffic tab, with the run's other records of what it did, and the pentest's own tabs are as they were", () => {
  const keys = RUN_TABS.map(([key]) => key);
  expect(keys).toContain("traffic");
  expect(keys.indexOf("traffic")).toBe(keys.indexOf("assets") + 1);
  expect(keys.slice(0, 4)).toEqual(["overview", "findings", "assignments", "assets"]);
  expect(keys.at(-1)).toBe("safeguards");
  expect(new Set(keys).size).toBe(keys.length);
  expect(RUN_TABS.find(([key]) => key === "traffic")![1]).toBe("Traffic");
  expect(PENTEST_TABS.map(([key]) => key)).toEqual(["overview", "findings", "runs", "targets", "context", "settings"]);
});

test("a link is read as what was sent and how the target answered, and a hash is shortened for a row", () => {
  expect(linkLine({ method: "GET", url: "http://shop.test/a", status: 200 })).toBe("GET http://shop.test/a → HTTP 200");
  expect(linkLine({ method: "POST", url: "http://shop.test/a", status: 0 })).toBe("POST http://shop.test/a → no answer");
  expect(shortHash(HASH)).toBe("0123456789ab…");
  expect(shortHash("")).toBe("—");
  expect(ROLE_LABEL).toEqual({ baseline: "Baseline", proof: "Proof", control: "Control" });
  expect(roleMeaning("control")).toContain("must fail");
  expect(PAGE_SIZE).toBe(50);
});

test("a finding's card shows its links, or the reason it has none, or nothing when its run kept no record of it", () => {
  const links = readLinkedTraffic([link("x-0123456789", "proof"), link("x-0123456788", "control", 403)]);
  expect(cardState({ linked_traffic: links })).toEqual({ kind: "links", links, note: "" });
  expect(cardState({ linked_traffic: links, traffic_note: "1 https connection was not linked" })).toEqual({ kind: "links", links, note: "1 https connection was not linked" });
  expect(cardState({ traffic_note: "every request went through https" })).toEqual({ kind: "note", note: "every request went through https" });
  expect(cardState({})).toEqual({ kind: "hidden" });
  expect(cardState({ linked_traffic: [], poc: { status: "unproven" } })).toEqual({ kind: "hidden" });
});

test("the Traffic tab says why it is empty in words that fit the run", () => {
  const base = { live: false, filtered: false, hasReport: true, notes: [] as string[] };
  expect(emptyTrafficText({ ...base, filtered: true })).toBe("Nothing matches this filter.");
  expect(emptyTrafficText({ ...base, live: true })).toContain("once its proof of concept has been run");
  expect(emptyTrafficText({ ...base, notes: ["F001: the proxy captured no request"] })).toContain("The notes below say why");
  expect(emptyTrafficText(base)).toContain("an https request cannot be read without breaking the encryption");
  expect(emptyTrafficText({ ...base, hasReport: false })).toBe("This run has no report, so it kept no request as evidence.");
});

test("the viewer says whether the files are the ones that were hashed, and shows the start of a long message until asked for the rest", () => {
  expect(verificationText({ verified: true, problems: [] })).toContain("match the SHA-256");
  expect(verificationText({ verified: false, problems: ["response.http is missing"] })).toBe("Not verified: response.http is missing.");
  expect(verificationText({ verified: false, problems: [] })).toContain("does not match its record");
  const long = `${"line\r\n".repeat(2000)}end`;
  const start = messagePreview(long, false);
  expect(start.cut).toBe(true);
  expect(start.shown.length).toBe(MESSAGE_PREVIEW);
  expect(start.shown).not.toContain("\r");
  expect(start.hidden).toBe(long.replace(/\r\n/g, "\n").length - MESSAGE_PREVIEW);
  expect(messagePreview(long, true)).toMatchObject({ cut: false, hidden: 0 });
  expect(messagePreview("short\r\nmessage", false)).toEqual({ shown: "short\nmessage", cut: false, hidden: 0 });
});

test("a message's facts are its size, how many credentials were masked and what was done to its body", () => {
  const message: PentestExchangeDetail["request"] = { text: "", sha256: HASH, bytes: 1536, bodyBytes: 100, truncated: false, masked: 2, notes: ["the body was gzip-coded and is shown decoded"] };
  expect(messageFacts(message)).toEqual(["1.5 KB stored", "2 credentials masked", "the body was gzip-coded and is shown decoded"]);
  expect(messageFacts({ ...message, masked: 1, notes: [] })).toEqual(["1.5 KB stored", "1 credential masked"]);
  expect(messageFacts({ ...message, masked: 0, notes: [] })).toEqual(["1.5 KB stored"]);
});

test("a row says which findings link it, and the tab counts and sums up what it holds", () => {
  expect(linkedTo({ links: [{ finding: "F001", role: "proof" }, { finding: "F002", role: "baseline" }] })).toBe("F001 proof, F002 baseline");
  expect(linkedTo({ links: [] })).toBe("");
  expect(tabCount(undefined)).toBe(0);
  expect(tabCount({ exchanges: [{} as never, {} as never], notes: [] })).toBe(2);
  expect(trafficSummary(3, 3)).toBe("3 exchanges");
  expect(trafficSummary(1, 1)).toBe("1 exchange");
  expect(trafficSummary(2, 1200)).toBe("2 of 1,200 exchanges");
});

test("a row shows whose request it was by its kind, and its tooltip says what the kind means and how an account was told", () => {
  expect(identityShown({ identity: "alice", identityKind: "account" })).toBe("alice");
  expect(identityShown({ identity: "Unknown", identityKind: "unknown" })).toBe("Unknown");
  expect(identityShown({ identity: "alice", identityKind: "anonymous" })).toBe("Anonymous");
  expect(identityTitle({ identityKind: "anonymous" })).toContain("no Authorization, Cookie, X-API-Key or X-Auth-Token header");
  expect(identityTitle({ identityKind: "unknown" })).toContain("no account of the engagement owns");
  expect(identityTitle({ identityKind: "account", identityVia: "login" })).toContain("session that logging in as this account returned");
  expect(identityTitle({ identityKind: "account", identityVia: "password" })).toContain("password in the request");
  expect(identityTitle({ identityKind: "account", identityVia: "credential" })).toContain("credential the engagement holds");
  // How an account was told is said for an account only.
  expect(identityTitle({ identityKind: "unknown", identityVia: "login" })).not.toContain("logging in");
});

test("the Compare card offers the baseline and the control against the proof, and nothing for a finding with no proof or nothing to set against it", () => {
  const links = [link("x-0000000001", "baseline"), link("x-0000000002", "proof"), link("x-0000000003", "control", 403)] as ReturnType<typeof readLinkedTraffic>;
  expect(comparablePairs(links).map(pair => [pair.label, pair.first.exchange, pair.second.exchange])).toEqual([
    ["Baseline against proof", "x-0000000001", "x-0000000002"], ["Control against proof", "x-0000000003", "x-0000000002"],
  ]);
  expect(comparablePairs([links[1]!, links[2]!]).map(pair => pair.label)).toEqual(["Control against proof"]);
  expect(comparablePairs([links[0]!, links[1]!]).map(pair => pair.label)).toEqual(["Baseline against proof"]);
  expect(comparablePairs([links[0]!, links[2]!])).toEqual([]);
  expect(comparablePairs([links[1]!])).toEqual([]);
  expect(comparablePairs([])).toEqual([]);
  // One request that is both the proof and the control is not set against itself.
  expect(comparablePairs([link("x-0000000002", "proof"), link("x-0000000002", "control")] as ReturnType<typeof readLinkedTraffic>)).toEqual([]);
});

const comparison = (changes: Partial<ExchangeComparison> = {}): ExchangeComparison => ({
  first: { id: "x-0000000001", status: 200, identity: "alice", identity_kind: "account" },
  second: { id: "x-0000000002", status: 403, identity: "Anonymous", identity_kind: "anonymous" },
  request: { same: true, differs_in: [], headers: [] }, credentials: "different", body_equal: false, changed_fields: ["owner", "card.number"], fields_truncated: false,
  limitations: [], ...changes,
});

test("the Compare card says what it found in words that give no verdict, and leaves out a row with nothing to say", () => {
  expect(comparisonFacts(comparison())).toEqual([
    { label: "Answers", value: "HTTP 200 as alice, then HTTP 403 as Anonymous" },
    { label: "Requests", value: "The same method, address, headers other than credentials, and body" },
    { label: "Credentials", value: "They carried different credentials" },
    { label: "Response bodies", value: "Not the same" },
    { label: "Fields that differ", value: "owner, card.number" },
  ]);
  const equal = comparisonFacts(comparison({ body_equal: true, changed_fields: [] }));
  expect(equal.map(fact => fact.label)).toEqual(["Answers", "Requests", "Credentials", "Response bodies"]);
  expect(equal.find(fact => fact.label === "Response bodies")!.value).toBe("The same once JSON is normalized (white space and key order ignored)");
  const words = JSON.stringify([comparisonFacts(comparison()), equal]).toLowerCase();
  for (const word of ["vulnerable", "authorized", "bypass", "proven", "confirmed", "secure", "idor"]) expect(words).not.toContain(word);
});

test("the Compare card says why a request or a body cannot be compared, and when the list of fields may not be whole", () => {
  expect(requestText({ same: null, differs_in: [], headers: [] })).toBe("Cannot be told");
  expect(requestText({ same: false, differs_in: ["method", "headers"], headers: ["accept", "x-extra"] })).toBe("Not the same: they differ in the method, the headers (accept, x-extra)");
  expect(requestText({ same: false, differs_in: ["incomplete"], headers: [] })).toBe("Not the same: they differ in a capture that is not whole");
  expect(requestText({ same: false, differs_in: [], headers: [] })).toBe("Not the same: they differ in something the capture did not keep");
  expect(bodyText({ body_equal: null })).toBe("Not compared");
  expect(fieldsText({ body_equal: false, changed_fields: [], fields_truncated: false })).toBe("None could be named");
  expect(fieldsText({ body_equal: false, changed_fields: ["a"], fields_truncated: true })).toBe("a (the list may not be the whole of it)");
  expect(fieldsText({ body_equal: true, changed_fields: [], fields_truncated: false })).toBe("");
  expect(fieldsText({ body_equal: null, changed_fields: [], fields_truncated: false })).toBe("");
  const none = comparisonFacts(comparison({ first: { id: "x-0000000001", status: 0, identity: "Unknown", identity_kind: "unknown" }, credentials: "not_comparable", body_equal: null, changed_fields: [] }));
  expect(none.find(fact => fact.label === "Answers")!.value).toBe("no answer as Unknown, then HTTP 403 as Anonymous");
  expect(none.find(fact => fact.label === "Credentials")!.value).toBe("Their credentials cannot be compared");
  expect(none.find(fact => fact.label === "Response bodies")!.value).toBe("Not compared");
});
