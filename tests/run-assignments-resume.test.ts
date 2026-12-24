import { expect, test } from "bun:test";
import type { PentestEvent, PentestRunActivity, PentestRunDetail } from "../src/shared/pentest";
import { controlOffer, readIntents } from "../src/shared/assignment-control";
import { COVERED_MARKER, coveredInPart, coveredLine, coveredNote } from "../src/shared/resume-coverage";
import { assignmentsOf } from "../web/src/pages/pentests/PentestRunPage";
import { buildTrace } from "../src/harnesses/pentest/activity";

/**
 * The run page's Assignments tab for a continued run: an assignment an earlier part finished is written again by the later part, marked with
 * the part that finished it (the engine's resume.py), and the page says so. One the later part starts again is a new assignment, with nothing
 * of how the earlier part left it. The events have the shape the engine publishes for an assignment's graph node.
 */

let tick = 0;
const at = () => new Date(Date.UTC(2026, 11, 23, 10, 0, tick++)).toISOString();
const node = (key: string, label: string, data: Record<string, unknown>): PentestEvent => ({ at: at(), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label, data });
const update = (key: string, data: Record<string, unknown>): PentestEvent => ({ at: at(), event: "graph", op: "update", id: `intent:${key}`, data });
const phase = (text: string): PentestEvent => ({ at: at(), event: "phase", text });

const detail = (events: PentestEvent[], state = "complete") => ({ state, events, report: undefined }) as unknown as PentestRunDetail;
const activity = { available: true, trace: [], assets: [], mappingRequests: 0, safeguards: undefined, report: true } as unknown as PentestRunActivity;
const rows = (events: PentestEvent[], state = "complete") => Object.fromEntries(assignmentsOf(detail(events, state), activity).map((row) => [row.title, row]));

const OBSERVED = { observations: 4, routes: 3, actors: ["user"], methods: ["GET"], outcomes: { negative: 4, positive: 0, inconclusive: 0 }, not_tested: [], not_tested_declared: true };
const CLEAN = { status: "clean", findings: 0, commands: 7, observed: OBSERVED, spend: { usd: 0.34, tokens: 12_345, turns: 12, seconds: 61 } };

/** Part 1 works on two assignments and finishes one of them; part 2 does not start the finished one again and starts the other from nothing. */
function continued(): PentestEvent[] {
  return [
    node("injection", "injection", { status: "open", priority: 8 }), node("access-control", "access control", { status: "open", priority: 9 }),
    update("injection", { status: "claimed", worker: "w1" }), update("injection", CLEAN),
    update("access-control", { status: "claimed", worker: "w2" }),
    update("access-control", { status: "blocked", reason: "spend limit reached", stop_cause: "spend_cap", findings: 2, commands: 11 }),
    phase("resumed after an interruption"),
    // The later part: the finished one as it was closed, marked; the unfinished one as a fresh open assignment.
    node("injection", "injection", { status: "clean", priority: 8, findings: 0, commands: 7, observed: OBSERVED, [COVERED_MARKER]: 1 }),
    node("access-control", "access control", { status: "open", priority: 9, family: "access control" }),
  ];
}

test("the part that finished an assignment is read from the marker the engine wrote, and from nothing else", () => {
  expect(coveredInPart({ [COVERED_MARKER]: 1 })).toBe(1);
  expect(coveredInPart({ [COVERED_MARKER]: 3, status: "clean" })).toBe(3);
  for (const bad of [undefined, null, 0, -1, 1.5, "1", true, [1], { part: 1 }, Number.NaN, Number.POSITIVE_INFINITY, 1001]) expect(coveredInPart({ [COVERED_MARKER]: bad })).toBeUndefined();
  expect(coveredInPart({})).toBeUndefined();
  expect(coveredInPart({ covered: 1, part: 1 })).toBeUndefined();
});

test("the row and the count say it in the same words", () => {
  expect(coveredLine(1)).toBe("Covered in part 1");
  expect(coveredNote([undefined, 1, undefined, 2])).toBe("2 covered in an earlier part");
  expect(coveredNote([undefined, undefined])).toBe("");
  expect(coveredNote([])).toBe("");
});

test("an assignment an earlier part finished says so in its row, keeps its findings and what it covered, and is complete", () => {
  const injection = rows(continued()).Injection!;
  expect(injection.covered).toBe(1);
  expect(injection.status).toBe("completed");
  expect(injection.produced[0]).toBe("Covered in part 1");
  expect(injection.produced).toContain("7 commands");
  expect(injection.produced.some((line) => line.startsWith("No findings"))).toBe(true);
  // It keeps who worked on it in the part that did the work, and how long that took.
  expect(injection.tool).toBe("Worker w1");
  expect(injection.seconds).toBeGreaterThan(0);
});

test("an assignment the later part starts again is a new one: nothing of how the earlier part left it is shown", () => {
  const events = continued();
  const again = rows(events, "running")["Access control"]!;
  expect(again.covered).toBeUndefined();
  expect(again.status).toBe("queued");
  expect(again.tool).toBe("Waiting for a worker");
  expect(again.produced).toEqual([]);
  expect(again.summary).toBeUndefined(); // the earlier part's reason ("spend limit reached") is not carried over
  expect(again.seconds).toBeUndefined();
  // When a worker takes it and it finishes, it shows this part's work and this part's time only.
  const done = rows([...events, update("access-control", { status: "claimed", worker: "w3" }), update("access-control", { ...CLEAN, status: "clean" })])["Access control"]!;
  expect(done.covered).toBeUndefined();
  expect(done.status).toBe("completed");
  expect(done.tool).toBe("Worker w3");
  expect(done.summary).toBeUndefined();
  expect(done.produced.some((line) => line.includes("spend limit"))).toBe(false);
  expect(done.seconds).toBeLessThan(5);
});

test("a run that was not continued reads as it always did", () => {
  const events = [node("injection", "injection", { status: "open", priority: 8 }), update("injection", { status: "claimed", worker: "w1" }), update("injection", CLEAN)];
  const only = rows(events).Injection!;
  expect(only.covered).toBeUndefined();
  expect(only.tool).toBe("Worker w1");
  expect(only.produced[0]).not.toBe("Covered in part 1");
  expect(readIntents(events)).toHaveLength(1);
});

test("a later continuation keeps the part that finished the assignment, and an assignment finished twice is covered by the first part", () => {
  const events = [...continued(), phase("resumed after an interruption"),
    node("injection", "injection", { status: "clean", priority: 8, findings: 0, commands: 7, observed: OBSERVED, [COVERED_MARKER]: 1 })];
  expect(rows(events).Injection!.covered).toBe(1);
});

test("an assignment that is covered offers no button: there is nothing left to pause, cancel or tell", () => {
  const [injection] = readIntents(continued().filter((event) => event.id === "intent:injection"));
  expect(injection!.data[COVERED_MARKER]).toBe(1);
  expect(controlOffer(injection!.data, true)).toEqual({ pause: false, resume: false, cancel: false, note: false });
});

test("the run's trace says how many assignments the later part did not start again", () => {
  const lines = [
    { event: "swarm_started", workers: 2, intents: 5, covered: 2, covered_intents: ["intent:access-control", "intent:injection"], part: 2, elapsed_seconds: 1 },
    { event: "swarm_started", workers: 2, intents: 7, elapsed_seconds: 1 },
  ];
  const [continuedStart, firstStart] = lines.map((line) => buildTrace([line], (text: string) => text)[0]);
  expect(continuedStart!.detail).toBe("5 assignments to start with, 2 covered in an earlier part (not started again)");
  expect(firstStart!.detail).toBe("7 assignments to start with");
});
