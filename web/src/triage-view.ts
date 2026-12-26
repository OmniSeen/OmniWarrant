import {
  MAX_BULK_FINDINGS, NOTE_MAX, REASON_MAX, REASON_REQUIRED, STATUS_LABEL, DISCLOSURE_LABEL, currentStatuses, disclosureStates, isClosedStatus, isDisclosureState, legacyStatuses, severityLevels,
  type BulkTriagePatch, type DisclosureState, type SeverityLevel, type TriagePatch, type TriageStatus,
} from "../../src/shared/triage";
import { intlLocale, t } from "./i18n";
import { severityWord } from "./i18n/words";

/**
 * What the findings screens decide about triage, kept apart from the components so that it can be tested: which statuses a menu
 * offers, what a form changed, which findings a list filter keeps, which are selected and what a bulk change asks of the server.
 * The words and the rules themselves (the statuses, the reason a risk needs) are src/shared/triage.ts.
 */

/**
 * What every finding record carries of its triage. A finding nobody triaged has no reason and no disclosure state. `severity` is the one
 * it has now: the owner's, when they rated it otherwise than the model, who rated it `originalSeverity`.
 */
export interface TriagedFinding { status: TriageStatus; note: string; reason?: string; disclosure?: DisclosureState; severity: SeverityLevel; originalSeverity?: SeverityLevel }

export const disclosureOf = (finding: { disclosure?: DisclosureState }): DisclosureState => finding.disclosure ?? "none";
export const isClosed = (finding: { status: string }): boolean => isClosedStatus(finding.status);

/* ── A finding's own form ── */

export interface StatusOption { value: TriageStatus; label: string }
/**
 * The statuses a finding's menu offers: the five a person chooses from. The older names (Resolved, Dismissed) are listed only on a
 * finding that already has one, so that its status reads as it is and a finding is not newly filed under a name that says less.
 */
export function statusOptions(current: string): StatusOption[] {
  const legacy = (legacyStatuses as readonly string[]).includes(current) ? [current as TriageStatus] : [];
  return [...currentStatuses, ...legacy].map(value => ({ value, label: t(STATUS_LABEL[value]) }));
}

export const disclosureOptions = (): { value: DisclosureState; label: string }[] => disclosureStates.map(value => ({ value, label: t(DISCLOSURE_LABEL[value]) }));

/**
 * What the form holds: the saved triage of a finding, or what its person has changed so far. `modelRated` is what the model rated the
 * finding, which does not change with the form: choosing it as the severity takes the owner's rating off.
 */
export interface TriageDraft { status: TriageStatus; note: string; reason: string; disclosure: DisclosureState; severity: SeverityLevel; modelRated: SeverityLevel }
export const draftOf = (finding: TriagedFinding): TriageDraft => ({
  status: finding.status, note: finding.note, reason: finding.reason ?? "", disclosure: disclosureOf(finding),
  severity: finding.severity, modelRated: finding.originalSeverity ?? finding.severity,
});
export const severityOptions = (): { value: SeverityLevel; label: string }[] => severityLevels.map(value => ({ value, label: severityWord(value) }));

/** The reason's field is for a decision: an open finding has none to explain. A risk accepted needs one. */
export const reasonShown = (status: TriageStatus): boolean => status !== "open";
export const reasonRequired = (status: TriageStatus): boolean => status === "risk_accepted";

export function draftChanged(saved: TriageDraft, draft: TriageDraft): boolean {
  return saved.status !== draft.status || saved.note !== draft.note || saved.disclosure !== draft.disclosure || saved.severity !== draft.severity
    || (reasonShown(draft.status) && saved.reason !== draft.reason);
}

/** What stops the form from being saved, said as the person would read it. */
export function draftProblem(draft: TriageDraft): string | undefined {
  if (draft.note.length > NOTE_MAX) return t("Notes must be 10,000 characters or fewer.");
  if (draft.reason.length > REASON_MAX) return t("The reason must be {max} characters or fewer.", { max: REASON_MAX.toLocaleString(intlLocale) });
  if (reasonRequired(draft.status) && !draft.reason.trim()) return t("Say why this risk is accepted.");
  return undefined;
}

/**
 * The change to send: only what the person changed, so that saving a note never puts back a status that someone else changed
 * meanwhile. A new status goes with its own reason, since the reason belongs to the decision it was given for.
 */
export function draftPatch(saved: TriageDraft, draft: TriageDraft): TriagePatch {
  const statusMoved = saved.status !== draft.status;
  const reason = reasonShown(draft.status) && (statusMoved ? draft.reason.trim() !== "" : draft.reason !== saved.reason) ? draft.reason : undefined;
  return {
    ...(statusMoved ? { status: draft.status } : {}),
    ...(draft.note !== saved.note ? { note: draft.note } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(draft.disclosure !== saved.disclosure ? { disclosure: draft.disclosure } : {}),
    // The model's own level is sent like any other: the server takes the owner's rating off when it is the model's.
    ...(draft.severity !== saved.severity ? { severity: draft.severity } : {}),
  };
}

/* ── The list ── */

export type DisclosureFilter = "all" | DisclosureState;
/** A filter this build does not know (an old link) keeps everything. */
export const matchesDisclosure = (finding: { disclosure?: DisclosureState }, filter: string): boolean =>
  !isDisclosureState(filter) || disclosureOf(finding) === filter;
export const disclosureFilterOptions = (): { value: DisclosureFilter; label: string }[] => [
  { value: "all", label: t("Any") }, ...disclosureOptions(),
];

/** The selection after a finding is ticked or unticked. */
export function toggleKey(selected: ReadonlySet<string>, key: string, on: boolean): Set<string> {
  const next = new Set(selected);
  if (on) next.add(key); else next.delete(key);
  return next;
}
/** The selection after "select all" is ticked or unticked over the findings listed now. */
export function toggleAll(selected: ReadonlySet<string>, listed: readonly string[], on: boolean): Set<string> {
  const next = new Set(selected);
  for (const key of listed) if (on) next.add(key); else next.delete(key);
  return next;
}
/** Only what is still listed counts: a finding a filter hides, or one that is gone, is no longer selected. */
export function selectedAmong(selected: ReadonlySet<string>, listed: readonly string[]): string[] {
  return listed.filter(key => selected.has(key));
}
export type CheckState = "none" | "some" | "all";
export function checkState(selected: ReadonlySet<string>, listed: readonly string[]): CheckState {
  const count = selectedAmong(selected, listed).length;
  return count === 0 ? "none" : count === listed.length ? "all" : "some";
}

/* ── A change for many findings ── */

/** "keep" leaves that part as it is on every finding. */
export interface BulkDraft { status: "keep" | TriageStatus; reason: string; disclosure: "keep" | DisclosureState }
export const emptyBulk = (): BulkDraft => ({ status: "keep", reason: "", disclosure: "keep" });

/** The reason's field shows for a decision; a bulk change that keeps the status or reopens has none to explain. */
export const bulkReasonShown = (draft: BulkDraft): boolean => draft.status !== "keep" && reasonShown(draft.status);

export function bulkProblem(draft: BulkDraft, count: number): string | undefined {
  if (count < 1) return t("Select at least one finding.");
  if (count > MAX_BULK_FINDINGS) return t("Change at most {max} findings at a time: {count} are selected.", { max: MAX_BULK_FINDINGS, count });
  if (draft.status === "keep" && draft.disclosure === "keep") return t("Choose a status, a disclosure state or both.");
  if (draft.status === "risk_accepted" && !draft.reason.trim()) return t(REASON_REQUIRED);
  if (draft.reason.length > REASON_MAX) return t("The reason must be {max} characters or fewer.", { max: REASON_MAX.toLocaleString(intlLocale) });
  return undefined;
}

/** What goes to the server: the keys, and only the parts the person chose. */
export function bulkRequest(keys: readonly string[], draft: BulkDraft): BulkTriagePatch {
  return {
    keys: [...keys],
    ...(draft.status !== "keep" ? { status: draft.status } : {}),
    ...(bulkReasonShown(draft) && draft.reason.trim() ? { reason: draft.reason } : {}),
    ...(draft.disclosure !== "keep" ? { disclosure: draft.disclosure } : {}),
  };
}

export const findingsCount = (count: number): string => (count === 1 ? t("{count} finding", { count }) : t("{count} findings", { count }));
/** One sentence that says what the change will do, shown before it is applied. */
export function bulkSummary(count: number, draft: BulkDraft): string {
  const these = count === 1 ? t("this finding") : t("these {count} findings", { count });
  const status = draft.status !== "keep" ? t(STATUS_LABEL[draft.status]).toLowerCase() : "";
  const disclosure = draft.disclosure !== "keep" ? t(DISCLOSURE_LABEL[draft.disclosure]).toLowerCase() : "";
  if (status && disclosure) return t("Mark {these} as {status} and set the disclosure of each to {disclosure}.", { these, status, disclosure });
  if (status) return t("Mark {these} as {status}.", { these, status });
  if (disclosure) return t("Set the disclosure of {these} to {disclosure}.", { these, disclosure });
  return t("Choose what to change.");
}
