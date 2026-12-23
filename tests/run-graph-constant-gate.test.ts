import { expect, test } from "bun:test";
import example from "../src/harnesses/pentest/engine/tests/constant_gate_example.json";
import { gatedRoutes, readGate } from "../src/shared/constant-gate";
import type { PentestEvent } from "../src/shared/pentest";
import { graphFromEvents, layout } from "../web/src/pages/pentests/RunGraph";

/**
 * A route the engine saw answer many different requests the same way carries `constant_gate` on its node of the run's graph.
 * The events here have the shape the engine publishes (an `update` of the route's data; a lifted mark is `null`).
 */

let clock = 0;
const at = () => new Date(Date.UTC(2026, 11, 23, 10, 0, clock++)).toISOString();
const node = (id: string, kind: string, label: string, data: Record<string, unknown> = {}): PentestEvent => ({ at: at(), event: "graph", op: "node", id, kind, label, data });
const update = (id: string, data: Record<string, unknown>): PentestEvent => ({ at: at(), event: "graph", op: "update", id, data });
const edge = (source: string, target: string, kind: string): PentestEvent => ({ at: at(), event: "graph", op: "edge", source, target, kind, data: {} });

const base: PentestEvent[] = [
  node("goal:target", "goal", "https://app.example.com/", { status: "testing" }),
  node("route:/api/admin", "asset", "/api/admin", { asset: "route", found_by: "mapping", probes: 5 }),
  node("route:/api/orders/{id}", "asset", "/api/orders/{id}", { asset: "route", found_by: "mapping", probes: 2 }),
  edge("goal:target", "route:/api/admin", "has"), edge("goal:target", "route:/api/orders/{id}", "has"),
];
const marked: PentestEvent[] = [...base, update("route:/api/admin", { constant_gate: example.mark })];
const flowOf = (events: PentestEvent[]) => layout(graphFromEvents(events), false, new Set());
const gateOn = (events: PentestEvent[], id: string) => readGate(flowOf(events).nodes.find((item) => item.id === id)!.data.info.constant_gate);

test("a marked route shows its mark, and a route that was not marked shows none", () => {
  expect(gateOn(marked, "route:/api/admin")).toEqual({ status: 403, samples: 5, basis: "body", length: 9, host: "target:8080", worker: "w1" });
  expect(gateOn(marked, "route:/api/orders/{id}")).toBeUndefined();
  // A prefix that only groups routes is not a route the engine marked.
  expect(flowOf(marked).nodes.find((item) => item.id === "prefix:/api")?.data.info.constant_gate).toBeUndefined();
});

test("the header counts the marked routes", () => {
  expect(gatedRoutes(graphFromEvents(marked).nodes.values())).toBe(1);
  expect(gatedRoutes(graphFromEvents(base).nodes.values())).toBe(0);
});

test("a mark the engine takes off is gone from the graph, and the route is left as it was", () => {
  const lifted = [...marked, update("route:/api/admin", { constant_gate: null })];
  expect(gateOn(lifted, "route:/api/admin")).toBeUndefined();
  expect(gatedRoutes(graphFromEvents(lifted).nodes.values())).toBe(0);
  const route = flowOf(lifted).nodes.find((item) => item.id === "route:/api/admin")!;
  expect(route.data.info).toMatchObject({ asset: "route", found_by: "mapping", probes: 5 });
});

test("a route the testers found themselves can carry the mark too, and the mark changes neither the routes drawn nor their probes", () => {
  const found = [...base, node("route:/api/secret", "asset", "/api/secret", { asset: "route", found_by: "tester", probes: 1 }),
    update("route:/api/secret", { constant_gate: { status: 302, samples: 6, basis: "status" } })];
  expect(gateOn(found, "route:/api/secret")).toMatchObject({ status: 302, samples: 6 });
  const without = flowOf(base);
  const withMark = flowOf(marked);
  expect(withMark.nodes.map((item) => item.id)).toEqual(without.nodes.map((item) => item.id));
  expect(withMark.nodes.map((item) => item.data.info.probes)).toEqual(without.nodes.map((item) => item.data.info.probes));
  expect(withMark.edges.length).toBe(without.edges.length);
});

test("a mark that is damaged is not drawn", () => {
  for (const value of ["constant", 7, [], {}, { status: 403 }, { status: 403, samples: 1 }]) {
    expect(gateOn([...base, update("route:/api/admin", { constant_gate: value })], "route:/api/admin")).toBeUndefined();
  }
});
