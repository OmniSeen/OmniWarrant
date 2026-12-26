import type { ComponentType, ReactNode } from "react";
import { emptyCommand } from "../empty-state";
import { CopyForAgent } from "./CopyForAgent";
import { ShieldCheck } from "./icons";
import "./empty-state.css";
import { t } from "../i18n";

/** An icon from the shared icon module: it takes a size and a stroke width and nothing else is needed here. */
export type EmptyStateIcon = ComponentType<{ size?: number; strokeWidth?: number }>;

/**
 * The one empty screen. Wherever a page, a tab or a card has nothing to show yet, it says so with this, and says what to do next, in
 * the same layout everywhere: an icon, a short title, one sentence, then the way forward.
 *
 * - `title`: what is empty, in a few words ("No scans yet").
 * - `children`: the sentence that says why and what comes next. Keep it to one or two lines; no pentest is ever started from here.
 * - `action`: the one main thing to do, as a button or a link.
 * - `command`: a terminal command to copy when there is one that does the job (see `emptyCommand` for what it accepts); it is shown
 *   with a Copy button and never run.
 * - `icon`: an icon of the page's subject; the default is the shield.
 * - `compact`: inside a tab or a card rather than a whole page: less space around it.
 */
export function EmptyState({
  title,
  children,
  action,
  command,
  icon: Icon = ShieldCheck,
  compact = false,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
  command?: string;
  icon?: EmptyStateIcon;
  compact?: boolean;
}) {
  const shown = emptyCommand(command);
  return (
    <div className={compact ? "empty-state compact" : "empty-state"}>
      <Icon size={25} strokeWidth={1.75} />
      <h2>{title}</h2>
      <div className="empty-copy">{children}</div>
      {shown && (
        <div className="empty-command">
          <code>{shown}</code>
          <CopyForAgent markdown={() => shown} label={t("Copy")} className="empty-command-copy" />
        </div>
      )}
      {action}
    </div>
  );
}
