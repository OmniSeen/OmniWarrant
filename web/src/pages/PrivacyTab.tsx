import { useCallback, useEffect, useState } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import { formatBytes, reasonLabel, viaLabels } from "../../../src/shared/outbound";
import { connectionRows, outcomeLabel, type PrivacyResponse, type PrivacyView } from "../../../src/shared/privacy";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Checkbox } from "../components/controls/Checkbox";
import { RefreshCw } from "../components/nucleo-icons";
import { EmptyState, ErrorBanner, Loading, Spinner, dateTime } from "../components/ui";

/** How many of the newest connections are listed under the table. */
const LATEST = 20;
const size = (bytes: number | undefined) => (bytes === undefined ? "—" : formatBytes(bytes));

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

  async function save(patch: { strictOffline?: boolean; updateCheck?: boolean }) {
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
    ? `${view.provider.label}, which connects on its own`
    : view.provider.hosts.length ? view.provider.hosts.join(", ") : "No model provider is set up";
  const rows = connectionRows(view.totals);
  const latest = view.recent.slice(0, LATEST);
  return (
    <>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>Strict offline mode</h2>
            <p>OmniWarrant has no account and no telemetry. With this mode on it also stops reaching anywhere but the model provider you chose.</p>
          </div>
        </div>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-row-title" htmlFor="privacy-strict">Only connect to my model provider</label>
              <span className="settings-row-desc">
                Off unless you turn it on. When it is on, OmniWarrant refuses every other host: updates, the model lists of other providers, and the sandbox image downloads. It says so when it refuses, and the refusal is recorded below. It does not block the requests a pentest sends to its targets.
              </span>
            </div>
            <Checkbox id="privacy-strict" checked={view.strictOffline} disabled={saving} onCheckedChange={(checked) => void save({ strictOffline: checked })} />
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">Reachable while it is on</span>
              <span className="settings-row-desc">The default provider in Settings, and this machine. Change the default provider to change this.</span>
              <code className="settings-fingerprint">{allowed}</code>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>What can leave this machine</h2>
            <p>Every way OmniWarrant can reach outside, in one line each. Nothing else does.</p>
          </div>
        </div>
        <div className="privacy-channels">
          {view.channels.map((channel) => (
            <div className="privacy-channel" key={channel.id}>
              <div className="privacy-channel-text">
                <span className="settings-row-title">{channel.title}</span>
                <span className="settings-row-desc">{channel.line} {channel.note}</span>
              </div>
              <div className="privacy-channel-control">
                <span className="privacy-state" data-state={channel.state}>{channel.stateLabel}</span>
                {channel.setting === "updateCheck" && (
                  <label className="privacy-switch">
                    <Checkbox checked={channel.state === "on"} disabled={saving} aria-label="Check for updates automatically" onCheckedChange={(checked) => void save({ updateCheck: checked })} />
                    Check automatically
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
            <h2>Connections made</h2>
            <p>What OmniWarrant has connected to from this machine, summed by destination. The record keeps the host, the reason, the time and the size of the body. Never a path, a header, a key or any content.</p>
          </div>
          <Button className="button" onClick={() => void refresh()} disabled={refreshing}>
            {refreshing ? <Spinner size={12} /> : <RefreshCw size={12} />}
            Refresh
          </Button>
        </div>
        <ErrorBanner message={error ?? view.problem ?? null} />
        {rows.length === 0 ? (
          <EmptyState compact title="Nothing has left this machine yet">A connection to a model provider, a scan target or a download is listed here once it is made.</EmptyState>
        ) : (
          <div className="privacy-table-wrap">
            <table className="privacy-table">
              <thead>
                <tr>
                  <th>Destination</th>
                  <th>Why</th>
                  <th>Made by</th>
                  <th className="num">Connections</th>
                  <th className="num">Refused</th>
                  <th className="num">Sent</th>
                  <th className="num">Received</th>
                  <th>Last</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td><span className="privacy-host">{row.destination}</span>{row.local && <small className="privacy-local">This machine</small>}</td>
                    <td>{row.why}</td>
                    <td>{row.who}</td>
                    <td className="num">{row.calls}{row.failed > 0 && <small className="privacy-local">{row.failed} failed</small>}</td>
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
          The record is a file on this machine: <code>{view.logPath}</code>.{view.trimmed ? " Older connections were dropped to keep it small." : ""} The Codex and Claude Code command lines, the pentest engine and Docker connect by themselves, so OmniWarrant cannot measure them: it records that it handed the work over, and a dash stands for the size.
        </p>
      </section>

      {latest.length > 0 && (
        <section className="settings-card">
          <div className="settings-card-header">
            <div>
              <h2>Latest connections</h2>
              <p>The {latest.length} newest, newest first.</p>
            </div>
          </div>
          <div className="privacy-table-wrap">
            <table className="privacy-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Destination</th>
                  <th>Why</th>
                  <th>Result</th>
                  <th className="num">Sent</th>
                  <th className="num">Received</th>
                </tr>
              </thead>
              <tbody>
                {latest.map((entry, index) => (
                  <tr key={`${entry.at}-${index}`}>
                    <td title={entry.at}>{dateTime(entry.at)}</td>
                    <td><span className="privacy-host">{entry.host}</span><small className="privacy-local">{entry.local ? "This machine · " : ""}{viaLabels[entry.via]}</small></td>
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
