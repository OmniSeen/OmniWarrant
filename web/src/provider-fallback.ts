import type { SettingsView } from "../../src/shared/contracts";
import { stateLabels, stateNotes, type ProviderHealth, type ProviderHealthMap } from "../../src/shared/fallback";
import { canSetContext } from "../../src/shared/context";
import { customRef, providerLabel, type ProviderRef } from "../../src/shared/providers";

/**
 * The fallback menu and the health badges of Settings, Provider, apart from the screen so the tests reach them. The fallback is the provider
 * a new pentest starts with as its second endpoint (it starts as none); the badges say what the engine's circuit breaker left each provider
 * as when the last pentest run that used it ended.
 */

/** The menu's value for "no fallback". */
export const NO_FALLBACK = "";

export interface FallbackMenuOption { value: string; label: string }

/** The providers that can stand behind the default one: every other connected provider that can run a pentest. */
export function fallbackMenu(settings: Pick<SettingsView, "provider" | "providers" | "customEndpoints">): FallbackMenuOption[] {
  const endpoints = settings.customEndpoints ?? [];
  const refs: ProviderRef[] = ["openai", "morph", ...endpoints.map((endpoint) => customRef(endpoint.id))];
  return [
    { value: NO_FALLBACK, label: "None" },
    ...refs.filter((ref) => ref !== settings.provider && canSetContext(ref) && settings.providers.find((item) => item.id === ref)?.ready)
      .map((ref) => ({ value: ref, label: providerLabel(ref, endpoints) })),
  ];
}

/** What the menu shows as chosen: the saved provider while it is still on offer, else none (a provider that was disconnected is not shown as a choice). */
export function fallbackValue(settings: Pick<SettingsView, "pentestFallback" | "provider" | "providers" | "customEndpoints">): string {
  const saved = settings.pentestFallback?.provider;
  return saved && fallbackMenu(settings).some((option) => option.value === saved) ? saved : NO_FALLBACK;
}

/** The settings patch that saves a choice: none clears it (null), a provider names it. */
export const fallbackPatch = (value: string): { pentestFallback: { provider: ProviderRef } | null } =>
  ({ pentestFallback: value === NO_FALLBACK ? null : { provider: value as ProviderRef } });

export type BadgeTone = "good" | "warn" | "bad";

/** The badge a provider's row carries: its state in words, the colour that goes with it, and what the state means. */
export function healthBadge(health: ProviderHealth): { label: string; tone: BadgeTone; title: string } {
  return {
    label: stateLabels[health.state], tone: health.state === "healthy" ? "good" : health.state === "degraded" ? "warn" : "bad",
    title: `${stateNotes[health.state]} As the last pentest run that used it ended.`,
  };
}

/** The line under a provider's badge: when it was seen so, and what it did in that run. */
export function healthLine(health: ProviderHealth, format: (date: Date) => string = (date) => date.toLocaleDateString()): string {
  const when = Number.isFinite(Date.parse(health.at)) ? ` on ${format(new Date(health.at))}` : "";
  const answered = health.served === 1 ? "answered 1 request" : `answered ${health.served.toLocaleString("en-US")} requests`;
  const failed = health.failures ? `, failed ${health.failures === 1 ? "once" : `${health.failures.toLocaleString("en-US")} times`}` : "";
  return `${stateLabels[health.state]}${when}, in the last pentest run that used it: ${answered}${failed}${health.lastFailure ? ` (${health.lastFailure})` : ""}.`;
}

/** The health to show for a provider: only providers that can run pentests have any, and only when a run has left one. */
export function healthOf(health: ProviderHealthMap | undefined, ref: ProviderRef): ProviderHealth | undefined {
  return canSetContext(ref) ? health?.[ref] : undefined;
}
