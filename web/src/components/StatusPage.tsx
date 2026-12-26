import type { ReactNode } from "react";
import { BackArrow } from "./icons";
import { OmniWarrantMark } from "./OmniWarrantMark";
import { t } from "../i18n";

/**
 * Full-page 404 and error states, matching the company/app app/not-found.tsx and
 * components/error-state-page.tsx designs: a centered column under an OmniWarrant
 * header, over a faint dot grid that fades out toward the edges.
 */
function StatusShell({ dotGrid = true, compact = false, children }: { dotGrid?: boolean; compact?: boolean; children: ReactNode }) {
  return (
    <div className={compact ? "status-page status-page-compact" : "status-page"}>
      {!compact && (
        <header className="status-header">
          <a href="#/" className="status-brand" aria-label={t("OmniWarrant home")}>
            <OmniWarrantMark size={18} />
            <span>OmniWarrant</span>
          </a>
        </header>
      )}
      <main className="status-main">
        {dotGrid && (
          <>
            <div aria-hidden="true" className="status-dots" />
            <div aria-hidden="true" className="status-dots-fade" />
          </>
        )}
        <div className="status-content">{children}</div>
      </main>
    </div>
  );
}

function BackButton() {
  return (
    <button
      type="button"
      className="status-button status-button-secondary"
      onClick={() => { if (window.history.length > 1) window.history.back(); else window.location.hash = "#/"; }}
    >
      <BackArrow size={14} />
      {t("Go back")}
    </button>
  );
}

/** The app-wide 404. */
export function NotFoundPage() {
  return (
    <StatusShell>
      <p aria-hidden="true" className="status-404">404</p>
      <h1 className="status-title">{t("This page doesn't exist")}</h1>
      <p className="status-subtitle">{t("The link may be mistyped, or the page was moved or deleted.")}</p>
      <div className="status-actions">
        <a href="#/" className="status-button status-button-primary">{t("Go to dashboard")}</a>
        <BackButton />
      </div>
    </StatusShell>
  );
}

/** The app-wide error state (used by the error boundary). */
export function ErrorStatePage({ onRetry, detail, dotGrid = true, compact = false }: { onRetry: () => void; detail?: string; dotGrid?: boolean; compact?: boolean }) {
  return (
    <StatusShell dotGrid={dotGrid} compact={compact}>
      <h1 className="status-title">{t("Something went wrong")}</h1>
      <p className="status-subtitle">{t("An unexpected error occurred while loading this page.")}</p>
      <div className="status-actions">
        <button type="button" className="status-button status-button-primary" onClick={onRetry}>{t("Try again")}</button>
        <BackButton />
      </div>
      {detail && <pre className="status-detail">{detail}</pre>}
    </StatusShell>
  );
}
