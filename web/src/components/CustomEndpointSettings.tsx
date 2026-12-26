import { useState, type FormEvent } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import { customEndpointSchema, customKeyName, customRef, type CustomEndpoint, type ProviderStatus } from "../../../src/shared/providers";
import type { ModelPrice } from "../../../src/shared/prices";
import { errorMessage, request } from "../api";
import { EMPTY_PRICE_DRAFT, NO_PRICE_PROTECTION, draftFromEntry, isBlankDraft, ownEntry, parsePriceDraft, sameDraft, withEnteredPrice, type PriceDraft } from "../model-prices";
import { Button, Dialog, DialogTitle, Input, Select } from "./controls";
import { PriceFields } from "./ModelPrice";
import { X } from "./icons";
import { ErrorBanner } from "./ui";
import { msg, t } from "../i18n";

/** The checker's own words for a field that is empty, too long or not an address, listed here so the dictionaries have them. */
export const FIELD_CHECK_SENTENCES: readonly string[] = [
  msg("Invalid URL"),
  msg("Too small: expected string to have >=1 characters"),
  msg("Too big: expected string to have <=60 characters"),
  msg("Too big: expected string to have <=100 characters"),
  msg("Too big: expected string to have <=2048 characters"),
];

type Draft = Omit<CustomEndpoint, "id">;
const EMPTY: Draft = { name: "", baseUrl: "", api: "chat_completions", auth: "bearer", header: "" };

/**
 * Add a new custom endpoint, or edit/remove an existing one. An endpoint is
 * part of `settings.customEndpoints`; its API key is saved under `custom:<id>`.
 * `inline` renders the form directly (for the "Add" row); otherwise a dialog.
 */
export function CustomEndpointDialog({
  settings,
  endpointId,
  status,
  disabled,
  onMetadata,
  inline = false,
}: {
  settings: SettingsView;
  endpointId?: string;
  status?: ProviderStatus;
  disabled?: boolean;
  onMetadata: (settings: SettingsView) => void;
  inline?: boolean;
}) {
  const existing = endpointId ? settings.customEndpoints?.find((e) => e.id === endpointId) : undefined;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(existing ?? EMPTY);
  // The price for every model of this endpoint (a model's own price, set under it in Settings, comes first).
  const savedPrice = existing ? ownEntry(settings.modelPrices, customRef(existing.id), null) : undefined;
  const [priceDraft, setPriceDraft] = useState<PriceDraft>(draftFromEntry(savedPrice));
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasKey = !!status?.savedKeyConfigured;

  function show() {
    setDraft(existing ?? EMPTY);
    setPriceDraft(draftFromEntry(savedPrice));
    setKey("");
    setError(null);
    setOpen(true);
  }

  async function patchSettings(customEndpoints: CustomEndpoint[], extra: Record<string, unknown> = {}) {
    return request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ customEndpoints, ...extra }) });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    const id = existing?.id ?? crypto.randomUUID();
    const parsed = customEndpointSchema.safeParse({ ...draft, id, header: draft.auth === "header" ? draft.header : "" });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue ? t(issue.message) : t("Check the endpoint settings."));
      return;
    }
    if (parsed.data.auth !== "none" && !key.trim() && !hasKey) {
      setError(t("Enter the API key for this endpoint."));
      return;
    }
    // Blank boxes mean no price for the endpoint; boxes that were typed in must be a price.
    const typed = isBlankDraft(priceDraft) ? null : parsePriceDraft(priceDraft);
    if (typed && !typed.ok) {
      setError(typed.error);
      return;
    }
    const priceChanged = !sameDraft(priceDraft, draftFromEntry(savedPrice));
    setBusy(true);
    setError(null);
    try {
      const endpoints = settings.customEndpoints ?? [];
      const next = existing ? endpoints.map((e) => (e.id === id ? parsed.data : e)) : [...endpoints, parsed.data];
      // The price list is read again first, so a price set elsewhere for one of this endpoint's models is kept.
      let modelPrices: ModelPrice[] | undefined;
      if (priceChanged) {
        const fresh = await request<SettingsResponse>("/settings");
        modelPrices = withEnteredPrice(fresh.settings.modelPrices, customRef(id), null, typed?.ok ? typed.price : null);
      }
      let result = await patchSettings(next, modelPrices ? { modelPrices } : {});
      const slot = customKeyName(id);
      if (parsed.data.auth !== "none" && key.trim()) {
        result = await request<SettingsResponse>(`/providers/${slot}/credentials`, { method: "POST", body: JSON.stringify({ key: key.trim() }) });
      } else if (parsed.data.auth === "none" && hasKey) {
        result = await request<SettingsResponse>(`/providers/${slot}/credentials`, { method: "DELETE", body: "{}" });
      }
      onMetadata(result.settings);
      setOpen(false);
      if (inline) { setDraft(EMPTY); setPriceDraft(EMPTY_PRICE_DRAFT); setKey(""); }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setBusy(true);
    setError(null);
    try {
      const endpoints = (settings.customEndpoints ?? []).filter((e) => e.id !== existing.id);
      // A removed endpoint cannot stay the default provider.
      const wasDefault = settings.provider === `custom:${existing.id}`;
      let result = await patchSettings(endpoints, wasDefault ? { provider: "openai" } : {});
      if (hasKey) result = await request<SettingsResponse>(`/providers/${customKeyName(existing.id)}/credentials`, { method: "DELETE", body: "{}" });
      onMetadata(result.settings);
      setOpen(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof Draft>(name: K, value: Draft[K]) => setDraft((current) => ({ ...current, [name]: value }));

  const form = (
    <form noValidate className="custom-endpoint-form" onSubmit={submit}>
      <label className="field">
        <span>{t("Name")}</span>
        <Input value={draft.name} onChange={(event) => set("name", event.target.value)} placeholder={t("Company gateway")} maxLength={60} disabled={busy} />
      </label>
      <label className="field">
        <span>{t("Base URL")}</span>
        <Input value={draft.baseUrl} onChange={(event) => set("baseUrl", event.target.value)} placeholder="https://gateway.example.com/v1" spellCheck={false} inputMode="url" disabled={busy} />
        <small>{t("The URL before /chat/completions or /responses, usually ending in /v1.")}</small>
      </label>
      <div className="field-grid">
        <div className="field">
          <span className="field-label">API</span>
          <Select
            aria-label="API"
            value={draft.api}
            onValueChange={(value) => set("api", value as Draft["api"])}
            options={[
              { value: "chat_completions", label: "Chat Completions" },
              { value: "responses", label: "Responses" },
            ]}
            disabled={busy}
          />
        </div>
        <div className="field">
          <span className="field-label">{t("Authentication")}</span>
          <Select
            aria-label={t("Authentication")}
            value={draft.auth}
            onValueChange={(value) => set("auth", value as Draft["auth"])}
            options={[
              { value: "bearer", label: t("API key (Bearer)") },
              { value: "header", label: t("API key in a header") },
              { value: "none", label: t("None@@auth") },
            ]}
            disabled={busy}
          />
        </div>
      </div>
      {draft.auth === "header" && (
        <label className="field">
          <span>{t("Header name")}</span>
          <Input value={draft.header} onChange={(event) => set("header", event.target.value)} placeholder="api-key" spellCheck={false} disabled={busy} />
        </label>
      )}
      {draft.auth !== "none" && (
        <label className="field">
          <span>{t("API key")}</span>
          <Input
            type="password"
            // An API key, not a login: keep password managers from offering to fill or save it.
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            data-form-type="other"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            autoComplete="new-password"
            spellCheck={false}
            maxLength={8192}
            placeholder={hasKey ? t("Saved. Enter a new key to replace it.") : t("Enter the API key")}
            disabled={busy}
          />
          <small>{t("Saved on this machine in the workspace's credentials.json file with owner-only permissions.")}</small>
        </label>
      )}
      <div className="field">
        <span className="field-label">{t("Price for every model (optional)")}</span>
        <PriceFields draft={priceDraft} onChange={setPriceDraft} disabled={busy} />
        <small>
          {t("USD per million tokens. Without a price OmniWarrant cannot estimate what a pentest costs.")} {NO_PRICE_PROTECTION}{" "}
          {t("A price set for one model under Settings, Provider replaces this one for that model.")}
        </small>
      </div>
      <ErrorBanner message={error} />
      <div className="custom-endpoint-actions">
        {existing && (
          <Button className="button tone-danger-text" disabled={busy} onClick={() => void remove()}>
            {t("Remove")}
          </Button>
        )}
        <span className="dialog-footer-spacer" />
        {!inline && (
          <Button className="button" disabled={busy} onClick={() => setOpen(false)}>
            {t("Cancel")}
          </Button>
        )}
        <Button type="submit" className="button primary" disabled={busy}>
          {busy ? t("Saving…") : existing ? t("Save changes") : t("Add endpoint")}
        </Button>
      </div>
    </form>
  );

  if (inline) {
    return (
      <>
        <p className="provider-status">
          {t("Any OpenAI-compatible API: a gateway such as OpenRouter or LiteLLM, a cloud deployment, or a model server on this machine (vLLM, Ollama, LM Studio).")}
        </p>
        {form}
      </>
    );
  }

  return (
    <>
      <Button className="button" disabled={disabled || busy} onClick={show}>
        {t("Edit")}
      </Button>
      {open && (
        <Dialog open onOpenChange={(next) => { if (!next && !busy) setOpen(false); }} dismissible={!busy}>
          <div className="dialog-header">
            <DialogTitle>{existing ? t("Edit {name}", { name: existing.name }) : t("Custom endpoint")}</DialogTitle>
            <Button className="icon-button" aria-label={t("Close")} disabled={busy} onClick={() => setOpen(false)}>
              <X size={17} />
            </Button>
          </div>
          <div className="dialog-body">{form}</div>
        </Dialog>
      )}
    </>
  );
}
