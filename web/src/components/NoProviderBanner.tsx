import { useEffect, useState } from "react";
import type { SettingsResponse } from "../../../src/shared/contracts";
import { providerLabel } from "../../../src/shared/providers";
import { request } from "../api";
import { t } from "../i18n";
import { providerNotice, showsProviderNotice } from "../provider-notice";
import { CircleAlert } from "./icons";
import "./no-provider-banner.css";

/**
 * A strip at the top of a page while the connected AI cannot do that page's job, with a button to Settings (provider-notice.ts).
 * Scans, pentests and the Assistant all need a model; without this the person finds out one screen at a time. It is on every page
 * while no AI is connected, on the pentest and benchmark pages while none has an API key, and on the scan and GitHub pages while the
 * default AI, which they use, is not connected.
 *
 * `href` is the Settings page (the router lives in App.tsx, which draws this banner, so the address comes in as a prop).
 *
 * It reads the settings again each time the person moves to another page and each time the window comes back into
 * focus (a signed-in CLI changes without the dashboard being told), so connecting an AI makes it go away on the next page.
 * It says nothing until the settings are read, and nothing when they cannot be.
 */
export function NoProviderBanner({ page, tab, href }: { page: string; tab: string | undefined; href: string }) {
  const [settings, setSettings] = useState<SettingsResponse["settings"]>();
  useEffect(() => {
    let controller: AbortController | undefined;
    const load = () => {
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      void request<SettingsResponse>("/settings", { signal: mine.signal })
        .then((result) => { if (!mine.signal.aborted) setSettings(result.settings); })
        // A failed read keeps what was known: the banner never appears for a server that did not answer.
        .catch(() => {});
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", load);
    };
  }, [page, tab]);
  const notice = showsProviderNotice(page, tab) ? providerNotice(page, settings) : undefined;
  if (!notice || !settings) return null;
  const provider = providerLabel(settings.provider, settings.customEndpoints);
  // Something is connected, but by subscription: say so, or the notice reads as "no AI connected".
  const signedIn = notice === "pentest" ? settings.providers.find((item) => item.id === settings.provider && item.ready) ?? settings.providers.find((item) => item.ready) : undefined;
  const said = signedIn ? t("{provider} is connected and runs scans, pentests and the Assistant. Benchmarks also need an API key.", { provider: providerLabel(signedIn.id, settings.customEndpoints) })
    : notice === "pentest" ? (page === "benchmarks" ? t("Benchmarks need an AI connected with an API key.") : t("Pentests need an AI: connect an API key, or sign in to Claude Code or Codex."))
    : notice === "none" ? t("No AI is connected. Scans, pentests and the Assistant need one.")
    : notice === "strict" ? t("Strict offline mode allows only your default AI, {provider}, which is not connected.", { provider })
    : t("Scans use your default AI, {provider}, which is not connected.", { provider });
  return (
    <div className="no-provider-banner" role="status">
      <CircleAlert size={14} />
      <span>{said}</span>
      <a className="button primary" href={href}>{signedIn ? t("Add an API key") : notice === "none" || notice === "pentest" ? t("Connect an AI") : t("Open Settings")}</a>
    </div>
  );
}
