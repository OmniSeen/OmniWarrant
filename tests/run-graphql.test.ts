import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseGraphqlEvent, type PentestGraphqlSchema } from "../src/shared/api-schema";
import { filterGraphql, graphqlNotes, graphqlSections, graphqlSummary, graphqlTypeNames, operationSignature } from "../web/src/pages/pentests/run-graphql";

/**
 * What the Assets tab says about a graphql schema, apart from drawing it. The page only reads: mapping asked the endpoint for its
 * schema with introspection queries, and the words keep to that: a mutation is a name the schema offers, never something that was tried.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");

const schema = (extra: Record<string, unknown> = {}): PentestGraphqlSchema => parseGraphqlEvent({
  at: "2026-12-23T10:00:00.000Z", event: "graphql", url: "https://shop.test/graphql", path: "/graphql", introspection: "full", types: 9,
  queries: [{ name: "user", args: [{ name: "id", type: "ID!" }], returns: "User" }, { name: "users", args: [{ name: "first", type: "Int" }, { name: "after", type: "String" }], returns: "[User!]!" }, { name: "ping", args: [], returns: "String" }],
  mutations: [{ name: "deleteUser", args: [{ name: "id", type: "ID!" }], returns: "Boolean" }, { name: "createUser", args: [{ name: "input", type: "CreateUserInput!" }], returns: "User" }],
  subscriptions: [{ name: "userCreated", args: [], returns: "User" }], omitted: 0, type_names: [], ...extra,
})!;

test("an operation is written as a caller writes it, with the arguments the engine left out counted", () => {
  expect(operationSignature({ name: "ping", args: [], returns: "String" })).toBe("ping");
  expect(operationSignature({ name: "users", args: [{ name: "first", type: "Int" }, { name: "after", type: "String" }], returns: "[User!]!" })).toBe("users(first: Int, after: String)");
  expect(operationSignature({ name: "search", args: [{ name: "q", type: "String" }], returns: "X", more: 3 })).toBe("search(q: String, +3 more)");
  expect(operationSignature({ name: "odd", args: [{ name: "x", type: "" }], returns: "X" })).toBe("odd(x)");
});

test("the group's line counts what the schema offers, and says so when it offered little or nothing", () => {
  expect(graphqlSummary(schema())).toBe("3 queries · 2 mutations · 1 subscription");
  expect(graphqlSummary(schema({ queries: [{ name: "a", args: [], returns: "X" }], mutations: [], subscriptions: [] }))).toBe("1 query");
  expect(graphqlSummary(schema({ queries: [], mutations: [], subscriptions: [], types: 4 }))).toBe("4 types");
  expect(graphqlSummary(schema({ introspection: "off", queries: [], mutations: [], subscriptions: [], types: 0 }))).toBe("Introspection off");
  expect(graphqlSummary(schema({ introspection: "minimal", queries: [], mutations: [], subscriptions: [], types: 12, type_names: ["A", "B"] }))).toBe("12 types, names only");
});

test("each section lists its operations in the order the schema gave them, and only a section with some is there", () => {
  const sections = graphqlSections(schema());
  expect(sections.map(section => [section.kind, section.title, section.rows.length])).toEqual([["query", "Queries (3)", 3], ["mutation", "Mutations (2)", 2], ["subscription", "Subscriptions (1)", 1]]);
  expect(sections[0]!.rows.map(row => row.signature)).toEqual(["user(id: ID!)", "users(first: Int, after: String)", "ping"]);
  expect(sections[0]!.rows[1]!.returns).toBe("[User!]!");
  expect(graphqlSections(schema({ mutations: [], subscriptions: [] })).map(section => section.kind)).toEqual(["query"]);
  expect(graphqlSections(schema({ introspection: "off", queries: [], mutations: [], subscriptions: [] }))).toEqual([]);
});

test("a mutation and a subscription are said to be listed from the schema, never tried", () => {
  const [queries, mutations, subscriptions] = graphqlSections(schema());
  expect(queries!.note).toBeUndefined();
  expect(mutations!.note).toBe("Listed from the schema. Mapping sent no mutation.");
  expect(subscriptions!.note).toBe("Listed from the schema. Mapping opened no subscription.");
});

test("the notes say how much the endpoint gave and how much is left out", () => {
  expect(graphqlNotes(schema())).toEqual(["Introspection gave the whole schema."]);
  expect(graphqlNotes(schema({ introspection: "trimmed" }))[0]).toContain("types with their fields");
  expect(graphqlNotes(schema({ introspection: "minimal" }))[0]).toContain("only the names of the types");
  expect(graphqlNotes(schema({ introspection: "off" }))[0]).toBe("The endpoint answers graphql queries but gave no schema: introspection is off, or it asks for a login first.");
  expect(graphqlNotes(schema({ omitted: 1 }))[1]).toBe("1 more operation is in the schema and not listed here.");
  expect(graphqlNotes(schema({ omitted: 37 }))[1]).toBe("37 more operations are in the schema and not listed here.");
});

test("the names of the types are shown when that is all the endpoint gave, with how many more there are", () => {
  expect(graphqlTypeNames(schema())).toBe("");
  expect(graphqlTypeNames(schema({ introspection: "minimal", type_names: ["A", "B"], types: 2 }))).toBe("A, B");
  expect(graphqlTypeNames(schema({ introspection: "minimal", type_names: ["A", "B"], types: 12 }))).toBe("A, B and 10 more");
});

test("a filter keeps the schemas with a matching path or operation and cuts the operations to the ones that match", () => {
  const all = [schema(), schema({ path: "/api/graphql", url: "https://shop.test/api/graphql", queries: [{ name: "orders", args: [], returns: "Order" }], mutations: [], subscriptions: [] })];
  expect(filterGraphql(all, "")).toHaveLength(2);
  expect(filterGraphql(all, "   ")).toHaveLength(2);
  // A path that matches keeps the whole schema.
  expect(filterGraphql(all, "/api/graphql").map(item => item.path)).toEqual(["/api/graphql"]);
  expect(filterGraphql(all, "api/graphql")[0]!.queries).toHaveLength(1);
  // An operation that matches keeps that operation, whichever kind it is, and drops the rest.
  const found = filterGraphql(all, "DELETEUSER");
  expect(found).toHaveLength(1);
  expect(found[0]!.mutations.map(operation => operation.name)).toEqual(["deleteUser"]);
  expect(found[0]!.queries).toEqual([]);
  // The return type and the argument type count as well.
  expect(filterGraphql(all, "createuserinput")[0]!.mutations.map(operation => operation.name)).toEqual(["createUser"]);
  expect(filterGraphql(all, "order")[0]!.path).toBe("/api/graphql");
  expect(filterGraphql(all, "no such operation anywhere")).toEqual([]);
  // The names of the types are searched when that is all there is.
  const names = schema({ introspection: "minimal", queries: [], mutations: [], subscriptions: [], type_names: ["Invoice", "Customer"], types: 2 });
  expect(filterGraphql([names], "invoice")[0]!.typeNames).toEqual(["Invoice"]);
  // A filter never changes what it was given.
  expect(all[0]!.queries).toHaveLength(3);
});

test("the group has no way to send anything: no request, no form, no mutation, no icon the project does not already have", () => {
  const group = source("web/src/pages/pentests/RunGraphql.tsx");
  const logic = source("web/src/pages/pentests/run-graphql.ts");
  for (const code of [group, logic]) {
    expect(code).not.toMatch(/\bfetch\s*\(|\brequest\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|\bapi\./);
    expect(code).not.toMatch(/<form\b|<input\b|<textarea\b|onSubmit/);
  }
  // Its icons are the ones the Assets tab already draws, from the module every page uses.
  expect(group).toContain('from "../../components/nucleo-icons"');
  expect([...group.matchAll(/import \{ ([^}]*) \} from "..\/..\/components\/nucleo-icons"/g)].flatMap(match => match[1]!.split(",").map(name => name.trim()))).toEqual(["ChevronDown", "ChevronRight"]);
});
