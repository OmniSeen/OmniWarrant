import { useState, type FormEvent } from "react";
import { FORMAT_INFO, type ExportWithin, type ExportableFinding } from "../../../src/shared/findings-export";
import { errorMessage, requestFile, saveFile } from "../api";
import {
  chosenIn, countFrom, emptyDraft, exportNotices, exportProblem, exportRequest, exportSummary, fileNameFrom, filterFromParams, findingsCount, formatOptions, notesFrom,
  optionState, savedMessage, scopeCounts, scopeOptions, startScope, type ExportDraft,
} from "../export-view";
import { hashParts } from "../url-state";
import { Button } from "./controls/Button";
import { Checkbox } from "./controls/Checkbox";
import { Dialog, DialogDescription, DialogTitle } from "./controls/Dialog";
import { Select } from "./controls/Select";
import { X } from "./icons";
import { ErrorBanner } from "./ui";
import "./export.css";
import { t } from "../i18n";

/**
 * The Export window: which findings (the ones ticked, the list as it shows, or all of them), in which form (Markdown, ZIP, CSV or JSON), with
 * what (the evidence, the notes, the requests the runs kept as files). It asks the dashboard to make the file and saves what comes back. The
 * dashboard makes it from what it already holds, on this machine; nothing is sent anywhere. What each choice means is src/shared/findings-export.ts,
 * and src/export-view.ts is what this window decides.
 */
export function ExportDialog({
  findings, selected = [], defaultStatus, within, labels, startAt, onClose,
}: {
  /** The findings the page has loaded: what the counts and the notices are made from. */
  findings: readonly ExportableFinding[];
  /** The keys ticked in the list; none when the window is opened from the page's own button. */
  selected?: readonly string[];
  /** Where the page's list starts: at the open findings, or at all of them. */
  defaultStatus: "open" | "all";
  /** One scan's or one run's findings only. */
  within?: ExportWithin;
  /** What the window calls the list and everything, on a page that is about one scan or run. */
  labels?: { filtered?: string; all?: string };
  /** Where the window starts when nothing is ticked. */
  startAt?: "filtered" | "all";
  onClose: () => void;
}) {
  const filter = filterFromParams(hashParts().params, defaultStatus);
  const counts = scopeCounts(findings, selected, filter);
  const [draft, setDraft] = useState<ExportDraft>(() => emptyDraft(startScope(counts, startAt)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const chosen = chosenIn(findings, draft, selected, filter);
  const options = optionState(draft, chosen);
  const count = counts[draft.scope];
  const problem = exportProblem(draft, counts);
  const change = (next: Partial<ExportDraft>) => { setDraft(current => ({ ...current, ...next })); setSaved(null); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || problem) return;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const request = exportRequest(draft, { selected, filter, ...(within ? { within } : {}) }, chosen);
      const file = await requestFile("/findings/export", request);
      const name = fileNameFrom(file.disposition) ?? `omniwarrant-findings.${FORMAT_INFO[draft.format].extension}`;
      saveFile(file.blob, name);
      setSaved(savedMessage(name, countFrom(file.findings), notesFrom(file.notes)));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }} dismissible={!busy}>
      <form noValidate onSubmit={submit}>
        <div className="dialog-header">
          <DialogTitle>{t("Export findings")}</DialogTitle>
          <Button className="icon-button" aria-label={t("Close")} disabled={busy} onClick={onClose}>
            <X size={17} />
          </Button>
        </div>
        <div className="dialog-body export-dialog">
          <DialogDescription>
            {t("Choose which findings to export and in what form. The file is made on this machine and saved by your browser; OmniWarrant sends it nowhere.")}
          </DialogDescription>
          <div className="field">
            <span>{t("Findings")}</span>
            <Select aria-label={t("Which findings")} value={draft.scope} disabled={busy} onValueChange={value => change({ scope: value as ExportDraft["scope"] })} options={scopeOptions(counts, labels)} />
          </div>
          <div className="field">
            <span>{t("Format")}</span>
            <Select aria-label={t("Format")} value={draft.format} disabled={busy} onValueChange={value => change({ format: value as ExportDraft["format"] })} options={formatOptions()} />
            <small>{t(FORMAT_INFO[draft.format].detail)}</small>
          </div>
          <div className="field export-options" role="group" aria-label={t("What goes in the file")}>
            <label className="checkbox-label">
              <Checkbox
                checked={options.evidence.on} disabled={busy || options.evidence.disabled} aria-label={t("Include the evidence")}
                onCheckedChange={value => change({ evidence: value })}
              />
              {t("Include the evidence: quoted source code, requests, responses and scripts")}
            </label>
            <label className="checkbox-label">
              <Checkbox
                checked={options.evidenceFiles.on} disabled={busy || options.evidenceFiles.disabled} aria-label={t("Add the requests and responses the runs kept as files")}
                onCheckedChange={value => change({ evidenceFiles: value })}
              />
              {t("Add the requests and responses the runs kept as files, each with its SHA-256 (pentests, in a ZIP)")}
            </label>
            <label className="checkbox-label">
              <Checkbox checked={options.notes.on} disabled={busy || options.notes.disabled} aria-label={t("Include my notes")} onCheckedChange={value => change({ notes: value })} />
              {t("Include my notes on the findings")}
            </label>
          </div>
          <p className="helper export-summary" aria-live="polite">
            {problem ?? t("Will make {summary}", { summary: exportSummary(draft, count, chosen) })}
          </p>
          <ul className="export-notices">
            {exportNotices(chosen, draft).map(notice => <li key={notice}>{notice}</li>)}
          </ul>
          <ErrorBanner message={error} />
          {saved && <p className="export-saved" role="status">{saved}</p>}
        </div>
        <div className="dialog-footer">
          <Button className="button" disabled={busy} onClick={onClose}>
            {saved ? t("Close") : t("Cancel")}
          </Button>
          <Button type="submit" className="button primary" disabled={busy || !!problem}>
            {busy ? t("Exporting…") : t("Export {what}", { what: findingsCount(count) })}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
