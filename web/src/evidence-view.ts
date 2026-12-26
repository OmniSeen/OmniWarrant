/**
 * The two ways a finding's request and response can be read: formatted (the code box, or prose when the engine described the exchange
 * in a sentence) and raw (the exact text, uncoloured, selectable and copiable). Both show the same string: the raw view never
 * adds, trims or rewrites a character, and it never has anything the formatted one hides. The text reaches the screen already read
 * through the credential masking (src/harnesses/pentest/redaction.ts), so a masked value is `[redacted]` in both views.
 */

import { msg } from "../../src/shared/i18n-mark";

export const EVIDENCE_VIEWS = ["formatted", "raw"] as const;
export type EvidenceView = typeof EVIDENCE_VIEWS[number];

export const EVIDENCE_VIEW_LABEL: Record<EvidenceView, string> = { formatted: msg("Formatted"), raw: msg("Raw") };

/** What the raw view says under the text, so nobody takes it for the engine's original file. */
export const RAW_EVIDENCE_NOTE =
  msg("Shown exactly as OmniWarrant holds it. Credentials were already masked as [redacted] before they reached this screen; the run's own files keep the originals.");

export function isEvidenceView(value: unknown): value is EvidenceView {
  return typeof value === "string" && (EVIDENCE_VIEWS as readonly string[]).includes(value);
}

/** Coerce any value to plain text for a code block, never throwing. */
export function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(asText).join("\n");
  if (typeof value === "object") {
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  }
  return String(value);
}

/**
 * The text of a request or a response exactly as the record holds it: a string is returned as it is (a trailing newline, leading spaces
 * and a carriage return all stay), and anything else the engine may have written in its place is written out as text.
 */
export const rawEvidenceText = (source: unknown): string => asText(source);

/**
 * What Copy puts on the clipboard. Raw copies the exact text; Formatted copies the same text without the one newline that ends it,
 * as it always did, so that a pasted request does not end in an empty line.
 */
export const evidenceCopyText = (view: EvidenceView, source: unknown): string => {
  const exact = rawEvidenceText(source);
  return view === "raw" ? exact : exact.replace(/\n$/, "");
};
