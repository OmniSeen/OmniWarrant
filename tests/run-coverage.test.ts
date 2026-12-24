import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import example from "../src/harnesses/pentest/engine/tests/coverage_example.json";
import { CELL_STATES, COVERAGE_SCHEMA, readCoverageRecord, type CoverageIdentity, type PentestCoverageMatrix, type PentestRunCoverage } from "../src/shared/coverage-matrix";
import { readCoverage } from "../src/shared/pentest-coverage";
import { CoverageView } from "../web/src/pages/pentests/RunCoverage";
import { RUN_TABS, pentestHash } from "../web/src/pages/pentests/routes";
import {
  IDENTITY_OPTIONS, MATRIX_FOOTNOTE, NEXT_STEP, NO_FILTER, ROW_STEP, STATES, STATE_LABEL, STATE_MEANING,
  classLabel, classTitle, columnsOf, emptyCoverageText, familyLabel, matrixNotes, matrixStats, matrixView, nextToTest, nothingNextText, rowOptions, routesSummary, secondUserBanner, testedAs,
} from "../web/src/pages/pentests/run-coverage";

/*
 * The run's Coverage tab: the matrix of routes, attack classes and identities, its filters, what to test next and the banner about
 * the second user, from the engine's coverage record. These tests read the record the engine's own test keeps honest. They also check
 * that the tab only reads: nothing on it can send a request, start a run or approve anything.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

const matrix = () => readCoverageRecord(example.record)!;
const paths = (view: { rows: { method: string; path: string }[] }) => view.rows.map(row => `${row.method || "-"} ${row.path}`);
const cellsOf = (view: ReturnType<typeof matrixView>, path: string, method?: string) => {
  const row = view.rows.find(item => item.path === path && (method === undefined || item.method === method))!;
  return Object.fromEntries(row.cells.map(cell => [cell.name, cell.state]));
};

/** A record with one route and the families' cells as given, for the cases the example does not hold. */
function custom(route: Record<string, unknown>, extra: Record<string, unknown> = {}): PentestCoverageMatrix {
  const record = example.record as Record<string, unknown>;
  return readCoverageRecord({ ...record, summary: undefined, routes: [{ method: "GET", path: "/api/x", identities: [], attacks: {}, cells: {}, ...route }], ...extra })!;
}

// --- the tab -----------------------------------------------------------------------------------------------------------------------

test("the run has a Coverage tab right before the trace, and the other tabs keep their places", () => {
  const keys = RUN_TABS.map(([key]) => key);
  expect(keys.indexOf("coverage")).toBe(keys.indexOf("trace") - 1);
  expect(RUN_TABS.find(([key]) => key === "coverage")![1]).toBe("Coverage");
  expect(keys.slice(0, 4)).toEqual(["overview", "findings", "assignments", "assets"]);
  expect(keys.indexOf("cost")).toBe(keys.indexOf("trace") + 1);
  expect(keys.at(-1)).toBe("safeguards");
  expect(new Set(keys).size).toBe(keys.length);
  expect(pentestHash("p", "runs", "r", "coverage")).toBe("#/pentests/p/runs/r/coverage");
});

test("the tab reads the run's coverage route and is shown for the coverage tab", () => {
  const page = source("web/src/pages/pentests/PentestRunPage.tsx");
  expect(page).toContain('tab === "coverage" && <CoverageTab');
  expect(page).toContain("run.report?.coverage ?? latestCoverage(run.events)");
  const tab = source("web/src/pages/pentests/RunCoverage.tsx");
  expect(tab).toContain("/coverage`");
});

test("the tab only reads: nothing on it sends a request of its own, starts a run, resumes one or approves anything", () => {
  for (const file of ["web/src/pages/pentests/RunCoverage.tsx", "web/src/pages/pentests/run-coverage.ts", "src/shared/coverage-matrix.ts"]) {
    const code = source(file);
    expect(code, file).not.toMatch(/\bfetch\(|method:\s*["'](POST|PUT|PATCH|DELETE)|\brequest\(|runRequestBody|PentestConsentDialog|ConsentAnswer|act\(/);
  }
  // The only thing it loads is the coverage route, by the shared poll.
  expect(source("web/src/pages/pentests/RunCoverage.tsx")).toMatch(/usePoll<[^>]*>\(`[^`]*\/coverage`/);
  // The server answers that route to GET only.
  const server = source("src/server/index.ts");
  expect(server).toContain("return json({ coverage: await pentests.runCoverage(id, runId) });");
  expect(server).toMatch(/coverageMatch\) \{[\s\S]{0,200}if \(method !== "GET"\) throw new HttpError\(405[\s\S]{0,120}runCoverage\(id, runId\)/);
});

// --- the columns and the cells ---------------------------------------------------------------------------------------------------

test("the columns are the engine's classes, grouped by family, and a class no command sent is marked as not examined", () => {
  const groups = columnsOf(matrix());
  expect(groups.map(group => [group.label, group.classes.map(item => item.name)])).toEqual([
    ["Access control", ["access_control", "mass_assignment"]],
    ["Injection", ["injection", "command_execution", "template_injection", "xml_external_entity", "prototype_pollution"]],
    ["Authentication and sessions", ["authentication_and_session"]],
    ["Server-side requests and files", ["server_side_request_forgery", "path_traversal", "file_upload"]],
    ["Client-side", ["cross_site_scripting", "cross_site_request_forgery", "open_redirect"]],
    ["Business logic", ["business_logic", "race_condition"]],
  ]);
  const all = groups.flatMap(group => group.classes);
  expect(all).toHaveLength(16);
  expect(all.filter(item => item.examined).map(item => item.name).sort()).toEqual(["access_control", "cross_site_request_forgery", "injection", "mass_assignment"]);
  expect(groups[0]!.routesAttacked).toBe(2);
  expect(all.find(item => item.name === "xml_external_entity")).toMatchObject({ label: "XXE", examined: false, routes: 0, identities: [] });
});

test("a class the record lists in no family still has a column, in a group of its own at the end", () => {
  const extra = readCoverageRecord({
    ...example.record, classes: [...example.record.classes, { name: "new_class_of_attack", family: "something new", state: "examined", routes: 1, identities: ["user"] }],
  })!;
  const groups = columnsOf(extra);
  expect(groups.at(-1)).toMatchObject({ family: "other", label: "Other", classes: [{ name: "new_class_of_attack", label: "New class of attack", examined: true }] });
  expect(groups.flatMap(group => group.classes)).toHaveLength(17);
  // And a record that names no family at all still shows its classes.
  expect(columnsOf(readCoverageRecord({ schema: COVERAGE_SCHEMA, routes: [], classes: [{ name: "injection", family: "injection", state: "examined" }] })!).map(group => group.family)).toEqual(["other"]);
});

test("every class the engine names has a short name for its column and a full one for its tooltip, and an unknown one is worded from its own name", () => {
  for (const item of example.record.classes) {
    expect(classLabel(item.name), item.name).not.toMatch(/_/);
    expect(classTitle(item.name), item.name).toBeTruthy();
  }
  expect(classLabel("server_side_request_forgery")).toBe("SSRF");
  expect(classTitle("server_side_request_forgery")).toBe("Server-side request forgery");
  expect(classLabel("brand_new_class")).toBe("Brand new class");
  expect(familyLabel("server-side requests and files")).toBe("Server-side requests and files");
  expect(familyLabel("")).toBe("");
});

test("a cell is tested where an attack of its class was seen, and vulnerable where a finding names its family", () => {
  const view = matrixView(matrix());
  expect(cellsOf(view, "/api/orders/{id}")).toMatchObject({ access_control: "vulnerable", mass_assignment: "not_tested", injection: "tested", command_execution: "not_tested", race_condition: "not_tested" });
  expect(cellsOf(view, "/api/orders", "POST")).toMatchObject({ mass_assignment: "tested", cross_site_request_forgery: "tested", access_control: "not_tested", cross_site_scripting: "not_tested", injection: "not_tested" });
  // Nothing was attacked on these: no cell is anything but not tested, and the screen never calls one clean.
  for (const path of ["/api/health", "/api/search", "/api/users"]) expect(new Set(Object.values(cellsOf(view, path))), path).toEqual(new Set(["not_tested"]));
  const cell = view.rows.find(row => row.path === "/api/orders/{id}")!.cells.find(item => item.name === "access_control")!;
  expect(cell).toMatchObject({ by: ["user", "second_user"], unpaired: false });
  expect(cell.text).toBe("Access control: a finding names this family; tested as a user and a second user");
  expect(view.rows.flatMap(row => row.cells).every(item => item.text.length > 0)).toBe(true);
});

test("with an identity chosen, a cell is tested only where an attack was sent as that identity", () => {
  const second = matrixView(matrix(), { ...NO_FILTER, identity: "second_user" });
  // Access control was sent to this route as the second user too, and the finding names its family; the injection was sent as the user only.
  expect(cellsOf(second, "/api/orders/{id}")).toMatchObject({ access_control: "vulnerable", injection: "not_tested" });
  expect(cellsOf(second, "/api/orders", "POST")).toMatchObject({ mass_assignment: "not_tested", cross_site_request_forgery: "not_tested" });
  const user = matrixView(matrix(), { ...NO_FILTER, identity: "user" });
  expect(cellsOf(user, "/api/orders/{id}")).toMatchObject({ access_control: "vulnerable", injection: "tested" });
  expect(cellsOf(user, "/api/orders", "POST")).toMatchObject({ mass_assignment: "tested", cross_site_request_forgery: "not_tested" });
  const anonymous = matrixView(matrix(), { ...NO_FILTER, identity: "anonymous" });
  expect(cellsOf(anonymous, "/api/orders", "POST")).toMatchObject({ cross_site_request_forgery: "tested", mass_assignment: "not_tested" });
  // The finding was found as someone else, so as an identity that never attacked the family it does not light a cell.
  expect(new Set(Object.values(cellsOf(anonymous, "/api/orders/{id}")))).toEqual(new Set(["not_tested"]));
  const privileged = matrixView(matrix(), { ...NO_FILTER, identity: "privileged" });
  expect(privileged.rows.flatMap(row => row.cells).every(item => item.state === "not_tested")).toBe(true);
  const text = second.rows.find(row => row.path === "/api/orders")!.cells.find(item => item.name === "mass_assignment")!.text;
  expect(text).toBe("Mass assignment: not tested as a second user");
  // Under one identity only that identity's dot can be lit.
  expect(second.rows.flatMap(row => row.cells).every(item => item.by.every(who => who === "second_user"))).toBe(true);
});

test("a finding that no attack seen in the commands explains still shows on the grid, and only under all identities", () => {
  const found = custom({ method: "GET", path: "/search", identities: ["user"], attacks: { injection: ["user"] }, cells: { "client-side": "vulnerable", injection: "tested" }, findings: ["F007"] });
  const view = matrixView(found);
  // No class of "client-side" was attacked, so every class of the family shows the finding.
  expect(cellsOf(view, "/search")).toMatchObject({ cross_site_scripting: "vulnerable", cross_site_request_forgery: "vulnerable", open_redirect: "vulnerable", injection: "tested" });
  expect(view.rows[0]!.findings).toEqual(["F007"]);
  // As one identity, nothing was attacked in that family by it: nothing shows.
  expect(cellsOf(matrixView(found, { ...NO_FILTER, identity: "user" }), "/search")).toMatchObject({ cross_site_scripting: "not_tested", injection: "tested" });
  // Where one class of the family was attacked, only it shows the finding.
  const placed = custom({ attacks: { cross_site_scripting: ["user"] }, identities: ["user"], cells: { "client-side": "vulnerable" } });
  expect(cellsOf(matrixView(placed), "/api/x")).toMatchObject({ cross_site_scripting: "vulnerable", cross_site_request_forgery: "not_tested", open_redirect: "not_tested" });
});

test("a waiver is shown as not applicable, and an attack whose identity was not told is tried under all identities only", () => {
  const waived = custom({ attacks: { injection: ["user"] }, identities: ["user"], cells: { injection: "not_applicable" } });
  expect(cellsOf(matrixView(waived), "/api/x")).toMatchObject({ injection: "not_applicable", command_execution: "not_applicable", access_control: "not_tested" });
  expect(matrixView(waived).rows[0]!.cells.find(item => item.name === "injection")!.text).toBe("Injection: not applicable");
  const unpaired = custom({ attacks: { access_control: [] }, identities: ["user"], cells: { "access control": "tested" } });
  const all = matrixView(unpaired).rows[0]!.cells.find(item => item.name === "access_control")!;
  expect(all).toMatchObject({ state: "tested", unpaired: true, by: [] });
  expect(all.text).toBe("Access control: tested, as an identity the reading did not tell");
  expect(matrixView(unpaired, { ...NO_FILTER, identity: "user" }).rows[0]!.cells.find(item => item.name === "access_control")!.state).toBe("not_tested");
});

test("a class or a family named like something every object has is looked up in what the route holds, never in what it inherits", () => {
  const odd = readCoverageRecord({
    schema: COVERAGE_SCHEMA,
    routes: [
      { method: "GET", path: "/a", identities: ["user"], attacks: {}, cells: {} },
      { method: "GET", path: "/b", identities: ["user"], attacks: { toString: ["user"] }, cells: { valueOf: "tested" } },
    ],
    classes: [{ name: "constructor", family: "valueOf", state: "examined" }, { name: "toString", family: "valueOf", state: "examined" }],
    families: [{ name: "valueOf", classes: ["constructor", "toString"], routes_attacked: 1 }],
  })!;
  const view = matrixView(odd);
  expect(Object.entries(cellsOf(view, "/a"))).toEqual([["constructor", "not_tested"], ["toString", "not_tested"]]);
  expect(Object.entries(cellsOf(view, "/b"))).toEqual([["constructor", "not_tested"], ["toString", "tested"]]);
  expect(matrixView(odd, { ...NO_FILTER, identity: "user" }).rows.flatMap(row => row.cells.map(cell => cell.state)).sort()).toEqual(["not_tested", "not_tested", "not_tested", "tested"]);
  // The record has one family, and "/b" was attacked in it: only "/a" has something left.
  expect(nextToTest(odd, "user").map(item => item.path)).toEqual(["/a"]);
  expect(() => renderToStaticMarkup(createElement(CoverageView, { coverage: { state: "ready", matrix: odd }, error: null, live: false }))).not.toThrow();
});

test("every state has a name and a meaning, and none of them says a route is clean", () => {
  expect([...STATES]).toEqual([...CELL_STATES]);
  for (const state of STATES) {
    expect(STATE_LABEL[state], state).toBeTruthy();
    expect(STATE_MEANING[state], state).toBeTruthy();
  }
  expect(STATE_MEANING.not_tested).toContain("not a clean result");
  expect(STATE_MEANING.tested).toContain("can still hide a flaw");
  expect(STATE_MEANING.not_applicable).toContain("never sets one");
  expect(MATRIX_FOOTNOTE).toContain("not a clean result");
  for (const meaning of [...STATES.map(state => STATE_MEANING[state]), MATRIX_FOOTNOTE]) expect(meaning).not.toMatch(/\bsafe\b|\bsecure\b/i);
});

// --- the filters -----------------------------------------------------------------------------------------------------------------

test("the least covered routes come first, those that change something before those that only read", () => {
  expect(paths(matrixView(matrix()))).toEqual(["GET /api/health", "- /api/search", "- /api/users", "POST /api/orders", "GET /api/orders/{id}"]);
  const view = matrixView(matrix());
  expect(view.total).toBe(5);
  expect(view.rows.map(row => row.covered.length)).toEqual([0, 0, 0, 2, 2]);
  expect(view.rows.find(row => row.path === "/api/orders/{id}")).toMatchObject({ covered: ["access control", "injection"], missing: ["authentication and sessions", "server-side requests and files", "client-side", "business logic"] });
  const changes = custom({ method: "GET", path: "/b" }, { routes: [
    { method: "GET", path: "/b", identities: [], attacks: {}, cells: {} },
    { method: "DELETE", path: "/z", identities: [], attacks: {}, cells: {} },
    { method: "GET", path: "/a", identities: [], attacks: {}, cells: {} },
  ] });
  expect(paths(matrixView(changes))).toEqual(["DELETE /z", "GET /a", "GET /b"]);
});

test("the routes nothing was attacked on are the engine's count, and so are the routes never tested as a second user", () => {
  const summary = matrix().summary!;
  const none = matrixView(matrix(), { ...NO_FILTER, rows: "untested" });
  expect(paths(none)).toEqual(["GET /api/health", "- /api/search", "- /api/users"]);
  expect(none.rows).toHaveLength(summary.routesNotAttacked);
  const second = matrixView(matrix(), { identity: "second_user", rows: "untested", query: "" });
  expect(second.rows).toHaveLength(summary.routesNeverAsSecondUser);
  // As the second user none of them has anything covered, so the one that changes something comes first.
  expect(paths(second)).toEqual(["POST /api/orders", "GET /api/health", "- /api/search", "- /api/users"]);
  // Tested as the user: every route that was not requested as one, in either way.
  expect(paths(matrixView(matrix(), { identity: "user", rows: "untested", query: "" }))).toEqual(["GET /api/health", "- /api/search", "- /api/users"]);
  expect(matrixView(matrix(), { identity: "privileged", rows: "untested", query: "" }).rows).toHaveLength(5);
  expect(testedAs(matrix().routes[0]!, "anonymous")).toBe(true);
  expect(testedAs(matrix().routes[0]!, "user")).toBe(false);
});

test("the search keeps the routes whose method and path contain the words, whatever their case, and trims what was typed", () => {
  expect(paths(matrixView(matrix(), { ...NO_FILTER, query: "ORDERS" }))).toEqual(["POST /api/orders", "GET /api/orders/{id}"]);
  expect(paths(matrixView(matrix(), { ...NO_FILTER, query: "  post " }))).toEqual(["POST /api/orders"]);
  expect(paths(matrixView(matrix(), { ...NO_FILTER, query: "{id}" }))).toEqual(["GET /api/orders/{id}"]);
  expect(matrixView(matrix(), { ...NO_FILTER, query: "nothing like this" }).rows).toEqual([]);
  // The filters add up, and the total stays the record's.
  const both = matrixView(matrix(), { identity: "second_user", rows: "untested", query: "orders" });
  expect(paths(both)).toEqual(["POST /api/orders"]);
  expect(both.total).toBe(5);
});

test("the options say what the row filter keeps for the identity chosen", () => {
  expect(rowOptions("all")).toEqual([{ value: "all", label: "All routes" }, { value: "untested", label: "Routes nothing was attacked on" }]);
  expect(rowOptions("second_user")[1]).toEqual({ value: "untested", label: "Routes never tested as a second user" });
  expect(IDENTITY_OPTIONS.map(option => option.value)).toEqual(["all", "anonymous", "user", "second_user", "privileged"]);
  expect(IDENTITY_OPTIONS.map(option => option.label)).toEqual(["All identities", "Anonymous", "User", "Second user", "Privileged"]);
  expect(routesSummary(5, 5)).toBe("5 routes");
  expect(routesSummary(1, 1)).toBe("1 route");
  expect(routesSummary(3, 1200)).toBe("3 of 1,200 routes");
});

// --- to test next ------------------------------------------------------------------------------------------------------------------

test("what to test next puts the routes nobody requested first, then those that change something, then those that name an object", () => {
  const items = nextToTest(matrix());
  expect(items.map(item => `${item.method || "-"} ${item.path}`)).toEqual(["- /api/search", "- /api/users", "POST /api/orders", "GET /api/orders/{id}", "GET /api/health"]);
  expect(items[0]).toMatchObject({ why: "No request was seen on it yet", handedOut: true, findings: [] });
  // A route attacked in some families says which are left, naming at most three, and a family's own "and" is not read as a list's.
  expect(items[2]!.why).toBe("Not tried: injection, authentication and sessions, server-side requests and files, and 1 more (4 of 6 families)");
  expect(items[3]).toMatchObject({ why: "Not tried: authentication and sessions, server-side requests and files, client-side, and 1 more (4 of 6 families)", findings: ["F001"] });
  expect(items[4]!.why).toBe("Nothing was attacked on it");
});

test("with an identity chosen, what to test next is what that identity has not tried", () => {
  const items = nextToTest(matrix(), "second_user");
  expect(items.map(item => item.why)).toEqual([
    "No request was seen on it yet", "No request was seen on it yet",
    "Nothing was attacked on it as a second user", "Not tried as a second user: injection, authentication and sessions, server-side requests and files, and 2 more (5 of 6 families)",
    "Nothing was attacked on it as a second user",
  ]);
  expect(items.find(item => item.path === "/api/orders/{id}")!.findings).toEqual(["F001"]);
});

test("a route that was attacked in every family is not on the list, and a family handed out and still empty is said", () => {
  const families = ["access control", "injection", "authentication and sessions", "server-side requests and files", "client-side", "business logic"];
  const complete = custom({ attacks: { access_control: ["user"], injection: ["user"], authentication_and_session: ["user"], path_traversal: ["user"], open_redirect: ["user"], race_condition: ["user"] }, identities: ["user"], cells: Object.fromEntries(families.map(family => [family, "tested"])) });
  expect(nextToTest(complete)).toEqual([]);
  expect(matrixView(complete).rows[0]).toMatchObject({ covered: families, missing: [] });
  const handed = custom({ attacks: { injection: ["user"] }, identities: ["user"], cells: { injection: "tested" }, assigned: ["client-side"] });
  expect(nextToTest(handed)[0]).toMatchObject({ handedOut: true });
  // A family that was handed out and has since been attacked is not "still empty".
  const filled = custom({ attacks: { injection: ["user"], cross_site_scripting: ["user"] }, identities: ["user"], cells: { injection: "tested", "client-side": "tested" }, assigned: ["client-side"] });
  expect(nextToTest(filled)[0]).toMatchObject({ handedOut: false });
});

// --- the banner and the notes ---------------------------------------------------------------------------------------------------

test("the banner counts the routes never tested as a second user, as the engine does", () => {
  expect(secondUserBanner(matrix())).toEqual({
    tone: "warn", routes: 4, headline: "4 of 5 routes never tested as a second user",
    detail: "No request sent as a second user was seen on them in the commands the testers ran. A flaw that lets one account reach another account's data shows only when the same request is sent as a second user.",
  });
  // While the run works the testers are not done: the same routes are "not yet" tested, not "never".
  expect(secondUserBanner(matrix(), { live: true })).toEqual({
    tone: "warn", routes: 4, headline: "4 of 5 routes not yet tested as a second user",
    detail: "No request sent as a second user has been seen on them so far in the commands the testers ran. A flaw that lets one account reach another account's data shows only when the same request is sent as a second user.",
  });
  expect(secondUserBanner(matrix(), { live: false })).toEqual(secondUserBanner(matrix()));
  const everyone = custom({ identities: ["second_user"] }, { summary: { ...example.summary, routes: 1, routes_never_as_second_user: 0 } });
  expect(secondUserBanner(everyone)).toMatchObject({ tone: "ok", routes: 0, headline: "Every route was tested as a second user at least once (1 route)" });
  expect(secondUserBanner(everyone).detail).toContain("not that the answers were right");
  const nothing = custom({}, { routes: [], summary: { ...example.summary, routes: 0, routes_never_as_second_user: 0 } });
  expect(secondUserBanner(nothing)).toMatchObject({ tone: "none", routes: 0, headline: "No route is known yet" });
  // Without the run's own figures it counts the rows it has.
  const counted = readCoverageRecord({ ...example.record, summary: undefined })!;
  expect(secondUserBanner(counted)).toMatchObject({ tone: "warn", routes: 4, headline: "4 of 5 routes never tested as a second user" });
  expect(secondUserBanner(readCoverageRecord({ ...example.record, summary: { ...example.summary, routes: 1200, routes_never_as_second_user: 900 } })!).headline).toBe("900 of 1,200 routes never tested as a second user");
});

test("the tiles beside the figure are the matrix's own numbers, and none without a summary", () => {
  expect(matrixStats(readCoverage(example.summary))).toEqual([
    { label: "Routes", value: "5", note: "2 attacked at least once" },
    { label: "Never attacked", value: "3", note: "Nothing was attacked on them" },
    { label: "Classes not examined", value: "12", note: "No command sent them anywhere: not clean" },
  ]);
  expect(matrixStats(undefined)).toEqual([]);
  const full = readCoverage({ pairs: 6, routes: 1, percent: 100, pairs_attacked: 6, routes_attacked: 1 });
  expect(matrixStats(full).slice(1)).toEqual([
    { label: "Never attacked", value: "0", note: "Every route was attacked" },
    { label: "Classes not examined", value: "0", note: "Every class was sent somewhere" },
  ]);
});

test("the notes under the matrix say how far to trust it: live, ended early, cut, unplaced findings, failed readings", () => {
  expect(matrixNotes(matrix(), { live: false })).toEqual([]);
  const live = readCoverageRecord({ ...example.record, live: true })!;
  expect(matrixNotes(live, { live: true })).toEqual(["Updated while the run works. A cell shows as vulnerable when the run ends, once its findings are placed on a route and a family."]);
  expect(matrixNotes(live, { live: false })[0]).toContain("The run ended before it wrote its final record");
  expect(matrixNotes(live, { live: false })[0]).toContain("no cell is marked vulnerable");
  const heavy = readCoverageRecord({ ...example.record, routes_omitted: 40, findings_not_placed: 2, summary: { ...example.summary, readings_failed: 3 } })!;
  expect(matrixNotes(heavy, { live: false })).toEqual([
    "40 more routes are not listed: the record keeps 2,000 at most, and the figures above count them all.",
    "2 findings could not be placed on a route and a family, so no cell shows them.",
    "3 readings of the testers' commands failed, so some attacks may be missing from the matrix.",
  ]);
  const one = readCoverageRecord({ ...example.record, routes_omitted: 1, findings_not_placed: 1, summary: { ...example.summary, readings_failed: 1 } })!;
  expect(matrixNotes(one, { live: false })).toEqual([
    "1 more route is not listed: the record keeps 2,000 at most, and the figures above count them all.",
    "1 finding could not be placed on a route and a family, so no cell shows it.",
    "1 reading of the testers' commands failed, so some attacks may be missing from the matrix.",
  ]);
});

test("a tab with no matrix says why in words that fit the run", () => {
  expect(emptyCoverageText("pending", { live: true })).toContain("appears once the testers have run their first commands");
  expect(emptyCoverageText(undefined, { live: true })).toContain("updates while the run works");
  expect(emptyCoverageText("none", { live: false })).toContain("kept no coverage record");
  expect(emptyCoverageText("none", { live: false })).toContain("switched off");
  expect(emptyCoverageText("unreadable", { live: false })).toContain("could not be read");
});

// --- what is drawn -----------------------------------------------------------------------------------------------------------------

const render = (coverage: PentestRunCoverage, options: { live?: boolean; error?: string | null; summary?: ReturnType<typeof readCoverage> } = {}) =>
  renderToStaticMarkup(createElement(CoverageView, { coverage, error: options.error ?? null, live: options.live ?? false, summary: options.summary }));

test("the matrix is drawn with one row for each route, one column for each class, and each cell says its state in words", () => {
  const html = render({ state: "ready", matrix: matrix() });
  const body = text(html);
  expect(body).toContain("4 of 5 routes never tested as a second user");
  expect(text(render({ state: "ready", matrix: matrix() }, { live: true }))).toContain("4 of 5 routes not yet tested as a second user");
  expect(body).toContain("Show these routes");
  expect(body).toContain("Coverage 13%");
  expect(body).toContain("2 of 5 routes attacked");
  expect(body).toContain("To test next");
  // 5 routes and 16 classes: a tbody row for each route, a cell for each class.
  expect(html.match(/<tbody>[\s\S]*<\/tbody>/)![0].match(/<tr[ >]/g)).toHaveLength(5);
  expect(html.match(/class="rcov-cell"/g)).toHaveLength(5 * 16);
  expect(html.match(/data-state="vulnerable"/g)!.length).toBeGreaterThanOrEqual(1);
  expect(html).toContain("Access control: a finding names this family; tested as a user and a second user");
  expect(html).toContain("Mass assignment: not tested");
  // The four states and the not examined mark are in the legend, and the headings of the classes no command sent are marked.
  for (const label of ["Not tested", "Tested", "Vulnerable", "Not applicable", "Class not examined"]) expect(body).toContain(label);
  expect(html.match(/rcov-class is-unexamined/g)).toHaveLength(12);
  expect(html).toContain('scope="row"');
  expect(html).toContain('<code>/api/orders/{id}</code>');
  expect(body).toContain("F001");
  // Nothing on it says a route is clean or safe.
  expect(body).toContain("not a clean result");
  // (The engine's own sentence says what the share is not: "not what is safe".)
  expect(body).not.toMatch(/(?<!not what )\b(is|are) (clean|safe|secure)\b/i);
});

test("a finding named on a route links to it in the Findings tab when the page says where it is, and is plain text otherwise", () => {
  const link = (finding: string) => `#/pentests/p/runs/r/findings/p%3Ar%3A${finding}`;
  const linked = renderToStaticMarkup(createElement(CoverageView, { coverage: { state: "ready", matrix: matrix() }, error: null, live: false, findingHref: link }));
  expect(linked).toContain('<a class="rcov-tag is-finding" href="#/pentests/p/runs/r/findings/p%3Ar%3AF001"');
  expect(linked).not.toContain('<span class="rcov-tag is-finding"');
  expect(render({ state: "ready", matrix: matrix() })).toContain('<span class="rcov-tag is-finding" title="A finding names this route">F001</span>');
  // The tab builds the link from the pentest, the run and the finding, as the Findings tab's own links are.
  expect(source("web/src/pages/pentests/RunCoverage.tsx")).toContain('pentestHash(id, "runs", runId, "findings", `${id}:${runId}:${finding}`)');
});

test("a route's name is shown as text, so what the target printed in it can never become markup", () => {
  const hostile = custom({ path: "/<img src=x onerror=alert(1)>", identities: ["user"], attacks: { injection: ["user"] }, cells: { injection: "tested" } });
  const html = render({ state: "ready", matrix: hostile });
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
});

test("a run that works says the matrix is live, and a run with no matrix says why instead of drawing an empty one", () => {
  const live = readCoverageRecord({ ...example.record, live: true })!;
  expect(text(render({ state: "ready", matrix: live }, { live: true }))).toContain("Updated while the run works");
  expect(text(render({ state: "ready", matrix: live }, { live: false }))).toContain("The run ended before it wrote its final record");
  const pending = render({ state: "pending" }, { live: true, summary: readCoverage(example.event) });
  expect(text(pending)).toContain("Coverage so far");
  expect(text(pending)).toContain("The matrix appears once the testers have run their first commands");
  expect(pending).not.toContain("<table");
  const none = render({ state: "none" });
  expect(text(none)).toContain("This run kept no coverage record");
  expect(text(none)).not.toContain("Coverage");
  expect(none).not.toContain("<table");
  expect(text(render({ state: "unreadable" }))).toContain("could not be read");
  expect(text(render({ state: "none" }, { error: "The run could not be read." }))).toContain("The run could not be read.");
});

test("a record with no route draws no table, and says so", () => {
  const empty = readCoverageRecord({ schema: COVERAGE_SCHEMA, routes: [], summary: { ...example.summary, routes: 0, pairs: 0, percent: null, routes_attacked: 0, routes_not_attacked: 0, routes_never_as_second_user: 0 } })!;
  const html = render({ state: "ready", matrix: empty });
  expect(text(html)).toContain("No route is known yet");
  expect(text(html)).toContain("The record lists no route.");
  expect(html).not.toContain("<table");
});

test("a long matrix is drawn a page of routes at a time", () => {
  const routes = Array.from({ length: ROW_STEP + 30 }, (_, index) => ({ method: "GET", path: `/api/item${String(index).padStart(3, "0")}`, identities: ["user"], attacks: { injection: ["user"] }, cells: { injection: "tested" } }));
  const big = readCoverageRecord({ ...example.record, routes, summary: undefined })!;
  const html = render({ state: "ready", matrix: big });
  expect(html.match(/<tbody>[\s\S]*<\/tbody>/)![0].match(/<tr[ >]/g)).toHaveLength(ROW_STEP);
  expect(text(html)).toContain("Show 30 more of 30 routes left");
  // The "to test next" list shows a few at a time as well.
  expect(html.match(/<ol class="rcov-next"[\s\S]*?<\/ol>/)![0].match(/<li>/g)).toHaveLength(NEXT_STEP);
  expect(text(html)).toContain(`Show ${NEXT_STEP} more of ${ROW_STEP + 30 - NEXT_STEP} routes left`);
});

test("the figures in the tab are the same as the ones the run's overview shows", () => {
  // The overview reads the report's summary; the tab reads the record's own copy of it: they are the same numbers.
  const record = matrix();
  const report = readCoverage(example.summary)!;
  expect(record.summary).toMatchObject({ percent: report.percent, pairs: report.pairs, routes: report.routes, routesNeverAsSecondUser: report.routesNeverAsSecondUser, classesNotExamined: report.classesNotExamined });
});

test("the identities are the engine's, with a word for each", () => {
  const who: CoverageIdentity[] = ["anonymous", "user", "second_user", "privileged"];
  expect(IDENTITY_OPTIONS.slice(1).map(option => option.value)).toEqual(who);
});

// --- a family the owner left out ---------------------------------------------------------------------------------------------------

/** The example record as the engine writes it when the owner left families out: the mark on the family, and the summary's list. */
const leftOut = (...names: string[]): PentestCoverageMatrix => readCoverageRecord({
  ...example.record,
  families: example.record.families.map(family => (names.includes(family.name) ? { ...family, skipped: true } : family)),
  summary: { ...example.record.summary, families_skipped: names },
})!;

test("a family the owner left out keeps its columns, marked as left out, and its classes are not 'not examined'", () => {
  const groups = columnsOf(leftOut("injection"));
  expect(groups.map(group => [group.family, group.skipped])).toEqual([
    ["access control", false], ["injection", true], ["authentication and sessions", false], ["server-side requests and files", false], ["client-side", false], ["business logic", false],
  ]);
  expect(groups[1]!.classes.every(item => item.skipped)).toBe(true);
  expect(groups.flatMap(group => group.classes).filter(item => item.skipped)).toHaveLength(5);
  expect(columnsOf(matrix()).flatMap(group => group.classes).some(item => item.skipped)).toBe(false);
});

test("the cells of a family the owner left out say so, and are not drawn as not tested", () => {
  const view = matrixView(leftOut("injection"));
  const row = view.rows.find(item => item.path === "/api/orders")!;
  const cells = Object.fromEntries(row.cells.map(cell => [cell.name, cell]));
  // Nothing in injection was attacked on this route, and the owner left the family out: not a gap.
  expect(cells.command_execution).toMatchObject({ state: "not_tested", skipped: true, text: "Command execution: left out by the owner, not a gap" });
  expect(cells.injection).toMatchObject({ skipped: true });
  // The other families are what they were.
  expect(cells.access_control).toMatchObject({ skipped: false });
  expect(cells.cross_site_scripting).toMatchObject({ state: "not_tested", skipped: false, text: "XSS: not tested" });
  // An attack seen in a family the owner left out anyway is shown as an attack, and a finding as a finding.
  const orders = view.rows.find(item => item.path === "/api/orders/{id}")!;
  expect(orders.cells.find(cell => cell.name === "injection")).toMatchObject({ state: "tested", skipped: false });
  // With an identity chosen the same holds: a left-out family is not "not tested as" someone.
  const second = matrixView(leftOut("injection"), { ...NO_FILTER, identity: "second_user" });
  expect(second.rows.find(item => item.path === "/api/orders")!.cells.find(cell => cell.name === "command_execution")).toMatchObject({ skipped: true, text: "Command execution: left out by the owner, not a gap" });
  // A waiver stays a waiver.
  const waived = custom({ attacks: {}, cells: { injection: "not_applicable" } }, { families: example.record.families.map(family => (family.name === "injection" ? { ...family, skipped: true } : family)) });
  expect(matrixView(waived).rows[0]!.cells.find(cell => cell.name === "injection")).toMatchObject({ state: "not_applicable", skipped: false });
});

test("a family the owner left out is never missing from a route, and 'to test next' does not ask for it", () => {
  const plain = matrixView(matrix()).rows.find(row => row.path === "/api/orders")!;
  const kept = matrixView(leftOut("injection", "client-side")).rows.find(row => row.path === "/api/orders")!;
  expect(plain.missing).toContain("injection");
  expect(kept.missing).not.toContain("injection");
  expect(kept.missing).not.toContain("client-side");
  expect(kept.missing).toEqual(plain.missing.filter(family => family !== "injection" && family !== "client-side"));
  const lines = nextToTest(leftOut("injection")).map(item => item.why);
  expect(lines.some(line => /injection/i.test(line))).toBe(false);
  // 6 families, 1 left out: the line speaks of the 5 the run was asked to test (the bug said "4 of 6").
  expect(lines.find(line => line.startsWith("Not tried"))).toMatch(/\(\d of 5 families\)$/);
  expect(nextToTest(matrix()).map(item => item.why).find(line => line.startsWith("Not tried"))).toMatch(/\(\d of 6 families\)$/);
  // A route attacked in every family the run was asked to test has nothing left, though its left-out family was not attacked.
  const asked = ["access control", "authentication and sessions", "server-side requests and files", "client-side", "business logic"];
  const complete = custom(
    { attacks: { access_control: ["user"], authentication_and_session: ["user"], path_traversal: ["user"], open_redirect: ["user"], race_condition: ["user"] }, identities: ["user"], cells: Object.fromEntries(asked.map(family => [family, "tested"])) },
    { families: example.record.families.map(family => (family.name === "injection" ? { ...family, skipped: true } : family)) },
  );
  expect(nextToTest(complete)).toEqual([]);
  expect(matrixView(complete).rows[0]).toMatchObject({ covered: asked, missing: [] });
  expect(nothingNextText(complete)).toBe("Every route in the record has an attack of every family that was not left out. That says what was attacked, not that it is safe.");
  expect(nothingNextText(matrix())).toBe("Every route in the record has an attack of every family. That says what was attacked, not that it is safe.");
});

test("with every family left out nothing is waiting on a test, and the tab says why", () => {
  const all = leftOut(...example.record.families.map(family => family.name));
  expect(nextToTest(all)).toEqual([]);
  expect(matrixView(all).rows.every(row => row.missing.length === 0)).toBe(true);
  expect(nothingNextText(all)).toContain("The owner left out every family this matrix measures");
  expect(text(render({ state: "ready", matrix: all }))).toContain("The owner left out every family this matrix measures");
});

test("the notes name the families the owner left out, and none appears when nothing was left out", () => {
  expect(matrixNotes(leftOut("injection"), { live: false })).toEqual([
    "Left out by the owner: injection. Nothing was assigned to it, so its cells are not gaps and the coverage figure does not count it. No finding there does not mean no weakness.",
  ]);
  const two = matrixNotes(leftOut("injection", "business logic"), { live: false });
  expect(two).toEqual([
    "Left out by the owner: injection and business logic. Nothing was assigned to them, so their cells are not gaps and the coverage figure does not count them. No finding there does not mean no weakness.",
  ]);
  expect(matrixNotes(matrix(), { live: false }).some(note => note.includes("Left out by the owner"))).toBe(false);
});

test("the tab draws a family the owner left out as left out, in its columns, its cells, its legend and its notes", () => {
  const html = render({ state: "ready", matrix: leftOut("injection") });
  const body = text(html);
  // 5 routes and 16 classes, as ever; the 5 columns of the family are left out and the others are not.
  expect(html.match(/class="rcov-cell"/g)).toHaveLength(5 * 16);
  expect(html.match(/class="rcov-cell" data-state="left_out"/g)).toHaveLength(5 * 5 - 1);
  expect(html.match(/rcov-class is-left-out/g)).toHaveLength(5);
  // Their headings are not marked as "not examined": 12 classes were not examined, 5 of them in the family left out.
  expect(html.match(/rcov-class is-unexamined/g)).toHaveLength(12 - 4);
  expect(html).toContain("rcov-family is-left-out");
  expect(body).toContain("Left out by the owner");
  expect(html).toContain("Command execution: left out by the owner, not a gap");
  expect(html).toContain("Injection: left out by the owner, not a gap");
  expect(html).toContain("Left out by the owner: injection. Nothing was assigned to it");
  expect(body).not.toContain("Not tried: injection");
  expect(body).not.toMatch(/Not tried[^.]*injection/);
  // The coverage figure says it too (the engine's own words).
  expect(body).toContain("1 family left out by the owner");
  // A run that left nothing out shows none of it.
  const plain = render({ state: "ready", matrix: matrix() });
  expect(plain).not.toContain("left_out");
  expect(text(plain)).not.toContain("Left out by the owner");
});
