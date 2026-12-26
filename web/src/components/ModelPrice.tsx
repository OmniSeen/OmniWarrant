import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import type { PentestRun } from "../../../src/shared/pentest";
import { isPricedProvider, type ModelPrice, type PriceNumbers, type PriceView, type ProviderPriceResponse } from "../../../src/shared/prices";
import { errorMessage, request } from "../api";
import {
  EMPTY_PRICE_DRAFT, ESTIMATE_NOTE, PRICE_CHANGED_NOTE, PRICE_FIELDS, UNKNOWN_PRICE_NOTE, draftFromEntry, isBlankDraft, ownEntry, parsePriceDraft, perThousandNote, priceLabel,
  priceSettingsHref, priceSummary, sameDraft, shownFigure, usedPriceNote, warningText, withEnteredPrice, type PriceDraft, type PriceInput,
} from "../model-prices";
import { t } from "../i18n";
import { tRich } from "../i18n/rich";
import { Button } from "./controls/Button";
import { Input } from "./controls/Input";
import { ErrorBanner } from "./ui";
import "./model-price.css";

/** Where a model's price comes from, as a pill: entered, published, built in or unknown, with the date when there is one. */
export function PriceBadge({ view }: { view: PriceView | undefined }) {
  const label = priceLabel(view);
  return <span className={`price-pill price-pill-${label.tone}`} title={label.detail}>{label.text}</span>;
}

/**
 * What a run's cost was estimated at, or why there is none: under the run's figures. A run with no price says what protects it
 * instead, and links to where the price is set.
 */
export function RunCostNote({ run }: { run: Pick<PentestRun, "costUnknown" | "price" | "priceChanged" | "model" | "providerRef"> }) {
  if (run.costUnknown) {
    return (
      <p className="price-note price-note-warn">
        {UNKNOWN_PRICE_NOTE} <a href={priceSettingsHref(run.providerRef, run.model)}>{t("Set a price for {model}", { model: run.model })}</a>.
      </p>
    );
  }
  const used = usedPriceNote(run.price);
  return <p className="price-note">{used ? `${used} ` : ""}{run.priceChanged ? `${PRICE_CHANGED_NOTE} ` : ""}{ESTIMATE_NOTE}</p>;
}

/**
 * The four boxes of a price (input, cached input, output, cache write), in USD per million tokens. `known` is the price this one
 * would replace; it shows in the boxes as a hint.
 */
export function PriceFields({ draft, onChange, onEnter, disabled, known }: {
  draft: PriceDraft;
  onChange: (next: PriceDraft) => void;
  onEnter?: () => void;
  disabled?: boolean;
  known?: PriceNumbers | undefined;
}) {
  return (
    <div className="price-grid">
      {PRICE_FIELDS.map(({ key, label, hint, required }) => (
        <label key={key} className="price-field" title={hint}>
          <span className="price-field-label">{required ? label : t("{label} (optional)", { label })}</span>
          <Input
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            maxLength={12}
            aria-label={t("{label} price, USD per million tokens", { label })}
            value={draft[key]}
            placeholder={known ? shownFigure(known[key]) : ""}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, [key]: event.target.value })}
            onKeyDown={onEnter ? (event: KeyboardEvent) => { if (event.key === "Enter") { event.preventDefault(); onEnter(); } } : undefined}
          />
        </label>
      ))}
    </div>
  );
}

/** What the server says a model costs, and the price entered for exactly this model (not the endpoint's), loaded again when `version` changes. */
function usePrice(provider: string, model: string, version: number) {
  const [loaded, setLoaded] = useState<{ view?: PriceView; entered?: ModelPrice; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    setLoaded({});
    void Promise.all([
      request<ProviderPriceResponse>(`/providers/${provider}/price?model=${encodeURIComponent(model)}`, { signal: controller.signal }),
      request<SettingsResponse>("/settings", { signal: controller.signal }),
    ])
      .then(([price, settings]) => {
        if (controller.signal.aborted) return;
        const entered = ownEntry(settings.settings.modelPrices, provider, model);
        setLoaded({ view: price.price, ...(entered ? { entered } : {}) });
      })
      .catch((failure) => { if (!controller.signal.aborted) setLoaded({ error: errorMessage(failure) }); });
    return () => controller.abort();
  }, [provider, model, version]);
  return loaded;
}

/**
 * One model's price: the pill that says where it comes from, the figures, and the four boxes to enter or change it. A price
 * entered here replaces any other for this model; without one the cost cannot be estimated. `compact` keeps the boxes folded
 * away until asked for (the Model step of a new pentest).
 */
export function ModelPriceEditor(props: { provider: string; model: string; onSaved?: (settings: SettingsView) => void; compact?: boolean; focused?: boolean }) {
  if (!isPricedProvider(props.provider) || !props.model.trim()) return null;
  return <PriceEditorBody {...props} />;
}

function PriceEditorBody({ provider, model, onSaved, compact = false, focused = false }: { provider: string; model: string; onSaved?: (settings: SettingsView) => void; compact?: boolean; focused?: boolean }) {
  const [version, setVersion] = useState(0);
  const loaded = usePrice(provider, model, version);
  const [draft, setDraft] = useState<PriceDraft>(EMPTY_PRICE_DRAFT);
  const [open, setOpen] = useState(!compact);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const saving = useRef(false);
  const root = useRef<HTMLDivElement>(null);

  // The boxes start from the price saved for this model; a model that has none of its own starts blank.
  useEffect(() => { setDraft(draftFromEntry(loaded.entered)); setError(null); }, [loaded.entered, provider, model]);
  useEffect(() => { if (focused && loaded.view) root.current?.scrollIntoView?.({ block: "nearest" }); }, [focused, loaded.view]);

  const view = loaded.view;
  const parsed = parsePriceDraft(draft);
  const dirty = !sameDraft(draft, draftFromEntry(loaded.entered));
  const known = view?.source === "entered" ? view.replaces?.prices : view?.prices;
  const unknown = view?.source === "unknown";
  const slip = parsed.ok ? perThousandNote(parsed.price) : undefined;

  /** Saves the whole list with this model's price set, or (with null) removed: read fresh first, so another tab's prices are kept. */
  async function save(price: PriceInput | null) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const current = await request<SettingsResponse>("/settings");
      const modelPrices = withEnteredPrice(current.settings.modelPrices, provider, model, price);
      const result = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ modelPrices }) });
      onSaved?.(result.settings);
      setVersion((value) => value + 1);
      setDone(price ? t("Price saved.") : t("Your price was removed."));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const submit = () => { if (parsed.ok && dirty) void save(parsed.price); };

  return (
    <div className="price-editor" ref={root} data-focused={focused ? "true" : undefined}>
      <div className="price-head">
        <span className="price-title">{tRich("Price for {model}", { model: <code>{model}</code> })}</span>
        <PriceBadge view={view} />
        {compact && view && (
          <Button className="button price-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? t("Hide") : view.source === "entered" ? t("Change price") : unknown ? t("Enter a price") : t("Enter your own")}
          </Button>
        )}
      </div>
      {loaded.error && <p className="price-note price-note-error">{t("The price could not be read: {error}", { error: loaded.error })}</p>}
      {view?.prices && <p className="price-summary">{priceSummary(view.prices)}</p>}
      {view?.source === "entered" && view.replaces && (
        <p className="price-note">{view.replaces.source === "published"
          ? t("It replaces the price the provider publishes ({summary}).", { summary: priceSummary(view.replaces.prices) })
          : t("It replaces the built-in price ({summary}).", { summary: priceSummary(view.replaces.prices) })}</p>
      )}
      {view?.anyModel && <p className="price-note">{t("This is the price entered for every model of this endpoint. Enter one below to give this model its own.")}</p>}
      {unknown && <p className="price-note price-note-warn">{UNKNOWN_PRICE_NOTE}</p>}
      {view?.warnings.map((warning) => <p key={warning} className="price-note price-note-warn">{warningText(warning)}</p>)}
      {open && (
        <div className="price-form">
          <PriceFields draft={draft} onChange={(next) => { setDraft(next); setDone(null); }} onEnter={submit} disabled={busy} known={known} />
          {!parsed.ok && !isBlankDraft(draft) && <p className="price-note price-note-error">{parsed.error}</p>}
          {slip && <p className="price-note price-note-warn">{slip}</p>}
          <p className="price-note">{t("USD per million tokens.")} {ESTIMATE_NOTE}</p>
          <ErrorBanner message={error} />
          {done && <p className="price-note price-note-ok" role="status">{done}</p>}
          <div className="price-actions">
            <Button className="button primary" disabled={busy || !parsed.ok || !dirty} onClick={submit}>{busy ? t("Saving…") : t("Save price")}</Button>
            {loaded.entered && <Button className="button" disabled={busy} onClick={() => void save(null)}>{t("Remove my price")}</Button>}
          </div>
        </div>
      )}
    </div>
  );
}
