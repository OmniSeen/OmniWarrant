import { describe, expect, test } from "bun:test";
import type { PentestEvent, PentestRunActivity, PentestRunDetail, PentestTraceEntry } from "../../src/shared/pentest";
import {
  BUTTONS, BUTTON_TITLES, CANCEL_WINDOW, NOTE_WINDOW, anyOffered, controlBody, controlPath, controlView, controlViews, countLine, noteProblem, offeredActions, reasonProblem, sentLine,
} from "../../web/src/pages/pentests/assignment-controls";
import { assignmentsOf, traceGroups, traceKeys, traceOutcome } from "../../web/src/pages/pentests/PentestRunPage";
import { MAX_NOTE_CHARS, MAX_REASON_CHARS, NOTE_REQUIRED, REASON_REQUIRED, assignmentState } from "../../src/shared/assignment-control";
import { runRequestSchema } from "../../src/shared/pentest-consent";
import { runRequestBody } from "../../web/src/pages/pentests/run-consent";
import { itemCoverageLines, readObserved } from "../../src/shared/observations";
import { assignmentState as chainState } from "../../web/src/pages/pentests/run-chain";
import { approvalRow } from "../../web/src/pages/pentests/run-approvals";

/**
 * What the run page's Assignments tab does with the owner's hand on an assignment (web/src/pages/pentests/assignment-controls.ts), without a
 * screen: which buttons an assignment offers, what each request sends, what the windows ask for, and how a held or a cancelled assignment is
 * shown. The screen itself is not rendered by the suite.
 */

const intent = (id: string, data: Record<string, unknown>) => ({ id: `intent:${id}`, data });

describe("which buttons an assignment offers", () => {
  const live = true;
  test("a running one offers Pause, Message and Cancel, in that reading order", () => {
    const view = controlView(intent("a", { status: "claimed", worker: "w1" }), live);
    expect(view).toMatchObject({ intent: "intent:a", state: "running" });
    expect(offeredActions(view.offer)).toEqual(["pause", "note", "cancel"]);
    expect(view.hold).toBeUndefined();
    expect(anyOffered(view.offer)).toBe(true);
  });

  test("a paused one offers Resume instead of Pause, and says it is paused", () => {
    const view = controlView(intent("a", { status: "claimed", hold: "paused" }), live);
    expect(offeredActions(view.offer)).toEqual(["resume", "note", "cancel"]);
    expect(view).toMatchObject({ state: "paused", hold: "paused", holdLabel: "Paused" });
    // Asked to pause and not stopped yet: it can be let go on, and says so.
    const asked = controlView(intent("a", { status: "claimed", hold: "pausing" }), live);
    expect(offeredActions(asked.offer)).toEqual(["resume", "note", "cancel"]);
    expect(asked.holdLabel).toBe("Pausing…");
  });

  test("one that waits for a worker offers a note and a cancel, and nothing that needs a tester to hold", () => {
    expect(offeredActions(controlView(intent("a", { status: "open" }), live).offer)).toEqual(["note", "cancel"]);
  });

  test("one that is being cancelled, or has ended, offers nothing", () => {
    const cancelling = controlView(intent("a", { status: "claimed", hold: "cancelling" }), live);
    expect(offeredActions(cancelling.offer)).toEqual([]);
    expect(cancelling.holdLabel).toBe("Cancelling…");
    for (const status of ["found", "clean", "blocked", "cancelled"]) expect({ status, any: anyOffered(controlView(intent("a", { status }), live).offer) }).toEqual({ status, any: false });
  });

  test("once the run has ended nothing is offered, and nothing says an assignment is still held", () => {
    for (const data of [{ status: "claimed" }, { status: "claimed", hold: "paused" }, { status: "open" }]) {
      const view = controlView(intent("a", data), false);
      expect({ data, offered: offeredActions(view.offer), hold: view.hold }).toEqual({ data, offered: [], hold: undefined });
    }
  });

  test("an assignment the owner cancelled says so with the reason, and how many notes the tester was given", () => {
    const view = controlView(intent("a", { status: "cancelled", reason: "wrong app", owner_notes: 2 }), live);
    expect(view).toMatchObject({ state: "cancelled", cancelled: "Cancelled by you: wrong app", notes: 2 });
    expect(controlView(intent("a", { status: "claimed", owner_notes: 0 }), live).notes).toBeUndefined();
  });

  test("the views are by assignment, so that the page finds each one's own", () => {
    const views = controlViews([intent("a", { status: "claimed" }), intent("b", { status: "open" })], live);
    expect([...views.keys()]).toEqual(["intent:a", "intent:b"]);
    expect(views.get("intent:b")!.state).toBe("waiting");
  });
});

describe("what each request sends", () => {
  test("the path names the run and the assignment, and encodes the assignment's colon", () => {
    expect(controlPath("pt-1", "run-1", "intent:access-control", "pause")).toBe("/pentests/pt-1/runs/run-1/intents/intent%3Aaccess-control/pause");
    expect(controlPath("pt-1", "run-1", "intent:a.b_c-1", "note").endsWith("/note")).toBe(true);
    // Nothing the id holds can leave the path.
    expect(controlPath("pt-1", "run-1", "intent:a/../b", "cancel")).not.toContain("/../");
  });

  test("a pause sends nothing, a cancel its reason and a note its text, trimmed, and none of them anything else", () => {
    expect(controlBody({ action: "pause" })).toBe("{}");
    expect(JSON.parse(controlBody({ action: "cancel", reason: "  wrong app  " }))).toEqual({ reason: "wrong app" });
    expect(JSON.parse(controlBody({ action: "note", text: "\n look at /admin \n" }))).toEqual({ text: "look at /admin" });
    for (const ask of [{ action: "pause" }, { action: "cancel", reason: "x" }, { action: "note", text: "x" }] as const) {
      expect(controlBody(ask)).not.toMatch(/scope|target|rule|destructive|authoriz|consent/i);
    }
  });

  test("a resume sends the consent dialog's answer exactly as starting or resuming a run does", () => {
    const answer = { authorizedBy: " Ana Martin ", targets: ["staging.example.com", "*.staging.example.com"], excluded: ["pay.example.com"], providers: ["OpenAI API"] };
    expect(controlBody({ action: "resume", answer })).toBe(runRequestBody(answer));
    const sent = JSON.parse(controlBody({ action: "resume", answer })) as { consent: Record<string, unknown> };
    expect(sent.consent).toEqual({ agreed: true, authorizedBy: "Ana Martin", targets: answer.targets, excluded: answer.excluded, providers: answer.providers });
    // What the server accepts of it is the dialog's answer, and the box is part of it.
    expect(runRequestSchema.safeParse(sent).success).toBe(true);
    expect(runRequestSchema.safeParse({ consent: { ...sent.consent, agreed: false } }).success).toBe(false);
    expect(runRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe("the run's setup lists a resume of one assignment", () => {
  test("beside the start, with who confirmed it and for which assignment", () => {
    const approval = { via: "dashboard" as const, action: "resume-assignment" as const, assignment: "intent:access-control", at: "2026-12-22T12:00:00.000Z", authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["staging.example.com"] };
    expect(approvalRow(approval, iso => `at ${iso}`)).toEqual(["Confirmed in the dashboard", "Resume of access-control confirmed at 2026-12-22T12:00:00.000Z for staging.example.com, authorized by Ana Martin, SOW-12."]);
    expect(approvalRow({ ...approval, assignment: undefined }, iso => iso)[1]).toStartWith("Resume of an assignment confirmed");
    expect(approvalRow({ ...approval, action: "resume" }, iso => iso)[1]).toStartWith("Resume confirmed");
  });
});

describe("what the windows ask for", () => {
  test("a reason is required, trimmed, and kept to the engine's length", () => {
    for (const blank of ["", " ", "\n\t "]) expect(reasonProblem(blank)).toBe(REASON_REQUIRED);
    expect(reasonProblem("wrong app")).toBeNull();
    expect(reasonProblem("x".repeat(MAX_REASON_CHARS))).toBeNull();
    expect(reasonProblem(`  ${"x".repeat(MAX_REASON_CHARS)}  `)).toBeNull();
    expect(reasonProblem("x".repeat(MAX_REASON_CHARS + 1))).toContain(String(MAX_REASON_CHARS));
  });

  test("a note is required, trimmed, and kept to the engine's length", () => {
    for (const blank of ["", " ", "\n"]) expect(noteProblem(blank)).toBe(NOTE_REQUIRED);
    expect(noteProblem("start with /admin")).toBeNull();
    expect(noteProblem("x".repeat(MAX_NOTE_CHARS))).toBeNull();
    expect(noteProblem("x".repeat(MAX_NOTE_CHARS + 1))).toContain("2,000");
    expect(countLine(" abc ", 2000)).toBe("3 of 2,000");
  });

  test("the windows say what a cancel does and does not, and that the reason is kept", () => {
    expect(CANCEL_WINDOW.intro).toContain("never as finished with no findings");
    expect(CANCEL_WINDOW.intro).toContain("What it already reported is kept");
    expect(CANCEL_WINDOW.hint).toContain("kept in the run's record");
    expect(NOTE_WINDOW.confirm).toBe("Send note");
    expect(BUTTONS).toEqual({ pause: "Pause", resume: "Resume", cancel: "Cancel", note: "Message" });
    // A button's hover text says what it does; the note's says it cannot change a rule, the resume's that consent is asked again.
    expect(BUTTON_TITLES.note).toContain("cannot add a target or change a rule");
    expect(BUTTON_TITLES.resume).toContain("authorized again");
    expect(BUTTON_TITLES.pause).toContain("Time keeps running");
  });

  test("what is said afterwards names the assignment and does not claim more than was done", () => {
    expect(sentLine("pause", "Access control")).toBe("Pause requested for Access control. It stops before its next request or command.");
    expect(sentLine("note", "Access control")).toContain("reads it before its next command");
    expect(sentLine("cancel", "Access control")).toContain("What it already reported is kept");
    expect(sentLine("resume", "Access control")).toContain("Resume sent");
    // Said as sent, never as done: the engine applies it a moment later and the assignment shows it.
    for (const action of ["pause", "resume", "cancel", "note"] as const) expect(sentLine(action, "x")).not.toMatch(/\b(paused|resumed|cancelled)\b/i);
  });
});

/* The Assignments tab, from the run's own events ------------------------------------------------------------------ */

let tick = 0;
const at = () => new Date(Date.UTC(2026, 11, 22, 11, 0, tick++)).toISOString();
const events = (key: string, label: string, ...steps: Record<string, unknown>[]): PentestEvent[] => [
  { at: at(), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label, data: { status: "open", priority: 5 } },
  ...steps.map(data => ({ at: at(), event: "graph", op: "update", id: `intent:${key}`, data })),
];
const detail = (list: PentestEvent[], state = "running") => ({ state, events: list, report: undefined }) as unknown as PentestRunDetail;
const activity = { available: true, trace: [], assets: [], mappingRequests: 0, safeguards: undefined, report: false } as unknown as PentestRunActivity;
const listed = (list: PentestEvent[], state = "running") => assignmentsOf(detail(list, state), activity);

const observed = { observations: 3, routes: 2, actors: ["anonymous"], methods: ["GET"], outcomes: { negative: 3, positive: 0, inconclusive: 0 }, not_tested: ["second_user"], not_tested_declared: true };

describe("the Assignments tab shows what the owner did", () => {
  test("an assignment the owner cancelled is stopped, never finished with no findings, and says who and why", () => {
    const [item] = listed(events("access-control", "access control", { status: "claimed", worker: "w1" },
      { status: "cancelled", reason: "it was testing the wrong application", findings: 0, commands: 4, observed }), "running");
    expect(item).toMatchObject({ title: "Access control", status: "cancelled", summary: "Cancelled by you: it was testing the wrong application" });
    expect(item!.produced[0]).toBe("Cancelled by you · nothing reported");
    expect(item!.produced.join(" ")).not.toContain("No findings");
    // What it said it had covered is kept: it ended at the owner's word, and the rest was not tested.
    expect(item!.produced).toContain("Tested as anonymous only (GET)");
    expect(item!.produced).toContain("Not tested: a second user");
    expect(item!.seconds).toBeDefined();
    expect(item).not.toHaveProperty("hold");
  });

  test("what a cancelled assignment had already reported is kept and counted", () => {
    const [item] = listed(events("injection", "injection", { status: "claimed", worker: "w1" }, { status: "cancelled", reason: "enough", findings: 2 }));
    expect(item).toMatchObject({ status: "cancelled", findings: 2 });
    expect(item!.produced[0]).toBe("Cancelled by you · 2 candidate findings kept");
  });

  test("a paused assignment is held, not running: it is not shown as testing now", () => {
    const [item] = listed(events("injection", "injection", { status: "claimed", worker: "w1", hold: "paused" }));
    expect(item).toMatchObject({ status: "running", hold: "paused" });
    expect(item!.produced[0]).toBe("Paused");
    // An assignment that is not held, or whose run has ended, carries no hold.
    expect(listed(events("injection", "injection", { status: "claimed", worker: "w1" }))[0]).not.toHaveProperty("hold");
    expect(listed(events("injection", "injection", { status: "claimed", worker: "w1", hold: "paused" }), "cancelled")[0]).not.toHaveProperty("hold");
    expect(listed(events("injection", "injection", { status: "claimed", worker: "w1", hold: "cancelling" }))[0]!.produced[0]).toBe("Testing now");
  });

  test("an assignment that ended by itself reads as it always did", () => {
    const items = listed([
      ...events("a", "alpha", { status: "claimed", worker: "w1" }, { status: "clean", findings: 0, observed }),
      ...events("b", "beta", { status: "claimed", worker: "w2" }, { status: "found", findings: 1 }),
    ]);
    expect(items.map(item => item.status)).toEqual(["completed", "completed"]);
    expect(items[0]!.produced[0]).toBe("No findings · tested as anonymous only");
    expect(items[1]!.produced[0]).toBe("1 candidate finding");
  });

  test("the lines a cancelled assignment says about what it covered are those of one that stopped, and an unknown status says nothing", () => {
    const covered = readObserved(observed);
    expect(itemCoverageLines("cancelled", covered)).toEqual(itemCoverageLines("blocked", covered));
    expect(itemCoverageLines("cancelled", covered).length).toBeGreaterThan(0);
    expect(itemCoverageLines("something-else", covered)).toEqual([]);
  });

  test("the graph names an assignment held or cancelled by the owner", () => {
    expect(chainState({ status: "claimed", hold: "paused" }, true)).toBe("Paused");
    expect(chainState({ status: "claimed", hold: "pausing" }, true)).toBe("Pausing");
    expect(chainState({ status: "claimed", hold: "cancelling" }, true)).toBe("Cancelling");
    expect(chainState({ status: "claimed" }, true)).toBe("Running");
    expect(chainState({ status: "claimed", hold: "paused" }, false)).toBe("Stopped before finishing");
    expect(chainState({ status: "cancelled" }, true)).toBe("Cancelled by you");
    expect(chainState({ status: "cancelled" }, false)).toBe("Cancelled by you");
    expect(assignmentState({ status: "cancelled" })).toBe("cancelled");
  });
});

describe("the Trace tab says the same of a cancelled assignment as the Assignments tab", () => {
  const step = (worker: string, assignment: string | undefined): PentestTraceEntry => ({
    t: 1, stage: "testing", kind: "command", title: "curl -s https://app.example.com/api", worker, ...(assignment !== undefined ? { assignment } : {}),
  }) as PentestTraceEntry;
  /** The detail line the Trace tab shows for the tester of the one assignment of this run. */
  const detailOf = (list: PentestEvent[], state = "running") => {
    const trace = [step("w1", "injection")];
    const groups = traceGroups(detail(list, state), trace, traceKeys(trace));
    return groups.find(group => group.title === "Testing")!.agents[0]!.detail;
  };

  test("one the owner cancelled before it reported anything is cancelled, never \"nothing found\"", () => {
    const list = events("injection", "injection", { status: "claimed", worker: "w1" }, { status: "cancelled", reason: "it drifted", findings: 0, observed });
    expect(detailOf(list)).toBe("w1 · cancelled by you");
    expect(detailOf(list, "completed")).toBe("w1 · cancelled by you");
    expect(detailOf(list)).not.toContain("nothing found");
    // It does not borrow the words of one that finished clean with what it covered, either.
    expect(detailOf(list)).not.toContain("no findings");
  });

  test("one the owner cancelled after it reported something keeps what it reported, and says so", () => {
    expect(detailOf(events("injection", "injection", { status: "claimed", worker: "w1" }, { status: "cancelled", reason: "enough", findings: 2 })))
      .toBe("w1 · cancelled by you · 2 findings kept");
    expect(detailOf(events("injection", "injection", { status: "claimed", worker: "w1" }, { status: "cancelled", reason: "enough", findings: 1 })))
      .toBe("w1 · cancelled by you · 1 finding kept");
  });

  test("the other ways an assignment ends read as they always did", () => {
    expect(detailOf(events("injection", "injection", { status: "claimed", worker: "w1" }, { status: "found", findings: 2 }))).toBe("w1 · 2 findings");
    expect(detailOf(events("injection", "injection", { status: "claimed", worker: "w1" }, { status: "clean", findings: 0, observed })))
      .toBe("w1 · no findings · tested as anonymous only");
    expect(detailOf(events("injection", "injection", { status: "claimed", worker: "w1" }, { status: "blocked", findings: 0 }))).toBe("w1 · nothing found");
    expect(traceOutcome({ status: "blocked" })).toBe("nothing found");
    expect(traceOutcome({ status: "cancelled", findings: "x" })).toBe("cancelled by you");
  });
});
