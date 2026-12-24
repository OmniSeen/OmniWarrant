import type { BadgeView } from "../status-badge";
import { t } from "../i18n";
import "./status-badge.css";

/**
 * The one badge for a severity or a status: a coloured marker and the words. The tone, the words and the marker's shape come from
 * web/src/status-badge.ts (`severityBadge`, `triageBadge`, `runBadge`...), never from the screen, so that the same thing looks the same
 * everywhere. The marker is decoration: the words say it, so a reader who cannot tell the colours apart loses nothing.
 */
export function StatusBadge({ tone, label, title, square, className }: BadgeView & { className?: string }) {
  return (
    <span className={`sb sb-${tone}${square ? " sb-square" : ""}${className ? ` ${className}` : ""}`} title={title ? t(title) : undefined}>
      <i className="sb-mark" aria-hidden="true" />
      <span className="sb-label">{t(label)}</span>
    </span>
  );
}
