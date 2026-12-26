import { z } from "zod";
import { msg } from "./i18n-mark";
import { severityLevels, type SeverityLevel } from "./severity";
export { severityLevels, type SeverityLevel };

/**
 * Triage: what a person decides about a finding, for the findings of code scans and of pentests alike.
 *
 * The status says what was decided. `open` means nothing was; every other status is a decision and counts as closed:
 *   - `fixed`           the flaw was corrected;
 *   - `false_positive`  it is not a real problem;
 *   - `risk_accepted`   it is real and the owner chooses to live with it (a reason is required);
 *   - `duplicate`       it is the same flaw as another finding.
 * `resolved` and `dismissed` are the names OmniWarrant used before those existed. They stay valid everywhere (the files
 * already saved, the API, the command line and the Assistant), are stored as they were given and count as closed. The
 * status menus offer them only on a finding that already has one, so nothing new is filed under a name that says less.
 *
 * The disclosure state is a separate line of work after triage, not a verdict: a finding can be fixed and also have been
 * submitted to a vendor, accepted by it, rejected or found to be known already. `none` is the state of every finding until
 * someone says otherwise.
 *
 * The severity is the model's rating until the owner sets another one: the rating the owner sets is the finding's severity everywhere
 * (the counts, the groups, the filters, the threshold of `scan --fail-on`), and the record keeps the model's as `originalSeverity`
 * so that the change can be seen and undone. Setting it to the model's own rating takes the change off.
 *
 * Files written before this existed hold only `status` and `note`; the new fields are optional, so they read as they were.
 */

/** The statuses a person chooses from. */
export const currentStatuses = ["open", "fixed", "false_positive", "risk_accepted", "duplicate"] as const;
/** The older names, still accepted and stored as given. */
export const legacyStatuses = ["resolved", "dismissed"] as const;
export const triageStatuses = [...currentStatuses, ...legacyStatuses] as const;
export type TriageStatus = typeof triageStatuses[number];
export const isTriageStatus = (value: unknown): value is TriageStatus =>
  typeof value === "string" && (triageStatuses as readonly string[]).includes(value);
/** Nothing was decided yet. Every other status is a decision. */
export const isClosedStatus = (status: string): boolean => status !== "open";

export const disclosureStates = ["none", "submitted", "accepted", "rejected", "duplicate"] as const;
export type DisclosureState = typeof disclosureStates[number];
export const isDisclosureState = (value: unknown): value is DisclosureState =>
  typeof value === "string" && (disclosureStates as readonly string[]).includes(value);

/** The labels are marked for translation (src/shared/i18n-mark.ts): the dashboard shows them through t(), reports and the CLI keep them in English. */
export const STATUS_LABEL: Record<TriageStatus, string> = {
  open: msg("Open"), fixed: msg("Fixed"), false_positive: msg("False positive"), risk_accepted: msg("Risk accepted"), duplicate: msg("Duplicate"),
  resolved: msg("Resolved"), dismissed: msg("Dismissed"),
};
export const DISCLOSURE_LABEL: Record<DisclosureState, string> = {
  none: msg("None"), submitted: msg("Submitted"), accepted: msg("Accepted"), rejected: msg("Rejected"), duplicate: msg("Duplicate"),
};
/** A status as a person reads it; a value this build does not know (a file from a newer one) is shown as it is. */
export const statusLabel = (status: string): string => (isTriageStatus(status) ? STATUS_LABEL[status] : status);
export const disclosureLabel = (state: string): string => (isDisclosureState(state) ? DISCLOSURE_LABEL[state] : state);

// The levels a finding is rated at are src/shared/severity.ts's, the same as severities in src/harnesses/code-scanning/types.ts (a test holds them together).

export const NOTE_MAX = 10000;
export const REASON_MAX = 2000;
/** The most findings one bulk change may name: with the longest keys and reason it still fits the dashboard's 64 KB request limit. */
export const MAX_BULK_FINDINGS = 400;
export const REASON_REQUIRED = msg("Accepting a risk requires a reason: say why it is accepted.");

const hasChange = (value: Record<string, unknown>) => Object.values(value).some(item => item !== undefined);

/** The fields of a change to one finding's triage. Anything left out stays as it is. */
export const triagePatchSchema = z.object({
  status: z.enum(triageStatuses).optional(),
  note: z.string().max(NOTE_MAX).optional(),
  /** Why the status was chosen. It belongs to that decision: moving to another status starts without one. Required for risk_accepted. */
  reason: z.string().max(REASON_MAX).optional(),
  /** `none` takes the state off. */
  disclosure: z.enum(disclosureStates).optional(),
  /** The owner's rating of the finding. The model's own rating is no change: it takes the owner's off. */
  severity: z.enum(severityLevels).optional(),
}).strict().refine(hasChange, msg("Provide a status, a severity, a disclosure state, a reason or a note."));
export type TriagePatch = z.infer<typeof triagePatchSchema>;

/**
 * One change applied to many findings at once. There is no note here: it would replace what each finding's own note says.
 * A bulk risk acceptance names its reason in the request, since there is no earlier one to keep.
 */
export const bulkTriagePatchSchema = z.object({
  keys: z.array(z.string().trim().min(1).max(400)).min(1).max(MAX_BULK_FINDINGS),
  status: z.enum(triageStatuses).optional(),
  reason: z.string().max(REASON_MAX).optional(),
  disclosure: z.enum(disclosureStates).optional(),
}).strict()
  .refine(({ keys: _keys, ...change }) => hasChange(change), msg("Provide a status, a disclosure state or a reason."))
  .refine(value => value.status !== "risk_accepted" || !!value.reason?.trim(), { message: REASON_REQUIRED, path: ["reason"] });
export type BulkTriagePatch = z.infer<typeof bulkTriagePatchSchema>;

/** A finding's triage as it is stored. A finding nobody triaged has no entry and reads as `open`. */
export interface TriageEntry {
  status: TriageStatus;
  note: string;
  /** Why the status was chosen; always there for risk_accepted. */
  reason?: string;
  /** Absent means none. A change never writes "none" (it takes the key off); a file edited by hand may hold it, and it reads as none. */
  disclosure?: DisclosureState;
  /** The owner's rating, when it is not the model's. */
  severity?: SeverityLevel;
  updatedAt: string;
}

/**
 * The entry that results from a change. Pure: nothing is stored here, and a change that cannot be applied throws before
 * the caller has written anything. `modelRated` is the finding's rating by the model, where the caller knows it. The reason belongs to the decision it was given for, so a status change replaces it
 * (with the one in the change, or with none), reopening a finding drops it, and a change of note or disclosure keeps it.
 * A risk is never accepted without a reason.
 */
export function applyTriagePatch(current: TriageEntry | undefined, patch: TriagePatch, now: string, modelRated?: SeverityLevel): TriageEntry {
  const before: TriageEntry = current ?? { status: "open", note: "", updatedAt: "" };
  const status = patch.status ?? before.status;
  const moved = status !== before.status;
  const given = patch.reason === undefined ? undefined : patch.reason.trim();
  const reason = status === "open" ? undefined : given !== undefined ? given || undefined : moved ? undefined : before.reason;
  if (status === "risk_accepted" && !reason) throw new Error(REASON_REQUIRED);
  const disclosure = patch.disclosure === undefined ? before.disclosure : patch.disclosure === "none" ? undefined : patch.disclosure;
  // The rating the owner gives is kept only when it is not the model's: giving the model's own is how the owner's is taken off.
  const severity = patch.severity === undefined ? before.severity : patch.severity === modelRated ? undefined : patch.severity;
  return { status, note: patch.note ?? before.note, ...(reason ? { reason } : {}), ...(disclosure ? { disclosure } : {}), ...(severity ? { severity } : {}), updatedAt: now };
}

/**
 * A finding's severity as its record shows it: the owner's rating when there is one that differs from the model's, and then
 * `originalSeverity` says what the model rated it. A rating equal to the model's is no change, and leaves no trace.
 */
export function ratedSeverity<M extends SeverityLevel>(modelRated: M, owner?: SeverityLevel): { severity: SeverityLevel; originalSeverity?: M } {
  return owner && owner !== modelRated ? { severity: owner, originalSeverity: modelRated } : { severity: modelRated };
}

/** A key of the findings this applies to: `scan:finding` for a code scan, `pentest:run:finding` for a pentest. */
export const isPentestKey = (key: string): boolean => key.split(":").length === 3;
