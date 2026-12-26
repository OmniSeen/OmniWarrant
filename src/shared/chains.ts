/*
 * Attack chains as the dashboard shows them. The engine (ph4/chains.py) keeps each chain on the run's graph: a `chain` node
 * with ordered `step` nodes. `X unlocks step` says the step rests on X (a note, a finding, or the step before it), and
 * `result derived_from step` says a note or a finding shows what the step produced.
 *
 * The engine decides when a step is open, from what the platform has proven, and writes it on the step (`status`, and
 * `waiting_for`, the ids it still waits for). This file reads what the engine wrote and decides nothing: a step it cannot
 * read is shown as locked, never as open, and a node the step rests on is shown as proven only when the engine says the
 * step is not waiting for it.
 *
 * "Proven" is the engine's word: a finding is proven when its independent replay or its proof of concept confirmed it, a
 * note when it is a positive result, with a status, on a route the platform saw probed.
 */
import { msg, say } from "./i18n-mark";

export const STEP_STATUSES = ["open", "locked", "done", "failed", "skipped"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];
export const CHAIN_STATUSES = ["planned", "under_way", "complete", "broken"] as const;
export type ChainStatus = (typeof CHAIN_STATUSES)[number];

/** A node of the run's graph, as the dashboard rebuilds it from the engine's "graph" events. */
export interface ChainGraphNode { id: string; kind: string; label: string; data: Record<string, unknown> }
export interface ChainGraphEdge { source: string; target: string; kind: string }
/** The run's graph as the dashboard holds it: its nodes (by id, or as a list) and its edges. */
export interface ChainGraph { nodes: Iterable<ChainGraphNode> | ReadonlyMap<string, ChainGraphNode>; edges: Iterable<ChainGraphEdge> }

/** What a step rests on or shows: a finding, a note (`fact`), or another step. `proven` is null when the engine does not say. */
export interface ChainLink { id: string; kind: string; label: string; proven: boolean | null }
export interface ChainStep { id: string; index: number; action: string; status: StepStatus; needs: ChainLink[]; result?: ChainLink }
export interface Chain { id: string; title: string; status: ChainStatus; done: number; steps: ChainStep[] }

export const STEP_WORDS: Readonly<Record<StepStatus, string>> = { open: msg("Open"), locked: msg("Locked"), done: msg("Done"), failed: msg("Failed"), skipped: msg("Skipped") };
export const CHAIN_WORDS: Readonly<Record<ChainStatus, string>> = { planned: msg("Planned"), under_way: msg("In progress"), complete: msg("Complete"), broken: msg("Broken") };

/** A count of chains in each state, for the headline. */
const CHAIN_COUNTS: Readonly<Record<ChainStatus, string>> = {
  planned: msg("{count} planned"), under_way: msg("{count} in progress"), complete: msg("{count} complete"), broken: msg("{count} broken"),
};

/** Said where a chain is shown, so that "proven" is never read as more than the platform checked. */
export const PROVEN_HINT = msg(
  "A finding is proven when its independent replay or its proof of concept confirmed it. A note is proven when it is a positive result, with its status, on a route the platform saw probed. A step opens only when everything it rests on is proven and the step before it is done.",
);

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const whole = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0);
const idsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const isStatus = (value: unknown): value is StepStatus => STEP_STATUSES.includes(value as StepStatus);
const chainStatus = (value: unknown): ChainStatus => (CHAIN_STATUSES.includes(value as ChainStatus) ? (value as ChainStatus) : "planned");

/**
 * The chains of a run's graph, in the order they were recorded, each with its steps in order. A graph without chains gives
 * none, so a run from before chains existed shows nothing. Edges that join nodes the graph does not hold are left out.
 */
export function chainsFromGraph(graph: ChainGraph): Chain[] {
  const nodes = graph.nodes instanceof Map ? [...graph.nodes.values()] : [...(graph.nodes as Iterable<ChainGraphNode>)];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const into = new Map<string, Map<string, string[]>>();
  for (const edge of graph.edges) {
    if ((edge.kind !== "unlocks" && edge.kind !== "derived_from") || !byId.has(edge.source) || !byId.has(edge.target)) continue;
    const kinds = into.get(edge.kind) ?? new Map<string, string[]>();
    kinds.set(edge.target, [...(kinds.get(edge.target) ?? []), edge.source]);
    into.set(edge.kind, kinds);
  }
  const stepsOf = new Map<string, ChainGraphNode[]>();
  for (const node of nodes) if (node.kind === "step") stepsOf.set(text(node.data.chain), [...(stepsOf.get(text(node.data.chain)) ?? []), node]);

  return nodes.filter((node) => node.kind === "chain").map((chain) => {
    const steps = [...(stepsOf.get(chain.id) ?? [])].sort((a, b) => whole(a.data.index) - whole(b.data.index));
    const position = new Map(steps.map((step, at) => [step.id, whole(step.data.index) || at + 1]));
    const link = (id: string, proven: boolean | null): ChainLink => {
      const node = byId.get(id)!;
      return { id, kind: node.kind, label: node.kind === "step" ? say("Step {index}", { index: position.get(id) ?? "?" }) : node.label, proven };
    };
    const shaped = steps.map((step): ChainStep => {
      const status = isStatus(step.data.status) ? step.data.status : "locked";
      const waiting = new Set(idsOf(step.data.waiting_for));
      // Done and open steps rested on proven nodes only; a locked one is waiting for the ids it lists; for the rest the engine says nothing.
      const proven = (id: string): boolean | null => (status === "done" || status === "open" ? true : status === "locked" ? !waiting.has(id) : null);
      const resultId = status === "done" ? ((into.get("derived_from")?.get(step.id) ?? []).find((id) => byId.get(id)?.kind !== "step") ?? text(step.data.result)) : "";
      return {
        id: step.id, index: position.get(step.id)!, action: step.label, status,
        needs: (into.get("unlocks")?.get(step.id) ?? []).map((id) => link(id, proven(id))),
        ...(resultId && byId.has(resultId) ? { result: link(resultId, true) } : {}),
      };
    });
    return { id: chain.id, title: chain.label, status: chainStatus(chain.data.status), done: shaped.filter((step) => step.status === "done").length, steps: shaped };
  });
}

/** "1 of 3 steps done". */
export function chainProgress(chain: Pick<Chain, "done" | "steps">): string {
  const counts = { done: chain.done, total: chain.steps.length };
  return chain.steps.length === 1 ? say("{done} of {total} step done", counts) : say("{done} of {total} steps done", counts);
}

/** What a step waits for, in words: "waiting for Step 1 and Admin api reachable". Empty when it waits for nothing. */
export function waitingLine(step: ChainStep): string {
  if (step.status !== "locked") return "";
  const names = step.needs.filter((need) => need.proven === false).map((need) => need.label);
  if (!names.length) return say("waiting for the platform to read the graph again");
  if (names.length === 1) return say("waiting for {name}", { name: names[0]! });
  return say("waiting for {names} and {last}", { names: names.slice(0, -1).join(", "), last: names[names.length - 1]! });
}

/**
 * The state a step is shown in, with what it waits for or what showed it: "Locked: waiting for Step 1", "Done: shown by ...".
 * `words` are the state words alone ("Open", "Done", "Failed") as the caller's screen writes them, where the plain word means something else.
 */
export function stepState(step: ChainStep, words: Readonly<Partial<Record<StepStatus, string>>> = {}): string {
  if (step.status === "locked") return say("Locked: {waiting}", { waiting: waitingLine(step) });
  if (step.status === "done" && step.result) return say("Done: shown by {label}", { label: step.result.label });
  if (step.status === "skipped") return say("Skipped: a step before it failed");
  return words[step.status] ?? say(STEP_WORDS[step.status]);
}

/** How a node a step rests on is marked. */
export function proofWords(link: Pick<ChainLink, "proven">): string {
  return link.proven === true ? say("proven") : link.proven === false ? say("not proven yet") : "";
}

/** The line over the chains of a run: "2 chains · 1 complete · 1 in progress". Empty when there are none. */
export function chainsHeadline(chains: readonly Chain[]): string {
  if (!chains.length) return "";
  const count = (status: ChainStatus) => chains.filter((chain) => chain.status === status).length;
  const parts = [chains.length === 1 ? say("{count} chain", { count: chains.length }) : say("{count} chains", { count: chains.length })];
  for (const status of ["complete", "under_way", "planned", "broken"] as const) if (count(status)) parts.push(say(CHAIN_COUNTS[status], { count: count(status) }));
  return parts.join(" · ");
}
