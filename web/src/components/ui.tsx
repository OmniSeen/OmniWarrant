import { Input } from "./controls/Input";
import { severityBadge, statusBadge } from "../status-badge";
import { Search } from "./icons";
import { StatusBadge } from "./StatusBadge";
import { dateLocale, t } from "../i18n";

/** The one loading spinner (company/app components/ui/button-label.tsx): a faint ring with a turning arc. */
export function Spinner({ size = 14, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true" className={`spinner ${className}`}>
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.5" />
      <path d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * A scan's state or a finding's triage status as a badge (running shimmers amber, failed is red). Both come from the one table in
 * web/src/status-badge.ts, as the severities and the runs' states do, so the same word looks the same on every screen. The `status` class
 * is only a hook for a list that hides the state when it is narrow; it carries no style.
 */
export function Status({ value }: { value: string }) {
  return <StatusBadge {...statusBadge(value)} className="status" />;
}

/** A severity as a badge: its own tone, a square marker and its name. */
export function Severity({ value }: { value: string }) {
  return <StatusBadge {...severityBadge(value)} />;
}

export function SearchField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="search">
      <Search size={14} />
      <Input
        type="search"
        data-page-search=""
        aria-label={placeholder}
        aria-keyshortcuts="/"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
      />
      {!value && <kbd aria-hidden="true">/</kbd>}
    </label>
  );
}

/** The one empty screen lives in EmptyState.tsx (the convention is in AGENTS.md); it is exported here with the other shared pieces. */
export { EmptyState } from "./EmptyState";

export function ErrorBanner({
  message,
  id,
}: {
  message: string | null;
  id?: string;
}) {
  return message ? (
    <div id={id} className="error-banner" role="alert">
      {message}
    </div>
  ) : null;
}

export function Loading() {
  return (
    <div className="loading" role="status">
      <Spinner /> {t("Loading…")}
    </div>
  );
}

export function dateTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return t("Unknown");
  return new Intl.DateTimeFormat(dateLocale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
export function duration(start: string, end?: string): string {
  const seconds = Math.max(
    0,
    Math.floor(
      ((end ? new Date(end).getTime() : Date.now()) -
        new Date(start).getTime()) /
        1000,
    ),
  );
  if (!Number.isFinite(seconds)) return t("Unknown");
  return seconds < 60
    ? t("{seconds}s", { seconds })
    : t("{minutes}m {seconds}s", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
}

export function relative(value: string): string {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return t("Unknown");
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 60) return t("just now");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("{minutes}m ago", { minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("{hours}h ago", { hours });
  const days = Math.round(hours / 24);
  if (days < 30) return t("{days}d ago", { days });
  return new Intl.DateTimeFormat(dateLocale, { dateStyle: "medium" }).format(
    time,
  );
}
