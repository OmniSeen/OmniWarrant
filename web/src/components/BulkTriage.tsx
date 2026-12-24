import { useState, type FormEvent } from "react";
import { REASON_MAX, STATUS_LABEL, currentStatuses, disclosureStates, DISCLOSURE_LABEL } from "../../../src/shared/triage";
import { errorMessage, request } from "../api";
import {
  bulkProblem, bulkReasonShown, bulkRequest, bulkSummary, emptyBulk, findingsCount, type BulkDraft,
} from "../triage-view";
import { Button } from "./controls/Button";
import { Dialog, DialogDescription, DialogTitle } from "./controls/Dialog";
import { Select } from "./controls/Select";
import { Textarea } from "./controls/Textarea";
import type { InboxFinding } from "./FindingsInbox";
import { X } from "./icons";
import { ErrorBanner } from "./ui";
import { t } from "../i18n";

/**
 * One change of status, reason and disclosure state for every finding ticked in the list. What is left on "Keep" stays as it is on
 * each of them; their notes are never touched. A risk accepted needs its reason, as it does on one finding. The server checks
 * every finding before it changes any, so a change that cannot be made leaves them all as they were.
 */
export function BulkTriage({ keys, onClose, onDone }: { keys: string[]; onClose: () => void; onDone: (updated: InboxFinding[]) => Promise<void> }) {
  const [draft, setDraft] = useState<BulkDraft>(emptyBulk());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = bulkProblem(draft, keys.length);
  const reasonRequired = draft.status === "risk_accepted";

  async function apply(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await request<{ findings: InboxFinding[] }>("/findings", { method: "PATCH", body: JSON.stringify(bulkRequest(keys, draft)) });
      await onDone(result.findings);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }} dismissible={!busy}>
      <form noValidate onSubmit={apply}>
        <div className="dialog-header">
          <DialogTitle>{t("Update {what}", { what: findingsCount(keys.length) })}</DialogTitle>
          <Button className="icon-button" aria-label={t("Close")} disabled={busy} onClick={onClose}>
            <X size={17} />
          </Button>
        </div>
        <div className="dialog-body">
          <DialogDescription>
            {t("What you leave on Keep stays as it is on each finding. Notes are never changed.")}
          </DialogDescription>
          <div className="field">
            <span>{t("Status")}</span>
            <Select
              aria-label={t("New status")}
              value={draft.status}
              disabled={busy}
              onValueChange={(value) => setDraft((current) => ({ ...current, status: value as BulkDraft["status"] }))}
              options={[
                { value: "keep", label: t("Keep each finding's status") },
                ...currentStatuses.map((value) => ({ value, label: t(STATUS_LABEL[value]) })),
              ]}
            />
          </div>
          {bulkReasonShown(draft) && (
            <div className="field">
              <span>{reasonRequired ? t("Why this risk is accepted") : t("Reason (optional)")}</span>
              <Textarea
                value={draft.reason}
                maxLength={REASON_MAX}
                rows={3}
                aria-label={t("Reason")}
                aria-required={reasonRequired}
                disabled={busy}
                onChange={(event) => setDraft((current) => ({ ...current, reason: event.target.value }))}
                placeholder={reasonRequired ? t("Required: who accepts it, and why") : t("Why this status?")}
              />
            </div>
          )}
          <div className="field">
            <span>{t("Disclosure")}</span>
            <Select
              aria-label={t("New disclosure state")}
              value={draft.disclosure}
              disabled={busy}
              onValueChange={(value) => setDraft((current) => ({ ...current, disclosure: value as BulkDraft["disclosure"] }))}
              options={[
                { value: "keep", label: t("Keep each finding's disclosure state") },
                ...disclosureStates.map((value) => ({ value, label: t(DISCLOSURE_LABEL[value]) })),
              ]}
            />
          </div>
          <p className="helper bulk-summary">{bulkSummary(keys.length, draft)}</p>
          <ErrorBanner message={error} />
        </div>
        <div className="dialog-footer">
          <Button className="button" disabled={busy} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button type="submit" className="button primary" disabled={busy || !!problem}>
            {busy ? t("Updating…") : t("Update {what}", { what: findingsCount(keys.length) })}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
