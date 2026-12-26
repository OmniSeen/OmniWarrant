import type { SettingsView } from "../../../src/shared/contracts";
import type { ProviderHealthMap } from "../../../src/shared/fallback";
import { providerLabel, type ProviderRef } from "../../../src/shared/providers";
import { fallbackMenu, fallbackValue, healthBadge, healthLine, healthOf } from "../provider-fallback";
import { Select } from "./controls/Select";
import { t } from "../i18n";
import "./provider-test.css";

/**
 * Settings, Provider: the fallback new pentests start with. It starts as none. A pentest shows it in its Model step and can change it,
 * and the consent names it, because it sees the target's data too.
 */
export function ProviderFallback({ settings, health, disabled, onChange }: {
  settings: SettingsView;
  health?: ProviderHealthMap;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const options = fallbackMenu(settings);
  const value = fallbackValue(settings);
  const chosen = value ? (value as ProviderRef) : undefined;
  const seen = chosen ? healthOf(health, chosen) : undefined;
  return (
    <div className="provider-fallback">
      <label className="provider-field">
        <span className="provider-field-label">{t("Fallback")}</span>
        <Select
          className="provider-model"
          aria-label={t("Fallback provider for new pentests")}
          value={value}
          disabled={disabled || options.length < 2}
          onValueChange={onChange}
          options={options}
        />
        {seen && chosen && <span className={`provider-test-badge provider-test-${healthBadge(seen).tone}`} title={healthBadge(seen).title}>{healthBadge(seen).label}</span>}
      </label>
      <p className="provider-field-hint">
        {options.length < 2
          ? t("Connect a second provider that can run pentests to choose a fallback.")
          : chosen
            ? t("New pentests start with {provider}. When a pentest's own provider cannot answer (a refused key, no credit, an outage), the run goes on with it; it never does after a provider declined a request on content grounds. It sees the target's data too, so every consent names it. Off until you choose one.", { provider: providerLabel(chosen, settings.customEndpoints) })
            : t("New pentests start with no fallback. When a pentest's own provider cannot answer (a refused key, no credit, an outage), the run goes on with it; it never does after a provider declined a request on content grounds. It sees the target's data too, so every consent names it. Off until you choose one.")}
      </p>
      {seen && chosen && <p className="provider-field-hint">{t("{provider}: {line}", { provider: providerLabel(chosen, settings.customEndpoints), line: healthLine(seen) })}</p>}
    </div>
  );
}
