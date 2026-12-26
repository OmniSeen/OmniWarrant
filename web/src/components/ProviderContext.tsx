import { useState } from "react";
import type { SettingsView } from "../../../src/shared/contracts";
import {
  MAX_CONTEXT_WINDOW_K,
  MIN_CONTEXT_WINDOW_K,
  canCompact,
  compactionNote,
  contextDefaults,
  contextSummary,
  contextWarning,
  windowEdit,
  type CompactionChoice,
} from "../../../src/shared/context";
import { providerLabel, type ProviderRef } from "../../../src/shared/providers";
import { Input } from "./controls/Input";
import { Select } from "./controls/Select";
import { t } from "../i18n";

/** What one change to a provider's context settings says: a value, or null for "back to the provider's default". */
export interface ContextChange {
  windowK?: number | null;
  compaction?: CompactionChoice | null;
}

/**
 * Settings · Provider, under a provider that can run pentests: the context window of its model (in thousands of tokens,
 * 32 to 1000) and whether the conversation is shortened when it nears that size. A pentest reads them when it starts, and the
 * run's progress says which it used. The window is saved when the field is left, never while it is being typed.
 */
export function ProviderContext({ refId, settings, disabled, onChange }: {
  refId: ProviderRef;
  settings: SettingsView;
  disabled: boolean;
  onChange: (change: ContextChange) => void;
}) {
  const saved = settings.providerContext?.[refId];
  const defaults = contextDefaults(refId);
  const name = providerLabel(refId, settings.customEndpoints);
  const warning = contextWarning(refId, settings.providerContext);
  return (
    <div className="provider-context">
      <WindowField
        key={`${refId}:${saved?.windowK ?? ""}`}
        name={name}
        saved={saved?.windowK}
        placeholder={defaults.windowK !== undefined ? String(defaults.windowK) : t("Default")}
        disabled={disabled}
        onChange={(windowK) => onChange({ windowK })}
      />
      {/* Where nothing can shorten the conversation (Anthropic's API) there is no choice to make: the note says why. */}
      {canCompact(refId) && (
        <label className="provider-field">
          <span className="provider-field-label">{t("Compaction")}</span>
          <Select
            className="provider-model"
            aria-label={t("{name} compaction", { name })}
            value={saved?.compaction ?? ""}
            disabled={disabled}
            onValueChange={(value) => onChange({ compaction: value === "" ? null : (value as CompactionChoice) })}
            options={[
              { value: "", label: defaults.compaction === "auto" ? t("Default (automatic)") : t("Default (off)") },
              { value: "auto", label: t("Automatic") },
              { value: "off", label: t("Off") },
            ]}
          />
        </label>
      )}
      <p className="provider-field-hint">
        {contextSummary(refId, settings.providerContext)} {compactionNote(refId, settings.customEndpoints ?? [], settings.providerContext)}
      </p>
      {warning && <p className="provider-field-hint provider-field-warning" role="status">{warning}</p>}
    </div>
  );
}

/** The window in thousands of tokens: empty is the provider's default, anything else is checked before it is saved. */
function WindowField({ name, saved, placeholder, disabled, onChange }: {
  name: string;
  saved: number | undefined;
  placeholder: string;
  disabled: boolean;
  onChange: (windowK: number | null) => void;
}) {
  const [text, setText] = useState(saved === undefined ? "" : String(saved));
  const [error, setError] = useState<string | null>(null);
  function commit() {
    const edit = windowEdit(text, saved);
    setError(edit && "error" in edit ? edit.error : null);
    if (edit && "save" in edit) onChange(edit.save);
  }
  return (
    <label className="provider-field">
      <span className="provider-field-label">{t("Context window (K)")}</span>
      <Input
        className="provider-model-input"
        aria-label={t("{name} context window in thousands of tokens, {min} to {max}", { name, min: MIN_CONTEXT_WINDOW_K, max: MAX_CONTEXT_WINDOW_K })}
        aria-invalid={error ? true : undefined}
        inputMode="numeric"
        value={text}
        placeholder={placeholder}
        maxLength={9}
        spellCheck={false}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
      />
      {error && <span className="provider-field-error" role="alert">{error}</span>}
    </label>
  );
}
