import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCESS_NOTES, ACCESS_SCHEMA, ANONYMOUS, NO_ACCESS_FILTER, accessPath, byteText, cellText, cellTitle, cellTone, emptyAccessText, filterRows, identityLabel,
  leftOutLines, matrixSummary, originalText, readAccessMatrix, type AccessCell, type AccessMatrix,
} from "../../src/shared/access-matrix";
import { ACCESS_PAGE_SIZE, FILTER_LEVELS, LEGEND, gridColumns, levelTitle, matrixNotes, rowLabel, tonesOf } from "../../web/src/pages/pentests/run-access";
import { RUN_TABS } from "../../web/src/pages/pentests/routes";

/**
 * What the dashboard reads of a run's access matrix: the file the engine wrote (the same example the engine's own test pins, field for
 * field), read defensively; the colour and the words of each cell; the filter; and what is said when there is nothing to show.
 */

const EXAMPLE = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "src", "harnesses", "pentest", "engine", "tests", "access_matrix_example.json"), "utf8")) as Record<string, unknown>;
const matrix = readAccessMatrix(EXAMPLE) as AccessMatrix;

const cell = (fields: Partial<AccessCell> = {}): AccessCell => ({ outcome: "allowed", status: 200, bytes: 412, same: "different", type: "application/json", preview: "", ...fields });

test("the file the engine writes is read as the engine's own example says: identities, ranked rows, cells and what was handed over", () => {
  expect(matrix.state).toBe("done");
  expect(matrix.identities).toEqual(["anonymous", "alice", "bob"]);
  expect(matrix.counts).toEqual({ routes: 5, requests: 15, read: 11, high: 2, medium: 1, low: 1, none: 1 });
  expect(matrix.engagementId).toBe("11111111-2222-3333-4444-555555555555");
  expect(matrix.scope).toEqual(["shop.test"]);
  expect(matrix.destructive).toBe(false);
  expect(matrix.methods).toEqual(["GET", "HEAD", "OPTIONS"]);
  expect(matrix.problems).toEqual([{ label: "mallory", why: "the header Host frames or marks a message and cannot be part of a session" }]);
  expect(matrix.note).toBe("1 saved session could not be used");
  expect(matrix.leftOut).toEqual({ no_credential: 3, static: 2, duplicate: 1 });
  // Ranked as the engine ranked them, most suspicious first.
  expect(matrix.rows.map(row => [row.id, row.level, row.route])).toEqual([
    ["r001", "high", "/admin/users"], ["r002", "high", "/api/orders/{id}"], ["r003", "medium", "/api/products"], ["r004", "low", "/api/me"], ["r005", "none", "/api/invoices/{id}"]]);
  expect(matrix.rows.map(row => row.handedOver)).toEqual([true, true, false, false, false]);
  const orders = matrix.rows[1]!;
  expect(orders).toMatchObject({ method: "GET", object: true, admin: false, publicSeen: false, score: 80, readers: ["alice", "bob"] });
  expect(Object.keys(orders.cells)).toEqual(["anonymous", "alice", "bob"]);
  expect(orders.cells.anonymous).toMatchObject({ outcome: "denied", status: 401 });
  expect(orders.cells.bob).toMatchObject({ outcome: "allowed", status: 200, bytes: 48, same: "identical", type: "application/json" });
  expect(orders.cells.bob!.preview).toContain('"owner": "alice"');
  expect(orders.original).toEqual({ status: 200, bytes: 48, type: "application/json", identity: "credential:3fa9c2d1" });
  expect(matrix.rows[2]!.publicSeen).toBe(true);
  expect(matrix.rows.every(row => row.reasons.length > 0)).toBe(true);
});

test("a file that is not a matrix of this version reads as none, and a damaged one is cut to what can be trusted", () => {
  for (const value of [undefined, null, 5, "x", [], {}, { schema: "ph4.access-matrix.v2" }, { ...EXAMPLE, schema: "other" }]) expect(readAccessMatrix(value)).toBeUndefined();
  expect(ACCESS_SCHEMA).toBe("ph4.access-matrix.v1");
  const damaged = readAccessMatrix({
    schema: ACCESS_SCHEMA, state: "strange", identities: ["anonymous", "anonymous", "al\u0001ice", "", 7, ...Array.from({ length: 20 }, (_, n) => `user ${n}`)],
    counts: { routes: -3, requests: 1.5, high: "many" }, left_out: { ok: 3, none: 0, bad: "x" },
    rows: [
      null, 5, { route: "" }, { route: "/a", level: "critical", score: 900, method: "get", cells: { anonymous: { outcome: "hacked", status: 99999, bytes: -1, same: "maybe" }, ghost: { outcome: "allowed" } },
        reasons: ["x".repeat(900), 4, ""], readers: ["anonymous", 4], handed_over: "yes", original: "no" },
      ...Array.from({ length: 300 }, (_, n) => ({ route: `/r${n}` })),
    ],
  })!;
  expect(damaged.state).toBe("skipped");
  expect(damaged.identities.length).toBe(12);
  expect(damaged.identities.slice(0, 2)).toEqual(["anonymous", "alice"]);
  expect(damaged.counts).toEqual({ routes: 0, requests: 0, read: 0, high: 0, medium: 0, low: 0, none: 0 });
  expect(damaged.leftOut).toEqual({ ok: 3 });
  // The first two hundred entries are read, and three of them were not rows.
  expect(damaged.rows.length).toBe(197);
  const first = damaged.rows[0]!;
  expect(first).toMatchObject({ method: "GET", level: "none", score: 100, handedOver: false, original: { status: 0, bytes: 0, type: "", identity: "" }, readers: ["anonymous"] });
  expect(first.reasons).toEqual(["x".repeat(400)]);
  // A cell of an identity nobody listed is dropped, and a cell of a listed one is cut to the closed lists.
  expect(Object.keys(first.cells)).toEqual(["anonymous"]);
  expect(first.cells.anonymous).toEqual({ outcome: "error", status: 999, bytes: 0, same: "unknown", type: "", preview: "" });
});

test("the names of the identities, which key every row's cells, are masked when the matrix is read, and the matrix is keyed by what is shown", () => {
  const secret = "t0ken-abcdef-123456";
  const raw = { ...EXAMPLE, identities: ["anonymous", "alice", `bearer ${secret}`], rows: (EXAMPLE.rows as Record<string, unknown>[]).map(row => ({
    ...row, cells: { ...(row.cells as object), [`bearer ${secret}`]: (row.cells as Record<string, unknown>).bob }, readers: [...(row.readers as string[]).filter(name => name !== "bob"), `bearer ${secret}`] })) };
  const hide = (text: string) => text.replaceAll(secret, "[redacted]");
  const masked = readAccessMatrix(raw, hide)!;
  expect(masked.identities).toEqual(["anonymous", "alice", "bearer [redacted]"]);
  expect(JSON.stringify(masked)).not.toContain(secret);
  expect(masked.rows[1]!.cells["bearer [redacted]"]).toMatchObject({ outcome: "allowed", same: "identical" });
  expect(masked.rows[1]!.readers).toContain("bearer [redacted]");
  // Two labels that mask to the same words stay two columns.
  const same = readAccessMatrix({ ...EXAMPLE, identities: ["anonymous", `a ${secret}`, `a ${secret}x`] }, hide)!;
  expect(new Set(same.identities).size).toBe(3);
});

test("a cell's colour says what its answer amounts to, never that it is a flaw", () => {
  const tone = (fields: Partial<AccessCell>) => cellTone(cell(fields));
  expect(tone({ same: "identical" })).toBe("same");
  expect(tone({ same: "same_size" })).toBe("same");
  expect(tone({ same: "different" })).toBe("own");
  expect(tone({ same: "unknown" })).toBe("own");
  for (const outcome of ["denied", "missing", "rejected", "redirect", "login_redirect", "soft_denied"] as const) expect(tone({ outcome })).toBe("refused");
  for (const outcome of ["refused", "error", "not_sent"] as const) expect(tone({ outcome })).toBe("failed");
  expect(LEGEND.map(item => item.tone)).toEqual(["same", "own", "refused", "failed"]);
  expect(new Set(LEGEND.map(item => item.label)).size).toBe(4);
  const orders = matrix.rows[1]!;
  expect(tonesOf(orders, matrix.identities)).toEqual(["refused", "same", "same"]);
  expect(tonesOf(matrix.rows[3]!, matrix.identities)).toEqual(["refused", "same", "own"]);
});

test("a cell says its status and size in a few words, and in full for a tooltip", () => {
  expect(cellText(cell())).toBe("200 · 412 B");
  expect(cellText(cell({ bytes: 3300 }))).toBe("200 · 3.2 KB");
  expect(cellText(cell({ outcome: "denied", status: 403 }))).toBe("403");
  expect(cellText(cell({ outcome: "soft_denied", bytes: 40 }))).toBe("200 · 40 B");
  expect(cellText(cell({ outcome: "error", status: 0, error: "timeout" }))).toBe("timeout");
  expect(cellText(cell({ outcome: "error", status: 0 }))).toBe("no answer");
  expect(cellText(cell({ outcome: "not_sent", status: 0 }))).toBe("—");
  expect(cellTitle(ANONYMOUS, cell({ same: "identical" }))).toBe("No credentials: Answered, HTTP 200, 412 B, same answer as the original");
  expect(cellTitle("alice", cell({ outcome: "denied", status: 403 }))).toBe("The session of alice: Refused, HTTP 403");
  expect(cellTitle("bob", cell({ outcome: "error", status: 0, error: "tls" }))).toBe("The session of bob: No answer, tls");
  expect(byteText(0)).toBe("0 B");
  expect(byteText(5 * 1024 * 1024)).toBe("5.0 MB");
  expect(identityLabel("anonymous")).toBe("No credentials");
  expect(identityLabel("alice")).toBe("alice");
  expect(originalText(matrix.rows[0]!)).toBe("200 · 52 B");
});

test("the rows are filtered by rating, by whether they were handed to the validator, and by what a person types", () => {
  const rows = matrix.rows;
  expect(filterRows(rows, NO_ACCESS_FILTER)).toHaveLength(5);
  expect(filterRows(rows, { ...NO_ACCESS_FILTER, level: "suspicious" }).map(row => row.level)).toEqual(["high", "high", "medium"]);
  expect(filterRows(rows, { ...NO_ACCESS_FILTER, level: "low" }).map(row => row.route)).toEqual(["/api/me"]);
  expect(filterRows(rows, { ...NO_ACCESS_FILTER, level: "none" }).map(row => row.route)).toEqual(["/api/invoices/{id}"]);
  expect(filterRows(rows, { ...NO_ACCESS_FILTER, handedOver: true }).map(row => row.id)).toEqual(["r001", "r002"]);
  expect(filterRows(rows, { ...NO_ACCESS_FILTER, query: " ORDERS " }).map(row => row.route)).toEqual(["/api/orders/{id}"]);
  expect(filterRows(rows, { ...NO_ACCESS_FILTER, query: "get /admin" }).map(row => row.route)).toEqual(["/admin/users"]);
  expect(filterRows(rows, { level: "high", handedOver: true, query: "products" })).toEqual([]);
  expect(FILTER_LEVELS.map(item => item.value)).toEqual(["all", "suspicious", "high", "medium", "low", "none"]);
  expect(ACCESS_PAGE_SIZE).toBe(25);
});

test("the tab words what was replayed, what was left out and what limits it, and says why when there is nothing to show", () => {
  expect(matrixSummary(matrix)).toBe("5 routes replayed as 3 identities (15 requests): 2 rated high, 1 medium, 2 rows handed to the validator.");
  expect(leftOutLines(matrix)).toEqual([
    "Sent with no credentials, so there is no identity to replay them as: 3", "Files a browser loads (scripts, styles, images): 2",
    "Another address of a route already in the matrix: 1"]);
  expect(matrixNotes(matrix)).toEqual(["1 saved session could not be used.", "The saved session mallory was not used: the header Host frames or marks a message and cannot be part of a session."]);
  expect(matrixNotes({ ...matrix, state: "partial", note: "", problems: [], identities: ["anonymous"] })).toEqual([
    "This matrix is partial: the replay did not finish, so the rows at the end of the list were not replayed.",
    "Only the replay with no credentials was possible: the tester saved no usable session, so there was no other account to replay the requests as."]);
  expect(emptyAccessText(undefined, true)).toContain("when testing ends");
  expect(emptyAccessText(undefined, false)).toContain("did not make an access matrix");
  expect(emptyAccessText({ ...matrix, state: "skipped", summary: "the run's proxy recorded no exchange to replay", rows: [] }, false)).toBe("Nothing was replayed: the run's proxy recorded no exchange to replay.");
  expect(emptyAccessText({ ...matrix, rows: [] }, false)).toContain("none of them was fit to be replayed");
  expect(rowLabel(matrix.rows[1]!, matrix.identities)).toBe("GET /api/orders/{id}, rated high, answered like the original request: alice, bob, 3 identities replayed");
  expect(levelTitle("medium")).toContain("Medium:");
});

test("the notes say what keeps the replay inside the run and that a rating is not a verdict", () => {
  const notes = ACCESS_NOTES.join(" ");
  for (const word of ["same proxy", "scope", "pacing", "marker", "GET, HEAD and OPTIONS", "destructive", "DELETE never", "suspicion", "not a verdict", "independent validator"]) expect(notes).toContain(word);
});

test("the grid has a column for each identity, and the run has an Access tab right before the Coverage tab", () => {
  expect(gridColumns(3)).toBe("76px 64px minmax(150px, 1fr) 96px repeat(3, minmax(104px, 128px)) 20px");
  expect(gridColumns(0)).toContain("repeat(1,");
  const keys = RUN_TABS.map(([key]) => key);
  expect(keys.indexOf("access")).toBe(keys.indexOf("coverage") - 1);
  expect(RUN_TABS.find(([key]) => key === "access")![1]).toBe("Access");
  expect(new Set(keys).size).toBe(keys.length);
  expect(accessPath("e-1", "r/2")).toBe("/api/pentests/e-1/runs/r%2F2/access-matrix");
});
