import { useState } from "react";
import type { CostLine, SummarySeparator } from "../chat-notes";
import { ChevronRight } from "./icons";
import { t } from "../i18n";

/**
 * Where the Assistant stops reading the conversation word for word: everything above this line reaches it as a short digest
 * (and the state of the action cards), not as the messages themselves. The messages stay on screen. Open it to read the digest.
 */
export function SummaryDivider({ separator }: { separator: SummarySeparator }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="chat-divider">
      <button type="button" className="chat-divider-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="chat-divider-rule" aria-hidden="true" />
        <ChevronRight size={12} className="chat-divider-chevron" />
        <span className="chat-divider-label">{separator.label}</span>
        <span className="chat-divider-rule" aria-hidden="true" />
      </button>
      {open && (
        <div className="chat-divider-body">
          <p>{separator.note}</p>
          {separator.lines.length > 0 && (
            <ul>
              {separator.lines.map((line, index) => <li key={index}>{line}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** What the conversation has used, under its messages. A figure the provider did not report says so instead of showing zero. */
export function CostNote({ line }: { line: CostLine }) {
  return (
    <p className="chat-cost" title={line.note} aria-live="off">
      <span>{line.text}</span>
      {line.priceHref && <a href={line.priceHref}>{t("Set a price")}</a>}
    </p>
  );
}
