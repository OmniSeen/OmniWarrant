import { useCallback, useEffect, useState } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import { formatBytes, reasonLabel, viaLabels } from "../../../src/shared/outbound";
import { connectionRows, outcomeLabel, type PrivacyChannel, type PrivacyResponse, type PrivacyView } from "../../../src/shared/privacy";
import { msg } from "../../../src/shared/i18n-mark";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Checkbox } from "../components/controls/Checkbox";
import { RefreshCw } from "../components/icons";
import { EmptyState, ErrorBanner, Loading, Spinner, dateTime } from "../components/ui";
import { t, tServer } from "../i18n";
import { tRich } from "../i18n/rich";

/** How many of the newest connections are listed under the table. */
const LATEST = 20;
const size = (bytes: number | undefined) => (bytes === undefined ? "—" : formatBytes(bytes));
/** The words of each channel's switch: its name for a screen reader, and the short one beside the box. */
const SWITCHES: Record<NonNullable<PrivacyChannel["setting"]>, { name: string; short: string }> = {
  updateCheck: { name: msg("Check for updates automatically"), short: msg("Check automatically") },
  vulnLookups: { name: msg("Turn on vulnerability lookups"), short: msg("Look up vulnerabilities") },
  webSearch: { name: msg("Turn on web search"), short: msg("Allow web search") },
};

/**
 * Settings · Privacy: the one place that says what can leave this machine and shows what did. The record is OmniWarrant's own,
 * kept in a file on this machine; strict offline mode is a setting that makes OmniWarrant refuse every host but the model
 * provider that was chosen. Everything here is off until the person turns it on.
 */
export function PrivacyTab({ onChange }: { onChange: (next: SettingsView) => void }) {
  const [view, setView] = useState<PrivacyView>();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await request<PrivacyResponse>("/privacy", { signal });
      if (signal?.aborted) return;
      setView(result.privacy);
      setError(null);
    } catch (failure) {
      if (!signal?.aborted) setError(errorMessage(failure));
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save(patch: { strictOffline?: boolean; updateCheck?: boolean; vulnLookups?: boolean; webSearch?: boolean }) {
    setSaving(true);
    setError(null);
    try {
      const result = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify(patch) });
      onChange(result.settings);
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }
  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  if (!view) return error ? <ErrorBanner message={error} /> : <Loading />;
  const allowed = view.provider.cli
    ? t("{provider}, which connects on its own", { provider: view.provider.label })
    : view.provider.hosts.length ? view.provider.hosts.join(", ") : t("No model provider is set up");
  const rows = connectionRows(view.totals);
  const latest = view.recent.slice(0, LATEST);
  return (
    <>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Strict offline mode")}</h2>
            <p>{t("OmniWarrant has no account and no telemetry. With this mode on it also stops reaching anywhere but the model provider you chose.")}</p>
          </div>
        </div>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-row-title" htmlFor="privacy-strict">{t("Only connect to my model provider")}</label>
              <span className="settings-row-desc">
                {t("Off unless you turn it on. When it is on, OmniWarrant refuses every other host: updates, the model lists of other providers, and the sandbox image downloads. It says so when it refuses, and the refusal is recorded below. It does not block the requests a pentest sends to its targets.")}
              </span>
            </div>
            <Checkbox id="privacy-strict" checked={view.strictOffline} disabled={saving} onCheckedChange={(checked) => void save({ strictOffline: checked })} />
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">{t("Reachable while it is on")}</span>
              <span className="settings-row-desc">{t("The default provider in Settings, and this machine. Change the default provider to change this.")}</span>
              <code className="settings-fingerprint">{allowed}</code>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("What can leave this machine")}</h2>
            <p>{t("Every way OmniWarrant can reach outside, in one line each. Nothing else does.")}</p>
          </div>
        </div>
        <div className="privacy-channels">
          {view.channels.map((channel) => (
            <div className="privacy-channel" key={channel.id}>
              <div className="privacy-channel-text">
                <span className="settings-row-title">{tServer(channel.title)}</span>
                <span className="settings-row-desc">{tServer(channel.line)} {tServer(channel.note)}</span>
              </div>
              <div className="privacy-channel-control">
                <span className="privacy-state" data-state={channel.state}>{tServer(channel.stateLabel)}</span>
                {channel.setting && (
                  <label className="privacy-switch">
                    <Checkbox checked={channel.state === "on"} disabled={saving} aria-label={t(SWITCHES[channel.setting].name)} onCheckedChange={(checked) => void save({ [channel.setting!]: checked })} />
                    {t(SWITCHES[channel.setting].short)}
                  </label>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Connections made")}</h2>
            <p>{t("What OmniWarrant has connected to from this machine, summed by destination. The record keeps the host, the reason, the time and the size of the body. Never a path, a header, a key or any content.")}</p>
          </div>
          <Button className="button" onClick={() => void refresh()} disabled={refreshing}>
            {refreshing ? <Spinner size={12} /> : <RefreshCw size={12} />}
            {t("Refresh")}
          </Button>
        </div>
        <ErrorBanner message={error ?? (view.problem !== undefined ? tServer(view.problem) : null)} />
        {rows.length === 0 ? (
          <EmptyState compact title={t("Nothing has left this machine yet")}>{t("A connection to a model provider, a scan target or a download is listed here once it is made.")}</EmptyState>
        ) : (
          <div className="privacy-table-wrap">
            <table className="privacy-table">
              <thead>
                <tr>
                  <th>{t("Destination")}</th>
                  <th>{t("Why")}</th>
                  <th>{t("Made by")}</th>
                  <th className="num">{t("Connections")}</th>
                  <th className="num">{t("Refused")}</th>
                  <th className="num">{t("Sent")}</th>
                  <th className="num">{t("Received")}</th>
                  <th>{t("Last")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td><span className="privacy-host">{row.destination}</span>{row.local && <small className="privacy-local">{t("This machine")}</small>}</td>
                    <td>{row.why}</td>
                    <td>{row.who}</td>
                    <td className="num">{row.calls}{row.failed > 0 && <small className="privacy-local">{t("{count} failed", { count: row.failed })}</small>}</td>
                    <td className="num">{row.refused}</td>
                    <td className="num">{row.sent}</td>
                    <td className="num">{row.received}</td>
                    <td title={row.last}>{dateTime(row.last)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="privacy-note">
          {tRich("The record is a file on this machine: {path}.", { path: <code>{view.logPath}</code> })}{view.trimmed ? ` ${t("Older connections were dropped to keep it small.")}` : ""} {t("The Codex and Claude Code command lines, the pentest engine and Docker connect by themselves, so OmniWarrant cannot measure them: it records that it handed the work over, and a dash stands for the size.")}
        </p>
      </section>

      {latest.length > 0 && (
        <section className="settings-card">
          <div className="settings-card-header">
            <div>
              <h2>{t("Latest connections")}</h2>
              <p>{latest.length === 1 ? t("The 1 newest, newest first.") : t("The {count} newest, newest first.", { count: latest.length })}</p>
            </div>
          </div>
          <div className="privacy-table-wrap">
            <table className="privacy-table">
              <thead>
                <tr>
                  <th>{t("When")}</th>
                  <th>{t("Destination")}</th>
                  <th>{t("Why")}</th>
                  <th>{t("Result")}</th>
                  <th className="num">{t("Sent")}</th>
                  <th className="num">{t("Received")}</th>
                </tr>
              </thead>
              <tbody>
                {latest.map((entry, index) => (
                  <tr key={`${entry.at}-${index}`}>
                    <td title={entry.at}>{dateTime(entry.at)}</td>
                    <td><span className="privacy-host">{entry.host}</span><small className="privacy-local">{entry.local ? `${t("This machine")} · ` : ""}{t(viaLabels[entry.via])}</small></td>
                    <td>{reasonLabel(entry.reason)}</td>
                    <td>{outcomeLabel(entry)}</td>
                    <td className="num">{size(entry.sent)}</td>
                    <td className="num">{size(entry.received)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
