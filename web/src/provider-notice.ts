/**
 * When the dashboard tells the person that no AI is connected (components/NoProviderBanner.tsx), kept apart from the
 * screen so a test can reach the rules.
 */

/** What the notice reads of the settings answer: only whether each provider is ready (an API key saved, or a signed-in CLI). */
export type ProviderReadiness = { readonly providers: readonly { readonly ready: boolean }[] };

/**
 * True when the settings were read and not one provider is ready. Settings that are not read yet (or could not be) say
 * nothing: a banner that flashes before the answer comes, or on a failed read, is worse than none.
 */
export function noProviderReady(settings: ProviderReadiness | undefined): boolean {
  return !!settings && !settings.providers.some((provider) => provider.ready);
}

/**
 * Whether the notice is drawn on a page. It is not on the Settings tab where a provider is connected (the first tab, which
 * is what a bare `#/settings` opens): that page says it itself, and the banner would only point at where the person is.
 */
export function showsProviderNotice(page: string, tab: string | undefined): boolean {
  return !(page === "settings" && (!tab || tab === "provider"));
}
