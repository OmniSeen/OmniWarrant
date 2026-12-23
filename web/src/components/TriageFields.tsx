import { NOTE_MAX, REASON_MAX, type DisclosureState, type SeverityLevel, type TriageStatus } from "../../../src/shared/triage";
import { disclosureOptions, reasonRequired, reasonShown, severityOptions, statusOptions } from "../triage-view";
import type { TriageForm } from "../use-triage-form";
import { Button } from "./controls/Button";
import { Select } from "./controls/Select";
import { Textarea } from "./controls/Textarea";
import { ErrorBanner } from "./ui";

/**
 * The parts of a finding's triage form, the same for a code finding and a pentest finding: the status, severity and disclosure
 * menus go in the row of facts under the title, the reason and the notes at the bottom. They share one form (use-triage-form.ts),
 * so that one save sends them together.
 */

export function StatusField({ form }: { form: TriageForm }) {
  return (
    <div className="fd-meta-item">
      <span className="fd-meta-label">Status</span>
      <Select
        className="fd-status"
        value={form.draft.status}
        aria-label="Finding status"
        onValueChange={(value) => form.edit({ status: value as TriageStatus })}
        // The older names are offered only while the finding has one.
        options={statusOptions(form.saved.status)}
      />
    </div>
  );
}

/**
 * The finding's severity, which the owner can rate otherwise than the model did. The model's rating stays beside it as long as they differ,
 * and choosing it again takes the owner's off.
 */
export function SeverityField({ form }: { form: TriageForm }) {
  const { draft } = form;
  const model = severityOptions().find((option) => option.value === draft.modelRated)?.label;
  return (
    <div className="fd-meta-item">
      <span className="fd-meta-label">Severity</span>
      <Select
        className="fd-status"
        value={draft.severity}
        aria-label="Finding severity"
        onValueChange={(value) => form.edit({ severity: value as SeverityLevel })}
        options={severityOptions().map((option) => ({ ...option, icon: <i className={`severity-square ${option.value}`} aria-hidden="true" /> }))}
      />
      {draft.severity !== draft.modelRated && <span className="fd-meta-note">Rated {model} by the model</span>}
    </div>
  );
}

/** Where a report of the finding stands: separate from its status, since a finding can be fixed and also have been submitted. */
export function DisclosureField({ form }: { form: TriageForm }) {
  return (
    <div className="fd-meta-item">
      <span className="fd-meta-label">Disclosure</span>
      <Select
        className="fd-status"
        value={form.draft.disclosure}
        aria-label="Disclosure state"
        onValueChange={(value) => form.edit({ disclosure: value as DisclosureState })}
        options={disclosureOptions()}
      />
    </div>
  );
}

export function TriageNotes({ form, helper }: { form: TriageForm; helper: string }) {
  const { draft } = form;
  const required = reasonRequired(draft.status);
  return (
    <section className="fd-section fd-triage">
      {reasonShown(draft.status) && (
        <div className="fd-triage-reason">
          <h3>{required ? "Why this risk is accepted" : "Reason"}</h3>
          <Textarea
            value={draft.reason}
            maxLength={REASON_MAX}
            rows={3}
            aria-label="Reason"
            aria-required={required}
            onChange={(event) => form.edit({ reason: event.target.value })}
            placeholder={required ? "Required: who accepts it, and why" : "Why this status? (optional)"}
          />
        </div>
      )}
      <h3>Notes</h3>
      <Textarea
        value={draft.note}
        maxLength={NOTE_MAX}
        rows={5}
        aria-label="Notes"
        onChange={(event) => form.edit({ note: event.target.value })}
        placeholder="Add context or a follow-up…"
      />
      <ErrorBanner message={form.error} />
      <div className="fd-triage-actions">
        <Button className="button primary" type="submit" disabled={form.busy}>
          {form.busy ? "Saving…" : "Save changes"}
        </Button>
        {form.done && (
          <span className="success-text" role="status">
            Changes saved.
          </span>
        )}
      </div>
      <p className="helper">{helper}</p>
    </section>
  );
}
