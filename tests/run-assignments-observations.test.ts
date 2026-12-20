import { expect, test } from "bun:test";
import type { PentestEvent, PentestRunActivity, PentestRunDetail } from "../src/shared/pentest";
import { assignmentsOf, coverageNote } from "../web/src/pages/pentests/PentestRunPage";

/**
 * The run page's Assignments tab and the overview's "No findings" line: a work item that found nothing never reads as
 * "nothing there". The events have the shape the engine publishes for a work item's graph node.
 */

let tick = 0;
const at = () => new Date(Date.UTC(2026, 11, 20, 10, 0, tick++)).toISOString();
const intent = (key: string, label: string, closed: Record<string, unknown>): PentestEvent[] => [
  { at: at(), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label, data: { status: "open", priority: 5 } },
  { at: at(), event: "graph", op: "update", id: `intent:${key}`, data: { status: "claimed", worker: "w1" } },
  { at: at(), event: "graph", op: "update", id: `intent:${key}`, data: { lease_until: null, commands: 5, attempts: 1, ...closed } },
];

const anonymousOnly = { observations: 3, routes: 2, actors: ["anonymous"], methods: ["GET"], outcomes: { negative: 3, positive: 0, inconclusive: 0 }, not_tested: ["second_user", "POST"], not_tested_declared: true };
const asUser = { observations: 1, routes: 1, actors: ["user"], methods: ["POST"], outcomes: { negative: 0, positive: 1, inconclusive: 0 }, not_tested: [], not_tested_declared: true };

const detail = (events: PentestEvent[], state = "complete") => ({ state, events, report: undefined }) as unknown as PentestRunDetail;
const activity = { available: true, trace: [], assets: [], mappingRequests: 0, safeguards: undefined, report: true } as unknown as PentestRunActivity;
const produced = (events: PentestEvent[]) => Object.fromEntries(assignmentsOf(detail(events), activity).map((item) => [item.title, item.produced]));

test("an assignment that found nothing says who it tested as and what it left, not just that it found nothing", () => {
  const lines = produced([...intent("injection", "injection", { status: "clean", findings: 0, observed: anonymousOnly })]);
  expect(lines.Injection).toEqual(["No findings · tested as anonymous only", "Not tested: a second user, POST", "5 commands"]);
});

test("an assignment with no note says that its scope was not recorded", () => {
  const lines = produced([
    ...intent("injection", "injection", { status: "clean", findings: 0, observed: { observations: 0 } }),
    ...intent("client-side", "client-side", { status: "clean", findings: 0 }), // closed by an engine that kept no notes
  ]);
  expect(lines.Injection).toEqual(["No findings · scope not recorded", "5 commands"]);
  expect(lines["Client-side"]).toEqual(["No findings · scope not recorded", "5 commands"]);
});

test("an assignment that was cut short says so, and one that found something says what else it covered", () => {
  const lines = produced([
    ...intent("access-control", "access control", { status: "clean", findings: 0, observed: { ...anonymousOnly, cut_short: "spend cap reached" } }),
    ...intent("business-logic", "business logic", { status: "found", findings: 1, observed: asUser }),
  ]);
  expect(lines["Access control"]![0]).toBe("No findings · tested as anonymous only · cut short: spend cap reached");
  expect(lines["Business logic"]).toEqual(["1 candidate finding", "Tested as an ordinary user only (POST)", "5 commands"]);
});

test("an assignment that was stopped keeps its reason and what it had covered by then", () => {
  const lines = produced(intent("authentication", "authentication", {
    status: "blocked", findings: 0, stalled: "failure", stalled_after: 5, reason: "stalled: the same command failed the same way 5 times", observed: asUser }));
  expect(lines.Authentication).toEqual(["Blocked: same error 5 times", "Tested as an ordinary user only (POST)", "5 commands"]);
  const none = produced(intent("authentication", "authentication", { status: "blocked", findings: 0, reason: "spend limit reached" }));
  expect(none.Authentication).toEqual(["Stopped before finishing", "The tester did not record what it tested", "5 commands"]);
});

test("the overview's no-findings line says who the run was tested as, and how many assignments kept no note", () => {
  const events = [
    ...intent("injection", "injection", { status: "clean", findings: 0, observed: anonymousOnly }),
    ...intent("access-control", "access control", { status: "clean", findings: 0, observed: asUser }),
    ...intent("client-side", "client-side", { status: "clean", findings: 0, observed: { observations: 0 } }),
    ...intent("chaining", "chaining", { status: "blocked", findings: 0 }), // stopped: it did not finish, so it is not counted
  ];
  expect(coverageNote(detail(events))).toBe("tested as anonymous and an ordinary user · 1 of 3 assignments recorded nothing");
  expect(coverageNote(detail([]))).toBe(""); // a single tester: no assignments, nothing to add
  expect(coverageNote(detail(intent("injection", "injection", { status: "clean", findings: 0 })))).toBe("scope not recorded");
});
