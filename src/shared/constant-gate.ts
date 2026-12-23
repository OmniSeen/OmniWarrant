/*
 * A route that answers every different request the same way. The engine (ph4/constant_gate.py) reads the answers of the
 * testers' curl commands and counts, for each route, how many different requests got the very same answer. At the first
 * number (5 by default) it tells the tester and marks the route on the run's graph: the route's node carries
 * `constant_gate` (the status, how many different requests, and what was compared). This file words that mark for the dashboard.
 *
 * The mark is a measurement, not a tester's claim: it comes from the commands and their answers, never from a model. It says
 * what was compared, so that "the same status" is never shown as "the same page": only a mark made from the whole body says
 * "the same body each time". It reads what the engine wrote and invents nothing: anything that is not a mark is no mark.
 */

/** What the answers were compared on: the status and the whole body, the status and the size, or the status alone. */
export const BASES = ["body", "size", "status"] as const;
export type GateBasis = (typeof BASES)[number];

/** The mark on a route of the run's graph. */
export interface ConstantGate {
  status: number;
  /** How many different requests got this answer. */
  samples: number;
  basis: GateBasis;
  /** The size of the answer in bytes, when the output showed it. */
  length?: number;
  host?: string;
  /** The tester that saw it ("w2"), in a run with several. */
  worker?: string;
}

const whole = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined);
const word = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** The mark in a route's data (`constant_gate`), read defensively. Anything that is not a status and a count is no mark. */
export function readGate(value: unknown): ConstantGate | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const data = value as Record<string, unknown>;
  const status = whole(data.status);
  const samples = whole(data.samples);
  if (status === undefined || status < 100 || status > 599 || samples === undefined || samples < 2) return undefined;
  const length = whole(data.length);
  const host = word(data.host);
  const worker = word(data.worker);
  return {
    status, samples, basis: BASES.find((name) => name === data.basis) ?? "status",
    ...(length === undefined ? {} : { length }), ...(host ? { host } : {}), ...(worker ? { worker } : {}),
  };
}

/** The answer in words, and what it was compared on: "HTTP 403, 9 bytes, the same body each time". The engine words it the same way. */
export function gateAnswer(gate: Pick<ConstantGate, "status" | "length" | "basis">): string {
  const size = gate.length === undefined ? "" : `, ${gate.length} ${gate.length === 1 ? "byte" : "bytes"}`;
  const head = `HTTP ${gate.status}${size}`;
  if (gate.basis === "body") return `${head}, the same body each time`;
  return `${head}, compared on ${gate.basis === "size" ? "the status and the size" : "the status code only"}`;
}

/** The short tag on a route: "constant 403". */
export const gateTag = (gate: ConstantGate): string => `constant ${gate.status}`;

/** Tooltip lines for a route: what it answers, how many different requests it was seen on, and who saw it. */
export function gateLines(gate: ConstantGate): string[] {
  return [
    `Constant gate: ${gateAnswer(gate)}`,
    `${gate.samples} different requests got the same answer${gate.worker ? ` (${gate.worker})` : ""}`,
  ];
}

/** How many routes of the run's graph carry a mark: the number the graph's header shows. Any node that is not a route is ignored. */
export function gatedRoutes(nodes: Iterable<{ kind: string; data: Record<string, unknown> }>): number {
  let total = 0;
  for (const node of nodes) if (node.kind === "asset" && readGate(node.data.constant_gate)) total += 1;
  return total;
}

/** The title and the detail of the trace's line for a route the engine marked ("constant_gate_warned") or unmarked ("constant_gate_lifted"). */
export function gateTrace(lifted: boolean, route: string, line: Record<string, unknown>): { title: string; detail?: string } {
  const gate = readGate({ status: line.status, samples: line.samples, basis: line.basis, length: line.length });
  if (lifted) return { title: `No longer a constant gate: ${route}`, ...(gate ? { detail: `It had answered ${gateAnswer(gate)}` } : {}) };
  return { title: `Constant-gate route: ${route}`, ...(gate ? { detail: `${gate.samples} different requests all got ${gateAnswer(gate)}` } : {}) };
}
