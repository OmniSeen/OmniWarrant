import { EVIDENCE_VIEWS, EVIDENCE_VIEW_LABEL, RAW_EVIDENCE_NOTE, type EvidenceView } from "../evidence-view";
import { t } from "../i18n";
import { Button } from "./controls/Button";
import "./raw-evidence.css";

/**
 * Formatted or Raw, as two buttons side by side. Each says whether it is the one showing (`aria-pressed`), so the choice is never
 * carried by the look alone. `label` names what is being switched ("Request view").
 */
export function EvidenceViewSwitch({ label, value, onChange }: { label: string; value: EvidenceView; onChange: (view: EvidenceView) => void }) {
  return (
    <div className="fd-view-switch" role="group" aria-label={label}>
      {EVIDENCE_VIEWS.map(view => (
        <Button key={view} aria-pressed={value === view} data-on={value === view ? "true" : "false"} onClick={() => onChange(view)}>
          {t(EVIDENCE_VIEW_LABEL[view])}
        </Button>
      ))}
    </div>
  );
}

/**
 * The exact text of a request or a response: one plain block, no colours, no line numbers and nothing but the text inside it, so that
 * selecting it and copying it takes the characters as they are. Lines wrap rather than scroll, which changes how it is drawn and not
 * what it holds.
 */
export function RawText({ label, text }: { label: string; text: string }) {
  return (
    <div className="fd-raw">
      <pre className="fd-raw-text" tabIndex={0} aria-label={t("{label}, raw text", { label })}>{text}</pre>
      <p className="fd-raw-note">{t(RAW_EVIDENCE_NOTE)}</p>
    </div>
  );
}
