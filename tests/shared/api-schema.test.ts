import { expect, test } from "bun:test";
import { GRAPHQL_INTROSPECTION, parseGraphqlEvent, schemaOperations } from "../../src/shared/api-schema";
import type { PentestEvent } from "../../src/shared/pentest";

/**
 * The graphql schema a run's mapping read, as the dashboard reads it from the run's events. The events are files on disk and what
 * is in them comes from the target, so the reader types and cuts every field and gives nothing for an event that is not a schema.
 */

const event = (extra: Record<string, unknown> = {}): PentestEvent => ({
  at: "2026-12-23T10:00:00.000Z", event: "graphql", url: "https://shop.test/graphql", path: "/graphql", introspection: "full", types: 10,
  queries: [{ name: "user", args: [{ name: "id", type: "ID!" }], returns: "User" }],
  mutations: [{ name: "deleteUser", args: [{ name: "id", type: "ID!" }], returns: "Boolean" }],
  subscriptions: [], omitted: 0, type_names: [], ...extra,
});

test("an event the engine wrote for a schema is read field by field", () => {
  const schema = parseGraphqlEvent(event())!;
  expect(schema).toEqual({
    url: "https://shop.test/graphql", path: "/graphql", introspection: "full", types: 10,
    queries: [{ name: "user", args: [{ name: "id", type: "ID!" }], returns: "User" }],
    mutations: [{ name: "deleteUser", args: [{ name: "id", type: "ID!" }], returns: "Boolean" }],
    subscriptions: [], omitted: 0, typeNames: [],
  });
  expect(schemaOperations(schema).map(item => `${item.kind}:${item.operation.name}`)).toEqual(["query:user", "mutation:deleteUser"]);
});

test("every way an endpoint can answer is a kind the reader knows, and an unknown one is not a schema", () => {
  expect(GRAPHQL_INTROSPECTION).toEqual(["full", "trimmed", "minimal", "off"]);
  for (const tier of GRAPHQL_INTROSPECTION) expect(parseGraphqlEvent(event({ introspection: tier }))?.introspection).toBe(tier);
  expect(parseGraphqlEvent(event({ introspection: "everything" }))).toBeUndefined();
  expect(parseGraphqlEvent(event({ introspection: undefined }))).toBeUndefined();
});

test("an event that is not a schema, or does not say where its endpoint is, gives nothing", () => {
  expect(parseGraphqlEvent({ at: "x", event: "asset", url: "https://shop.test/graphql", path: "/graphql" })).toBeUndefined();
  expect(parseGraphqlEvent(event({ path: "graphql" }))).toBeUndefined();
  expect(parseGraphqlEvent(event({ path: 5 }))).toBeUndefined();
  expect(parseGraphqlEvent(event({ url: "not a url" }))).toBeUndefined();
  expect(parseGraphqlEvent(event({ url: "javascript:alert(1)" }))).toBeUndefined();
  expect(parseGraphqlEvent(event({ url: 7 }))).toBeUndefined();
});

test("a damaged field is repaired to nothing and never throws, whatever the file holds", () => {
  const schema = parseGraphqlEvent(event({
    types: -4, omitted: "many", queries: "no", mutations: [null, 5, "x", { name: "" }, { name: "ok", args: "none", returns: 3, more: -1 }],
    subscriptions: [{ name: "s", args: [null, { name: "" }, { name: "a" }, { name: "b", type: 9 }] }], type_names: [1, null, "T", ""],
  }))!;
  expect(schema.types).toBe(0);
  expect(schema.omitted).toBe(0);
  expect(schema.queries).toEqual([]);
  expect(schema.mutations).toEqual([{ name: "ok", args: [], returns: "" }]);
  expect(schema.subscriptions).toEqual([{ name: "s", args: [{ name: "a", type: "" }, { name: "b", type: "" }], returns: "" }]);
  expect(schema.typeNames).toEqual(["T"]);
  expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
});

test("what the reader keeps is bounded, and text is cut and cleaned of control characters", () => {
  const many = Array.from({ length: 500 }, (_, index) => ({
    name: `op${index}`, args: Array.from({ length: 60 }, (__, n) => ({ name: `a${n}`, type: "Int" })), returns: "R".repeat(400), more: 3,
  }));
  const schema = parseGraphqlEvent(event({ queries: many, type_names: Array.from({ length: 900 }, (_, index) => `T${index}`), types: 5_000_000_000 }))!;
  expect(schema.queries).toHaveLength(200);
  expect(schema.queries[0]!.args).toHaveLength(24);
  expect(schema.queries[0]!.returns).toHaveLength(120);
  expect(schema.queries[0]!.more).toBe(3);
  expect(schema.typeNames).toHaveLength(200);
  expect(schema.types).toBe(1_000_000_000);
  const messy = parseGraphqlEvent(event({ queries: [{ name: "a\u0000b\nc", args: [], returns: "U\u001fser" }], path: "/graph\tql" }))!;
  expect(messy.queries[0]).toEqual({ name: "a b c", args: [], returns: "U ser" });
  expect(messy.path).toBe("/graph ql");
});

test("an operation keeps the count of arguments the engine left out only when there were some", () => {
  const schema = parseGraphqlEvent(event({ queries: [{ name: "a", args: [], returns: "X", more: 4 }, { name: "b", args: [], returns: "X", more: 0 }] }))!;
  expect(schema.queries[0]).toHaveProperty("more", 4);
  expect(schema.queries[1]).not.toHaveProperty("more");
});
