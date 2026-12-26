import { useCallback, useEffect, useState } from "react";
import { CHECK_GROUPS, STATUS_LABEL, checksOf, headline, renderReport, translateCheckText, verdict, type CheckStatus, type DoctorCheck, type DoctorReport, type DoctorResponse, type DoctorSetting } from "../../../src/shared/doctor";
import { errorMessage, request } from "../api";
import { Button } from "./controls/Button";
import { CopyForAgent } from "./CopyForAgent";
import { CheckCircle2, CircleAlert, Circle, RefreshCw, XCircle } from "./icons";
import { ErrorBanner, Loading, Spinner } from "./ui";
import { t, tServer } from "../i18n";

/** What the checks wrote, in English, shown in the page's language (src/shared/doctor.ts lists their sentences). */
const shown = (text: string) => translateCheckText(text, t, tServer);

/** The names of the settings the report lists. */
const SETTING_NAMES: Readonly<Record<string, string>> = {
  "data folder": t("data folder"), "pentest engine files": t("pentest engine files"), provider: t("provider@@setting"), model: t("model@@setting"),
  reasoning: t("reasoning@@setting"), workers: t("workers@@setting"), steps: t("steps@@setting"), "max spend per scan": t("max spend per scan"),
  "system instructions": t("system instructions"), "pentest limits": t("pentest limits"), "custom endpoints": t("custom endpoints"),
  "pentest usage request sizes": t("pentest usage request sizes"), "dashboard port": t("dashboard port"), "automatic update check": t("automatic update check"),
};

/** A setting's value: the report's own words are translated, and what was saved (a path, a model, a number) stays as it is. */
function settingValue({ key, value }: DoctorSetting): string {
  if (key === "reasoning" && value === "the model's own") return t("the model's own");
  if (key === "max spend per scan" && value === "none") return t("none@@setting");
  if (key === "pentest limits" && value === "the engine's defaults") return t("the engine's defaults");
  if (key === "system instructions") {
    const length = /^(\d+) characters$/.exec(value)?.[1];
    return length ? t("{length} characters", { length }) : value === "empty" ? t("empty@@setting") : value;
  }
  if (key === "pentest usage request sizes" || key === "automatic update check") return value === "on" ? t("on@@setting") : value === "off" ? t("off@@setting") : value;
  return value;
}

/** Where a setting's value comes from, as originLabel (src/shared/doctor.ts) writes it for the report's text. */
function origin({ origin, variable }: DoctorSetting): string {
  if (origin === "environment") return variable ? t("environment ({variable})", { variable }) : t("environment");
  if (origin === "file") return t("settings file");
  return origin === "default" ? t("default@@origin") : t("command line");
}

const ICON: Record<CheckStatus, typeof Circle> = { ok: CheckCircle2, info: Circle, warn: CircleAlert, fail: XCircle };

function CheckRow({ item }: { item: DoctorCheck }) {
  const Icon = ICON[item.status];
  const needsAction = item.status === "warn" || item.status === "fail";
  return (
    <div className="settings-row health-row">
      <div className="settings-row-text">
        <span className="settings-row-title health-title">
          <Icon size={14} className={`health-${item.status}`} />
          {shown(item.title)}
          <span className={`health-badge health-${item.status}`}>{t(STATUS_LABEL[item.status])}</span>
        </span>
        <span className="settings-row-desc">{shown(item.detail)}</span>
        {item.fix && needsAction && <span className="settings-row-desc health-fix">{t("To fix: {fix}", { fix: shown(item.fix) })}</span>}
      </div>
    </div>
  );
}

/**
 * Settings > Installation health: the report `omniwarrant doctor` prints, for the dashboard that is running.
 * It looks at this machine only; Check again asks for a fresh look, including the Codex and Claude Code logins.
 */
export function InstallHealth() {
  const [report, setReport] = useState<DoctorReport>();
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async (refresh: boolean, signal?: AbortSignal) => {
    setChecking(true);
    setError(null);
    try {
      const result = await request<DoctorResponse>(`/doctor${refresh ? "?refresh=1" : ""}`, { signal, timeoutMs: 120_000 });
      if (!signal?.aborted) setReport(result.report);
    } catch (failure) {
      if (!signal?.aborted) setError(errorMessage(failure));
    } finally {
      if (!signal?.aborted) setChecking(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <>
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Installation health")}</h2>
            <p>
              {t("What is in place on this computer for scans and pentests: the data folder, Docker, WSL 2, the sandbox images, the model providers and updates. Nothing is sent anywhere and no key is shown.")}
            </p>
          </div>
          <div className="actions">
            {report && <CopyForAgent markdown={() => renderReport(report)} label={t("Copy report")} />}
            <Button className="button" disabled={checking} onClick={() => void load(true)}>
              {checking ? <Spinner size={12} /> : <RefreshCw size={12} />}
              {checking ? t("Checking…") : t("Check again")}
            </Button>
          </div>
        </div>
        <ErrorBanner message={error} />
        {!report ? (
          !error && <Loading />
        ) : (
          <div className="health-summary" role="status">
            <strong>{headline(report.summary, t)}</strong>
            {verdict(report, t).map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        )}
      </section>
      {report && CHECK_GROUPS.map((group) => {
        const checks = checksOf(report, group.id);
        if (!checks.length) return null;
        return (
          <section className="settings-card" key={group.id}>
            <div className="settings-card-header">
              <div>
                <h2>{t(group.title)}</h2>
              </div>
            </div>
            <div className="settings-rows">
              {checks.map((item) => (
                <CheckRow key={item.id} item={item} />
              ))}
            </div>
          </section>
        );
      })}
      {report && (
        <section className="settings-card">
          <div className="settings-card-header">
            <div>
              <h2>{t("Where each setting comes from")}</h2>
              <p>{t("The default, the settings file, or an environment variable. The text of your system instructions and your keys are never listed.")}</p>
            </div>
          </div>
          <div className="settings-rows">
            {report.settings.map((setting) => (
              <div className="settings-row health-row" key={setting.key}>
                <div className="settings-row-text">
                  <span className="settings-row-title">{SETTING_NAMES[setting.key] ?? setting.key}</span>
                  <span className="settings-row-desc">{origin(setting)}</span>
                </div>
                <code className="settings-path">{settingValue(setting)}</code>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
