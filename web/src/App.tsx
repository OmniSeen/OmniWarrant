import { Button } from "./components/controls/Button";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitHub, PanelLeftClose, PanelLeftOpen, Search, Target } from "./components/icons";
import { GlobalShortcuts, MOD, NAV_SHORTCUT_LETTERS, ShortcutHint, isMac } from "./components/Shortcuts";
import { FindPalette } from "./components/FindPalette";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { NotFoundPage } from "./components/StatusPage";
import { SidebarLinks, type ThemeChoice } from "./components/SidebarMenu";
import { MobileBar, NavDrawer, useMobileNav } from "./components/MobileNav";
import { DARK_QUERY, THEME_STORAGE_KEY, resolveTheme, savedThemeChoice } from "./theme";
import type {
  FindingRecord,
  FindingsResponse,
  Report,
  ScansResponse,
  SettingsResponse,
} from "../../src/shared/contracts";
import type { PentestFindingRecord, PentestFindingsResponse } from "../../src/shared/pentest";
import { request, errorMessage } from "./api";
import { ErrorBanner } from "./components/ui";
import { NoProviderBanner } from "./components/NoProviderBanner";
import { GitHubPage } from "./pages/GitHubPage";
import { OmniWarrantAccentMark, OmniWarrantMark } from "./components/OmniWarrantMark";
import {
  IconNavOverview,
  IconNavBenchmarks,
  IconNavPentests,
  IconNavProjects,
  IconNavScans,
  IconNavShield,
} from "./components/nav-icons";
import { ScansPage } from "./pages/ScansPage";
import { NewScanPage } from "./pages/NewScanPage";
import { FindingsPage } from "./pages/FindingsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { DashboardPage } from "./pages/DashboardPage";
import { HomePage } from "./pages/HomePage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { ScopePage } from "./pages/ScopePage";
import { PentestsPage } from "./pages/pentests/PentestsPage";
import { BenchmarksPage } from "./pages/BenchmarksPage";
import { projectOptions } from "./project-options";
import { Onboarding } from "./components/Onboarding";
import { useRequestGate } from "./use-request-gate";
import { hashParts, replaceRoute } from "./url-state";
import { msg, t } from "./i18n";

export type Page = "home" | "dashboard" | "scans" | "findings" | "pentests" | "benchmarks" | "scope" | "projects" | "github" | "settings";
const PAGES: readonly Page[] = ["dashboard", "scans", "findings", "pentests", "benchmarks", "scope", "projects", "github", "settings"];
function decode(value?: string) {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
/** "#/" is Home, "#/chat/<id>" an open Home chat; filters ride in the hash query (url-state.ts). */
function readRoute() {
  const [page, id, sub, extra, ...rest] = hashParts().path.split("/");
  if (page === "chat") return { page: "home" as Page, id: decode(id), sub: undefined, extra: undefined, more: [] as string[], notFound: false };
  const known = !page || (PAGES as readonly string[]).includes(page);
  return {
    page: known ? ((page || "home") as Page) : "home",
    id: decode(id),
    sub: decode(sub),
    extra: decode(extra),
    // Deeper segments, such as a run's tab and finding.
    more: rest.map((segment) => decode(segment) ?? ""),
    // A non-empty first segment that is neither "chat" nor a known page is a 404.
    notFound: !known,
  };
}
export function routeHash(page: Page, id?: string, sub?: string) {
  if (page === "home") return id ? `#/chat/${encodeURIComponent(id)}` : "#/";
  return `#/${page}${id ? `/${encodeURIComponent(id)}` : ""}${id && sub ? `/${encodeURIComponent(sub)}` : ""}`;
}
export function navigate(page: Page, id?: string, sub?: string) {
  window.location.hash = routeHash(page, id, sub).slice(1);
}
export { replaceRoute };

const NAV_ITEMS = [
  { page: "home", label: msg("OmniWarrant Assistant"), Icon: OmniWarrantAccentMark },
  { page: "dashboard", label: msg("Dashboard"), Icon: IconNavOverview },
  { page: "scans", label: msg("Scans"), Icon: IconNavScans },
  { page: "findings", label: msg("Findings"), Icon: IconNavShield },
  { page: "pentests", label: msg("Pentests"), Icon: IconNavPentests },
  { page: "benchmarks", label: msg("Benchmarks"), Icon: IconNavBenchmarks },
  { page: "scope", label: msg("Scope"), Icon: Target },
  { page: "projects", label: msg("Projects"), Icon: IconNavProjects },
  { page: "github", label: msg("GitHub"), Icon: GitHub },
] as const;

/** The saved theme choice; "system" follows the OS (company/app account menu). public/theme-boot.js reads it first, before the page is drawn. */
function readTheme(): ThemeChoice {
  try {
    return savedThemeChoice(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "dark";
  }
}
function useResolvedTheme(choice: ThemeChoice) {
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia(DARK_QUERY).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const change = () => setSystemDark(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return resolveTheme(choice, systemDark);
}

/** Below this width the sidebar is always the 56px rail (company/app v2 shell), until the window is a phone's: there it is a drawer (mobile-nav.ts). */
const RAIL_QUERY = "(max-width: 760px)";
function useRailForced() {
  const [forced, setForced] = useState(() => window.matchMedia(RAIL_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(RAIL_QUERY);
    const change = () => setForced(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return forced;
}

export function App() {
  const refreshGate = useRequestGate();
  const [route, setRoute] = useState(readRoute);
  const [scans, setScans] = useState<Report[]>([]);
  const [findings, setFindings] = useState<FindingRecord[]>([]);
  const [pentestFindings, setPentestFindings] = useState<PentestFindingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  // On a phone the sidebar is a drawer with every label, opened from a top bar (components/MobileNav.tsx).
  const mobile = useMobileNav();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  // Find takes the screen over, so the drawer closes first.
  const openFind = useCallback(() => { setDrawerOpen(false); setFindOpen(true); }, []);
  const railForced = useRailForced();
  const rail = !mobile && (collapsed || railForced);
  // The council can still reject a running scan's candidates; show settled results only.
  const runningIds = useMemo(
    () => new Set(scans.filter((scan) => scan.state === "running").map((scan) => scan.id)),
    [scans],
  );
  // Folders scanned before: offered as a new pentest's source code.
  const pentestProjects = useMemo(() => projectOptions(scans), [scans]);
  const settledFindings = useMemo(
    () => findings.filter((finding) => !runningIds.has(finding.scanId)),
    [findings, runningIds],
  );
  // Stable identity for the combined list so the findings tree is not rebuilt each render.
  const allFindings = useMemo(
    () => [...settledFindings, ...pentestFindings],
    [settledFindings, pentestFindings],
  );
  // First-run setup shows once per workspace: until it is finished or skipped,
  // and only while there is no scan yet. `?onboarding` replays it on demand.
  const [setupDone, setSetupDone] = useState<boolean>();
  const [setupPreview, setSetupPreview] = useState(() => new URLSearchParams(window.location.search).has("onboarding"));
  useEffect(() => {
    const controller = new AbortController();
    void request<SettingsResponse>("/settings", { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setSetupDone(!!result.settings.onboarding?.done); })
      // Settings that can't be read must not lock the app behind setup.
      .catch(() => { if (!controller.signal.aborted) setSetupDone(true); });
    return () => controller.abort();
  }, []);
  // A workspace that already has scans is past setup: record it, so emptying it later doesn't bring setup back.
  useEffect(() => {
    if (setupDone !== false || loading || !scans.length) return;
    setSetupDone(true);
    void request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ onboarding: { done: true } }) }).catch(() => {});
  }, [setupDone, loading, scans.length]);
  const leaveSetup = useCallback((then: () => void) => {
    const url = new URL(window.location.href);
    url.searchParams.delete("onboarding");
    window.history.replaceState(window.history.state, "", url);
    setSetupPreview(false);
    setSetupDone(true);
    then();
  }, []);
  const [theme, setTheme] = useState(readTheme);
  const resolvedTheme = useResolvedTheme(theme);
  // Signatures of the last applied data, so an unchanged poll does not replace
  // state (which would re-parse ~10MB and re-render the whole tree every tick).
  const sigs = useRef({ scans: "", findings: "", pentest: "" });
  const refresh = useCallback(async () => {
    const signal = refreshGate.begin(true)!;
    try {
      const [scanResult, findingResult, pentestResult] = await Promise.all([
        request<ScansResponse>("/scans", { signal }),
        request<FindingsResponse>("/findings", { signal }),
        // An install without the pentest engine still shows code findings.
        request<PentestFindingsResponse>("/pentests/findings", { signal }).catch(() => ({ findings: [] })),
      ]);
      if (!refreshGate.owns(signal)) return;
      // The whole record: progress, phases, usage and notes change without the state changing.
      const scanSig = JSON.stringify(scanResult.scans);
      const findingSig = JSON.stringify(findingResult.findings);
      const pentestSig = JSON.stringify(pentestResult.findings);
      if (scanSig !== sigs.current.scans) { sigs.current.scans = scanSig; setScans(scanResult.scans); }
      if (findingSig !== sigs.current.findings) { sigs.current.findings = findingSig; setFindings(findingResult.findings); }
      if (pentestSig !== sigs.current.pentest) { sigs.current.pentest = pentestSig; setPentestFindings(pentestResult.findings); }
      setError(null);
    } catch (failure) {
      if (refreshGate.owns(signal)) setError(errorMessage(failure));
    } finally {
      if (refreshGate.owns(signal)) setLoading(false);
      refreshGate.finish(signal);
    }
  }, [refreshGate]);
  // Poll fast while a scan or pentest is running (to catch it finishing), slow
  // when everything is idle, and pause entirely when the tab is hidden.
  const anyRunning = scans.some((scan) => scan.state === "running");
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => (anyRunning ? 4000 : document.hidden ? 60000 : 20000);
    const poll = async () => {
      if (!document.hidden) await refresh();
      if (active) timer = setTimeout(poll, next());
    };
    void poll();
    const onVisible = () => { if (!document.hidden && active) { clearTimeout(timer); void poll(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, anyRunning]);
  useEffect(() => {
    const change = () => setRoute(readRoute());
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  // The drawer closes when the page changes (a keyboard shortcut can change it), and when the window
  // grows wide enough to show the sidebar in place, so that narrowing it again does not reopen it.
  useEffect(() => { setDrawerOpen(false); }, [route, mobile]);
  useEffect(() => {
    // ⌘B / Ctrl+B toggles the sidebar, as in company/app.
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() === "b" &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        setCollapsed((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);
  useEffect(() => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {}
  }, [theme]);
  /** A scan the person just started, from New scan or the GitHub page: its page is opened. */
  const showStarted = (scan: Report) => {
    // Show the scan from what the server just returned: a refresh can be superseded or fail.
    setScans(current => current.some(item => item.id === scan.id) ? current : [scan, ...current]);
    replaceRoute(routeHash("scans", scan.id));
    // The list is refreshed, so the new scan's page has it to show.
    void refresh();
  };
  // An unknown hash route gets the full-page 404, matching the app.
  if (route.notFound) return <NotFoundPage />;
  const showSetup = setupPreview || (setupDone === false && !loading && !scans.length);
  // Hold the shell back until we know whether setup owns the window.
  if (!setupPreview && (setupDone === undefined || (setupDone === false && loading))) return <div className="app-shell" />;
  if (showSetup) {
    return (
      <div className="app-shell">
        <div className="main-frame">
          <main id="main-content" className="main" tabIndex={-1}>
            <Onboarding
              preview={setupPreview}
              onSkip={() => leaveSetup(() => navigate("home"))}
              onStarted={(scan) => leaveSetup(() => { navigate("scans", scan.id); void refresh(); })}
            />
          </main>
        </div>
      </div>
    );
  }
  return (
    <div className={`app-shell ${rail ? "sidebar-collapsed" : ""}`}>
      <GlobalShortcuts onFind={openFind} />
      <FindPalette open={findOpen} onOpenChange={setFindOpen} scans={scans} findings={settledFindings} pentestFindings={pentestFindings} theme={theme} onTheme={setTheme} />
      <a
        href="#main-content"
        className="skip-link"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
      >
        {t("Skip to content")}
      </a>
      {mobile && <MobileBar menuRef={menuButton} open={drawerOpen} onMenu={() => setDrawerOpen(true)} onFind={openFind} />}
      <NavDrawer enabled={mobile} open={drawerOpen} onOpenChange={setDrawerOpen} returnFocus={menuButton}>
      <aside className="sidebar" aria-label={t("Sidebar")}>
        <div className="sidebar-header">
          <a href="#/" className="brand" aria-label={t("OmniWarrant home")}>
            <OmniWarrantMark size={18} />
            <span className="brand-name">OmniWarrant</span>
          </a>
          {!railForced && (
            <Button
              className="icon-button collapse-toggle"
              onClick={() => setCollapsed(!collapsed)}
              aria-label={collapsed ? t("Expand sidebar") : t("Collapse sidebar")}
              aria-expanded={!collapsed}
              title={t("{action} sidebar (⌘B)", { action: collapsed ? t("Expand") : t("Collapse") })}
            >
              {collapsed ? (
                <PanelLeftOpen size={16} />
              ) : (
                <PanelLeftClose size={16} />
              )}
            </Button>
          )}
        </div>
        <div className="sidebar-find">
          <button
            type="button"
            className="find-button"
            onClick={openFind}
            aria-label={t("Find")}
            aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
            title={rail ? t("Find ({shortcut})", { shortcut: `${MOD}K` }) : undefined}
          >
            <Search size={16} />
            <span>{t("Find")}</span>
            <kbd>{MOD} K</kbd>
          </button>
        </div>
        <nav aria-label={t("Main navigation")}>
          {NAV_ITEMS.map(({ page, label, Icon }) => (
            <a
              key={page}
              href={routeHash(page)}
              aria-label={t(label)}
              title={rail ? t(label) : undefined}
              aria-current={route.page === page ? "page" : undefined}
            >
              <Icon size={16} />
              <span>{t(label)}</span>
              <ShortcutHint keys={["G", NAV_SHORTCUT_LETTERS[page]!]} />
            </a>
          ))}
        </nav>
        <div className="sidebar-footer">
          <SidebarLinks
            rail={rail}
            settingsHref={routeHash("settings")}
            active={route.page === "settings"}
            theme={theme}
            onThemeChange={setTheme}
          />
        </div>
      </aside>
      </NavDrawer>
      <div className="main-frame">
      <main id="main-content" className="main" tabIndex={-1}>
        <NoProviderBanner page={route.page} tab={route.id} href={routeHash("settings")} />
        <ErrorBanner message={error} />
        <ErrorBoundary resetKey={`${route.page}/${route.id ?? ""}/${route.sub ?? ""}`} where="this page">
          {route.page === "home" && (
            <HomePage scans={scans} findings={allFindings} chatId={route.id} loading={loading} refresh={refresh} />
          )}
          {route.page === "dashboard" && (
            <DashboardPage
              scans={scans}
              findings={settledFindings}
              loading={loading}
              refresh={refresh}
            />
          )}
          {route.page === "scans" && route.id === "new" && (
            <NewScanPage
              scans={scans}
              onCancel={() => navigate("scans")}
              onStarted={showStarted}
            />
          )}
          {route.page === "scans" && route.id !== "new" && (
            <ScansPage
              scans={scans}
              loading={loading}
              selectedId={route.id}
              findingId={route.sub}
              refresh={refresh}
            />
          )}
          {route.page === "findings" && (
            <FindingsPage
              findings={allFindings}
              loading={loading}
              selectedId={route.id}
              refresh={refresh}
            />
          )}
          {route.page === "pentests" && (
            <PentestsPage id={route.id} sub={route.sub} extra={route.extra} more={route.more} refreshFindings={refresh} projects={pentestProjects} />
          )}
          {route.page === "benchmarks" && <BenchmarksPage run={route.id} challenge={route.sub} />}
          {route.page === "scope" && <ScopePage />}
          {route.page === "projects" && (
            <ProjectsPage scans={scans} findings={settledFindings} loading={loading} refresh={refresh} />
          )}
          {route.page === "github" && <GitHubPage tab={route.id} onStarted={showStarted} />}
          {route.page === "settings" && <SettingsPage tab={route.id} />}
        </ErrorBoundary>
      </main>
      </div>
    </div>
  );
}
