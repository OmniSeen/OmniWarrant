import { useEffect, useState } from "react";
import { Dialog, DialogTitle } from "./controls/Dialog";
import { X } from "./icons";
import { navigate, type Page } from "../App";
import { msg, t } from "../i18n";

/** Second key after G, per sidebar page (company/app components/v2/global/shortcuts.ts). */
export const NAV_SHORTCUT_LETTERS: Partial<Record<Page, string>> = {
  home: "H",
  dashboard: "D",
  scans: "S",
  findings: "F",
  pentests: "T",
  benchmarks: "B",
  scope: "C",
  projects: "P",
  github: "R",
};
const SEQUENCE_MS = 1500;
const HOLD_MS = 1000;
export const isMac = /Mac|iPod|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

/** Sent by Find's "Keyboard shortcuts" row; GlobalShortcuts opens its list when it hears it. */
const SHOW_SHORTCUTS_EVENT = "omniwarrant:show-shortcuts";
/** Opens the list of keyboard shortcuts from anywhere (the same list the ? key opens). */
export function showShortcuts() {
  window.dispatchEvent(new Event(SHOW_SHORTCUTS_EVENT));
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}
/** Open dialogs, menus and pickers own their keys. */
export function isInsideOverlay(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]');
}

/**
 * App-wide keys, as in company/app: G + letter opens a sidebar page, ⌘ ,
 * opens Settings, ⌘K opens Find, / focuses the page's search, ⌘B toggles the sidebar (App), ? opens
 * this list, and holding ⌘ shows the hints beside the sidebar items.
 */
export function GlobalShortcuts({ onFind }: { onFind: () => void }) {
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const show = () => setHelpOpen(true);
    window.addEventListener(SHOW_SHORTCUTS_EVENT, show);
    return () => window.removeEventListener(SHOW_SHORTCUTS_EVENT, show);
  }, []);

  useEffect(() => {
    let pendingSince = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      const typing = isTypingTarget(event.target);
      const overlay = isInsideOverlay(event.target);
      const mod = isMac ? event.metaKey : event.ctrlKey;
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        if (overlay) return;
        event.preventDefault();
        onFind();
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && event.key === ",") {
        if (typing || overlay) return;
        event.preventDefault();
        navigate("settings");
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || typing || overlay) {
        pendingSince = 0;
        return;
      }
      // "/" focuses the page's own search field (Scans, Findings), as in company/app.
      if (event.key === "/") {
        const search = document.querySelector<HTMLInputElement>("input[data-page-search]");
        pendingSince = 0;
        if (!search) return;
        event.preventDefault();
        search.focus();
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setHelpOpen(true);
        pendingSince = 0;
        return;
      }
      const key = event.key.toLowerCase();
      if (pendingSince && Date.now() - pendingSince < SEQUENCE_MS) {
        pendingSince = 0;
        const page = (Object.keys(NAV_SHORTCUT_LETTERS) as Page[]).find((item) => NAV_SHORTCUT_LETTERS[item]!.toLowerCase() === key);
        if (page) {
          event.preventDefault();
          event.stopImmediatePropagation();
          navigate(page);
        }
        return;
      }
      pendingSince = key === "g" && !event.shiftKey ? Date.now() : 0;
    };
    // Capture phase, so a page's own single-letter keys never swallow the second key.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [onFind]);

  // Hold ⌘ (Ctrl elsewhere) alone for a second: show the sidebar hints until it is released.
  useEffect(() => {
    const modKey = isMac ? "Meta" : "Control";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (visible: boolean) => {
      if (visible) document.documentElement.dataset.shortcutHints = "";
      else delete document.documentElement.dataset.shortcutHints;
    };
    const stop = () => { clearTimeout(timer); timer = undefined; show(false); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === modKey && !event.repeat && !event.shiftKey && !event.altKey) {
        clearTimeout(timer);
        timer = setTimeout(() => show(true), HOLD_MS);
        return;
      }
      if (event.key !== modKey) stop();
    };
    const onKeyUp = (event: KeyboardEvent) => { if (event.key === modKey) stop(); };
    const onVisibility = () => { if (document.hidden) stop(); };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", stop);
    window.addEventListener("pointerdown", stop);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", stop);
      window.removeEventListener("pointerdown", stop);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <ShortcutsHelp open={helpOpen} onOpenChange={setHelpOpen} />;
}

/** The keys whose cap reads differently on another language's keyboard. */
const KEY_CAPS: Readonly<Record<string, string>> = { Enter: t("Enter@@key"), Shift: t("Shift@@key"), Esc: t("Esc@@key") };

/** Shortcut chips beside a sidebar item while ⌘ is held. */
export function ShortcutHint({ keys }: { keys: string[] }) {
  return (
    <span className="shortcut-hint" aria-hidden="true">
      {keys.map((key) => <kbd key={key}>{KEY_CAPS[key] ?? key}</kbd>)}
    </span>
  );
}

const SECTIONS: { title: string; rows: [string, string[]][] }[] = [
  {
    title: msg("Navigation"),
    rows: [
      [msg("Go to OmniWarrant Assistant"), ["G", "H"]],
      [msg("Go to Dashboard"), ["G", "D"]],
      [msg("Go to Scans"), ["G", "S"]],
      [msg("Go to Findings"), ["G", "F"]],
      [msg("Go to Pentests"), ["G", "T"]],
      [msg("Go to Scope"), ["G", "C"]],
      [msg("Go to Projects"), ["G", "P"]],
      [msg("Go to GitHub"), ["G", "R"]],
      [msg("Open Settings"), [MOD, ","]],
    ],
  },
  {
    title: msg("General"),
    rows: [
      [msg("Find anything"), [MOD, "K"]],
      [msg("Search this page"), ["/"]],
      [msg("Toggle the sidebar"), [MOD, "B"]],
      [msg("Show keyboard shortcuts"), ["?"]],
    ],
  },
  {
    title: msg("Findings"),
    rows: [[msg("Next or previous finding"), ["↓", "↑"]]],
  },
  {
    title: msg("OmniWarrant Assistant"),
    rows: [
      [msg("Send"), ["Enter"]],
      [msg("New line"), ["Shift", "Enter"]],
      [msg("Stop the answer"), ["Esc"]],
    ],
  },
];

function ShortcutsHelp({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <div className="dialog-header">
        <DialogTitle>{t("Keyboard shortcuts")}</DialogTitle>
        <button type="button" className="icon-button" aria-label={t("Close")} onClick={() => onOpenChange(false)}>
          <X size={14} />
        </button>
      </div>
      <div className="shortcuts-help">
        {SECTIONS.map((section) => (
          <section key={section.title}>
            <h3>{t(section.title)}</h3>
            {section.rows.map(([label, keys]) => (
              <div key={`${label}-${keys.join("")}`} className="shortcuts-row">
                <span>{t(label)}</span>
                <ShortcutHint keys={keys} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
