import type { LiveCheck } from "../../../src/shared/scan-leads";
import { t } from "../i18n";
import { liveBadge, liveOrigin } from "../pages/pentests/scan-leads-choice";

/**
 * What a pentest found out about a scan finding on its own target: confirmed there (green), or not reproduced or not tested (grey).
 * `short` is one phrase for a crowded list row. The hint says what the result does not mean: not reproduced is not a clean bill for the code.
 */
export function LiveBadge({ check, short = false }: { check: LiveCheck; short?: boolean }) {
  const view = liveBadge(check);
  return (
    <span className={`fd-badge fd-badge-${view.tone}`} title={t(view.hint)}>
      {t(short ? view.short : view.label)}
    </span>
  );
}

/** Under a scan finding's header: which pentest said so, on which day, and why, with a link to the run. */
export function LiveNote({ check }: { check: LiveCheck }) {
  const origin = liveOrigin(check);
  return (
    <p className="fd-live-note">
      {check.reason ? `${check.reason.charAt(0).toUpperCase()}${check.reason.slice(1)}. ` : ""}
      <a href={origin.href}>{origin.text}</a>
    </p>
  );
}
