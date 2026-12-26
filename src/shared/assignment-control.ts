import { z } from "zod";
import { msg, say } from "./i18n-mark";
import type { PentestEvent } from "./pentest";
import type { PentestRunApproval } from "./pentest-consent";
import { coveredInPart } from "./resume-coverage";

/*
 * The owner's hand on one assignment of a running pentest: pause it, let it go on, cancel it with a reason, or give its tester a note.
 * The engine side is src/harnesses/pentest/engine/src/ph4/control.py, which reads what this file builds and says no to anything else.
 *
 * What is NOT here is the point. A message names an assignment and carries a reason (cancel), a note (note) or the owner's confirmation
 * (resume). It has no field for a target, a scope, a rule, a limit or an authorization, and the engine refuses a message that has one,
 * so nothing a person types here can widen what a test may reach. A note is guidance for the tester and never an authorization: the
 * scope is fixed when the run starts and enforced by the egress proxy, the rules by the command guard.
 *
 * Letting a paused assignment go on is a resume, and a resume goes through the consent dialog like every other way of starting or
 * resuming a run (PentestConsentDialog): the server refuses it without the dialog's answer. Pausing, cancelling and giving a note need no
 * consent: they can only make the test do less, or tell it something, and they carry no authority.
 */

export const CONTROL_ACTIONS = ["pause", "resume", "cancel", "note"] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

/** The longest note and the longest reason: the engine cuts to the same lengths (control.py). */
export const MAX_NOTE_CHARS = 2_000;
export const MAX_REASON_CHARS = 300;
export const REASON_REQUIRED = msg("Say why you are cancelling this assignment: the reason is kept in the run's record.");
export const NOTE_REQUIRED = msg("Write the note for the tester.");

/** An assignment of a run, as the engine names it on the run's graph (`intent:` and a short name). */
export const INTENT_ID = /^intent:[A-Za-z0-9._-]{1,150}$/;

/** What each request sends. The consent of a resume is the consent dialog's answer (src/shared/pentest-consent.ts). */
export const pauseRequestSchema = z.object({}).strict();
export const cancelRequestSchema = z.object({ reason: z.string().trim().min(1, REASON_REQUIRED).max(MAX_REASON_CHARS) }).strict();
export const noteRequestSchema = z.object({ text: z.string().trim().min(1, NOTE_REQUIRED).max(MAX_NOTE_CHARS) }).strict();

/** The message the engine reads, one small file each (control.py). Nothing else is ever sent. */
export type ControlMessage =
  | { v: 1; id: string; action: "pause"; intent: string }
  | { v: 1; id: string; action: "resume"; intent: string; confirmed: true; authorized_by: string }
  | { v: 1; id: string; action: "cancel"; intent: string; reason: string }
  | { v: 1; id: string; action: "note"; intent: string; text: string };

/** What a person asks of one assignment, as the server takes it. A resume carries the consent dialog's answer, checked and dated (src/core/run-consent.ts). */
export type AssignmentControlRequest =
  | { action: "pause" }
  | { action: "resume"; approval: PentestRunApproval }
  | { action: "cancel"; reason: string }
  | { action: "note"; text: string };

/** What the server answers once the message was handed to the engine: delivered, not yet applied (the run's page shows the result). */
export interface AssignmentControlResponse { assignment: { id: string; action: ControlAction; delivered: true } }

/** A refusal the person can read, with the status the server answers it with. */
export class AssignmentControlError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 409) { super(message); this.name = "AssignmentControlError"; }
}

/* ── Reading the run's assignments ──────────────────────────────────────── */

/** One assignment of a run, from the run's graph events: its label, its data, and when a worker took it and when it ended. */
export interface IntentItem { id: string; label: string; data: Record<string, unknown>; claimedAt?: number; closedAt?: number }

/** The statuses after which an assignment is over. */
export const ENDED_STATUSES = ["found", "clean", "blocked", "cancelled"] as const;

/** The run's assignments, taken first in the order taken, then the ones still waiting, most important first. */
export function readIntents(events: readonly PentestEvent[]): IntentItem[] {
  const items = new Map<string, IntentItem>();
  for (const event of events) {
    const id = String(event.id ?? "");
    if (event.event !== "graph" || !id.startsWith("intent:")) continue;
    let item = items.get(id);
    // A graph writes an assignment's node once, so a second one is a later part of a continued run writing it again (the engine's resume.py):
    // an assignment it starts again is a new one, with nothing of how the earlier part left it (who worked on it, when, what it came to), and
    // one it did not start again, marked as covered, is the earlier one as it was, so it keeps who took it and when.
    if (event.op === "node" && (!item || !coveredInPart((event.data ?? {}) as Record<string, unknown>))) {
      item = { id, label: String(event.label ?? id.slice(7)), data: {} };
      items.set(id, item);
    }
    if (!item || (event.op !== "node" && event.op !== "update")) continue;
    Object.assign(item.data, (event.data ?? {}) as Record<string, unknown>);
    const at = Date.parse(event.at);
    const status = String(item.data.status ?? "");
    if (status === "claimed" && item.claimedAt === undefined) item.claimedAt = at;
    if ((ENDED_STATUSES as readonly string[]).includes(status) && item.closedAt === undefined) item.closedAt = at;
  }
  return [...items.values()].sort((a, b) => (a.claimedAt ?? Infinity) - (b.claimedAt ?? Infinity) || Number(b.data.priority ?? 0) - Number(a.data.priority ?? 0));
}

/** What the engine says the assignment is held at: "pausing" (asked, not yet stopped), "paused", or "cancelling" (asked, not yet ended). */
export type Hold = "pausing" | "paused" | "cancelling";
const HOLDS: readonly string[] = ["pausing", "paused", "cancelling"];

export function holdOf(data: Record<string, unknown>): Hold | undefined {
  return typeof data.hold === "string" && HOLDS.includes(data.hold) ? data.hold as Hold : undefined;
}

/** Where an assignment stands from the owner's side of the screen. */
export type AssignmentState = "waiting" | "running" | "pausing" | "paused" | "cancelling" | "cancelled" | "ended";

export function assignmentState(data: Record<string, unknown>): AssignmentState {
  const status = String(data.status ?? "open");
  if (status === "open") return "waiting";
  if (status === "claimed") return holdOf(data) ?? "running";
  return status === "cancelled" ? "cancelled" : "ended";
}

/** Which buttons an assignment offers, from where it stands. Nothing is offered once the run has ended. The engine decides again. */
export interface ControlOffer { pause: boolean; resume: boolean; cancel: boolean; note: boolean }

export function controlOffer(data: Record<string, unknown>, live: boolean): ControlOffer {
  const state = assignmentState(data);
  return {
    pause: live && state === "running",
    resume: live && (state === "paused" || state === "pausing"),
    cancel: live && state !== "ended" && state !== "cancelled" && state !== "cancelling",
    note: live && state !== "ended" && state !== "cancelled" && state !== "cancelling",
  };
}

const WHY: Record<ControlAction, (state: AssignmentState) => string | undefined> = {
  pause: state => state === "running" ? undefined : state === "waiting" ? msg("Only an assignment that is running can be paused.") : state === "pausing" || state === "paused" ? msg("This assignment is already paused.") : msg("This assignment already ended or is being cancelled."),
  resume: state => state === "paused" || state === "pausing" ? undefined : msg("This assignment is not paused."),
  cancel: state => state === "waiting" || state === "running" || state === "pausing" || state === "paused" ? undefined : msg("This assignment already ended or is being cancelled."),
  note: state => state === "waiting" || state === "running" || state === "pausing" || state === "paused" ? undefined : msg("This assignment already ended or is being cancelled."),
};

/** Why an action cannot be done to an assignment as it stands now, or undefined when it can. The server asks before it sends; the engine asks again. */
export function controlRefusal(action: ControlAction, data: Record<string, unknown>): string | undefined {
  return WHY[action](assignmentState(data));
}

/** What the Assistant is told about each assignment of a run, so that it names one by what it is. */
export interface RunAssignmentView { id: string; label: string; state: AssignmentState; worker?: string; notes?: number; reason?: string }

export function assignmentViews(events: readonly PentestEvent[]): RunAssignmentView[] {
  return readIntents(events).map(item => ({
    id: item.id, label: item.label, state: assignmentState(item.data),
    ...(typeof item.data.worker === "string" && item.data.worker ? { worker: item.data.worker } : {}),
    ...(typeof item.data.owner_notes === "number" ? { notes: item.data.owner_notes } : {}),
    ...(assignmentState(item.data) === "cancelled" && typeof item.data.reason === "string" ? { reason: item.data.reason } : {}),
  }));
}

/* ── Words ──────────────────────────────────────────────────────────────── */

/** The line an assignment cancelled by its owner shows: who did it and why, in the owner's words. */
export function cancelledSentence(data: Record<string, unknown>): string {
  const reason = typeof data.reason === "string" ? data.reason.trim() : "";
  return reason ? say("Cancelled by you: {reason}", { reason }) : say("Cancelled by you");
}

/** What an assignment says about its hold, for a pill. */
export const HOLD_LABEL: Record<Hold, string> = { pausing: msg("Pausing…"), paused: msg("Paused"), cancelling: msg("Cancelling…") };

/** What a note is, said where it is written and where the Assistant's card shows it. */
export const NOTE_GUIDANCE = msg("A note is guidance for the tester. It cannot add a target, widen the scope or lift a rule, and it is not an authorization: the scope and the rules stay as you confirmed them.");
/** What a pause does. */
export const PAUSE_GUIDANCE = msg("Pausing holds the tester before its next request or command. Time keeps running, and the run's time limit still applies. Resuming asks for your confirmation again.");
