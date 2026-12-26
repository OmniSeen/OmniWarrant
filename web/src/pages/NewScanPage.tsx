import { useEffect, useRef, useState, type FormEvent } from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { DirectoryPickResponse, Report, ScanResponse, SettingsResponse } from "../../../src/shared/contracts";
import { providerLabel } from "../../../src/shared/providers";
import { ApiError, errorMessage, request } from "../api";
import { Button, Input } from "../components/controls";
import { FolderPicker } from "../components/FolderPicker";
import { ArrowLeft, Folder, Play } from "../components/icons";
import { ErrorBanner, relative } from "../components/ui";
import { projectOptions } from "../project-options";
import { hashParts } from "../url-state";
import { useRequestGate } from "../use-request-gate";
import { t } from "../i18n";
import { tRich } from "../i18n/rich";
import "./settings.css";

/** The radio value for a folder that has not been scanned before. */
const OTHER = "";

/** The Run a scan page's address. `path` prefills it: a project's folder, or an earlier scan's to run again. */
export function newScanHash(prefill: { path?: string; again?: boolean } = {}) {
  const params = new URLSearchParams();
  if (prefill.path) params.set("path", prefill.path);
  if (prefill.again) params.set("again", "1");
  const query = params.toString();
  return `#/scans/new${query ? `?${query}` : ""}`;
}
export const openNewScan = (prefill?: Parameters<typeof newScanHash>[0]) => { window.location.hash = newScanHash(prefill).slice(1); };

/**
 * Run a scan, as a page: choose a project scanned before or another folder.
 * The provider, model and effort are the defaults from Settings.
 */
export function NewScanPage({ scans, onStarted, onCancel }: {
  scans: Report[];
  onStarted: (scan: ScanResponse["scan"]) => void;
  onCancel: () => void;
}) {
  const action = useRequestGate();
  const input = useRef<HTMLInputElement>(null);
  // Read once: what the link that opened this page asked to prefill.
  const [prefill] = useState(() => {
    const { params } = hashParts();
    return { path: params.get("path") ?? "", again: params.get("again") === "1" };
  });
  // Projects scanned before, most recently scanned first.
  const projects = projectOptions(scans).map((option) => {
    const own = scans.filter((scan) => scan.root === option.value);
    const latest = own.reduce((newest, scan) => (scan.startedAt > newest.startedAt ? scan : newest), own[0]!);
    return { root: option.value, name: option.label, latest, count: own.length };
  }).sort((a, b) => b.latest.startedAt.localeCompare(a.latest.startedAt));
  const known = (root: string) => projects.some((project) => project.root === root);
  // `undefined` until the user (or the prefill) picks a project; OTHER is a folder typed or browsed to.
  const [choice, setChoice] = useState<string | undefined>(prefill.path ? prefill.path : undefined);
  const [path, setPath] = useState(prefill.path);
  // A prefilled folder that is a known project selects it; before the scans load it shows as another folder.
  const selected = choice === undefined ? (projects.length ? undefined : OTHER) : choice !== OTHER && known(choice) ? choice : OTHER;
  const target = (selected === OTHER ? path : selected ?? "").trim();

  const [settings, setSettings] = useState<SettingsResponse["settings"]>();
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const chooser = useRef<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The default AI is the one the scan runs on; the banner above the page says when it is not connected.
  const ready = !!settings?.providers.find((item) => item.id === settings.provider)?.ready;
  useEffect(() => {
    const controller = new AbortController();
    const load = () => void request<SettingsResponse>("/settings", { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setSettings(value.settings); })
      .catch((failure) => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    load();
    // A sign-in done in another window is seen on the way back.
    window.addEventListener("focus", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); };
  }, []);
  // Leaving this page aborts the request, which also closes the native folder chooser.
  useEffect(() => () => chooser.current?.abort(), []);

  async function browse() {
    if (chooser.current || busy) return;
    const controller = new AbortController();
    chooser.current = controller;
    setChoosing(true);
    setError(null);
    try {
      const result = await request<DirectoryPickResponse>("/directories/pick", { method: "POST", signal: controller.signal, body: "{}", timeoutMs: 11 * 60_000 });
      if (controller.signal.aborted) return;
      if (result.path) {
        setPath(result.path);
        setChoice(OTHER);
        input.current?.focus();
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      // No native picker here (or an older dashboard): use the in-app browser.
      if (failure instanceof ApiError && (failure.status === 501 || failure.status === 404)) setPicking(true);
      else setError(errorMessage(failure));
    } finally {
      if (chooser.current === controller) {
        chooser.current = null;
        setChoosing(false);
      }
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || picking || choosing || busy) return;
    if (!target || target.length > 4096) {
      setError(selected === OTHER ? t("Enter a project folder of up to 4,096 characters.") : t("Choose a project to scan."));
      if (selected === OTHER) input.current?.focus();
      return;
    }
    const signal = action.begin();
    if (!signal) return;
    setBusy(true);
    setError(null);
    try {
      const result = await request<ScanResponse>("/scans", {
        method: "POST",
        signal,
        body: JSON.stringify({ path: target }),
      });
      if (action.owns(signal)) onStarted(result.scan);
    } catch (failure) {
      if (action.owns(signal)) setError(errorMessage(failure));
    } finally {
      if (action.owns(signal)) setBusy(false);
      action.finish(signal);
    }
  }

  const folder = (
    <div className="directory-input new-scan-folder">
      <Input
        id="new-scan-path"
        ref={input}
        disabled={busy}
        maxLength={4096}
        aria-label={t("Project folder")}
        aria-describedby={error ? "new-scan-error" : undefined}
        // A chosen project's folder is shown on its own row, not repeated here.
        value={selected === OTHER ? path : ""}
        onChange={(event) => { setPath(event.target.value); setChoice(OTHER); }}
        onFocus={() => { if (selected !== OTHER) setPath(""); setChoice(OTHER); }}
        placeholder="/path/to/your/project"
        autoComplete="off"
        spellCheck={false}
      />
      <Button className="button" onClick={() => void browse()} disabled={busy || choosing} aria-busy={choosing} aria-label={choosing ? t("Choosing a project folder") : t("Browse project folders")}>
        <Folder size={14} />
        {choosing ? t("Choosing…") : t("Browse")}
      </Button>
    </div>
  );

  return (
    <section className="page settings-layout">
      <div className="pagebar new-scan-bar">
        <div className="page-title">
          <Button className="icon-button" aria-label={t("Back to scans")} onClick={onCancel} disabled={busy}>
            <ArrowLeft size={15} />
          </Button>
          <h1>{prefill.again ? t("Run this scan again") : t("Run a scan")}</h1>
        </div>
      </div>
      <form className="settings-scroll" onSubmit={submit} noValidate>
        <div className="settings-cards new-scan">
          <section className="settings-card">
            <div className="settings-card-header">
              <div>
                <h2>{t("Project")}</h2>
                <p>{projects.length ? t("Choose a project you have scanned before, or another folder. It's scanned on this machine.") : t("Choose the folder to scan. It's scanned on this machine.")}</p>
              </div>
            </div>
            {projects.length ? (
              <RadioGroup className="new-scan-projects" aria-label={t("Project")} value={selected ?? null} disabled={busy} onValueChange={(value) => { setChoice(String(value)); setError(null); }}>
                {projects.map((project) => (
                  <label key={project.root} className="new-scan-project" data-selected={selected === project.root ? "true" : undefined}>
                    <Radio.Root value={project.root} className="new-scan-radio"><Radio.Indicator className="new-scan-radio-dot" /></Radio.Root>
                    <span className="new-scan-project-text">
                      <span className="new-scan-project-name">{project.name}</span>
                      <span className="new-scan-project-path">{project.root}</span>
                    </span>
                    <span className="new-scan-project-meta">
                      {project.count === 1 ? t("1 scan · last {when}", { when: relative(project.latest.startedAt) }) : t("{count} scans · last {when}", { count: project.count, when: relative(project.latest.startedAt) })}
                    </span>
                  </label>
                ))}
                <div className="new-scan-project new-scan-other" data-selected={selected === OTHER ? "true" : undefined}>
                  <Radio.Root value={OTHER} className="new-scan-radio" aria-label={t("Another folder")}><Radio.Indicator className="new-scan-radio-dot" /></Radio.Root>
                  <span className="new-scan-project-text">
                    <span className="new-scan-project-name">{t("Another folder")}</span>
                    {folder}
                  </span>
                </div>
              </RadioGroup>
            ) : folder}
          </section>
          {settings && (
            <p className="helper new-scan-model">
              {tRich("This scan uses {model} through {provider}. Change it in {settings}.", { model: settings.model, provider: providerLabel(settings.provider, settings.customEndpoints), settings: <a href="#/settings">{t("Settings")}</a> })}
            </p>
          )}
          <ErrorBanner id="new-scan-error" message={error} />
          <div className="settings-section-actions">
            <Button type="button" className="button" onClick={onCancel} disabled={busy}>{t("Cancel")}</Button>
            <Button type="submit" className="button primary" disabled={busy || choosing || !ready || !target}>
              <Play size={12} />
              {busy ? t("Starting…") : t("Run scan")}
            </Button>
          </div>
        </div>
      </form>
      {picking && (
        <FolderPicker
          initialPath={path}
          onClose={() => setPicking(false)}
          onSelect={(picked) => { setPath(picked); setChoice(OTHER); setPicking(false); setError(null); }}
        />
      )}
    </section>
  );
}
