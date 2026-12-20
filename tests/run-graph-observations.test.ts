import { expect, test } from "bun:test";
import example from "../src/harnesses/pentest/engine/tests/observations_example.json";
import type { PentestEvent } from "../src/shared/pentest";
import { graphFromEvents, layout } from "../web/src/pages/pentests/RunGraph";

/**
 * The notes testers keep on what they tested reach the run's graph as `fact` nodes, like routes and findings, and the
 * graph shows them on the routes they are about. The events here have the shape the engine publishes.
 */

let clock = 0;
const at = () => new Date(Date.UTC(2026, 11, 20, 10, 0, clock++)).toISOString();
const node = (id: string, kind: string, label: string, data: Record<string, unknown> = {}): PentestEvent => ({ at: at(), event: "graph", op: "node", id, kind, label, data });
const edge = (source: string, target: string, kind: string): PentestEvent => ({ at: at(), event: "graph", op: "edge", source, target, kind, data: {} });

const events: PentestEvent[] = [
  node("goal:target", "goal", "https://app.example.com/", { status: "testing" }),
  node("route:/api/admin", "asset", "/api/admin", { asset: "route", found_by: "mapping", probes: 3 }),
  node("route:/api/orders/{id}", "asset", "/api/orders/{id}", { asset: "route", found_by: "mapping", probes: 5 }),
  node("route:/api/health", "asset", "/api/health", { asset: "route", found_by: "mapping", probes: 1 }),
  edge("goal:target", "route:/api/admin", "has"), edge("goal:target", "route:/api/orders/{id}", "has"), edge("goal:target", "route:/api/health", "has"),
  node("intent:access-control", "intent", "access control", { status: "claimed", worker: "w1" }),
  ...example.facts.filter((data) => data.record === "observation").map((data, index) => node(`fact:access-control:${index}`, "fact", `note ${index}`, data)),
  node("fact:access-control:not-tested", "fact", "not tested in access control: file upload routes", example.facts.at(-1)!),
  ...["0", "1", "2", "3", "not-tested"].map((name) => edge(`fact:access-control:${name}`, "intent:access-control", "derived_from")),
];

test("the notes are nodes of the graph that are neither routes nor findings", () => {
  const graph = graphFromEvents(events);
  const facts = [...graph.nodes.values()].filter((item) => item.kind === "fact");
  expect(facts.length).toBe(5);
  expect([...graph.nodes.values()].filter((item) => item.kind === "asset").map((item) => item.label)).toEqual(["/api/admin", "/api/orders/{id}", "/api/health"]);
  expect([...graph.nodes.values()].filter((item) => item.kind === "finding")).toEqual([]);
  expect(graph.edges.filter((item) => item.kind === "derived_from").length).toBe(5); // each note points at its assignment
});

test("a route shows what the testers noted on it, and a route nobody noted shows nothing", () => {
  const flow = layout(graphFromEvents(events), false, new Set());
  const observed = (id: string) => flow.nodes.find((item) => item.id === id)!.data.observed;
  expect(observed("route:/api/admin")).toEqual({ actors: ["anonymous"], methods: ["GET"], notTested: ["second_user", "POST"], notes: 1 });
  expect(observed("route:/api/orders/{id}")).toMatchObject({ actors: ["anonymous", "user"], methods: ["GET", "POST"], notes: 3 });
  expect(observed("route:/api/health")).toBeUndefined();
  // A prefix that groups routes is not itself a route anybody tested.
  expect(flow.nodes.find((item) => item.id === "prefix:/api")?.data.observed).toBeUndefined();
});

test("the notes do not change which routes are drawn, or count as probes", () => {
  const without = layout(graphFromEvents(events.filter((item) => item.event !== "graph" || (item.id !== undefined && !String(item.id).startsWith("fact:")))), false, new Set());
  const withNotes = layout(graphFromEvents(events), false, new Set());
  expect(withNotes.nodes.map((item) => item.id)).toEqual(without.nodes.map((item) => item.id));
  expect(withNotes.nodes.map((item) => item.data.info.probes)).toEqual(without.nodes.map((item) => item.data.info.probes));
  expect(withNotes.edges.length).toBe(without.edges.length);
});
