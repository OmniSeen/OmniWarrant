import { useCallback, useEffect, useRef, useState } from "react";
import type { SettingsResponse } from "../../../src/shared/contracts";
import { CHOOSE_PROVIDER_LINE, type PrivacyResponse, type PrivacyView } from "../../../src/shared/privacy";
import { errorMessage, request } from "../api";
import { Button } from "./controls/Button";
import { Checkbox } from "./controls/Checkbox";
import { ErrorBanner, Loading } from "./ui";
import { t, tServer } from "../i18n";

/**
 * Setup, before the first step: every way OmniWarrant can reach outside this machine, one line each, and the choice that goes
 * with it. Nothing is on unless the person turns it on here or later in Settings, under Privacy. It is information first: it
 * never stops the person from going on, even when the screen cannot be loaded.
 */
export function OnboardingPrivacy({ onBack, onContinue }: { onBack: () => void; onContinue: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<PrivacyView>();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await request<PrivacyResponse>("/privacy", { signal });
      if (!signal?.aborted) setView(result.privacy);
    } catch (failure) {
      if (!signal?.aborted) setError(errorMessage(failure));
    }
  }, []);
  useEffect(() => {
    heading.current?.focus();
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function setUpdateCheck(updateCheck: boolean) {
    setSaving(true);
    setError(null);
    try {
      await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ updateCheck }) });
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }

  const updates = view?.channels.find((channel) => channel.setting === "updateCheck");
  return (
    <div className="setup-body">
      <div className="setup-heading">
        <h1 ref={heading} tabIndex={-1}>{t("What leaves this machine")}</h1>
        <p>{t("OmniWarrant has no account and no telemetry. These are the only ways it can reach outside, and each one is your choice.")}</p>
      </div>
      {!view && !error && <Loading />}
      {view && (
        <>
          <ul className="setup-panel setup-privacy" aria-label={t("Ways OmniWarrant can reach outside this machine")}>
            {view.channels.map((channel) => (
              <li key={channel.id}>
                <span className="setup-privacy-text">
                  <span className="setup-row-name">{tServer(channel.title)}</span>
                  <small>{channel.id === "model" ? t(CHOOSE_PROVIDER_LINE) : tServer(channel.line)}</small>
                </span>
                <span className="setup-privacy-state">{tServer(channel.stateLabel)}</span>
              </li>
            ))}
          </ul>
          {updates && (
            <label className="setup-panel setup-privacy-choice">
              <Checkbox checked={updates.state === "on"} disabled={saving} aria-label={t("Check for updates automatically")} onCheckedChange={(checked) => void setUpdateCheck(checked)} />
              <span className="setup-privacy-text">
                <span className="setup-row-name">{t("Check for updates automatically")}</span>
                <small>{t("Off. OmniWarrant asks about updates only when you press Check for updates. Turn this on to let it ask a few times a day.")}</small>
              </span>
            </label>
          )}
        </>
      )}
      <ErrorBanner message={error} />
      <div className="setup-footer">
        <span>{t("Settings, under Privacy, lists these again, shows every connection made, and has a strict offline mode that limits OmniWarrant to the provider you choose.")}</span>
        <div>
          <Button className="button" onClick={onBack}>{t("Back")}</Button>
          <Button className="button primary" onClick={onContinue}>{t("Continue")}</Button>
        </div>
      </div>
    </div>
  );
}
