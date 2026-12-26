import { useEffect, useState } from "react";
import type { SettingsResponse } from "../../../src/shared/contracts";
import { request } from "../api";
import { t } from "../i18n";
import { needsPentestProvider, noPentestProviderReady, noProviderReady, showsProviderNotice } from "../provider-notice";
import { CircleAlert } from "./icons";
import "./no-provider-banner.css";

/**
 * A strip at the top of every page while no AI is connected, with a button to the Settings tab where one is connected.
 * Scans, pentests and the Assistant all need a model; without this the person finds out one screen at a time. On the pentest and
 * benchmark pages it says instead that an AI with an API key is needed, and shows while no connected one can run a pentest.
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
  const forPentests = needsPentestProvider(page);
  if (!showsProviderNotice(page, tab) || !(forPentests ? noPentestProviderReady(settings) : noProviderReady(settings))) return null;
  return (
    <div className="no-provider-banner" role="status">
      <CircleAlert size={14} />
      <span>{forPentests ? t("Pentests and benchmarks need an AI connected with an API key.") : t("No AI is connected. Scans, pentests and the Assistant need one.")}</span>
      <a className="button primary" href={href}>{t("Connect an AI")}</a>
    </div>
  );
}
