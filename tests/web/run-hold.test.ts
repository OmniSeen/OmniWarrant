import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PentestEvent } from "../../src/shared/pentest";
import { RunStatus } from "../../web/src/pages/pentests/parts";
import { runHeld } from "../../web/src/pages/pentests/run-hold";
import { runBadge } from "../../web/src/status-badge";

/**
 * When a running pentest reads "Paused": only when every assignment at work is held by its owner. The pause of the engine holds one
 * assignment, never the run, so the run's badge is worked out from the journal's graph events (the ones the Assignments tab reads) and
 * stored nowhere. The screen itself is not rendered by the suite beyond the badge's markup.
 */

const at = () => new Date(0).toISOString();

/** An assignment's graph events: its node, then one update for each step. */
const assignment = (key: string, ...steps: Record<string, unknown>[]): PentestEvent[] => [
  { at: at(), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label: key, data: { status: "open", priority: 5 } },
  ...steps.map((data) => ({ at: at(), event: "graph", op: "update", id: `intent:${key}`, data })),
];
const slots = (active: number, ceiling = 4): PentestEvent => ({ at: at(), event: "slots", active, ceiling, reason: "start" });
const working = (key: string) => assignment(key, { status: "claimed", worker: "w1" });
const held = (key: string) => assignment(key, { status: "claimed", worker: "w1", hold: "paused" });

describe("when every assignment at work is held by its owner", () => {
  test("the only one at work, held, makes the run wait", () => {
    expect(runHeld(held("access"))).toBe(true);
  });

  test("so do several at work, all held", () => {
    expect(runHeld([slots(2), ...held("a"), ...held("b")])).toBe(true);
  });

  test("one held among others still working leaves the run working: a pause holds one assignment, not the run", () => {
    expect(runHeld([slots(2), ...held("a"), ...working("b")])).toBe(false);
  });

  test("a hold that was only asked for is not a pause yet", () => {
    expect(runHeld(assignment("a", { status: "claimed", hold: "pausing" }))).toBe(false);
    expect(runHeld([slots(2), ...held("a"), ...assignment("b", { status: "claimed", hold: "pausing" })])).toBe(false);
  });

  test("an assignment being cancelled is still at work, so it keeps the run from reading as waiting", () => {
    expect(runHeld([slots(2), ...held("a"), ...assignment("b", { status: "claimed", hold: "cancelling" })])).toBe(false);
  });

  test("assignments that ended do not count: a held one among finished ones is the run's only work", () => {
    const events = [
      slots(3), ...held("a"),
      ...assignment("b", { status: "claimed" }, { status: "clean", findings: 0 }),
      ...assignment("c", { status: "claimed" }, { status: "cancelled", reason: "enough" }),
    ];
    expect(runHeld(events)).toBe(true);
  });

  test("a pause that was let go on, or cancelled, no longer holds", () => {
    expect(runHeld(assignment("a", { status: "claimed", hold: "paused" }, { hold: null }))).toBe(false);
    expect(runHeld(assignment("a", { status: "claimed", hold: "paused" }, { status: "cancelled", hold: null, reason: "enough" }))).toBe(false);
  });

  test("a run with nothing at work is not waiting for anyone, and neither is one with no journal", () => {
    expect(runHeld([])).toBe(false);
    expect(runHeld(assignment("a", { status: "open" }))).toBe(false);
    expect(runHeld([...assignment("a", { status: "claimed" }, { status: "found", findings: 1 })])).toBe(false);
  });

  test("a free worker and an assignment waiting mean the run is about to move again", () => {
    // Two workers active, one held at work, one waiting for a worker: the free worker takes it within moments.
    expect(runHeld([slots(2), ...held("a"), ...assignment("b", { status: "open" })])).toBe(false);
    // Every worker held: the one that waits has no worker to take it, so the run waits for its owner.
    expect(runHeld([slots(2), ...held("a"), ...held("b"), ...assignment("c", { status: "open" })])).toBe(true);
    // Workers lowered to one by the provider: the one worker is held, so the run waits.
    expect(runHeld([slots(4), slots(1), ...held("a"), ...assignment("b", { status: "open" })])).toBe(true);
  });

  test("a run that reports no workers has one tester: held means waiting even with assignments queued", () => {
    expect(runHeld([...held("a"), ...assignment("b", { status: "open" })])).toBe(true);
  });

  test("a damaged event is skipped, not trusted", () => {
    const damaged = [{ at: at(), event: "graph", op: "update", id: "intent:a", data: "paused" }, { at: at(), event: "graph" }, ...held("a")] as PentestEvent[];
    expect(runHeld(damaged)).toBe(true);
    expect(runHeld([{ at: at(), event: "graph", op: "update", id: "not-an-intent", data: { status: "claimed", hold: "paused" } }])).toBe(false);
  });

  test("it only reads: the events it was given are as they were", () => {
    const events = [slots(2), ...held("a"), ...working("b")];
    const before = JSON.stringify(events);
    runHeld(events);
    expect(JSON.stringify(events)).toBe(before);
  });
});

describe("the run's badge with its events", () => {
  const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

  test("a running run whose work is all held reads Paused, in the amber of a thing that wants a look, and does not shimmer", () => {
    const markup = html(createElement(RunStatus, { state: "running", events: held("a") }));
    expect(markup).toContain("Paused");
    expect(markup).toContain("sb-warn");
    expect(markup).not.toContain("sb-active");
    expect(markup).toContain("Resume them from the Assignments tab");
  });

  test("the same events on a run that is not running say nothing: a stopped, finished or failed run is never Paused", () => {
    for (const state of ["queued", "complete", "failed", "cancelled"] as const) {
      expect(html(createElement(RunStatus, { state, events: held("a") }))).not.toContain(">Paused<");
      expect(runBadge(state, undefined, { held: true })).toEqual(runBadge(state));
    }
  });

  test("a run that ended at a limit reads Limit reached, whatever its old events say", () => {
    const markup = html(createElement(RunStatus, { state: "complete", paused: "spend", events: held("a") }));
    expect(markup).toContain("Spend limit reached");
    expect(markup).not.toContain(">Paused<");
  });

  test("a running run with work going on, and a list that has no events, read Running", () => {
    expect(html(createElement(RunStatus, { state: "running", events: [slots(2), ...held("a"), ...working("b")] }))).toContain(">Running<");
    expect(html(createElement(RunStatus, { state: "running" }))).toContain(">Running<");
    expect(html(createElement(RunStatus, { state: "running", events: [] }))).toContain("sb-active");
  });
});
