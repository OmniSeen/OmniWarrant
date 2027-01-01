import { useEffect, useState } from "react";
import type { SettingsView } from "../../../src/shared/contracts";
import { errorMessage, request } from "../api";
import { CopyForAgent } from "../components/CopyForAgent";
import { Switch } from "../components/controls/Switch";
import { ErrorBanner } from "../components/ui";
import { t } from "../i18n";

interface Connect { command: string; args: string[] }

const quoted = (value: string) => (/^[\w.:\\/=-]+$/.test(value) ? value : `"${value.replaceAll("\"", "\\\"")}"`);
/** What is typed once in a terminal to give Claude Code the connection, for every project. */
const terminalCommand = ({ command, args }: Connect) => `claude mcp add --scope user omniwarrant -- ${[command, ...args].map(quoted).join(" ")}`;
/** The same connection as the Claude app's configuration file takes it. */
const appConfiguration = ({ command, args }: Connect) => JSON.stringify({ mcpServers: { omniwarrant: { command, args } } }, null, 2);

/** Lets an AI app of the person's own work OmniWarrant (`omniwarrant mcp`), and shows how to connect one. */
export function AiAppsCard({ settings, saving, onSave }: { settings: SettingsView; saving: boolean; onSave: (patch: { mcpAccess?: boolean }) => Promise<void> }) {
  const [connect, setConnect] = useState<Connect | null>(null);
  const [error, setError] = useState<string | null>(null);
  const on = settings.mcpAccess === true;
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    request<{ connect: Connect }>("/connect", { signal: controller.signal })
      .then(found => setConnect(found.connect))
      .catch(failure => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [on]);

  return (
    <section className="settings-card" id="ai-apps">
      <ErrorBanner message={error} />
      <div className="settings-card-header">
        <div>
          <h2>{t("Use OmniWarrant from your own AI app")}</h2>
          <p>{t("Claude Code, the Claude app or another app that speaks MCP can read your results and ask for audits and pentests. Anything that changes something or starts testing waits for your card here.")}</p>
        </div>
      </div>
      <div className="settings-rows">
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-title" htmlFor="tools-ai-apps">{t("Let a connected AI app in")}</label>
            <span className="settings-row-desc">{settings.strictOffline ? t("Strict offline mode is on, so no app is let in.") : t("Off unless you turn it on. What the app reads goes to its AI provider.")}</span>
          </div>
          <Switch id="tools-ai-apps" checked={on} disabled={saving} onCheckedChange={(checked) => void onSave({ mcpAccess: checked })} />
        </div>
        {on && connect && (
          <>
            <div className="settings-row">
              <div className="settings-row-text">
                <span className="settings-row-title">Claude Code</span>
                <span className="settings-row-desc">{t("Run this once in a terminal, then ask Claude to use OmniWarrant.")}</span>
                <code className="ai-app-command">{terminalCommand(connect)}</code>
              </div>
              <CopyForAgent markdown={() => terminalCommand(connect)} label={t("Copy")} />
            </div>
            <div className="settings-row">
              <div className="settings-row-text">
                <span className="settings-row-title">{t("Claude app and others")}</span>
                <span className="settings-row-desc">{t("Add this to the app's MCP configuration file, then restart the app.")}</span>
                <pre className="ai-app-command">{appConfiguration(connect)}</pre>
              </div>
              <CopyForAgent markdown={() => appConfiguration(connect)} label={t("Copy")} />
            </div>
          </>
        )}
      </div>
    </section>
  );
}
