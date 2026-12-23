import { expect, test } from "bun:test";
import type { PentestEvent, PentestRunActivity, PentestRunDetail } from "../src/shared/pentest";
import { assignmentsOf } from "../web/src/pages/pentests/PentestRunPage";

/**
 * The run page's Assignments tab: what each assignment cost, beside what it was given, and how one that the budget ended says so. The
 * events have the shape the engine publishes for a work item's graph node (engine/src/ph4/swarm.py, spend_plan.py).
 */

let tick = 0;
const at = () => new Date(Date.UTC(2026, 11, 23, 10, 0, tick++)).toISOString();
const item = (key: string, label: string, data: Record<string, unknown>[]): PentestEvent[] => [
  { at: at(), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label, data: { status: "open", priority: 5 } },
  ...data.map((change) => ({ at: at(), event: "graph", op: "update", id: `intent:${key}`, data: change }) as PentestEvent),
];
const claimed = { status: "claimed", worker: "w1" };

const detail = (events: PentestEvent[], state = "complete") => ({ state, events, report: undefined }) as unknown as PentestRunDetail;
const activity = { available: true, trace: [], assets: [], mappingRequests: 0, safeguards: undefined, report: true } as unknown as PentestRunActivity;
const rows = (events: PentestEvent[], state = "complete") => Object.fromEntries(assignmentsOf(detail(events, state), activity).map((row) => [row.title, row]));

const SPEND = { usd: 0.34, tokens: 12_345, turns: 12, seconds: 61, limit_usd: 0.83 };

test("a closed assignment carries what it cost and what it was given, and says so under Produced", () => {
  const found = rows(item("injection", "injection", [claimed, { status: "found", findings: 1, commands: 5, spend: { ...SPEND, extended: true } }])).Injection!;
  expect(found.spend).toEqual({ usd: 0.34, tokens: 12_345, turns: 12, seconds: 61, limitUsd: 0.83, extended: true });
  expect(found.produced).toEqual([
    "1 candidate finding", "The tester did not record what it tested", "5 commands", "Spent $0.34 of a $0.83 allowance · extended once"]);
});

test("a running assignment shows what it has spent so far", () => {
  const live = rows(item("injection", "injection", [claimed, { spend: { ...SPEND, usd: 0.1, tokens: 3000, turns: 3 } }]), "running").Injection!;
  expect(live.status).toBe("running");
  expect(live.spend).toMatchObject({ usd: 0.1, tokens: 3000, limitUsd: 0.83, extended: false });
});

test("an assignment with no spend, from a run that did not keep it, shows none and says nothing new", () => {
  const old = rows(item("injection", "injection", [claimed, { status: "clean", findings: 0, commands: 5 }])).Injection!;
  expect(old.spend).toBeUndefined();
  expect(old.produced).toEqual(["No findings · scope not recorded", "5 commands"]);
  const waiting = rows(item("client-side", "client-side", []), "running")["Client-side"]!;
  expect(waiting.spend).toBeUndefined();
  expect(waiting.produced).toEqual([]);
});

test("an assignment closed at its allowance says so, and what it covered by then", () => {
  const cut = rows(item("access-control", "access control", [claimed, {
    status: "blocked", findings: 0, commands: 9, reason: "assignment spend limit reached", stop_cause: "assignment_limit", spend: { ...SPEND, extended: true },
    observed: { observations: 1, routes: 1, actors: ["user"], methods: ["POST"], outcomes: { negative: 1, positive: 0, inconclusive: 0 }, not_tested: [], not_tested_declared: true, cut_short: "assignment spend limit reached" },
  }]))["Access control"]!;
  expect(cut.status).toBe("failed");
  expect(cut.produced[0]).toBe("Blocked: Assignment allowance used");
  expect(cut.summary).toBe("Assignment spend limit reached");
  expect(cut.produced).toContain("Tested as an ordinary user only (POST)");
  expect(cut.produced.at(-1)).toBe("Spent $0.34 of a $0.83 allowance · extended once");
});

test("an assignment the run could not pay for starting says so, and claims no coverage and no worker", () => {
  const never = rows(item("injection", "injection", [claimed, {
    status: "blocked", reason: "not enough spend left to start another assignment", not_started: true, stop_cause: "not_funded", lease_until: null }]))["Injection"]!;
  expect(never.produced).toEqual(["Not started: the run could not pay for it"]);
  expect(never.status).toBe("cancelled");  // stopped, not failed: nothing was tried
  expect(never.summary).toBe("Not enough spend left to start another assignment");
  expect(never.tool).toBe("Not started");
  expect(never.spend).toBeUndefined();
});

test("a stop for another reason keeps the words it always had", () => {
  const stopped = rows(item("authentication", "authentication", [claimed, { status: "blocked", findings: 0, reason: "spend limit reached" }]))["Authentication"]!;
  expect(stopped.produced[0]).toBe("Stopped before finishing");
  const stalled = rows(item("authentication", "authentication", [claimed, {
    status: "blocked", findings: 0, stalled: "failure", stalled_after: 5, reason: "stalled: the same command failed the same way 5 times" }]))["Authentication"]!;
  expect(stalled.produced[0]).toBe("Blocked: same error 5 times");
});

test("what a damaged record claims is cut before it reaches the page", () => {
  const damaged = rows(item("injection", "injection", [claimed, { status: "clean", findings: 0, spend: { usd: "free", tokens: -3, turns: "many" } }])).Injection!;
  expect(damaged.spend).toBeUndefined();
  const huge = rows(item("injection", "injection", [claimed, { status: "clean", findings: 0, spend: { tokens: 1e40, turns: 1, usd: 1e40 } }])).Injection!;
  expect(huge.spend).toMatchObject({ usd: 1e7, tokens: 1e12 });
});
