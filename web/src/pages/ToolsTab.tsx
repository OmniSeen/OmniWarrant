import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import type { ToolsResponse, ToolsView } from "../../../src/shared/tools";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Input } from "../components/controls/Input";
import { Switch } from "../components/controls/Switch";
import { ErrorBanner, Spinner } from "../components/ui";
import { t } from "../i18n";
import { AiAppsCard } from "./AiAppsCard";
import { CodeToolsCard } from "./CodeToolsCard";
import { McpServers } from "./McpServers";
import { ReceiversCard } from "./ReceiversCard";

/**
 * Settings > Tools: what OmniWarrant may use beyond the model and the sandbox. Everything here is off until the person
 * switches it on, and Settings > Privacy says what each one sends.
 */
export function ToolsTab({ settings, onChange }: { settings: SettingsView; onChange: (next: SettingsView) => void }) {
  const [view, setView] = useState<ToolsView>();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await request<ToolsResponse>("/tools", { signal });
      if (!signal?.aborted) setView(result.tools);
    } catch (failure) {
      if (!signal?.aborted) setError(errorMessage(failure));
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function run(work: () => Promise<void>) {
    setSaving(true);
    setError(null);
    try { await work(); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setSaving(false); }
  }
  const save = (patch: { vulnLookups?: boolean; webSearch?: boolean; staticAnalysis?: boolean; binaryAnalysis?: boolean; mcpAccess?: boolean }) => run(async () => {
    const result = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify(patch) });
    onChange(result.settings);
  });

  return (
    <>
      <ErrorBanner message={error} />
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Vulnerability lookups")}</h2>
            <p>{t("Known vulnerabilities from the NVD, CISA KEV, FIRST EPSS, OSV and GitHub advisories, for the Assistant, code scans and pentests. Requests are made from this computer, never from the sandbox. Settings, under Privacy, lists what is sent.")}</p>
          </div>
        </div>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-row-title" htmlFor="tools-lookups">{t("Look up vulnerabilities")}</label>
              <span className="settings-row-desc">{t("Off unless you turn it on. No account is needed.")}</span>
            </div>
            <Switch id="tools-lookups" checked={settings.vulnLookups === true} disabled={saving} onCheckedChange={(checked) => void save({ vulnLookups: checked })} />
          </div>
          <NvdKey saved={view?.nvdKey} disabled={saving || !view} onSave={(key) => run(async () => {
            setView((await request<ToolsResponse>("/tools/nvd-key", { method: "POST", body: JSON.stringify({ key }) })).tools);
          })} onRemove={() => run(async () => {
            setView((await request<ToolsResponse>("/tools/nvd-key", { method: "DELETE", body: "{}" })).tools);
          })} />
        </div>
      </section>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Web search")}</h2>
            <p>{t("The model provider's own search, for the Assistant and pentests: OpenAI and Anthropic with an API key, or Claude Code. Code scans, and chats about one project, never search. Each search is one more request to the provider, which bills it. Settings, under Privacy, lists what is sent.")}</p>
          </div>
        </div>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-row-title" htmlFor="tools-search">{t("Search the web")}</label>
              <span className="settings-row-desc">{settings.strictOffline ? t("Strict offline mode is on, so nothing is searched.") : t("Off unless you turn it on. Search words written by the model may hold data from your targets or questions.")}</span>
            </div>
            <Switch id="tools-search" checked={settings.webSearch === true} disabled={saving} onCheckedChange={(checked) => void save({ webSearch: checked })} />
          </div>
        </div>
      </section>
      <CodeToolsCard settings={settings} saving={saving} onSave={save} />
      <ReceiversCard />
      <McpServers />
      <AiAppsCard settings={settings} saving={saving} onSave={save} />
    </>
  );
}

/** The optional NVD API key: typed once, kept like the provider keys, never shown again. */
function NvdKey({ saved, disabled, onSave, onRemove }: { saved: boolean | undefined; disabled: boolean; onSave: (key: string) => Promise<void>; onRemove: () => Promise<void> }) {
  const [key, setKey] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (key.trim()) void onSave(key.trim()).then(() => setKey(""));
  }
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <label className="settings-row-title" htmlFor="tools-nvd-key">{t("NVD API key (optional)")}</label>
        <span className="settings-row-desc">{saved ? t("A key is saved. It is sent to the NVD only.") : t("Lookups work without one. A key lets the NVD answer more often; it is sent to the NVD only.")}</span>
      </div>
      <form className="settings-row-control tools-key" onSubmit={submit}>
        <Input id="tools-nvd-key" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(event) => setKey(event.target.value)} />
        <Button type="submit" className="button" disabled={disabled || !key.trim()}>
          {disabled && saved !== undefined ? <Spinner size={12} /> : null}
          {t("Save")}
        </Button>
        {saved && <Button type="button" className="button" disabled={disabled} onClick={() => void onRemove()}>{t("Remove")}</Button>}
      </form>
    </div>
  );
}
