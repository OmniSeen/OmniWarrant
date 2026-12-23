import { expect, test } from "bun:test";
import {
  EXCHANGE_ID, EXCHANGE_ROLES, MAX_LINKED, NO_FILTER, ROLE_MEANING, curlFor, filterExchanges, formatBytes, linkedTrafficStatus, methodsOf, pageOf,
  parseMessage, readLinkedTraffic, statusClass, withLinkedTraffic, type PentestExchange, type TrafficFilter,
} from "../../src/shared/exchanges";

const HASH = "a".repeat(64);
const link = (exchange: string, role: string, extra: Record<string, unknown> = {}) => ({
  exchange, role, run: "attack", method: "GET", url: "http://shop.test/api/orders/1", status: 200, request_sha256: HASH, response_sha256: HASH, ...extra,
});

test("an exchange identifier is x- and ten hexadecimal digits, and nothing else is a folder of evidence", () => {
  expect(EXCHANGE_ID.test("x-0123456789")).toBe(true);
  for (const bad of ["x-012345678", "x-01234567890", "X-0123456789", "x-012345678g", "../x-0123456789", "x-0123456789/..", "", "x-0123456789\n"]) {
    expect(EXCHANGE_ID.test(bad)).toBe(false);
  }
  expect(EXCHANGE_ROLES).toEqual(["baseline", "proof", "control"]);
  for (const role of EXCHANGE_ROLES) expect(ROLE_MEANING[role].length).toBeGreaterThan(20);
});

test("the links of a finding are read defensively: report.json is a file on disk", () => {
  expect(readLinkedTraffic(undefined)).toEqual([]);
  expect(readLinkedTraffic("x-0123456789")).toEqual([]);
  expect(readLinkedTraffic({ exchange: "x-0123456789" })).toEqual([]);
  const read = readLinkedTraffic([link("x-0123456789", "proof"), link("x-abcdef0123", "control", { run: "control", status: 403 })]);
  expect(read.map(item => [item.exchange, item.role, item.run, item.status])).toEqual([["x-0123456789", "proof", "attack", 200], ["x-abcdef0123", "control", "control", 403]]);
  expect(read[0]).toEqual({ exchange: "x-0123456789", role: "proof", run: "attack", method: "GET", url: "http://shop.test/api/orders/1", status: 200, request_sha256: HASH, response_sha256: HASH });
});

test("a link to something that is not an exchange, in a role that does not exist, or twice, is dropped, and no more than five are kept", () => {
  const read = readLinkedTraffic([
    link("../../etc/passwd", "proof"), link("x-0123456789", "evidence"), link("x-0123456789", "proof"), link("x-0123456789", "control"),
    null, 7, "x-aaaaaaaaaa", { role: "proof" },
  ]);
  expect(read.map(item => [item.exchange, item.role])).toEqual([["x-0123456789", "proof"]]);
  const many = Array.from({ length: 9 }, (_, index) => link(`x-000000000${index}`, "baseline"));
  expect(readLinkedTraffic(many)).toHaveLength(MAX_LINKED);
});

test("a field of a link that is not what the engine writes is emptied and the link stays", () => {
  const [read] = readLinkedTraffic([link("x-0123456789", "proof", { run: "elsewhere", status: "200", request_sha256: "not a hash", response_sha256: 5, method: 3, url: null })]);
  expect(read).toEqual({ exchange: "x-0123456789", role: "proof", run: "", method: "", url: "", status: 0, request_sha256: "", response_sha256: "" });
});

test("a finding keeps its links and its note, and loses the junk, without being changed", () => {
  const finding = { id: "F001", title: "t", linked_traffic: [link("x-0123456789", "proof"), link("nope", "proof")], traffic_note: "one https connection was not linked" };
  const shown = withLinkedTraffic(finding);
  expect(shown.linked_traffic?.map(item => item.exchange)).toEqual(["x-0123456789"]);
  expect(shown.traffic_note).toBe("one https connection was not linked");
  expect(finding.linked_traffic).toHaveLength(2);
  expect("linked_traffic" in withLinkedTraffic({ id: "F002", linked_traffic: [] })).toBe(false);
  expect("linked_traffic" in withLinkedTraffic({ id: "F003", linked_traffic: "junk", traffic_note: 4 })).toBe(false);
  expect("traffic_note" in withLinkedTraffic({ id: "F003", traffic_note: 4 })).toBe(false);
  expect(withLinkedTraffic({ id: "F004", title: "t" })).toEqual({ id: "F004", title: "t" });
});

test("what a finding says of its linked traffic is told from the links and the note", () => {
  expect(linkedTrafficStatus({ linked_traffic: readLinkedTraffic([link("x-0123456789", "proof")]) })).toBe("linked");
  expect(linkedTrafficStatus({ traffic_note: "the proxy captured no request" })).toBe("none-with-reason");
  expect(linkedTrafficStatus({})).toBe("none");
  expect(linkedTrafficStatus({ linked_traffic: [], traffic_note: "" })).toBe("none");
});

test("a stored message is taken apart at its first blank line, whichever line break it uses", () => {
  const crlf = parseMessage("POST /login HTTP/1.1\r\nHost: shop.test\r\nContent-Type: application/json\r\nbroken line\r\n\r\n{\"a\":1}\r\n\r\nmore");
  expect(crlf.startLine).toBe("POST /login HTTP/1.1");
  expect(crlf.headers).toEqual([{ name: "Host", value: "shop.test" }, { name: "Content-Type", value: "application/json" }]);
  expect(crlf.body).toBe('{"a":1}\r\n\r\nmore');
  expect(parseMessage("GET / HTTP/1.1\nHost: a\n\nbody")).toEqual({ startLine: "GET / HTTP/1.1", headers: [{ name: "Host", value: "a" }], body: "body" });
  expect(parseMessage("HTTP/1.1 204 No Content\r\n\r\n").body).toBe("");
  expect(parseMessage("HTTP/1.1 200 OK")).toEqual({ startLine: "HTTP/1.1 200 OK", headers: [], body: "" });
  expect(parseMessage("")).toEqual({ startLine: "", headers: [], body: "" });
});

test("the curl text is a command to read and copy, with the traffic marker kept and the connection's own headers left out", () => {
  const request = parseMessage([
    "GET /api/orders/1 HTTP/1.1", "Host: shop.test", "X-OmniWarrant-Engagement: 11111111-2222-3333-4444-555555555555", "Accept: */*",
    "Content-Length: 0", "Connection: close", "", "",
  ].join("\r\n"));
  expect(curlFor(request, "http://shop.test/api/orders/1")).toBe(
    "curl -H 'X-OmniWarrant-Engagement: 11111111-2222-3333-4444-555555555555' -H 'Accept: */*' 'http://shop.test/api/orders/1'");
  expect(curlFor(parseMessage("HEAD /x HTTP/1.1\r\nHost: a\r\n\r\n"), "http://a/x")).toBe("curl -I 'http://a/x'");
});

test("the curl text of a request with a body and credentials says what was masked, and quotes whatever it was given", () => {
  const request = parseMessage("POST /login HTTP/1.1\r\nHost: shop.test\r\nAuthorization: Bearer [redacted]\r\nContent-Type: application/json\r\n\r\n{\"name\": \"O'Brien\", \"password\": \"[redacted]\"}");
  const text = curlFor(request, "http://shop.test/login");
  expect(text.split("\n")).toEqual([
    "# Credentials were masked when this request was stored: replace each [redacted] with a real value before running it.",
    `curl -X POST -H 'Authorization: Bearer [redacted]' -H 'Content-Type: application/json' --data-raw '{"name": "O'\\''Brien", "password": "[redacted]"}' 'http://shop.test/login'`,
  ]);
  // A value made to end the quote and start a command stays inside it.
  const hostile = curlFor(parseMessage("GET / HTTP/1.1\r\nX-A: '; touch /tmp/x; echo '\r\n\r\n"), "http://a/'; id; '");
  expect(hostile).toContain(`-H 'X-A: '\\''; touch /tmp/x; echo '\\'''`);
  expect(hostile).toContain(`'http://a/'\\''; id; '\\'''`);
  // A method that is not letters is not carried into the command.
  expect(curlFor(parseMessage("G;ET / HTTP/1.1\r\n\r\n"), "http://a/")).toBe("curl -X GET 'http://a/'");
});

test("the curl text of a cut body says the command sends only what was kept", () => {
  const text = curlFor(parseMessage("PUT /x HTTP/1.1\r\n\r\npartial"), "http://a/x", { truncated: true });
  expect(text.split("\n")[0]).toBe("# The body was cut when it was stored: this sends only the part that was kept.");
  expect(text).toContain("-X PUT --data-raw 'partial'");
});

const row = (id: string, fields: Partial<PentestExchange> = {}): PentestExchange => ({
  id, at: "2027-01-15T08:00:00+00:00", run: "attack", method: "GET", host: "shop.test", path: "/api/orders/1", url: "http://shop.test/api/orders/1", status: 200,
  contentType: "application/json", requestBytes: 0, responseBytes: 120, identity: "Unknown", identityKind: "unknown", verified: true, links: [], ...fields,
});

const rows = [
  row("x-0000000001", { links: [{ finding: "F001", role: "proof" }] }),
  row("x-0000000002", { run: "control", status: 403, links: [{ finding: "F001", role: "control" }], url: "http://shop.test/api/orders/9", identity: "alice" }),
  row("x-0000000003", { method: "POST", status: 302, url: "http://shop.test/login", contentType: "text/html", links: [{ finding: "F002", role: "baseline" }] }),
  row("x-0000000004", { status: 0, url: "http://shop.test/gone" }),
];

test("the traffic is searched by words that must all be found, and filtered by role, run, status and method", () => {
  const ids = (filter: Partial<typeof NO_FILTER>) => filterExchanges(rows, { ...NO_FILTER, ...filter }).map(item => item.id.slice(-1));
  expect(ids({})).toEqual(["1", "2", "3", "4"]);
  expect(ids({ query: "ORDERS" })).toEqual(["1", "2"]);
  expect(ids({ query: "orders alice" })).toEqual(["2"]);
  expect(ids({ query: "f002" })).toEqual(["3"]);
  expect(ids({ query: "control 403" })).toEqual(["2"]);
  expect(ids({ query: "nothing like this" })).toEqual([]);
  expect(ids({ role: "proof" })).toEqual(["1"]);
  expect(ids({ role: "baseline" })).toEqual(["3"]);
  expect(ids({ role: "unlinked" })).toEqual(["4"]);
  expect(ids({ run: "control" })).toEqual(["2"]);
  expect(ids({ status: "4xx" })).toEqual(["2"]);
  expect(ids({ status: "3xx" })).toEqual(["3"]);
  expect(ids({ status: "none" })).toEqual(["4"]);
  expect(ids({ method: "POST" })).toEqual(["3"]);
  expect(ids({ method: "GET", status: "2xx", query: "shop" })).toEqual(["1"]);
  expect(methodsOf(rows)).toEqual(["GET", "POST"]);
});

test("the status classes and the sizes are read as a person reads them", () => {
  expect([200, 204, 301, 404, 503, 0, 99, 600].map(statusClass)).toEqual(["2xx", "2xx", "3xx", "4xx", "5xx", "none", "none", "none"]);
  expect([0, 512, 1536, 20_480, 5 * 1024 * 1024, -1, Number.NaN].map(formatBytes)).toEqual(["0 B", "512 B", "1.5 KB", "20 KB", "5.0 MB", "—", "—"]);
});

test("a page of the list is bounded, and a page past the end is the last one", () => {
  const list = Array.from({ length: 120 }, (_, index) => index);
  expect(pageOf(list, 1, 50)).toMatchObject({ page: 1, pages: 3, rows: list.slice(0, 50) });
  expect(pageOf(list, 3, 50).rows).toEqual(list.slice(100));
  expect(pageOf(list, 9, 50).page).toBe(3);
  expect(pageOf(list, 0, 50).page).toBe(1);
  expect(pageOf(list, Number.NaN, 50).page).toBe(1);
  expect(pageOf([], 1, 50)).toEqual({ rows: [], page: 1, pages: 1 });
});

test("the traffic is filtered by whose request it was: an account, nobody, or somebody unknown", () => {
  const mixed = [
    row("x-0000000011", { identity: "alice", identityKind: "account" }),
    row("x-0000000012", { identity: "Anonymous", identityKind: "anonymous" }),
    row("x-0000000013", { identity: "Unknown", identityKind: "unknown" }),
    row("x-0000000014", { identity: "bob", identityKind: "account" }),
  ];
  const ids = (identity: TrafficFilter["identity"]) => filterExchanges(mixed, { ...NO_FILTER, identity }).map(item => item.id.slice(-1));
  expect(NO_FILTER.identity).toBe("all");
  expect(ids("all")).toEqual(["1", "2", "3", "4"]);
  expect(ids("account")).toEqual(["1", "4"]);
  expect(ids("anonymous")).toEqual(["2"]);
  expect(ids("unknown")).toEqual(["3"]);
  // A search still finds the label, and a filter and a search together must both hold.
  expect(filterExchanges(mixed, { ...NO_FILTER, query: "alice" }).map(item => item.id.slice(-1))).toEqual(["1"]);
  expect(filterExchanges(mixed, { ...NO_FILTER, identity: "account", query: "bob" }).map(item => item.id.slice(-1))).toEqual(["4"]);
  expect(filterExchanges(mixed, { ...NO_FILTER, identity: "anonymous", query: "bob" })).toEqual([]);
});

test("a link carries whose request it was when the engine said, read defensively, and a link from before it did is as it was", () => {
  const base = { exchange: "x-0123456789", role: "proof", run: "attack", method: "GET", url: "http://shop.test/a", status: 200 };
  const [withWho, withoutWho, odd, empty] = readLinkedTraffic([
    { ...base, identity: "alice", identity_kind: "account" },
    { ...base, exchange: "x-0123456788" },
    { ...base, exchange: "x-0123456787", identity: "bob", identity_kind: "somebody" },
    { ...base, exchange: "x-0123456786", identity: "", identity_kind: "account" },
  ]);
  expect(withWho).toMatchObject({ identity: "alice", identity_kind: "account" });
  expect("identity" in withoutWho! || "identity_kind" in withoutWho!).toBe(false);
  // A kind the list does not hold is read as an account when there is a label, and a link with no label says nothing.
  expect(odd).toMatchObject({ identity: "bob", identity_kind: "account" });
  expect("identity" in empty!).toBe(false);
  expect(readLinkedTraffic([{ ...base, identity: "x".repeat(500), identity_kind: "unknown" }])[0]!.identity).toHaveLength(120);
});
