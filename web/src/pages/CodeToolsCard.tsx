import { useCallback, useEffect, useState } from "react";
import { CODE_TOOL_NAMES, codeTools, type CodeTool, type CodeToolsResponse, type ImageState } from "../../../src/shared/code-tools";
import type { SettingsView } from "../../../src/shared/contracts";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Switch } from "../components/controls/Switch";
import { ErrorBanner, Spinner } from "../components/ui";
import { t } from "../i18n";

const SETTING = { static: "staticAnalysis", binaries: "binaryAnalysis" } as const;

/** The optional analysis tools of a code audit: a switch for each, and the button that builds its image. */
export function CodeToolsCard({ settings, saving, onSave }: { settings: SettingsView; saving: boolean; onSave: (patch: { staticAnalysis?: boolean; binaryAnalysis?: boolean }) => Promise<void> }) {
  const [states, setStates] = useState<Record<CodeTool, ImageState>>();
  const [error, setError] = useState<string | null>(null);

  const ask = useCallback(async (init?: RequestInit) => {
    try {
      setStates((await request<CodeToolsResponse>("/tools/analysers", init)).analysers);
      setError(null);
    } catch (failure) { setError(errorMessage(failure)); }
  }, []);
  useEffect(() => { void ask(); }, [ask]);
  const building = states && codeTools.some((tool) => states[tool] === "building");
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(() => void ask(), 4000);
    return () => clearInterval(timer);
  }, [building, ask]);

  const text: Record<CodeTool, { title: string; line: string; size: string }> = {
    static: {
      title: t("Static analyser (Opengrep)"),
      line: t("Looks for risky patterns in source, with rules written for OmniWarrant."),
      size: t("The image is about 210 MB to download and 350 MB on disk."),
    },
    binaries: {
      title: t("Binary analysis (Ghidra)"),
      line: t("When the audited folder holds compiled binaries, reads their imports, strings and risky calls."),
      size: t("The image is about 800 MB to download and 2 GB on disk."),
    },
  };
  const status = (state: ImageState) => {
    if (state === "ready") return t("The image is ready.");
    if (state === "building") return t("Building the image. This can take a long time.");
    if (state === "failed") return t("The image could not be built. Check that this computer can reach github.com and Docker Hub.");
    if (state === "no-docker") return t("Docker is not running or not installed, so the image cannot be built.");
    return t("The image is not built, so this tool does not run yet.");
  };

  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("Code analysis tools")}</h2>
          <p>{t("Optional tools for code audits, run by Docker on this computer with no network and the folder read-only. What they report are leads for the reviewers to check, never findings.")}</p>
        </div>
      </div>
      <ErrorBanner message={error} />
      <div className="settings-rows">
        {codeTools.map((tool) => (
          <div className="settings-row" key={tool}>
            <div className="settings-row-text">
              <label className="settings-row-title" htmlFor={`tools-code-${tool}`}>{text[tool].title}</label>
              <span className="settings-row-desc">{text[tool].line} {text[tool].size}</span>
              {states && <span className="settings-row-desc">{status(states[tool])}</span>}
            </div>
            <div className="settings-row-control">
              {states && (states[tool] === "absent" || states[tool] === "failed" || states[tool] === "building") && (
                <Button type="button" className="button" aria-label={t("Build the {tool} image", { tool: CODE_TOOL_NAMES[tool] })} disabled={states[tool] === "building"} onClick={() => void ask({ method: "POST", body: JSON.stringify({ tool }) })}>
                  {states[tool] === "building" ? <Spinner size={12} /> : null}
                  {t("Build image")}
                </Button>
              )}
              <Switch id={`tools-code-${tool}`} checked={settings[SETTING[tool]] === true} disabled={saving} onCheckedChange={(checked) => void onSave({ [SETTING[tool]]: checked })} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
