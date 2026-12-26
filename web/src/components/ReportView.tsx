import { memo, useEffect, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ExportWithin, ExportableFinding } from "../../../src/shared/findings-export";
import { errorMessage, requestFile, requestText, saveFile } from "../api";
import { countFrom, fileNameFrom, notesFrom, savedMessage } from "../export-view";
import { Button } from "./controls/Button";
import { CopyForAgent } from "./CopyForAgent";
import { ExportDialog } from "./ExportDialog";
import { File } from "./icons";
import { EmptyState, ErrorBanner, Loading } from "./ui";
import "./export.css";
import { t } from "../i18n";

/** One level down from the page's own: the report's title is the tab's heading, not a second page title. */
const COMPONENTS: Components = {
  h1: ({ children }) => <h2>{children}</h2>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h4>{children}</h4>,
  h4: ({ children }) => <h5>{children}</h5>,
  // Only a web address is a link; anything else (javascript:, file:, a path) is its text. An image is its description.
  a: ({ href, children }) => (/^https?:\/\//i.test(href ?? "") ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>),
  img: ({ alt }) => <>{alt}</>,
  table: ({ children }) => <div className="report-table"><table>{children}</table></div>,
};

/**
 * A report as the page shows it: GitHub-flavored Markdown with its tables, built from elements and never from HTML, so that what a model wrote
 * (or a target answered) cannot add markup to the page. Memoized: a run is read again every few seconds while it works.
 */
export const ReportView = memo(function ReportView({ text }: { text: string }) {
  return <div className="markdown report-view"><Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>{text}</Markdown></div>;
});

/**
 * The Report tab of a scan and of a run: the report written as Markdown and shown, with Copy, the download, the Export window and the ZIP of the
 * findings with their evidence and the SHA-256 of every file. The report is made by the dashboard from what it holds; nothing here sends it anywhere.
 */
export function ReportPanel({ source, version, emptyText, findings, within, labels, defaultStatus }: {
  /** The dashboard's path of the report (Markdown); none when there is not one yet. */
  source: string | null;
  /** The report is read again when this changes: a scan's or a run's state. */
  version: string;
  /** What is shown instead, when there is no report. */
  emptyText: string;
  /** The findings the page has loaded, for the Export window's counts; none while they load. */
  findings: readonly ExportableFinding[] | undefined;
  /** Whose findings the exports are: this scan's or this run's. */
  within: ExportWithin;
  labels: { filtered: string; all: string };
  defaultStatus: "open" | "all";
}) {
  const [report, setReport] = useState<{ text?: string; error?: string; loading: boolean }>({ loading: !!source });
  const [exporting, setExporting] = useState(false);
  const [zip, setZip] = useState<{ busy: boolean; message?: string; error?: string }>({ busy: false });
  useEffect(() => {
    if (!source) { setReport({ loading: false }); return; }
    const controller = new AbortController();
    // What was read last stays in view while it is read again.
    setReport(current => ({ ...(current.text !== undefined ? { text: current.text } : {}), loading: true }));
    requestText(source, { signal: controller.signal })
      .then(text => { if (!controller.signal.aborted) setReport({ text, loading: false }); })
      .catch(failure => { if (!controller.signal.aborted) setReport({ error: errorMessage(failure), loading: false }); });
    return () => controller.abort();
  }, [source, version]);

  async function evidenceZip() {
    setZip({ busy: true });
    try {
      const file = await requestFile("/findings/export", { format: "zip", scope: "all", within, evidence: true, evidenceFiles: true, notes: false });
      const name = fileNameFrom(file.disposition) ?? "omniwarrant-evidence.zip";
      saveFile(file.blob, name);
      setZip({ busy: false, message: savedMessage(name, countFrom(file.findings), notesFrom(file.notes)) });
    } catch (failure) {
      setZip({ busy: false, error: errorMessage(failure) });
    }
  }

  const none = !findings?.length;
  return (
    <div className="report-panel">
      <div className="report-bar">
        <h2>{t("Report")}</h2>
        <div className="report-actions">
          <CopyForAgent label={t("Copy report")} disabled={!report.text} markdown={() => report.text ?? ""} />
          {source && report.text !== undefined && <a className="button" href={`/api${source}`} download>{t("Download Markdown")}</a>}
          <Button className="button" disabled={none} title={none ? t("There is no finding to export.") : undefined} onClick={() => setExporting(true)}>
            <File size={13} />
            {t("Export…")}
          </Button>
          <Button
            className="button" disabled={none || zip.busy}
            title={none ? t("There is no finding to export.") : t("A ZIP with a file for each finding, the requests and responses the runs kept, and the SHA-256 of every file")}
            onClick={() => void evidenceZip()}
          >
            {zip.busy ? t("Making the ZIP…") : t("Download evidence ZIP")}
          </Button>
        </div>
      </div>
      <ErrorBanner message={zip.error ?? null} />
      {zip.message && <p className="export-saved" role="status">{zip.message}</p>}
      {report.loading && report.text === undefined ? <Loading /> : report.error ? <ErrorBanner message={report.error} /> : report.text === undefined ? <EmptyState compact icon={File} title={t("No report")}>{emptyText}</EmptyState> : <ReportView text={report.text} />}
      <p className="report-footnote">
        {t("Credentials OmniWarrant recognises by their shape are replaced with [redacted] here and in every file made from this report. It cannot recognise every secret: read a report before you hand it on.")}
      </p>
      {exporting && (
        <ExportDialog findings={findings ?? []} defaultStatus={defaultStatus} within={within} labels={labels} startAt="all" onClose={() => setExporting(false)} />
      )}
    </div>
  );
}
