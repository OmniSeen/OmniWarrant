import { z } from "zod";
import { INTENT_ID, MAX_NOTE_CHARS, NOTE_GUIDANCE, NOTE_REQUIRED, controlRefusal, readIntents, type IntentItem } from "../shared/assignment-control";
import type { ChatActions, PreparedAction } from "./chat-tools";

/**
 * The Assistant's one way to steer a run that is working: a short note for the tester of one assignment, on a Run / Cancel card
 * (the tool `add_pentest_note`). It is the Assistant's counterpart of the Message button on the run's Assignments tab, and it is
 * deliberately smaller than it: the Assistant can neither pause nor cancel an assignment, and it cannot give a note the weight of
 * an instruction.
 *
 * What a note is, and is not. It is text the person approved on the card, read by the tester before its next command and treated by it
 * as guidance on what to look at, leave alone or try differently. It is never an authorization: the scope is fixed when the run starts
 * and enforced by the egress proxy, the rules by the command guard, and nothing in a note reaches either (src/shared/assignment-control.ts,
 * engine/src/ph4/control.py). So there is no tool here to add a target, a scope or an asset, and a note that tries to is only text the
 * tester is told to disregard. The card shows the note whole, so what the person runs is what they read; the card carries no consent
 * dialog, because a note carries no authority.
 */

/** How many assignments a refusal lists, so that the Assistant can name one it may use. */
const LISTED = 12;

export const STEERING_UNAVAILABLE = "Steering a run is not available in this install.";
export const RUN_NOT_RUNNING = "That run is not working, so there is no tester to read a note. Notes can only be sent while a run is testing.";

/** The note as the card shows it and the engine will take it: trimmed, and never empty or longer than the engine reads. */
export function noteText(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(NOTE_REQUIRED);
  if (text.length > MAX_NOTE_CHARS) throw new Error(`Keep the note to ${MAX_NOTE_CHARS.toLocaleString("en-US")} characters; this one has ${text.length.toLocaleString("en-US")}.`);
  return text;
}

/** The assignment a name stands for: its id on the run's graph (`intent:...`), or its name as the run page shows it, in any case. */
export function findAssignment(items: readonly IntentItem[], asked: unknown): IntentItem {
  const wanted = typeof asked === "string" ? asked.trim() : "";
  const lower = wanted.toLowerCase();
  const found = wanted ? items.find(item => item.id === wanted) ?? items.find(item => item.label.trim().toLowerCase() === lower) : undefined;
  if (found) return found;
  const names = items.slice(0, LISTED).map(item => `${item.id} (${item.label})`);
  throw new Error(items.length
    ? `No assignment of this run is called "${wanted.slice(0, 80)}". Use an id or name from get_pentest_run's assignments: ${names.join("; ")}${items.length > LISTED ? "; …" : ""}.`
    : "This run has no assignments yet (it is still mapping the app), so there is no tester to send a note to.");
}

/** A person's or a model's text on one line of a card: line breaks show as an arrow, so that the note can never draw lines that look like the card's own. */
const shown = (text: string) => text.trim().replace(/\s*(?:\r\n?|\n)\s*/g, " ↵ ");

const link = (pentest: string, run: string) => `#/pentests/${encodeURIComponent(pentest)}/runs/${encodeURIComponent(run)}/assignments`;

/** Validates a call of add_pentest_note into a card: the run is working, the assignment exists and can still be written to, the note is usable. */
export async function prepareOwnerNote(actions: ChatActions, a: Record<string, unknown>): Promise<PreparedAction> {
  if (!actions.pentests.controlAssignment) throw new Error(STEERING_UNAVAILABLE);
  const { pentest } = await actions.pentests.get(String(a.pentest_id));
  const run = await actions.pentests.getRun(pentest.id, String(a.run_id));
  if (run.state !== "running") throw new Error(RUN_NOT_RUNNING);
  const text = noteText(a.note);
  const item = findAssignment(readIntents(run.events), a.assignment);
  const refusal = controlRefusal("note", item.data);
  if (refusal) throw new Error(refusal);
  const label = item.label.replace(/\s+/g, " ").trim().slice(0, 120);
  return {
    tool: "add_pentest_note", title: `Send a note to the tester of "${label}"`,
    detail: [
      `Pentest: ${pentest.name}`,
      `Assignment: ${label}${item.data.status === "open" ? " (waiting for a worker: it reads the note as it starts)" : ""}`,
      `Note: ${shown(text)}`,
      NOTE_GUIDANCE,
    ],
    // The card sends this note to this assignment of this run, whatever else the Assistant is asked meanwhile.
    payload: { id: pentest.id, runId: run.id, intent: item.id, text, label },
  };
}

const payloadSchema = z.object({
  id: z.string().min(1), runId: z.string().min(1), intent: z.string().regex(INTENT_ID), text: z.string().trim().min(1).max(MAX_NOTE_CHARS), label: z.string().max(200),
}).strict();

/** Sends the note the person approved. The server checks it again (the run is still working, the assignment still takes notes) and the engine applies it. */
export async function performOwnerNote(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  if (!actions.pentests.controlAssignment) throw new Error(STEERING_UNAVAILABLE);
  const input = payloadSchema.parse(payload);
  await actions.pentests.controlAssignment(input.id, input.runId, input.intent, { action: "note", text: input.text });
  return { result: `Sent the note to the tester of "${input.label}". It reads it before its next command, as guidance; it cannot widen what the test may reach.`, link: link(input.id, input.runId) };
}
