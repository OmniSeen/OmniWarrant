import { expect, test } from "bun:test";
import example from "../../src/harnesses/pentest/engine/tests/chains_example.json";
import {
  CHAIN_WORDS, PROVEN_HINT, STEP_STATUSES, STEP_WORDS, chainProgress, chainsFromGraph, chainsHeadline, proofWords, stepState, waitingLine,
  type ChainGraphEdge, type ChainGraphNode,
} from "../../src/shared/chains";

/**
 * Attack chains, worded for the dashboard. The engine writes them on the run's graph (ph4/chains.py); these tests read the same
 * graph events its tests produce, so a field renamed on one side shows here. The dashboard decides nothing: the engine says
 * which step is open, and a step it cannot read is shown as locked.
 */

interface Op { op: string; id?: string; kind?: string; label?: string; data?: Record<string, unknown>; source?: string; target?: string }

/** The graph the dashboard rebuilds from the events: nodes by id, updates merged in, edges as they came. */
function replay(ops: readonly Op[]): { nodes: ChainGraphNode[]; edges: ChainGraphEdge[] } {
  const nodes = new Map<string, ChainGraphNode>();
  const edges: ChainGraphEdge[] = [];
  for (const op of ops) {
    if (op.op === "node") nodes.set(op.id!, { id: op.id!, kind: op.kind!, label: op.label!, data: { ...op.data } });
    else if (op.op === "update") Object.assign(nodes.get(op.id!)!.data, op.data);
    else if (op.op === "edge") edges.push({ source: op.source!, target: op.target!, kind: op.kind! });
  }
  return { nodes: [...nodes.values()], edges };
}

const node = (id: string, kind: string, label: string, data: Record<string, unknown> = {}): ChainGraphNode => ({ id, kind, label, data });
const step = (id: string, index: number, chain: string, status: unknown, extra: Record<string, unknown> = {}) =>
  node(id, "step", `action ${index}`, { chain, index, status, waiting_for: [], ...extra });

test("the chain the engine writes is read step by step, with what each step rests on and what showed it", () => {
  const [chain, ...others] = chainsFromGraph(replay(example.ops));
  expect(others).toEqual([]);
  expect(chain).toMatchObject({ id: "chain:c1", title: "forge an administrator session", status: "under_way", done: 1 });
  expect(chain!.steps.map((item) => [item.id, item.index, item.action, item.status])).toEqual([
    ["step:c1:1", 1, "read the signing key from the public script", "done"],
    ["step:c1:2", 2, "open the admin api with a forged token", "locked"],
  ]);
  const [first, second] = chain!.steps;
  expect(first!.needs).toEqual([{ id: "finding:c1", kind: "finding", label: "signing key exposed in the public script", proven: true }]);
  expect(first!.result).toEqual({ id: "fact:chaining:key", kind: "fact", label: "GET app.example.com/static/app.js as anonymous -> 200: positive", proven: true });
  // The second step rests on the step before it, which is done, and on a finding the platform has not proven: that one it waits for.
  expect(second!.needs).toEqual([
    { id: "step:c1:1", kind: "step", label: "Step 1", proven: true },
    { id: "finding:c2", kind: "finding", label: "admin api reachable with a forged role", proven: false },
  ]);
  expect(second!.result).toBeUndefined();
  expect(waitingLine(second!)).toBe("waiting for admin api reachable with a forged role");
  expect(stepState(first!)).toBe("Done: shown by GET app.example.com/static/app.js as anonymous -> 200: positive");
  expect(stepState(second!)).toBe("Locked: waiting for admin api reachable with a forged role");
  expect(chainProgress(chain!)).toBe("1 of 2 steps done");
  expect(chainsHeadline([chain!])).toBe("1 chain · 1 in progress");
});

test("a graph with no chain, or a graph from before chains existed, shows none", () => {
  expect(chainsFromGraph({ nodes: [], edges: [] })).toEqual([]);
  expect(chainsFromGraph(replay(example.ops.filter((op) => !String(op.id ?? op.target ?? "").startsWith("chain:") && !String(op.id ?? "").startsWith("step:") && !String(op.target ?? "").startsWith("step:") && !String(op.source ?? "").startsWith("chain:"))))).toEqual([]);
  expect(chainsHeadline([])).toBe("");
});

test("a step the dashboard cannot read is locked, never open", () => {
  const graph = {
    nodes: [node("chain:c1", "chain", "c", { status: "mystery" }), step("step:c1:1", 1, "chain:c1", "ready"), step("step:c1:2", 2, "chain:c1", undefined),
      step("step:c1:3", 3, "chain:c1", 7), step("step:c1:4", 4, "chain:c1", "open")],
    edges: [],
  };
  const [chain] = chainsFromGraph(graph);
  expect(chain!.status).toBe("planned");
  expect(chain!.steps.map((item) => item.status)).toEqual(["locked", "locked", "locked", "open"]);
  expect(STEP_STATUSES).toEqual(["open", "locked", "done", "failed", "skipped"]);
});

test("the steps come in the order the engine numbered them, whatever the order of the events", () => {
  const graph = {
    nodes: [node("chain:c1", "chain", "c", { status: "planned" }), step("step:c1:3", 3, "chain:c1", "locked"), step("step:c1:1", 1, "chain:c1", "open"),
      step("step:c1:2", 2, "chain:c1", "locked"), step("step:c2:1", 1, "chain:c2", "open")],
    edges: [],
  };
  expect(chainsFromGraph(graph)[0]!.steps.map((item) => item.id)).toEqual(["step:c1:1", "step:c1:2", "step:c1:3"]);
});

test("a step is waiting only for the ids the engine lists, and nothing is claimed for a step that failed or was skipped", () => {
  const graph = {
    nodes: [
      node("chain:c1", "chain", "c", { status: "broken", done: 0 }),
      node("finding:c1", "finding", "one", { status: "validated" }), node("finding:c2", "finding", "two", { status: "candidate" }),
      step("step:c1:1", 1, "chain:c1", "failed"), step("step:c1:2", 2, "chain:c1", "skipped"),
      node("chain:c2", "chain", "d", { status: "planned" }), step("step:c2:1", 1, "chain:c2", "locked", { waiting_for: ["finding:c2"] }),
    ],
    edges: [
      { source: "finding:c1", target: "step:c1:1", kind: "unlocks" }, { source: "step:c1:1", target: "step:c1:2", kind: "unlocks" },
      { source: "finding:c1", target: "step:c2:1", kind: "unlocks" }, { source: "finding:c2", target: "step:c2:1", kind: "unlocks" },
    ],
  };
  const [broken, waiting] = chainsFromGraph(graph);
  expect(broken!.steps.flatMap((item) => item.needs.map((need) => need.proven))).toEqual([null, null]);
  expect(stepState(broken!.steps[1]!)).toBe("Skipped: a step before it failed");
  expect(stepState(broken!.steps[0]!)).toBe("Failed");
  expect(waiting!.steps[0]!.needs.map((need) => [need.id, need.proven])).toEqual([["finding:c1", true], ["finding:c2", false]]);
  expect(waitingLine(waiting!.steps[0]!)).toBe("waiting for two");
  expect(chainsHeadline([broken!, waiting!])).toBe("2 chains · 1 planned · 1 broken");
});

test("a step that waits for several things names them, and one with no id to name says it waits for the platform", () => {
  const long = step("step:c1:1", 1, "chain:c1", "locked", { waiting_for: ["a", "b", "c"] });
  const graph = {
    nodes: [node("chain:c1", "chain", "c"), long, node("a", "finding", "A"), node("b", "fact", "B"), node("c", "step", "C", { index: 9 })],
    edges: ["a", "b", "c"].map((source) => ({ source, target: "step:c1:1", kind: "unlocks" })),
  };
  expect(waitingLine(chainsFromGraph(graph)[0]!.steps[0]!)).toBe("waiting for A, B and Step ?");
  const quiet = chainsFromGraph({ nodes: [node("chain:c1", "chain", "c"), step("step:c1:1", 1, "chain:c1", "locked")], edges: [] })[0]!.steps[0]!;
  expect(waitingLine(quiet)).toBe("waiting for the platform to read the graph again");
  expect(waitingLine({ ...quiet, status: "open" })).toBe("");
});

test("an edge to a node the graph does not hold is left out, and a result that is another step's is not shown as this one's", () => {
  const graph = {
    nodes: [node("chain:c1", "chain", "c"), step("step:c1:1", 1, "chain:c1", "done", { result: "fact:gone" }), node("fact:x", "fact", "note")],
    edges: [{ source: "ghost", target: "step:c1:1", kind: "unlocks" }, { source: "fact:x", target: "step:c1:1", kind: "derived_from" }],
  };
  const [only] = chainsFromGraph(graph)[0]!.steps;
  expect(only!.needs).toEqual([]);
  expect(only!.result).toMatchObject({ id: "fact:x", proven: true });
  const unknown = { nodes: [node("chain:c1", "chain", "c"), step("step:c1:1", 1, "chain:c1", "done", { result: "fact:gone" })], edges: [] };
  expect(chainsFromGraph(unknown)[0]!.steps[0]!.result).toBeUndefined();
});

test("the words for the states, and for what proven means", () => {
  expect(STEP_WORDS).toEqual({ open: "Open", locked: "Locked", done: "Done", failed: "Failed", skipped: "Skipped" });
  expect(CHAIN_WORDS.under_way).toBe("In progress");
  expect(proofWords({ proven: true })).toBe("proven");
  expect(proofWords({ proven: false })).toBe("not proven yet");
  expect(proofWords({ proven: null })).toBe("");
  // The hint says what the platform checks and what it does not.
  expect(PROVEN_HINT).toContain("independent replay");
  expect(PROVEN_HINT).toContain("route the platform saw probed");
});
