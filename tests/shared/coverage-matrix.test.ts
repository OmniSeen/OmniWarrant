import { expect, test } from "bun:test";
import example from "../../src/harnesses/pentest/engine/tests/coverage_example.json";
import {
  COVERAGE_IDENTITIES, COVERAGE_SCHEMA, MAX_MATRIX_BYTES, MAX_MATRIX_ROUTES, cleanText, readCoverageFile, readCoverageRecord,
} from "../../src/shared/coverage-matrix";

/**
 * The coverage record the Coverage tab draws (coverage.json). The engine writes it (ph4/frontier.py) and its own test checks the example
 * file against what it builds, so these tests read the file the engine's test keeps honest: a field renamed on one side fails the other.
 */

const record = example.record;
const routeAt = (path: string, method?: string) => {
  const matrix = readCoverageRecord(record)!;
  return matrix.routes.find(route => route.path === path && (method === undefined || route.method === method))!;
};

test("the record the engine writes is read route by route, class by class", () => {
  const matrix = readCoverageRecord(record)!;
  expect(matrix.live).toBe(false);
  expect(matrix.summary).toMatchObject({ percent: 13, pairs: 30, pairsAttacked: 4, routes: 5, routesAttacked: 2, routesNotAttacked: 3, routesNeverAsSecondUser: 4 });
  expect(matrix.routes.map(route => `${route.method || "-"} ${route.path}`)).toEqual([
    "GET /api/health", "- /api/search", "- /api/users", "POST /api/orders", "GET /api/orders/{id}",
  ]);
  expect(matrix.families.map(family => family.name)).toEqual([
    "access control", "injection", "authentication and sessions", "server-side requests and files", "client-side", "business logic",
  ]);
  expect(matrix.families.find(family => family.name === "access control")).toEqual({ name: "access control", classes: ["access_control", "mass_assignment"], routesAttacked: 2 });
  expect(matrix.classes).toHaveLength(16);
  expect(matrix.classes.filter(item => item.examined).map(item => item.name).sort()).toEqual(["access_control", "cross_site_request_forgery", "injection", "mass_assignment"]);
  expect(matrix.classes.find(item => item.name === "access_control")).toEqual({
    name: "access_control", family: "access control", examined: true, routes: 1, identities: ["user", "second_user"],
  });
  expect(matrix.familiesNotExamined).toEqual(["information exposure", "authentication and sessions", "server-side requests and files", "business logic"]);
  expect(matrix.next).toEqual(["GET /api/health: sent as anonymous", "/api/search: no request was seen on it yet", "/api/users: no request was seen on it yet"]);
  expect(matrix).toMatchObject({ routesOmitted: 0, findingsNotPlaced: 0 });
  expect(matrix.percentBasis).toContain("not what is safe");
  expect(matrix.note).toContain("not a clean result");
});

test("each route keeps what was attacked on it, as whom, and what its families came to", () => {
  // The identities of an attack are listed in the matrix's order, whatever order the file had.
  expect(routeAt("/api/orders/{id}")).toEqual({
    method: "GET", path: "/api/orders/{id}", identities: ["user", "second_user"],
    attacks: { access_control: ["user", "second_user"], injection: ["user"] },
    cells: { "access control": "vulnerable", injection: "tested", "authentication and sessions": "not_tested", "server-side requests and files": "not_tested", "client-side": "not_tested", "business logic": "not_tested" },
    assigned: ["authentication and sessions"], findings: ["F001"],
  });
  expect(routeAt("/api/orders", "POST").attacks).toEqual({ cross_site_request_forgery: ["anonymous"], mass_assignment: ["user"] });
  // A route that was requested and not attacked, and one nobody requested (no method).
  expect(routeAt("/api/health")).toMatchObject({ method: "GET", identities: ["anonymous"], attacks: {} });
  expect(routeAt("/api/users")).toMatchObject({ method: "", identities: [], attacks: {}, findings: [] });
  // The engine never sets a waiver, and the example has none.
  const states = new Set(readCoverageRecord(record)!.routes.flatMap(route => Object.values(route.cells)));
  expect([...states].sort()).toEqual(["not_tested", "tested", "vulnerable"]);
});

test("a record whose summary agrees with its rows is what the Overview already shows", () => {
  const matrix = readCoverageRecord(record)!;
  // The rows and the summary are two views of one thing: they must not drift apart.
  expect(matrix.routes.filter(route => Object.keys(route.attacks).length === 0)).toHaveLength(matrix.summary!.routesNotAttacked);
  expect(matrix.routes.filter(route => !route.identities.includes("second_user"))).toHaveLength(matrix.summary!.routesNeverAsSecondUser);
  expect(matrix.classes.filter(item => !item.examined).map(item => item.name).sort()).toEqual([...matrix.summary!.classesNotExamined].sort());
});

test("anything that is not a record of this schema reads as no record", () => {
  const bad: unknown[] = [
    undefined, null, "coverage", 7, true, [], {}, { routes: [] },
    { schema: "ph4.coverage.v2", routes: [] }, { schema: COVERAGE_SCHEMA }, { schema: COVERAGE_SCHEMA, routes: "all of them" }, { schema: COVERAGE_SCHEMA, routes: { 0: {} } },
  ];
  for (const value of bad) expect(readCoverageRecord(value), JSON.stringify(value)).toBeUndefined();
  // An empty list of routes is a record: a run that knew none.
  expect(readCoverageRecord({ schema: COVERAGE_SCHEMA, routes: [] })).toMatchObject({ routes: [], classes: [], families: [], live: false });
});

test("a record with damaged parts keeps what is whole and never throws", () => {
  const matrix = readCoverageRecord({
    schema: COVERAGE_SCHEMA,
    routes: [
      null, "GET /a", 7, { path: 5 }, { method: "GET" }, { method: "GET", path: "api/no-slash" },
      {
        method: "get", path: "/api/ok", identities: ["user", "root", 3, "anonymous", "user"],
        attacks: { injection: ["second_user", "nobody"], access_control: "user", "": ["user"] },
        cells: { injection: "tested", "access control": "exploded", client: "vulnerable" },
        assigned: ["injection", 5, ""], findings: ["F001", "bad id with spaces", 4, "F002"],
      },
      { method: "<script>", path: "/api/odd", identities: "user", attacks: [], cells: null },
    ],
    classes: [7, { name: "" }, { name: "injection", state: "examined", routes: -3, identities: ["user"] }],
    families: ["x", { name: "injection", classes: ["injection", 4], routes_attacked: 2.9 }],
    families_not_examined: "everything", next: [4, "/api/x: no request was seen on it yet"], routes_omitted: "many", findings_not_placed: -2,
    summary: { percent: "high" }, live: "yes",
  })!;
  expect(matrix.routes).toHaveLength(2);
  expect(matrix.routes[0]).toEqual({
    method: "GET", path: "/api/ok", identities: ["anonymous", "user"],
    attacks: { injection: ["second_user"], access_control: [] },
    cells: { injection: "tested", "access control": "not_tested", client: "vulnerable" },
    assigned: ["injection"], findings: ["F001", "F002"],
  });
  // An attack whose identity list is empty was tried, and the reading did not say as whom; that is not "no attack".
  expect(Object.keys(matrix.routes[0]!.attacks)).toContain("access_control");
  expect(matrix.routes[1]).toMatchObject({ method: "", path: "/api/odd", identities: [], attacks: {}, cells: {} });
  expect(matrix.classes).toEqual([{ name: "injection", family: "", examined: true, routes: 0, identities: ["user"] }]);
  expect(matrix.families).toEqual([{ name: "injection", classes: ["injection"], routesAttacked: 2 }]);
  expect(matrix).toMatchObject({ familiesNotExamined: [], next: ["/api/x: no request was seen on it yet"], routesOmitted: 0, findingsNotPlaced: 0, summary: undefined, live: false });
});

test("a live record says so, and only the value true does", () => {
  expect(readCoverageRecord({ ...record, live: true })!.live).toBe(true);
  for (const value of [false, "true", 1, null, undefined]) expect(readCoverageRecord({ ...record, live: value })!.live).toBe(false);
});

test("words from the target and from a model are one short line of plain characters", () => {
  const hostile = "/api/\u202Eevil\u202C/\u200Bhidden\u0000/line\nbreak\r\nand\ttabs\u2028here";
  expect(cleanText(hostile, 300)).toBe("/api/ evil / hidden /line break and tabs here");
  expect(cleanText(`/${"a".repeat(400)}`, 300)).toHaveLength(300);
  expect(cleanText(`/${"a".repeat(400)}`, 300).endsWith("...")).toBe(true);
  expect(cleanText("  spaced   out  ", 50)).toBe("spaced out");
  for (const value of [undefined, null, 5, {}, []]) expect(cleanText(value, 20)).toBe("");
  const matrix = readCoverageRecord({ schema: COVERAGE_SCHEMA, routes: [{ method: "GET", path: hostile, cells: { "client\u202Eside": "tested" }, findings: ["F001\u202E"] }] })!;
  expect(matrix.routes[0]!.path).toBe("/api/ evil / hidden /line break and tabs here");
  expect(Object.keys(matrix.routes[0]!.cells)).toEqual(["client side"]);
  // A finding id with a direction mark in it is not an id.
  expect(matrix.routes[0]!.findings).toEqual(["F001"]);
});

test("a record is bounded: past 2,000 routes the rest is counted, not read", () => {
  const routes = Array.from({ length: MAX_MATRIX_ROUTES + 25 }, (_, index) => ({ method: "GET", path: `/api/item${index}` }));
  const matrix = readCoverageRecord({ schema: COVERAGE_SCHEMA, routes, routes_omitted: 10 })!;
  expect(matrix.routes).toHaveLength(MAX_MATRIX_ROUTES);
  // What the engine left out, and what this reader leaves out of a record that holds more than the engine ever writes.
  expect(matrix.routesOmitted).toBe(35);
  const many = readCoverageRecord({
    schema: COVERAGE_SCHEMA, routes: [{ method: "GET", path: "/a", attacks: Object.fromEntries(Array.from({ length: 200 }, (_, at) => [`class${at}`, ["user"]])), findings: Array.from({ length: 200 }, (_, at) => `F${at}`) }],
    next: Array.from({ length: 200 }, (_, at) => `/r${at}`), classes: Array.from({ length: 200 }, (_, at) => ({ name: `c${at}` })),
  })!;
  expect(Object.keys(many.routes[0]!.attacks)).toHaveLength(64);
  expect(many.routes[0]!.findings).toHaveLength(50);
  expect(many.next).toHaveLength(50);
  expect(many.classes).toHaveLength(64);
});

test("a name that every object inherits, or that would rewrite the object it is kept in, is only a name", () => {
  const text = JSON.stringify({ schema: COVERAGE_SCHEMA, routes: [{ method: "GET", path: "/a" }], classes: [{ name: "constructor", family: "toString", state: "examined" }], families: [{ name: "toString", classes: ["constructor"] }] })
    // JSON.parse keeps "__proto__" as a key of its own, which is how a file can carry one.
    .replace('"path":"/a"', '"path":"/a","attacks":{"__proto__":["user"],"constructor":["second_user"],"toString":[]},"cells":{"__proto__":"vulnerable","hasOwnProperty":"tested"}');
  const route = readCoverageFile(text)!.routes[0]!;
  expect(Object.entries(route.attacks)).toEqual([["constructor", ["second_user"]], ["toString", []]]);
  expect(Object.keys(route.cells)).toEqual(["hasOwnProperty"]);
  expect(Object.getPrototypeOf(route.attacks)).toBe(Object.prototype);
  expect(Object.getPrototypeOf(route.cells)).toBe(Object.prototype);
});

test("a coverage.json file is read from its text, and a file that is too big, is not JSON or is not a record is not read", () => {
  expect(readCoverageFile(JSON.stringify(record))?.routes).toHaveLength(5);
  for (const text of [undefined, "", "not json", "{", "[]", "null", "42", JSON.stringify({ schema: "other", routes: [] })]) expect(readCoverageFile(text), String(text)).toBeUndefined();
  const padded = JSON.stringify({ schema: COVERAGE_SCHEMA, routes: [], note: "x".repeat(MAX_MATRIX_BYTES) });
  expect(padded.length).toBeGreaterThan(MAX_MATRIX_BYTES);
  expect(readCoverageFile(padded)).toBeUndefined();
});

test("the identities are the engine's four, in its order", () => {
  expect([...COVERAGE_IDENTITIES]).toEqual(["anonymous", "user", "second_user", "privileged"]);
  expect(example.record.identities).toEqual([...COVERAGE_IDENTITIES]);
});

test("a family the owner left out keeps its mark, whether the record marks it, its summary names it, or both", () => {
  // As the engine writes it (ph4/frontier.py build_record): `skipped: true` on the family, and `families_skipped` in the summary.
  const marked = readCoverageRecord({
    ...record,
    families: record.families.map(family => (family.name === "injection" ? { ...family, skipped: true } : family)),
    summary: { ...record.summary, families_skipped: ["injection", "information exposure"] },
  })!;
  expect(marked.families.find(family => family.name === "injection")).toEqual({
    name: "injection", classes: ["injection", "command_execution", "template_injection", "xml_external_entity", "prototype_pollution"], routesAttacked: 1, skipped: true,
  });
  expect(marked.families.filter(family => family.skipped).map(family => family.name)).toEqual(["injection"]);
  // The summary can name a family the matrix has no column for ("information exposure" has no attack class).
  expect(marked.familiesSkipped).toEqual(["injection", "information exposure"]);
  expect(marked.summary?.familiesSkipped).toEqual(["injection", "information exposure"]);
  // Either source is enough: a summary that names the family marks it, and so does the mark alone.
  const named = readCoverageRecord({ ...record, summary: { ...record.summary, families_skipped: ["client-side"] } })!;
  expect(named.families.filter(family => family.skipped).map(family => family.name)).toEqual(["client-side"]);
  const alone = readCoverageRecord({ ...record, families: record.families.map(family => (family.name === "business logic" ? { ...family, skipped: true } : family)) })!;
  expect(alone.familiesSkipped).toEqual(["business logic"]);
  // Only the value true is a mark, and a record that leaves nothing out carries no list.
  const loose = readCoverageRecord({ ...record, families: record.families.map(family => ({ ...family, skipped: "true" })) })!;
  expect(loose.families.some(family => family.skipped)).toBe(false);
  expect("familiesSkipped" in loose).toBe(false);
  expect("familiesSkipped" in readCoverageRecord(record)!).toBe(false);
  expect(readCoverageRecord(record)!.families.some(family => "skipped" in family)).toBe(false);
});
