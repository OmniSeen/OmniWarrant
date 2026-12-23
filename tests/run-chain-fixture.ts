import example from "../src/harnesses/pentest/engine/tests/chains_example.json";
import type { PentestEvent } from "../src/shared/pentest";
import { graphFromEvents } from "../web/src/pages/pentests/RunGraph";
import { exploration } from "../web/src/pages/pentests/run-chain";

/**
 * The run's graph the Chain view tests draw: the chain example (an attack chain under way), then two assignments with their notes,
 * a finding reported under one, a suspect and routes. The events are the shapes the engine writes (ph4/graph.py, observations.py,
 * chains.py); an assignment's own data holds what must never reach the screen (its instructions, its lease, a planted secret).
 */

let clock = 0;
const at = () => new Date(Date.UTC(2026, 11, 20, 10, 0, clock++)).toISOString();
export const node = (id: string, kind: string, label: string, data: Record<string, unknown> = {}): PentestEvent => ({ at: at(), event: "graph", op: "node", id, kind, label, data });
export const edge = (source: string, target: string, kind: string): PentestEvent => ({ at: at(), event: "graph", op: "edge", source, target, kind, data: {} });

export const note = (id: string, path: string, outcome: string, data: Record<string, unknown> = {}) => node(id, "fact", `GET app.example.com${path} as anonymous -> 403: ${outcome}`, {
  record: "observation", assignment: "access control", worker: "w2", host: "app.example.com", path, method: "GET", actor: "anonymous", status_code: 403, outcome, untested: [], ...data,
});

export const OBSERVED = { observations: 3, routes: 2, actors: ["anonymous"], methods: ["GET"], outcomes: { negative: 2, positive: 1, inconclusive: 0 }, not_tested: ["second_user"], not_tested_declared: true };

/** The chain example (an attack chain under way), then two assignments with their notes, a finding reported under one, a suspect and routes. */
export const events: PentestEvent[] = [
  ...example.ops.map((op) => ({ at: at(), event: "graph", ...op }) as PentestEvent),
  node("route:/static/app.js", "asset", "/static/app.js", { asset: "route", found_by: "mapping", probes: 2 }),
  edge("goal:target", "route:/static/app.js", "has"), edge("goal:target", "route:/api/admin", "has"),
  edge("finding:c1", "route:/static/app.js", "on"), edge("finding:c2", "route:/api/admin", "on"),
  node("route:/api/orders/{id}", "asset", "/api/orders/{id}", { asset: "route", found_by: "mapping", probes: 5 }),
  node("route:/api/health", "asset", "/api/health", { asset: "route", found_by: "mapping", probes: 0 }),
  edge("goal:target", "route:/api/orders/{id}", "has"), edge("goal:target", "route:/api/health", "has"),
  // The assignment's own data holds what must never reach the screen: its instructions, its lease, a planted secret.
  node("intent:access-control", "intent", "access control", {
    status: "found", worker: "w2", priority: 9, family: "access control", findings: 2, commands: 14, attempts: 1, observed: OBSERVED,
    focus: "SECRET-FOCUS: you are the access control tester, use the password PLANTED-PASSWORD", lease_until: 1798000000, token: "PLANTED-TOKEN-0123456789",
  }),
  edge("goal:target", "intent:access-control", "has"),
  node("intent:injection", "intent", "injection", { status: "clean", worker: "w3", priority: 8, observed: { ...OBSERVED, not_tested: [] } }),
  edge("goal:target", "intent:injection", "has"),
  node("intent:blocked", "intent", "server-side requests and files", { status: "blocked", worker: "w4", stop_cause: "spend_cap" }),
  edge("goal:target", "intent:blocked", "has"),
  node("intent:waiting", "intent", "routes found during testing", { status: "open", priority: 7 }),
  edge("goal:target", "intent:waiting", "has"),
  // Eight plain notes and a declaration under one assignment: more than a card of notes shows on its own.
  ...Array.from({ length: 8 }, (_, index) => note(`fact:ac:n${index + 1}`, `/api/item${index + 1}`, "negative")),
  node("fact:ac:declared", "fact", "not tested in access control: file uploads", { record: "not_tested", assignment: "access control", worker: "w2", items: ["file uploads"] }),
  note("fact:ac:pos", "/api/orders/{id}", "positive", { actor: "user", status_code: 200 }),
  note("fact:ac:tied", "/api/admin", "negative"),
  ...["fact:ac:declared", "fact:ac:pos", "fact:ac:tied", ...Array.from({ length: 8 }, (_, index) => `fact:ac:n${index + 1}`)].map((id) => edge(id, "intent:access-control", "derived_from")),
  edge("fact:ac:tied", "step:c1:2", "unlocks"),
  note("fact:inj:1", "/api/search", "negative"), note("fact:inj:2", "/api/search", "inconclusive"), note("fact:inj:3", "/api/login", "negative"),
  ...["fact:inj:1", "fact:inj:2", "fact:inj:3"].map((id) => edge(id, "intent:injection", "derived_from")),
  // A finding reported under the assignment, and on its route.
  node("finding:F001", "finding", "Any user can read any order", { status: "validated", severity: "high", proof: "proven", report_id: "F001", vulnerability_class: "idor", endpoint: "GET /api/orders/42?token=abc123" }),
  edge("finding:F001", "route:/api/orders/{id}", "on"), edge("finding:F001", "intent:access-control", "derived_from"),
  node("suspect:s1", "suspect", "debug page may print stack traces", { status: "suspected" }),
  edge("suspect:s1", "finding:c1", "leaked_by"),
];

export const graph = graphFromEvents(events);
export const exp = exploration(graph);
