import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FindingRecord, Report } from "../../../src/shared/contracts";
import type { ChatSummary, ChatsResponse } from "../../../src/shared/chat";
import type { PentestFindingRecord } from "../../../src/shared/pentest";
import { request } from "../api";
import { routeHash, type Page } from "../App";
import { actionEntries, findMatcher, loadFindIndex, pentestEntries, pentestFindingEntries, runEntries, type FindEntry, type FindIndex } from "../find-pentests";
import { projectOptions } from "../project-options";
import { showShortcuts } from "./Shortcuts";
import type { ThemeChoice } from "./SidebarMenu";
import { Clock, CommandKey, File, GitHub, Globe, IconNavBenchmarks, IconNavPentests, IconNavProjects, IconNavOverview, IconNavScans, IconNavSettings, IconNavShield, Monitor, Moon, Plus, Search, Sun, Target } from "./icons";
import { OmniWarrantAccentMark } from "./OmniWarrantMark";
import { Severity, relative } from "./ui";
import { msg, t } from "../i18n";

interface Result {
  key: string;
  group: string;
  label: string;
  detail?: string;
  href?: string;
  run?: () => void;
  icon?: ReactNode;
  trailing?: ReactNode;
}

const PAGES: { page: Page; label: string; icon: ReactNode }[] = [
  { page: "home", label: msg("OmniWarrant Assistant"), icon: <OmniWarrantAccentMark size={16} /> },
  { page: "dashboard", label: msg("Dashboard"), icon: <IconNavOverview size={16} /> },
  { page: "scans", label: msg("Scans"), icon: <IconNavScans size={16} /> },
  { page: "findings", label: msg("Findings"), icon: <IconNavShield size={16} /> },
  { page: "pentests", label: msg("Pentests"), icon: <IconNavPentests size={16} /> },
  { page: "benchmarks", label: msg("Benchmarks"), icon: <IconNavBenchmarks size={16} /> },
  { page: "scope", label: msg("Scope"), icon: <Target size={16} /> },
  { page: "projects", label: msg("Projects"), icon: <IconNavProjects size={16} /> },
  { page: "github", label: "GitHub", icon: <GitHub size={16} /> },
  { page: "settings", label: msg("Settings"), icon: <IconNavSettings size={16} /> },
];

/** Settings sections, each a deep link into the Settings page's tabs. Their keywords are searched in English and in the page's language. */
const SETTINGS: { label: string; href: string; keywords: string; icon: ReactNode }[] = [
  { label: msg("Provider settings"), href: routeHash("settings"), keywords: msg("provider model api key claude codex openai anthropic morph custom endpoint default"), icon: <IconNavSettings size={16} /> },
  { label: msg("System instructions"), href: routeHash("settings", "instructions"), keywords: msg("system instructions prompt heading"), icon: <File size={16} /> },
  { label: msg("Limits"), href: routeHash("settings", "limits"), keywords: msg("limits max agents workers spend budget cost pentest time request rate"), icon: <IconNavSettings size={16} /> },
  { label: msg("Workspace settings"), href: routeHash("settings", "workspace"), keywords: msg("workspace port home folder data location restart"), icon: <IconNavSettings size={16} /> },
  { label: msg("Installation health"), href: routeHash("settings", "health"), keywords: msg("installation health doctor check docker wsl buildx port images disk ready diagnose"), icon: <IconNavSettings size={16} /> },
];
/** Theme actions, shown when they differ from the current choice. */
const THEMES: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
  { value: "dark", label: msg("Switch to dark theme"), icon: <Moon size={16} /> },
  { value: "light", label: msg("Switch to light theme"), icon: <Sun size={16} /> },
  { value: "system", label: msg("Use system theme"), icon: <Monitor size={16} /> },
];
const LIMIT = 8;
const NO_PENTESTS: FindIndex = { pentests: [], runs: [] };
/** The drawing of each pentest-related row (find-pentests.ts decides which rows there are). */
const ENTRY_ICONS: Record<FindEntry["icon"], ReactNode> = {
  pentest: <Globe size={16} />,
  run: <IconNavPentests size={16} />,
  finding: <IconNavShield size={16} />,
  add: <Plus size={16} />,
  shortcuts: <CommandKey size={16} />,
};
/** The shortcuts window opens once Find has closed, so that the two windows do not fight over the focus. */
const SHORTCUTS_DELAY_MS = 60;

/**
 * Find (company/app command palette): one search over pages, projects, scans,
 * findings, pentests, their runs and findings, and Home chats, plus a few actions
 * that open an assistant. A row only ever goes to a page (or opens the shortcuts list):
 * it never starts a run, which only the consent dialog does. Opens with ⌘K or the sidebar Find button.
 */
export function FindPalette({
  open, onOpenChange, scans, findings, pentestFindings, theme, onTheme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scans: Report[];
  findings: FindingRecord[];
  pentestFindings: PentestFindingRecord[];
  theme: ThemeChoice;
  onTheme: (theme: ThemeChoice) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [pentests, setPentests] = useState<FindIndex>(NO_PENTESTS);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    let current = true;
    void request<ChatsResponse>("/chats").then((result) => setChats(result.chats)).catch(() => {});
    // Pentests and their runs are read (GET only) each time Find opens; an install without the pentest engine simply has none.
    void loadFindIndex((path) => request(path)).then((index) => { if (current) setPentests(index); }).catch(() => { if (current) setPentests(NO_PENTESTS); });
    return () => { current = false; };
  }, [open]);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const match = findMatcher(query);
    const numbers = new Map([...scans].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id)).map((scan, index) => [scan.id, index + 1]));
    const out: Result[] = [];
    const add = (items: Result[]) => out.push(...items.slice(0, needle ? LIMIT : 4));
    add(PAGES.filter((item) => match(t(item.label), item.label)).map((item) => ({ key: `page:${item.page}`, group: t("Pages"), label: t(item.label), href: routeHash(item.page), icon: item.icon })));
    const pentestRow = (entry: FindEntry): Result => ({
      key: entry.key, group: entry.group, label: entry.label, detail: entry.detail, href: entry.href, icon: ENTRY_ICONS[entry.icon],
      ...(entry.show === "shortcuts" ? { run: () => { window.setTimeout(showShortcuts, SHORTCUTS_DELAY_MS); } } : {}),
      ...(entry.severity ? { trailing: <Severity value={entry.severity} /> } : {}),
    });
    add(actionEntries(match).map(pentestRow));
    add(pentestEntries(pentests.pentests, match).map(pentestRow));
    add(runEntries(pentests.runs, match, relative).map(pentestRow));
    add(pentestFindingEntries(pentestFindings, match).map(pentestRow));
    add(SETTINGS.filter((item) => match(t(item.label), item.label, t(item.keywords), item.keywords)).map((item) => ({
      key: `settings:${item.href}`, group: t("Settings"), label: t(item.label), href: item.href, icon: item.icon,
    })));
    const themeWords = msg("theme appearance dark light system");
    add(THEMES.filter((item) => item.value !== theme && match(t(item.label), item.label, t(themeWords), themeWords)).map((item) => ({
      key: `theme:${item.value}`, group: t("Theme"), label: t(item.label), icon: item.icon, run: () => onTheme(item.value),
    })));
    add(projectOptions(scans).filter((option) => match(option.label, option.value)).map((option) => ({
      key: `project:${option.value}`, group: t("Projects"), label: option.label, detail: option.value,
      href: `${routeHash("scans")}?project=${encodeURIComponent(option.value)}`, icon: <GitHub size={16} />,
    })));
    add(scans.filter((scan) => match(scan.project, scan.root, scan.model, `#${numbers.get(scan.id)}`, scan.id)).map((scan) => ({
      key: `scan:${scan.id}`, group: t("Scans"), label: t("Scan #{number} · {project}", { number: numbers.get(scan.id) ?? "", project: scan.project }),
      detail: `${scan.model} · ${relative(scan.startedAt)}`, href: routeHash("scans", scan.id), icon: <IconNavScans size={16} />,
    })));
    add(findings.filter((finding) => finding.validation !== "rejected" && match(finding.title, finding.file, finding.cwe, finding.project)).map((finding) => ({
      key: `finding:${finding.key}`, group: t("Findings"), label: finding.title, detail: `${finding.project} · ${finding.file}:${finding.line}`,
      href: routeHash("findings", finding.key), icon: <IconNavShield size={16} />, trailing: <Severity value={finding.severity} />,
    })));
    add(chats.filter((chat) => match(chat.title)).map((chat) => ({
      key: `chat:${chat.id}`, group: t("Chats"), label: chat.title, detail: relative(chat.updatedAt), href: routeHash("home", chat.id), icon: <Clock size={16} />,
    })));
    return out;
  }, [query, scans, findings, pentestFindings, pentests, chats, theme, onTheme]);

  const current = Math.min(active, Math.max(0, results.length - 1));
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  function go(result?: Result) {
    if (!result) return;
    onOpenChange(false);
    if (result.run) result.run();
    else if (result.href) window.location.hash = result.href.slice(1);
  }

  let lastGroup = "";
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="dialog-backdrop" />
        <BaseDialog.Viewport className="find-viewport">
          <BaseDialog.Popup className="find" initialFocus={inputRef}>
            <BaseDialog.Title className="sr-only">{t("Find")}</BaseDialog.Title>
            <label className="find-input">
              <Search size={16} />
              <input
                ref={inputRef}
                type="search"
                role="combobox"
                aria-expanded="true"
                aria-controls="find-results"
                aria-activedescendant={results[current] ? `find-${current}` : undefined}
                aria-label={t("Find pages, settings, projects, scans, pentests, findings and chats")}
                placeholder={t("Find pages, settings, projects, scans, pentests, findings and chats")}
                value={query}
                onChange={(event) => { setQuery(event.target.value); setActive(0); }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") { event.preventDefault(); setActive(Math.min(results.length - 1, current + 1)); }
                  else if (event.key === "ArrowUp") { event.preventDefault(); setActive(Math.max(0, current - 1)); }
                  else if (event.key === "Enter") { event.preventDefault(); go(results[current]); }
                }}
              />
              <kbd>{t("Esc@@key")}</kbd>
            </label>
            <div id="find-results" role="listbox" aria-label={t("Results")} className="find-results" ref={listRef}>
              {results.length === 0 && <p className="find-empty">{t("No matches for “{query}”.", { query })}</p>}
              {results.map((result, index) => {
                const header = result.group !== lastGroup;
                lastGroup = result.group;
                return (
                  <div key={result.key}>
                    {header && <div className="find-group">{result.group}</div>}
                    <div
                      id={`find-${index}`}
                      role="option"
                      aria-selected={index === current}
                      data-index={index}
                      className="find-row"
                      onMouseMove={() => setActive(index)}
                      onClick={() => go(result)}
                    >
                      {result.icon && <span className="find-icon">{result.icon}</span>}
                      <span className="find-text">
                        <span className="truncate">{result.label}</span>
                        {result.detail && <small className="truncate">{result.detail}</small>}
                      </span>
                      {result.trailing}
                    </div>
                  </div>
                );
              })}
            </div>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
