import { expect, test } from "bun:test";
import { readLinkedTraffic, type PentestExchangeDetail } from "../src/shared/exchanges";
import {
  MESSAGE_PREVIEW, PAGE_SIZE, ROLE_LABEL, cardState, emptyTrafficText, linkLine, linkedTo, messageFacts, messagePreview, roleMeaning, shortHash, tabCount,
  trafficSummary, verificationText,
} from "../web/src/pages/pentests/run-traffic";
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
