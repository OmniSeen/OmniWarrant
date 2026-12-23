import { expect, test } from "bun:test";
import example from "../src/harnesses/pentest/engine/tests/chains_example.json";
import { chainsFromGraph } from "../src/shared/chains";
import type { PentestEvent } from "../src/shared/pentest";
import { graphFromEvents, layout } from "../web/src/pages/pentests/RunGraph";

/**
 * The attack chains the engine records on the run's graph reach the dashboard as "graph" events, like routes and findings. The
 * run's graph reads them as nodes and edges, draws the routes and findings as before, and the thread of steps is built from
 * the same graph. The events here are the ones the engine's tests produce (ph4/chains.py).
 */

let clock = 0;
const events = (ops: readonly Record<string, unknown>[]): PentestEvent[] =>
  ops.map((op) => ({ at: new Date(Date.UTC(2026, 11, 20, 10, 0, clock++)).toISOString(), event: "graph", ...op }));

const all = events(example.ops);

test("the graph the dashboard rebuilds from the events holds the chain, its steps and the links between them", () => {
  const graph = graphFromEvents(all);
  expect([...graph.nodes.values()].filter((node) => node.kind === "chain" || node.kind === "step").map((node) => node.id)).toEqual(["chain:c1", "step:c1:1", "step:c1:2"]);
  const kinds = (kind: string) => graph.edges.filter((edge) => edge.kind === kind).map((edge) => `${edge.source}>${edge.target}`);
  expect(kinds("unlocks")).toEqual(["finding:c1>step:c1:1", "step:c1:1>step:c1:2", "finding:c2>step:c1:2"]);
  expect(kinds("derived_from")).toEqual(["fact:chaining:key>step:c1:1"]);
  expect(kinds("has")).toContain("chain:c1>step:c1:2");
});

test("the thread is built from the graph as the dashboard reads it, step by step", () => {
  const [chain] = chainsFromGraph(graphFromEvents(all));
  expect(chain).toMatchObject({ id: "chain:c1", status: "under_way", done: 1 });
  expect(chain!.steps.map((step) => `${step.index}. ${step.status}`)).toEqual(["1. done", "2. locked"]);
  expect(chain!.steps[1]!.needs.map((need) => `${need.label}: ${need.proven}`)).toEqual(["Step 1: true", "admin api reachable with a forged role: false"]);
});

test("a step that opens, and a chain that ends, change the thread as their events arrive", () => {
  const before = chainsFromGraph(graphFromEvents(all))[0]!;
  expect(before.steps[1]!.status).toBe("locked");
  const settled = events([
    { op: "update", id: "finding:c2", data: { status: "validated", proof: "proven" } },
    { op: "update", id: "step:c1:2", data: { status: "open", waiting_for: [] } },
  ]);
  const opened = chainsFromGraph(graphFromEvents([...all, ...settled]))[0]!;
  expect(opened.steps[1]).toMatchObject({ status: "open" });
  expect(opened.steps[1]!.needs.every((need) => need.proven === true)).toBe(true);
  const finished = events([
    { op: "node", id: "fact:chaining:admin2", kind: "fact", label: "GET app.example.com/api/admin as privileged -> 200: positive", data: { record: "observation" } },
    { op: "edge", source: "fact:chaining:admin2", target: "step:c1:2", kind: "derived_from", data: {} },
    { op: "update", id: "step:c1:2", data: { status: "done", result: "fact:chaining:admin2" } },
    { op: "update", id: "chain:c1", data: { status: "complete", done: 2 } },
  ]);
  const done = chainsFromGraph(graphFromEvents([...all, ...settled, ...finished]))[0]!;
  expect(done).toMatchObject({ status: "complete", done: 2 });
  expect(done.steps[1]!.result?.label).toBe("GET app.example.com/api/admin as privileged -> 200: positive");
});

test("the chains do not change which routes and findings are drawn, or count as probes", () => {
  const withoutChains = all.filter((item) => !/^(chain|step):/.test(String(item.id ?? "")) && !/^(chain|step):/.test(String(item.source ?? "")) && !/^(chain|step):/.test(String(item.target ?? "")));
  expect(withoutChains.length).toBeLessThan(all.length);
  const bare = layout(graphFromEvents(withoutChains), false, new Set());
  const withChains = layout(graphFromEvents(all), false, new Set());
  expect(withChains.nodes.map((node) => node.id)).toEqual(bare.nodes.map((node) => node.id));
  expect(withChains.nodes.map((node) => node.data.info.probes)).toEqual(bare.nodes.map((node) => node.data.info.probes));
  expect(withChains.edges.length).toBe(bare.edges.length);
  expect(withChains.nodes.some((node) => node.id.startsWith("step:") || node.id.startsWith("chain:"))).toBe(false);
});

test("a run with no chain has no thread", () => {
  const plain = all.filter((item) => item.id === "goal:target" || String(item.id ?? "").startsWith("route:"));
  expect(chainsFromGraph(graphFromEvents(plain))).toEqual([]);
});
