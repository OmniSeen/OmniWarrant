/**
 * When the dashboard tells the person that no AI is connected (components/NoProviderBanner.tsx), kept apart from the
 * screen so a test can reach the rules.
 */

import { canRunPentests } from "../../src/shared/providers";

/** What the notice reads of the settings answer: only whether each provider is ready (an API key saved, or a signed-in CLI). */
export type ProviderReadiness = { readonly providers: readonly { readonly ready: boolean }[] };

/**
 * True when the settings were read and not one provider is ready. Settings that are not read yet (or could not be) say
 * nothing: a banner that flashes before the answer comes, or on a failed read, is worse than none.
 */
export function noProviderReady(settings: ProviderReadiness | undefined): boolean {
  return !!settings && !settings.providers.some((provider) => provider.ready);
}

/** The pages where only an AI that can run pentests helps: a signed-in Claude Code or Codex cannot run a pentest or a benchmark. */
export function needsPentestProvider(page: string): boolean {
  return page === "pentests" || page === "benchmarks";
}

/** True when the settings were read and no ready provider can run pentests (OpenAI, Anthropic, Morph or a custom endpoint). */
export function noPentestProviderReady(settings: { readonly providers: readonly { readonly id: string; readonly ready: boolean }[] } | undefined): boolean {
  return !!settings && !settings.providers.some((provider) => provider.ready && canRunPentests(provider.id));
}

/**
 * The pages whose job only the default AI from Settings can do: a new scan and a GitHub analysis use it and no other. Strict offline
 * mode holds the Assistant to it too (the Assistant otherwise answers with any connected AI, and a pentest with any that can run one).
 */
export function needsDefaultProvider(page: string, strictOffline = false): boolean {
  return page === "scans" || page === "github" || (strictOffline && page === "home");
}

/** What the notice says on a page: nothing, that no AI can do the page's job, or that the default AI, which the job needs, is not connected. */
export type ProviderNotice = "none" | "pentest" | "default" | "strict" | undefined;

export function providerNotice(page: string, settings: { readonly provider: string; readonly strictOffline?: boolean; readonly providers: readonly { readonly id: string; readonly ready: boolean }[] } | undefined): ProviderNotice {
  if (needsPentestProvider(page)) return noPentestProviderReady(settings) ? "pentest" : undefined;
  if (noProviderReady(settings)) return "none";
  if (!settings || !needsDefaultProvider(page, settings.strictOffline) || settings.providers.some((provider) => provider.id === settings.provider && provider.ready)) return undefined;
  return page === "home" ? "strict" : "default";
}

/**
 * Whether the notice is drawn on a page. It is not on the Settings tab where a provider is connected (the first tab, which
 * is what a bare `#/settings` opens): that page says it itself, and the banner would only point at where the person is.
 */
export function showsProviderNotice(page: string, tab: string | undefined): boolean {
  return !(page === "settings" && (!tab || tab === "provider"));
}
