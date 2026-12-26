import { Button } from "../components/controls/Button";
import { NumberInput } from "../components/controls/NumberInput";
import { Textarea } from "../components/controls/Textarea";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRequestGate } from "../use-request-gate";
import { useUrlState } from "../url-state";
import { NO_PRICE_PROTECTION, readPriceFocus } from "../model-prices";
import { RefreshCw } from "../components/icons";
import "./settings.css";
import { ProviderSettings, providerModel, type ModelLists } from "../components/ProviderSettings";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import {
  providerLabel,
  type ProviderAccount,
  type ProviderAccountsResponse,
  type ProviderModelsResponse,
  type ProviderRef,
  type ProviderStatus,
} from "../../../src/shared/providers";
import { errorMessage, request } from "../api";
import { routeHash } from "../App";
import { ErrorBanner, Loading, Spinner } from "../components/ui";
import { Checkbox } from "../components/controls/Checkbox";
import { installUpdate, loadUpdate, useUpdate } from "../update";
import { signatureSummary, updateSummary, type UpdateView } from "../../../src/shared/updates";
import { InstallHealth } from "../components/InstallHealth";
import { dataVersionSummary } from "../../../src/shared/data";
import { secretsSummary } from "../../../src/shared/secrets";
import { PrivacyTab } from "./PrivacyTab";
import { SkillsTab } from "./SkillsTab";
import { ToolsTab } from "./ToolsTab";
import { MemoryTab } from "./MemoryTab";
import { DataTab } from "./DataTab";
import { withProviderContext } from "../../../src/shared/context";
import type { ProviderHealthMap, ProviderHealthResponse } from "../../../src/shared/fallback";
import { fallbackPatch } from "../provider-fallback";
import type { ContextChange } from "../components/ProviderContext";
import { dateLocale, intlLocale, msg, t, tServer } from "../i18n";
import { tRich } from "../i18n/rich";
import { LanguageRow } from "../components/LanguageRow";

/** Settings tabs are routes: #/settings (Provider), #/settings/instructions, #/settings/skills, #/settings/tools, #/settings/memory, #/settings/limits, #/settings/workspace, #/settings/data, #/settings/privacy, #/settings/health. */
export const SETTINGS_TABS = [
  ["provider", msg("Provider")],
  ["instructions", msg("System instructions")],
  ["skills", msg("Skills")],
  ["tools", msg("Tools")],
  ["memory", msg("Memory")],
  ["limits", msg("Limits")],
  ["workspace", msg("Workspace")],
  ["data", msg("Data")],
  ["privacy", msg("Privacy")],
  ["health", msg("Installation health")],
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number][0];
const tabHref = (tab: SettingsTab) => (tab === "provider" ? routeHash("settings") : routeHash("settings", tab));

export function SettingsPage({ tab: requested }: { tab?: string }) {
  const tab: SettingsTab = SETTINGS_TABS.some(([key]) => key === requested) ? (requested as SettingsTab) : "provider";
  const action = useRequestGate();
  const [settings, setSettings] = useState<SettingsView>();
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // A link from a run's "Cost unknown" (#/settings?price=<provider>&model=<model>) opens that model's price.
  const [priceParam] = useUrlState("price", "");
  const [modelParam] = useUrlState("model", "");
  const priceFocus = useMemo(() => readPriceFocus(new URLSearchParams({ price: priceParam, model: modelParam })), [priceParam, modelParam]);
  const [lists, setLists] = useState<ModelLists>({});
  const [listVersion, setListVersion] = useState(0);
  // What the engine's circuit breaker left each provider as in the last pentest run that used it (no run, no badge).
  const [health, setHealth] = useState<ProviderHealthMap>();
  useEffect(() => {
    const controller = new AbortController();
    void request<ProviderHealthResponse>("/providers/health", { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setHealth(result.health); })
      .catch(() => { /* a badge is a courtesy: Settings works without it */ });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void request<SettingsResponse>("/settings", { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setSettings(result.settings); })
      .catch((failure) => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, []);

  /** Save a patch immediately and adopt the returned settings. Provider/instructions autosave. */
  const save = useCallback(async (patch: Record<string, unknown>) => {
    setError(null);
    try {
      const result = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify(patch) });
      // Adopt the saved settings, but keep anything the user changed again while this save was in flight.
      setSettings((current) => {
        if (!current) return result.settings;
        const next: Record<string, unknown> = { ...result.settings };
        for (const key of Object.keys(patch)) {
          const local = (current as unknown as Record<string, unknown>)[key];
          if (JSON.stringify(local) !== JSON.stringify(patch[key])) next[key] = local;
        }
        return next as unknown as SettingsView;
      });
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);

  function mergeProviderMetadata(next: SettingsView) {
    setSettings(next);
  }

  function setDefault(ref: ProviderRef) {
    if (!settings) return;
    const model = providerModel(settings, lists, ref) ?? settings.models?.[ref] ?? settings.model;
    setSettings({ ...settings, provider: ref, model, reasoning: ref === settings.provider ? settings.reasoning : undefined });
    void save({ provider: ref, model, models: { ...settings.models, [ref]: model }, reasoning: ref === settings.provider ? settings.reasoning ?? null : null });
  }
  function setModel(ref: ProviderRef, model: string) {
    if (!settings) return;
    const models = { ...settings.models, [ref]: model };
    setSettings({ ...settings, models, ...(ref === settings.provider ? { model } : {}) });
    void save({ models, ...(ref === settings.provider ? { model } : {}) });
  }

  /** The provider a new pentest starts with as its fallback; none until one is chosen. */
  function setFallback(value: string) {
    if (!settings) return;
    const patch = fallbackPatch(value);
    setSettings({ ...settings, pentestFallback: patch.pentestFallback });
    void save(patch);
  }

  /** The context window or the compaction of one provider; the saved record keeps only what differs from the provider's default. */
  function setContext(ref: ProviderRef, change: ContextChange) {
    if (!settings) return;
    const providerContext = withProviderContext(settings.providerContext, ref, change);
    setSettings({ ...settings, providerContext });
    void save({ providerContext });
  }

  // Live model lists for every connected provider (the API, or the signed-in CLI).
  const readyKey = settings?.providers.filter((item) => item.ready).map((item) => item.id).join(",") ?? "";
  const endpointKey = (settings?.customEndpoints ?? []).map((e) => `${e.id}:${e.baseUrl}:${e.api}:${e.auth}`).join("|");
  // While strict offline mode is on only the default provider can be asked, so changing which one it is asks again.
  const strictKey = settings?.strictOffline ? settings.provider : "";
  useEffect(() => {
    if (!readyKey) return;
    const controller = new AbortController();
    for (const id of readyKey.split(",") as ProviderRef[]) {
      void request<ProviderModelsResponse>(`/providers/${id}/models${listVersion ? "?refresh=1" : ""}`, { signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) setLists((current) => ({ ...current, [id]: { models: result.models } })); })
        .catch((failure) => { if (!controller.signal.aborted) setLists((current) => ({ ...current, [id]: { error: errorMessage(failure) } })); });
    }
    return () => controller.abort();
  }, [readyKey, endpointKey, listVersion, strictKey]);

  // Who each signed-in program is signed in as. Kept in this page's memory only.
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const signedInKey = settings?.providers.filter((item) => item.ready && (item.id === "codex" || item.id === "claude-code")).map((item) => item.id).join(",") ?? "";
  useEffect(() => {
    setAccounts([]);
    if (tab !== "provider" || !signedInKey) return;
    const controller = new AbortController();
    void request<ProviderAccountsResponse>("/providers/accounts", { signal: controller.signal, timeoutMs: 40_000 })
      .then((result) => { if (!controller.signal.aborted) setAccounts(result.accounts); })
      .catch(() => {});
    return () => controller.abort();
  }, [tab, signedInKey, listVersion, strictKey]);

  async function refreshAvailability() {
    const signal = action.begin();
    if (!signal) return;
    setRefreshing(true);
    setError(null);
    try {
      const result = await request<{ providers: ProviderStatus[] }>("/providers/refresh", { method: "POST", body: "{}", signal });
      if (action.owns(signal)) {
        setSettings((current) => (current ? { ...current, providers: result.providers } : current));
        setListVersion((version) => version + 1);
      }
    } catch (failure) {
      if (action.owns(signal)) setError(errorMessage(failure));
    } finally {
      if (action.owns(signal)) setRefreshing(false);
      action.finish(signal);
    }
  }

  const defaultReady = !!settings?.providers.find((item) => item.id === settings.provider)?.ready;

  return (
    <section className="page">
      <div className="pagebar">
        <div className="page-title">
          <h1>{t("Settings")}</h1>
        </div>
        {tab === "provider" && (
          <div className="actions">
            <Button className="button" onClick={() => void refreshAvailability()} disabled={refreshing}>
              {refreshing ? <Spinner size={12} /> : <RefreshCw size={12} />}
              {refreshing ? t("Checking…") : t("Check availability")}
            </Button>
          </div>
        )}
      </div>
      <ErrorBanner message={error} />
      {!settings ? (
        !error && <Loading />
      ) : (
        <div className="settings-layout">
          <nav className="view-tabs settings-tabs" aria-label={t("Settings sections")}>
            {SETTINGS_TABS.map(([key, label]) => (
              <a key={key} href={tabHref(key)} aria-current={tab === key ? "page" : undefined}>
                {t(label)}
              </a>
            ))}
          </nav>
          <div className="settings-scroll">
            <div className="settings-cards">
              {tab === "provider" && (
                <section className="settings-card">
                  {!defaultReady && (
                    <p className="scan-note provider-note">
                      {t("Your default provider, {provider}, isn't connected. Make a connected provider the default for new scans.", { provider: providerLabel(settings.provider, settings.customEndpoints) })}
                    </p>
                  )}
                  <ProviderSettings
                    settings={settings}
                    lists={lists}
                    accounts={accounts}
                    disabled={refreshing}
                    onDefault={setDefault}
                    onModel={setModel}
                    onContext={setContext}
                    onFallback={setFallback}
                    onRefresh={() => void refreshAvailability()}
                    health={health}
                    onReasoning={(effort) => {
                      setSettings({ ...settings, reasoning: (effort || undefined) as SettingsView["reasoning"] });
                      void save({ reasoning: effort || null });
                    }}
                    onMetadata={mergeProviderMetadata}
                    {...(priceFocus ? { priceFocus } : {})}
                  />
                </section>
              )}

              {tab === "instructions" && <InstructionsTab settings={settings} onChange={(context) => setSettings({ ...settings, context })} onSave={(context) => void save({ context })} />}

              {tab === "skills" && <SkillsTab settings={settings} onChange={setSettings} />}

              {tab === "tools" && <ToolsTab settings={settings} onChange={setSettings} />}
              {tab === "memory" && <MemoryTab settings={settings} onChange={setSettings} />}

              {tab === "limits" && <LimitsTab settings={settings} onChange={setSettings} onSave={save} />}
              {tab === "workspace" && <WorkspaceTab settings={settings} onChange={setSettings} />}
              {tab === "workspace" && <UpdatesCard settings={settings} onChange={setSettings} />}
              {tab === "workspace" && <UsageRecordCard settings={settings} onChange={setSettings} />}
              {tab === "data" && <DataTab />}
              {tab === "privacy" && <PrivacyTab onChange={setSettings} />}
              {tab === "health" && <InstallHealth />}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** System instructions: one textarea, saved shortly after typing stops. */
function InstructionsTab({ settings, onChange, onSave }: { settings: SettingsView; onChange: (value: string) => void; onSave: (value: string) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef<string | undefined>(undefined);
  const save = useRef(onSave);
  save.current = onSave;
  // Leaving the tab with a save still waiting sends it now instead of dropping it.
  useEffect(() => () => {
    clearTimeout(timer.current);
    if (pending.current !== undefined) save.current(pending.current);
  }, []);
  return (
    <section className="settings-card">
      <div className="settings-block">
        <Textarea
          rows={8}
          aria-label={t("System instructions")}
          value={settings.context}
          onChange={(event) => {
            const value = event.target.value;
            onChange(value);
            clearTimeout(timer.current);
            pending.current = value;
            timer.current = setTimeout(() => {
              pending.current = undefined;
              onSave(value);
            }, 700);
          }}
          maxLength={12000}
          placeholder={t("e.g. Admin routes sit behind the VPN; focus on the public API and webhook handlers.")}
        />
        <span className="settings-counter">{settings.context.length.toLocaleString(dateLocale)} / {(12000).toLocaleString(intlLocale)}</span>
      </div>
    </section>
  );
}

/**
 * Workspace: the dashboard port and storage directory in a card. The port
 * applies only after a restart, so it has an explicit Save, and once changed
 * from the running port a restart notice stays until the dashboard restarts.
 */
type PentestDefaults = NonNullable<SettingsView["pentestDefaults"]>;
/** What a new pentest and a scan get when Settings leaves a limit unset. */
const PENTEST_FALLBACK = { minutes: 120, usd: 200, maxRequestsPerSecond: 20 };
const SCAN_SPEND_FALLBACK = 50;

/** One limit: a whole or decimal number, saved a moment after it stops changing and only when it is in range. */
function LimitRow({ title, desc, value, min, max, step = 1, digits = 0, suffix, onSave }: {
  title: string; desc: string; value: number; min: number; max: number; step?: number; digits?: number; suffix?: string; onSave: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const valid = Number.isFinite(draft) && draft >= min && draft <= max;
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">{title}</span>
        <span className="settings-row-desc">{desc}</span>
        {!valid && <span className="error-text">{t("Enter a value from {min} to {max}.", { min, max })}</span>}
      </div>
      <div className="settings-row-control settings-limit-control">
        <NumberInput
          aria-label={title}
          min={min}
          max={max}
          step={step}
          fractionDigits={digits}
          value={draft}
          onValueChange={(next) => {
            setDraft(next);
            clearTimeout(timer.current);
            if (Number.isFinite(next) && next >= min && next <= max && next !== value) timer.current = setTimeout(() => onSave(next), 500);
          }}
        />
        <span className="settings-limit-suffix">{suffix ?? ""}</span>
      </div>
    </div>
  );
}

/**
 * Limits: ceilings, never targets. Scans and pentests use what they need and
 * stop at these. Saved as they change.
 */
function LimitsTab({ settings, onChange, onSave }: { settings: SettingsView; onChange: (next: SettingsView) => void; onSave: (patch: Record<string, unknown>) => Promise<void> }) {
  const pentest = { ...PENTEST_FALLBACK, ...settings.pentestDefaults };
  // Saves fire after a delay from rows rendered earlier: always build on the latest settings,
  // so changing two limits quickly never saves an old value of the other.
  const latest = useRef(settings);
  latest.current = settings;
  const scan = (patch: Partial<Pick<SettingsView, "workers" | "maxScanUsd">>) => {
    latest.current = { ...latest.current, ...patch };
    onChange(latest.current);
    void onSave(patch);
  };
  const setPentest = (patch: PentestDefaults) => {
    const pentestDefaults = { ...latest.current.pentestDefaults, ...patch };
    latest.current = { ...latest.current, pentestDefaults };
    onChange(latest.current);
    void onSave({ pentestDefaults });
  };
  return (
    <>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Code scans")}</h2>
            <p>{t("Ceilings, not targets: a scan starts only the agents it has work for and slows down on its own when the provider rate-limits.")}</p>
          </div>
        </div>
        <div className="settings-rows">
          <LimitRow title={t("Max agents at once")} desc={t("From 1 to 100. Codex and Claude Code run at most 8, since each agent is a program on this machine.")} value={settings.workers} min={1} max={100} onSave={(workers) => scan({ workers })} />
          <LimitRow title={t("Max spend per scan")} desc={t("From $1 to $1,000. The scan stops starting agents at this amount; Resume continues it. Applies where the model's price is known: one you entered under Provider, Morph's published prices, or a listed model's built-in price. Codex and Claude Code use your plan.")} value={settings.maxScanUsd ?? SCAN_SPEND_FALLBACK} min={1} max={1000} step={5} digits={2} suffix="USD" onSave={(maxScanUsd) => scan({ maxScanUsd })} />
        </div>
      </section>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("New pentests")}</h2>
            <p>{t("The limits a new pentest starts with. Each pentest can change its own in its Settings tab.")}</p>
          </div>
        </div>
        <div className="settings-rows">
          <LimitRow title={t("Max time")} desc={t("The whole run: mapping, testing, and checking and proving findings. From 10 minutes to 8 hours.")} value={pentest.minutes} min={10} max={480} step={10} suffix="min" onSave={(minutes) => setPentest({ minutes })} />
          <LimitRow title={t("Max spend")} desc={`${t("Model spend for the whole run. From $0.10 to $1,000. It needs the model's price (see Provider).")} ${t(NO_PRICE_PROTECTION)}`} value={pentest.usd} min={0.1} max={1000} step={10} digits={2} suffix="USD" onSave={(usd) => setPentest({ usd })} />
          <LimitRow title={t("Max requests per second")} desc={t("The most traffic sent to the target. From 0.1 to 100.")} value={pentest.maxRequestsPerSecond} min={0.1} max={100} step={1} digits={1} suffix={t("per second")} onSave={(maxRequestsPerSecond) => setPentest({ maxRequestsPerSecond })} />
        </div>
      </section>
    </>
  );
}

/**
 * The row of the Updates card that says whether this copy's signature was checked, and by which key. A signature is checked
 * when an update is installed, so it says "Signed version" only for a copy that has a record of that, and otherwise says that
 * it has none. It says nothing while updates are off.
 */
export function UpdateSignature({ view }: { view: UpdateView | undefined }) {
  const line = signatureSummary(view);
  if (!line) return null;
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">{line.title}</span>
        <span className="settings-row-desc">{line.detail}</span>
        {line.key && <code className="settings-fingerprint">{line.key}</code>}
      </div>
    </div>
  );
}

/**
 * The installed version and whether its signature was checked, where updates would come from and which key signs them, and the
 * one thing OmniWarrant may do on its own, off until it is turned on. A copy with no update source or no key never asks anyone.
 */
function UpdatesCard({ settings, onChange }: { settings: SettingsView; onChange: (next: SettingsView) => void }) {
  const { view, target, error, checking } = useUpdate();
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => { void loadUpdate(); }, []);
  async function save(patch: { updateCheck?: boolean }) {
    setSaveError(null);
    try {
      const response = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify(patch) });
      onChange(response.settings);
      if (patch.updateCheck !== undefined) void loadUpdate();
    } catch (failure) { setSaveError(errorMessage(failure)); }
  }
  // The reason is a sentence the server wrote: it is translated before the status line is built from it.
  const { status, source, keys } = updateSummary(view && view.reason !== undefined ? { ...view, reason: tServer(view.reason) } : view, target);
  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("Updates")}</h2>
        </div>
      </div>
      <div className="settings-rows">
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">OmniWarrant {view?.current ?? ""}</span>
            <span className="settings-row-desc" role="status">
              {status}
            </span>
          </div>
          {(!view || view.configured) && (
            <div className="settings-row-control settings-update-actions">
              {view?.available && view.canInstall ? (
                <Button className="button primary" disabled={!!target} onClick={() => void installUpdate()}>
                  {target ? <Spinner size={12} /> : null}
                  {target ? t("Updating…") : t("Update to {version}", { version: view.latest ?? "" })}
                </Button>
              ) : (
                <Button className="button" disabled={checking || !view} onClick={() => void loadUpdate(true)}>
                  {checking ? <Spinner size={12} /> : <RefreshCw size={12} />}
                  {checking ? t("Checking…") : t("Check for updates")}
                </Button>
              )}
            </div>
          )}
        </div>
        <UpdateSignature view={view} />
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">{t("Update source")}</span>
            <span className="settings-row-desc">
              {view?.repository
                ? <>{tRich("Updates are downloaded from {source}, and only when you ask, or when you turn on automatic checks below.", { source: <code>{source}</code> })}</>
                : t("None. Without an update source OmniWarrant never asks anyone about updates.")}
            </span>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">{t("Release signing key")}</span>
            <span className="settings-row-desc">
              {keys.length
                ? t("An update is installed only when it is signed by one of these keys (SHA-256 fingerprints).")
                : t("None. Without a signing key an update cannot be verified, so none is installed.")}
            </span>
            {keys.map(fingerprint => <code key={fingerprint} className="settings-fingerprint">{fingerprint}</code>)}
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-title" htmlFor="settings-update-check">{t("Check for updates automatically")}</label>
            <span className="settings-row-desc">{t("Off unless you turn it on. When on, OmniWarrant asks the update source for the newest version a few times a day. Nothing about you or your work is sent.")}</span>
          </div>
          <Checkbox id="settings-update-check" checked={settings.updateCheck === true} disabled={!view?.configured} onCheckedChange={checked => void save({ updateCheck: checked })} />
        </div>
      </div>
      <ErrorBanner message={saveError ?? error ?? (view?.state === "idle" && view.error !== undefined ? tServer(view.error) : null)} />
    </section>
  );
}

/**
 * Whether the saved keys, test-account passwords and run traces are encrypted at rest. Turning it on is here; turning it off
 * and changing the key are `omniwarrant secrets`, which is said below, so that no click on a page can write secrets readable.
 */
function SecretsRow({ settings, onChange }: { settings: SettingsView; onChange: (settings: SettingsView) => void }) {
  const view = settings.secrets;
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!view) return null;
  const summary = secretsSummary(view);
  async function turnOn() {
    setWorking(true);
    setError(null);
    try {
      const result = await request<{ settings: SettingsView }>("/secrets/enable", { method: "POST", body: "{}" });
      onChange(result.settings);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setWorking(false);
    }
  }
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">{t("Saved secrets")}</span>
        <span className="settings-row-desc">{summary.detail}</span>
        {view.state !== "off" && <span className="settings-row-desc">{tRich("To change the key or turn this off, run {command} in a terminal.", { command: <code>omniwarrant secrets</code> })}</span>}
        {error && <span className="error-text" role="alert">{error}</span>}
      </div>
      {view.state === "off" ? (
        <div className="settings-row-control">
          <Button className="button" disabled={working} onClick={() => void turnOn()}>
            {working ? t("Encrypting…") : t("Encrypt saved secrets")}
          </Button>
        </div>
      ) : (
        <code className="settings-path">{summary.value}</code>
      )}
    </div>
  );
}

function WorkspaceTab({ settings, onChange }: { settings: SettingsView; onChange: (settings: SettingsView) => void }) {
  const [port, setPort] = useState(settings.port);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<number>();
  const [error, setError] = useState<string | null>(null);
  const runningPort = Number(window.location.port) || settings.port;
  const savedOrCurrent = saved ?? settings.port;
  const changed = port !== savedOrCurrent;
  const needsRestart = savedOrCurrent !== runningPort;

  async function savePort() {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError(t("Dashboard port must be a whole number between 1 and 65535."));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ port }) });
      setSaved(port);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="settings-card">
      <div className="settings-rows">
        <LanguageRow />
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">{t("Dashboard port")}</span>
            <span className="settings-row-desc">{t("Applies the next time you start the dashboard.")}</span>
          </div>
          <div className="settings-row-control">
            <NumberInput id="settings-port" aria-label={t("Dashboard port")} min={1} max={65535} value={port} onValueChange={setPort} required />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">{t("Storage directory")}</span>
            <span className="settings-row-desc">{t("Scans, findings and saved keys live here.")}</span>
          </div>
          <code className="settings-path">{settings.home}</code>
        </div>
        {settings.data && (
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">{t("Data version")}</span>
              <span className="settings-row-desc">{dataVersionSummary(settings.data).detail}</span>
            </div>
            <code className="settings-path">{dataVersionSummary(settings.data).value}</code>
          </div>
        )}
        <SecretsRow settings={settings} onChange={onChange} />
      </div>
      <ErrorBanner message={error} />
      <div className="settings-section-actions">
        {needsRestart ? (
          <span className="settings-restart" role="status">
            {t("Saved. Restart the dashboard for port {savedOrCurrent}.", { savedOrCurrent })}
            <a className="settings-restart-link" href={`http://127.0.0.1:${savedOrCurrent}/`} target="_blank" rel="noreferrer">{t("Open :{savedOrCurrent}", { savedOrCurrent })}</a>
          </span>
        ) : (
          <span className="muted" role="status">{t("The dashboard runs on port {runningPort}.", { runningPort })}</span>
        )}
        <Button className="button primary" disabled={saving || !changed} onClick={() => void savePort()}>
          {saving ? t("Saving…") : t("Save")}
        </Button>
      </div>
    </section>
  );
}

/**
 * What each pentest run keeps of its model requests, and the one choice about it: whether the record also counts the size of each part
 * of a request. The record is a file in the run's folder on this machine and the sizes are numbers only. It is on unless it is turned
 * off here (or with `omniwarrant config set contextSizes off`); the choice is saved at once and applies to the runs started or resumed
 * from then on.
 */
export function UsageRecordCard({ settings, onChange }: { settings: SettingsView; onChange: (next: SettingsView) => void }) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  async function save(contextSizes: boolean) {
    setSaving(true);
    setSaveError(null);
    try {
      const response = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ contextSizes }) });
      onChange(response.settings);
    } catch (failure) {
      setSaveError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("Model usage record")}</h2>
          <p>
            {t("Each pentest run keeps a record of the requests it made to its model: the tokens in, from the provider's cache and out, how long each took, what it cost where the price is known, and which part of the run asked. It is a file in the run's folder on this machine, and OmniWarrant never sends it anywhere.")}
          </p>
        </div>
      </div>
      <div className="settings-rows">
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-title" htmlFor="settings-context-sizes">{t("Count the size of each part of a request")}</label>
            <span className="settings-row-desc">
              {t("On unless you turn it off. The record also notes how many bytes the instructions, the tool definitions, the earlier turns and the command output of each request were, which a run's Cost tab shows under What a request carries. They are numbers only, never the text. Turning this off applies to runs started or resumed from now on; what a run has already recorded stays.")}
            </span>
          </div>
          <Checkbox id="settings-context-sizes" checked={settings.contextSizes !== false} disabled={saving} onCheckedChange={(checked) => void save(checked)} />
        </div>
      </div>
      <ErrorBanner message={saveError} />
    </section>
  );
}
