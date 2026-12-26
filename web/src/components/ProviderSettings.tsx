import { acceptedEffort, effortsFor } from "../../../src/shared/efforts";
import { EFFORT_LABELS } from "../effort-labels";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import {
  canRunPentests,
  customKeyName,
  customRef,
  customRefId,
  endpointAddress,
  isCustomRef,
  providerDefinitions,
  providerLabel,
  type CustomEndpoint,
  type ProviderModel,
  type ProviderRef,
  type ProviderAccount,
  type ProviderStatus,
} from "../../../src/shared/providers";
import { canSetContext } from "../../../src/shared/context";
import type { ProviderHealthMap } from "../../../src/shared/fallback";
import { healthBadge, healthLine, healthOf } from "../provider-fallback";
import { ProviderFallback } from "./ProviderFallback";
import { isPricedProvider } from "../../../src/shared/prices";
import { Button } from "./controls/Button";
import { Select } from "./controls/Select";
import { ModelPriceEditor } from "./ModelPrice";
import { ProviderContext, type ContextChange } from "./ProviderContext";
import { ProviderCredentials } from "./ProviderCredentials";
import { ProviderTest, ProviderTestBadge } from "./ProviderTest";
import { CustomEndpointDialog } from "./CustomEndpointSettings";
import { BrandMark, ProviderIcon } from "./provider-icons";
import { SubscriptionAccounts } from "./SubscriptionAccounts";
import { ChevronDown, Plus } from "./icons";
import { Input } from "./controls/Input";
import { ErrorBanner, SearchField } from "./ui";
import { ProviderGroupHead, providerSectionTitle } from "./ProviderGroupHead";
import { msg, t, tServer } from "../i18n";
import { errorMessage, request } from "../api";
import { canTestProvider } from "../../../src/shared/provider-test";
import { forgetProviderTests } from "../provider-test";
import { PROVIDER_PRESETS, normalizeUrl, presetForUrl, type ProviderPreset } from "../provider-presets";
import { sectionProviders, type ProviderRowInfo, type ProviderSection } from "../provider-search";

export type ModelLists = Partial<Record<ProviderRef, { models?: ProviderModel[]; error?: string }>>;

/** The fixed providers, in display order. Custom endpoints follow, one row each. */
const BASE_ORDER: ProviderRef[] = ["claude-code", "codex", "anthropic", "openai", "morph"];

/** The two groups, in the order they are shown: the accounts first. Which group a provider is in is decided by providerSection. */
const SECTIONS: readonly ProviderSection[] = ["subscription", "key"];

/** A row of the list: a provider that is set up (or built in), a hosted preset not set up yet, or the row that adds a custom endpoint. */
type Entry =
  | { kind: "ref"; ref: ProviderRef; brand?: string; presetLabel?: string }
  | { kind: "preset"; preset: ProviderPreset }
  | { kind: "add" };

/** The model a provider runs: its saved model, else the first model it lists. */
export function providerModel(settings: SettingsView, lists: ModelLists, ref: ProviderRef): string | undefined {
  return settings.models?.[ref] ?? (ref === settings.provider ? settings.model : undefined) ?? lists[ref]?.models?.[0]?.id;
}

/** The name of the row that adds an endpoint of the person's own. */
const ADD_ENDPOINT = msg("Add custom endpoint");

const displayName = (ref: ProviderRef, settings: SettingsView) => providerLabel(ref, settings.customEndpoints);
const baseLabel = (ref: ProviderRef) => (providerDefinitions as Record<string, { label: string }>)[ref]?.label ?? "the provider";

/** The name other tools (OpenCode) give the same thing as Claude Code: the person's installed `claude` and its login. A product name, never translated. */
const CLAUDE_AGENT = "Claude Agent";

/** Why a provider can't be used yet, and how to set it up. */
function setupHint(ref: ProviderRef, detail?: string): string {
  if (ref === "openai" || ref === "anthropic" || ref === "morph") return t("Add your {name} API key to use it.", { name: baseLabel(ref).replace(" API", "") });
  if (ref === "codex") return detail !== undefined ? tServer(detail) : t("Install Codex and run codex login.");
  if (ref === "claude-code") return detail !== undefined ? tServer(detail) : t("Install Claude Code and sign in with claude.");
  return detail !== undefined ? tServer(detail) : t("Add the endpoint's API key to use it.");
}

/** Who the provider is used as: a signed-in program's account and plan, or that a key is saved. A key has no account to show. */
export function accountLine(account: ProviderAccount | undefined, status: ProviderStatus | undefined): string | undefined {
  const email = account?.email;
  const plan = account?.plan && account.plan.charAt(0).toUpperCase() + account.plan.slice(1);
  if (email && plan) return t("Signed in as {email} · {plan} plan", { email, plan });
  if (email) return t("Signed in as {email}", { email });
  if (plan) return t("{plan} plan", { plan });
  return account?.keySaved || status?.savedKeyConfigured ? t("Key saved") : undefined;
}

function describe(ref: ProviderRef): string {
  const description = (providerDefinitions as Record<string, { description: string }>)[ref]?.description;
  return description !== undefined ? t(description) : t("An OpenAI-compatible endpoint.");
}

/** The server's line about a connected provider. An endpoint's ("name at address") is too short for `tServer` to find again, so it is rebuilt. */
function statusLine(detail: string, endpoint: CustomEndpoint | undefined): string {
  if (endpoint) {
    const vars = { name: endpoint.name, address: endpointAddress(endpoint.baseUrl) };
    if (detail === `${vars.name} at ${vars.address}`) return t("{name} at {address}", vars);
  }
  return tServer(detail);
}

/**
 * Settings · Provider: every provider as a collapsed row showing its status and
 * a chevron, in two lists: Subscription (Claude Code and Codex, which sign in
 * with the person's own account) and API keys (all the others). Expanding a row
 * reveals its controls (model, make default, connect / edit / remove). Custom
 * OpenAI-compatible endpoints get a row each, plus an "Add custom endpoint" row.
 * A search above the lists keeps the rows whose name matches; it never changes
 * which row is open.
 */
export function ProviderSettings({
  settings,
  lists,
  accounts,
  disabled,
  onDefault,
  onModel,
  onReasoning,
  onContext,
  onFallback,
  health,
  onMetadata,
  onRefresh,
  priceFocus,
}: {
  settings: SettingsView;
  lists: ModelLists;
  disabled: boolean;
  /** Who the signed-in programs are signed in as. */
  accounts?: readonly ProviderAccount[];
  /** The provider a new pentest starts with as its fallback ("" for none). Without it the menu is not shown. */
  onFallback?: (value: string) => void;
  /** What the engine's circuit breaker left each provider as in the last pentest run that used it. */
  health?: ProviderHealthMap;
  onDefault: (ref: ProviderRef) => void;
  onModel: (ref: ProviderRef, model: string) => void;
  /** Reasoning effort for the default model; "" is the model's own default. */
  onReasoning?: (effort: string) => void;
  /** A change to the context window or the compaction of a provider that can run pentests. */
  onContext?: (ref: ProviderRef, change: ContextChange) => void;
  onMetadata: (settings: SettingsView) => void;
  /** Ask the programs again, after an install or a sign-in. */
  onRefresh?: () => void;
  /** A link to a model's price ("Cost unknown" on a run): opens this provider's row on that model's price. */
  priceFocus?: { provider: string; model?: string };
}) {
  const [expanded, setExpanded] = useState<string | null>(priceFocus?.provider ?? null);
  const [query, setQuery] = useState("");
  // A link to a model's price opens its row; a search typed before would hide it.
  useEffect(() => { if (priceFocus) { setQuery(""); setExpanded(priceFocus.provider); } }, [priceFocus?.provider, priceFocus?.model]);
  const endpoints = settings.customEndpoints ?? [];
  // Built-in providers, then the hosted presets (a preset with a saved endpoint
  // shows as that endpoint, with its brand mark), then other custom endpoints.
  const entries: Entry[] = [
    ...BASE_ORDER.map((ref) => ({ kind: "ref" as const, ref })),
    ...PROVIDER_PRESETS.map((preset) => {
      const saved = endpoints.find((endpoint) => normalizeUrl(endpoint.baseUrl) === normalizeUrl(preset.baseUrl));
      return saved ? { kind: "ref" as const, ref: customRef(saved.id), brand: preset.brand, presetLabel: preset.label } : { kind: "preset" as const, preset };
    }),
    ...endpoints.filter((endpoint) => !presetForUrl(endpoint.baseUrl)).map((endpoint) => ({ kind: "ref" as const, ref: customRef(endpoint.id) })),
    { kind: "add" as const },
  ];
  // What a search can find a row by, and which group its reference puts it in. A preset (saved or not) and a custom endpoint are
  // `custom:<id>` references, so none of them can land in Subscription.
  const infoOf = (entry: Entry): ProviderRowInfo => {
    if (entry.kind === "preset") return { ref: customRef(entry.preset.key), names: [entry.preset.label] };
    // Found by its name in the page's language and in English.
    if (entry.kind === "add") return { ref: customRef("new"), names: [t(ADD_ENDPOINT), ADD_ENDPOINT] };
    return { ref: entry.ref, names: [displayName(entry.ref, settings), ...(entry.ref === "claude-code" ? [CLAUDE_AGENT] : []), ...(entry.presetLabel ? [entry.presetLabel] : [])] };
  };
  const sections = sectionProviders(entries, query, infoOf);

  const renderRows = (list: Entry[]) => (
    <>
      {list.map((entry) => {
        if (entry.kind === "add") {
          return (
            <li key="add" className="provider-row provider-row-add">
              <button type="button" className="provider-row-head" aria-expanded={expanded === "new"} onClick={() => setExpanded(expanded === "new" ? null : "new")}>
                <span className="provider-tile provider-tile-add">
                  <Plus size={14} aria-hidden="true" />
                </span>
                <span className="provider-text">
                  <span className="provider-name">{t(ADD_ENDPOINT)}</span>
                </span>
                <span className="provider-row-status">{t("Any OpenAI-compatible API")}</span>
                <ChevronDown size={15} className="provider-row-chevron" />
              </button>
              {expanded === "new" && (
                <div className="provider-row-body">
                  <CustomEndpointDialog settings={settings} disabled={disabled} onMetadata={(next) => { onMetadata(next); setExpanded(null); }} inline />
                </div>
              )}
            </li>
          );
        }
        if (entry.kind === "preset") {
          const key = `preset:${entry.preset.key}`;
          return (
            <PresetRow
              key={key}
              preset={entry.preset}
              settings={settings}
              open={expanded === key}
              disabled={disabled}
              onToggle={() => setExpanded(expanded === key ? null : key)}
              onConnected={(next) => { onMetadata(next); }}
            />
          );
        }
        const { ref, brand } = entry;
        const status = settings.providers.find((item) => item.id === ref);
        const ready = !!status?.ready;
        const isDefault = settings.provider === ref && ready;
        const account = accountLine(accounts?.find((item) => item.id === ref), status);
        const model = providerModel(settings, lists, ref);
        const open = expanded === ref;
        const endpoint = isCustomRef(ref) ? settings.customEndpoints?.find((e) => e.id === customRefId(ref)) : undefined;
        const seen = healthOf(health, ref);
        const badge = seen ? healthBadge(seen) : undefined;
        // The price of the chosen model; a link from a run ("Cost unknown") names its own model, and leads here even when the provider
        // has no key now (the run was made with one).
        const linked = priceFocus?.provider === ref;
        const priceModel = linked && priceFocus.model ? priceFocus.model : ready ? model : undefined;
        return (
          <li key={ref} className="provider-row" data-ready={ready ? "true" : "false"} data-open={open ? "true" : "false"}>
            <button
              type="button"
              className="provider-row-head"
              aria-expanded={open}
              onClick={() => setExpanded(open ? null : ref)}
            >
              <span className="provider-tile">
                {brand ? <BrandMark brand={brand} size={16} aria-hidden="true" /> : <ProviderIcon provider={ref} size={16} aria-hidden="true" />}
              </span>
              <span className="provider-text">
                <span className="provider-name">
                  {displayName(ref, settings)}
                  {ref === "claude-code" && <span className="provider-badge">{CLAUDE_AGENT}</span>}
                  {canRunPentests(ref) && <span className="provider-badge" title={t("This provider can run pentests")}>{t("Pentests")}</span>}
                  {isDefault && <span className="provider-default">{t("Default")}</span>}
                </span>
                {ready && account && <span className="provider-account">{account}</span>}
              </span>
              <span className="provider-row-status">
                {ready && badge && <span className={`provider-test-badge provider-test-${badge.tone}`} title={badge.title}>{badge.label}</span>}
                {ready && canTestProvider(ref) && <ProviderTestBadge provider={ref} model={model} />}
                {ready ? (model ? <ModelLabel model={model} lists={lists} refId={ref} /> : t("Configured")) : t("Not configured")}
              </span>
              <ChevronDown size={15} className="provider-row-chevron" />
            </button>
            {open && (
              <div className="provider-row-body">
                <p className="provider-status">
                  {ready
                    ? (endpoint && lists[ref]?.error ? `${endpoint.baseUrl} · ${lists[ref]!.error}` : lists[ref]?.error ?? (status?.detail !== undefined ? statusLine(status.detail, endpoint) : describe(ref)))
                    : setupHint(ref, status?.detail)}
                </p>
                {/* The sign-in and its accounts come first: adding one is not looked for under the model's settings. */}
                {(ref === "claude-code" || ref === "codex") && <SubscriptionAccounts id={ref} ready={ready} disabled={disabled} onSignedIn={onRefresh} />}
                {ready && (
                  <label className="provider-field">
                    <span className="provider-field-label">{t("Model")}</span>
                    <ProviderModelControl refId={ref} ready={ready} model={model} lists={lists} disabled={disabled} onModel={onModel} settings={settings} />
                  </label>
                )}
                {priceModel && isPricedProvider(ref) && (
                  <ModelPriceEditor provider={ref} model={priceModel} focused={linked} onSaved={onMetadata} />
                )}
                {isDefault && onReasoning && (effortsFor(ref, model ?? "", settings.customEndpoints).length ? (
                  <label className="provider-field">
                    <span className="provider-field-label">{t("Reasoning effort")}</span>
                    <Select
                      aria-label={t("Reasoning effort")}
                      value={acceptedEffort(ref, model ?? "", settings.reasoning, settings.customEndpoints) ?? ""}
                      disabled={disabled}
                      onValueChange={onReasoning}
                      options={[{ value: "", label: t("Model default") }, ...effortsFor(ref, model ?? "", settings.customEndpoints).map((value) => ({ value, label: EFFORT_LABELS[value] }))]}
                    />
                  </label>
                ) : model && <p className="provider-field-hint">{t("This model has no reasoning effort setting.")}</p>)}
                {ready && onContext && canSetContext(ref) && (
                  <ProviderContext refId={ref} settings={settings} model={lists[ref]?.models?.find((item) => item.id === model)} disabled={disabled} onChange={(change) => onContext(ref, change)} />
                )}
                {ready && seen && <p className="provider-field-hint provider-health-line">{healthLine(seen)}</p>}
                {ready && canTestProvider(ref) && <ProviderTest provider={ref} model={model} disabled={disabled} />}
                <div className="provider-row-actions">
                  {ready && !isDefault && model && (
                    <Button className="button" disabled={disabled} onClick={() => onDefault(ref)}>
                      {t("Make default")}
                    </Button>
                  )}
                  {isCustomRef(ref) ? (
                    <CustomEndpointDialog settings={settings} endpointId={customRefId(ref)} status={status} disabled={disabled} onMetadata={(next) => { forgetProviderTests(ref); onMetadata(next); }} />
                  ) : (
                    <ProviderCredentials provider={ref} status={status} disabled={disabled} onMetadata={(next) => { forgetProviderTests(ref); onMetadata(next); }} />
                  )}
                </div>
              </div>
            )}
          </li>
        );
      })}
    </>
  );

  return (
    <>
    {onFallback && <ProviderFallback settings={settings} health={health} disabled={disabled} onChange={onFallback} />}
    <div className="provider-search">
      <SearchField value={query} onChange={setQuery} placeholder={t("Find a provider")} />
    </div>
    {sections.noMatch && <p className="scan-note provider-note" role="status">{t("No provider matches that name.")}</p>}
    {SECTIONS.filter((section) => sections[section].length > 0).map((section) => (
      <section key={section} className="provider-section">
        <ProviderGroupHead section={section} />
        <ul className="provider-list" aria-label={providerSectionTitle(section)}>
          {renderRows(sections[section])}
        </ul>
      </section>
    ))}
    </>
  );
}

/**
 * A hosted provider that isn't set up yet (OpenRouter, Groq, ...): add its API
 * key and it is saved as a custom endpoint at the provider's URL, the same way
 * first-run setup does. The key is checked with the provider before it's kept.
 */
function PresetRow({ preset, settings, open, disabled, onToggle, onConnected }: {
  preset: ProviderPreset;
  settings: SettingsView;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  onConnected: (settings: SettingsView) => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function connect(event: FormEvent) {
    event.preventDefault();
    if (!key.trim()) { setError(t("Enter your {name} API key.", { name: preset.label })); return; }
    setBusy(true);
    setError(null);
    const id = crypto.randomUUID();
    const endpoint = { id, name: preset.label, baseUrl: preset.baseUrl, api: "chat_completions" as const, auth: "bearer" as const, header: "" };
    try {
      const added = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ customEndpoints: [...(settings.customEndpoints ?? []), endpoint] }) });
      try {
        const saved = await request<SettingsResponse>(`/providers/${customKeyName(id)}/credentials`, { method: "POST", body: JSON.stringify({ key: key.trim() }) });
        setKey("");
        onConnected(saved.settings);
      } catch (failure) {
        // The provider refused the key: don't leave an endpoint without one behind.
        const removed = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ customEndpoints: (added.settings.customEndpoints ?? []).filter((item) => item.id !== id) }) }).catch(() => undefined);
        if (removed) onConnected(removed.settings);
        throw failure;
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="provider-row" data-ready="false" data-open={open ? "true" : "false"}>
      <button type="button" className="provider-row-head" aria-expanded={open} onClick={onToggle}>
        <span className="provider-tile">
          <BrandMark brand={preset.brand} size={16} aria-hidden="true" />
        </span>
        <span className="provider-text">
          <span className="provider-name">{preset.label}</span>
        </span>
        <span className="provider-row-status">{t("Not configured")}</span>
        <ChevronDown size={15} className="provider-row-chevron" />
      </button>
      {open && (
        <form className="provider-row-body" onSubmit={(event) => void connect(event)}>
          <p className="provider-status">{t("Add your {name} API key to use its models. It is checked with {name} before it is saved.", { name: preset.label })}</p>
          <label className="provider-field">
            <span className="provider-field-label">{t("API key")}</span>
            <Input type="password" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="new-password" spellCheck={false} maxLength={8192} placeholder={t("{name} API key", { name: preset.label })} disabled={busy || disabled} />
          </label>
          <ErrorBanner message={error} />
          <div className="provider-row-actions">
            <Button type="submit" className="button primary" disabled={busy || disabled || !key.trim()}>
              {busy ? t("Connecting…") : t("Connect")}
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

function ModelLabel({ model, lists, refId }: { model: string; lists: ModelLists; refId: ProviderRef }) {
  const label = lists[refId]?.models?.find((item) => item.id === model)?.label;
  return <span className="provider-row-model">{label && label !== model ? label : model}</span>;
}

function ProviderModelControl({
  refId,
  ready,
  model,
  lists,
  disabled,
  onModel,
  settings,
}: {
  refId: ProviderRef;
  ready: boolean;
  model?: string;
  lists: ModelLists;
  disabled: boolean;
  onModel: (ref: ProviderRef, model: string) => void;
  settings: SettingsView;
}): ReactNode {
  if (!ready) return null;
  const list = lists[refId];
  const options = [...(list?.models ?? [])];
  if (model && !options.some((option) => option.id === model)) options.unshift({ id: model, label: model });
  // A custom endpoint that cannot list its models: type the model ID.
  if (isCustomRef(refId) && list?.error) {
    return (
      <input
        key={model ?? ""}
        className="input provider-model provider-model-input"
        aria-label={t("{name} model ID", { name: displayName(refId, settings) })}
        placeholder={t("Model ID")}
        defaultValue={model ?? ""}
        spellCheck={false}
        disabled={disabled}
        onBlur={(event) => { const value = event.target.value.trim(); if (value && value !== model) onModel(refId, value); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
      />
    );
  }
  if (options.length === 0) return list?.error ? null : <span className="provider-loading">{t("Loading models…")}</span>;
  return (
    <Select
      className="provider-model"
      aria-label={t("{name} model", { name: displayName(refId, settings) })}
      value={model ?? ""}
      onValueChange={(value) => onModel(refId, value)}
      options={options.map((option) => ({ value: option.id, label: option.label, detail: option.label === option.id ? undefined : option.id }))}
      disabled={disabled}
    />
  );
}

export { displayName as providerDisplayName };
