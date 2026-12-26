import { useCallback, useEffect, useRef, useState } from "react";
import {
  EVIDENCE_NOTE, KEY_NOTE, LEFT_OUT, backupLines, formatSize, previewLines, restoreReady, restoreWarning, restoredLines,
  type BackupEntry, type BackupInfo, type BackupListing, type BackupReport, type RestoreReport,
} from "../../../src/shared/backup";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Checkbox } from "../components/controls/Checkbox";
import { Dialog, DialogDescription, DialogTitle } from "../components/controls/Dialog";
import { ErrorBanner, Loading, Spinner, dateTime } from "../components/ui";
import { t } from "../i18n";
import { tRich } from "../i18n/rich";

/** Reading and writing a large data folder takes minutes, not the half minute a request is usually given. */
const LONG_REQUEST_MS = 10 * 60_000;

/**
 * Settings > Data: back up the data folder, and put a backup back. What goes into a backup, what stays out and why is the
 * text of src/shared/backup.ts, the same the terminal prints. Restoring asks for the person's tick every time it is opened.
 */
export function DataTab() {
  const [listing, setListing] = useState<BackupListing>();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string[]>();
  const [restoring, setRestoring] = useState<BackupEntry>();
  const [restored, setRestored] = useState<RestoreReport>();

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await request<{ listing: BackupListing }>("/backups", { signal });
      if (!signal?.aborted) { setListing(result.listing); setLoadError(null); }
    } catch (failure) {
      if (!signal?.aborted) setLoadError(errorMessage(failure));
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function backUp() {
    setWorking(true);
    setError(null);
    setNotice(undefined);
    try {
      const result = await request<{ backup: BackupReport }>("/backups", { method: "POST", body: "{}", timeoutMs: LONG_REQUEST_MS });
      setNotice([...backupLines(result.backup, listing?.keep), result.backup.path]);
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setWorking(false);
    }
  }

  return (
    <>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Back up your data")}</h2>
            <p>
              {t("One dated archive of your scans and findings, pentests with their runs and evidence, chats and settings. It is read back and checked when it is made, readable by you only, and refused while a scan or a pentest is running.")}
            </p>
          </div>
          <div className="actions">
            <Button className="button primary" disabled={working || !listing} onClick={() => void backUp()}>
              {working ? <Spinner size={12} /> : null}
              {working ? t("Backing up…") : t("Back up now")}
            </Button>
          </div>
        </div>
        <ErrorBanner message={error ?? loadError} />
        {notice && (
          <div className="settings-rows" role="status">
            {notice.map((line, index) => (index === notice.length - 1 ? <code key={line} className="settings-path">{line}</code> : <p key={line} className="settings-row-desc">{line}</p>))}
          </div>
        )}
        <div className="settings-rows">
          {LEFT_OUT.map((item) => (
            <div className="settings-row" key={item.what}>
              <div className="settings-row-text">
                <span className="settings-row-title">{t("Not in a backup: {what}", { what: t(item.what) })}</span>
                <span className="settings-row-desc">{t(item.why)}</span>
              </div>
            </div>
          ))}
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">{t("Encrypted data needs its key")}</span>
              <span className="settings-row-desc">{t(KEY_NOTE)}</span>
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">{t("Keep the archive private")}</span>
              <span className="settings-row-desc">{t(EVIDENCE_NOTE)}</span>
            </div>
          </div>
        </div>
      </section>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Backups")}</h2>
            <p>
              {(listing?.keep ?? 10) === 1
                ? t("The newest 1 backups are kept; older ones are removed when a new one is made.")
                : t("The newest {count} backups are kept; older ones are removed when a new one is made.", { count: listing?.keep ?? 10 })}
              {listing && <> {tRich("To restore an archive from another machine, copy it into {directory}, or run {command} in a terminal.", { directory: <code>{listing.directory}</code>, command: <code>omniwarrant restore &lt;archive&gt;</code> })}</>}
            </p>
          </div>
        </div>
        {restored && (
          <div className="settings-rows" role="status">
            {restoredLines(restored).map((line) => <p key={line} className="settings-row-desc">{line}</p>)}
            <div className="settings-section-actions">
              <span className="muted">{t("Reload the dashboard to see the restored data.")}</span>
              <Button className="button primary" onClick={() => window.location.reload()}>{t("Reload")}</Button>
            </div>
          </div>
        )}
        {!listing ? (
          !loadError && <Loading />
        ) : listing.backups.length ? (
          <div className="settings-rows">
            {listing.backups.map((entry) => (
              <div className="settings-row" key={entry.name}>
                <div className="settings-row-text">
                  <span className="settings-row-title">{dateTime(entry.createdAt)}{entry.kind === "before-restore" ? ` · ${t("saved before a restore")}` : ""}</span>
                  <span className="settings-row-desc"><code>{entry.name}</code> · {formatSize(entry.bytes)}</span>
                </div>
                <div className="settings-row-control">
                  <Button className="button" disabled={working} onClick={() => setRestoring(entry)}>{t("Restore…")}</Button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="settings-row-desc">{tRich("No backups yet in {directory}.", { directory: <code>{listing.directory}</code> })}</p>
        )}
      </section>
      {restoring && listing && (
        <RestoreDialog
          key={restoring.name}
          entry={restoring}
          directory={listing.directory}
          onClose={() => setRestoring(undefined)}
          onDone={(report) => { setRestoring(undefined); setRestored(report); setNotice(undefined); void load(); }}
        />
      )}
    </>
  );
}

/**
 * The second ask before data is replaced. The archive is read through first and said to be intact (or why not), then the person
 * ticks that they know what is replaced. The box starts empty every time the dialog is opened.
 */
function RestoreDialog({ entry, directory, onClose, onDone }: { entry: BackupEntry; directory: string; onClose: () => void; onDone: (report: RestoreReport) => void }) {
  const [info, setInfo] = useState<BackupInfo>();
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [running, setRunning] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    void request<{ info: BackupInfo }>("/backups/inspect", { method: "POST", body: JSON.stringify({ name: entry.name }), signal: controller.signal, timeoutMs: LONG_REQUEST_MS })
      .then((result) => { if (!controller.signal.aborted) setInfo(result.info); })
      .catch((failure) => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [entry.name]);

  async function restore() {
    if (!restoreReady({ info, agreed, running })) return;
    setRunning(true);
    setError(null);
    try {
      const result = await request<{ restore: RestoreReport }>("/backups/restore", { method: "POST", body: JSON.stringify({ name: entry.name, confirm: true }), timeoutMs: LONG_REQUEST_MS });
      onDone(result.restore);
    } catch (failure) {
      setError(errorMessage(failure));
      setRunning(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !running) onClose(); }} dismissible={!running} initialFocus={cancel}>
      <div className="dialog-header">
        <DialogTitle>{t("Restore this backup?")}</DialogTitle>
      </div>
      <div className="dialog-body">
        <DialogDescription>{dateTime(entry.createdAt)} · {entry.name}</DialogDescription>
        {!info && !error && <Loading />}
        {info && previewLines(info).map((line) => <p key={line} className="settings-row-desc">{line}</p>)}
        <ErrorBanner message={error} />
        {info && (
          <>
            <p className="settings-row-desc">{restoreWarning(directory)}</p>
            <label className="checkbox-label">
              <Checkbox checked={agreed} onCheckedChange={setAgreed} disabled={running} aria-label={t("I understand that restoring replaces the data on this machine")} />
              <span>{t("I understand this replaces the data on this machine with the backup's.")}</span>
            </label>
          </>
        )}
      </div>
      <div className="dialog-footer">
        <Button ref={cancel} className="button" disabled={running} onClick={onClose}>{t("Cancel")}</Button>
        <Button className="button primary" disabled={!restoreReady({ info, agreed, running })} onClick={() => void restore()}>
          {running ? <Spinner size={12} /> : null}
          {running ? t("Restoring…") : t("Restore")}
        </Button>
      </div>
    </Dialog>
  );
}
