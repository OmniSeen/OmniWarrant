import { useCallback, useEffect, useState } from "react";
import { CHECK_GROUPS, STATUS_LABEL, checksOf, headline, originLabel, renderReport, verdict, type CheckStatus, type DoctorCheck, type DoctorReport, type DoctorResponse } from "../../../src/shared/doctor";
import { errorMessage, request } from "../api";
import { Button } from "./controls/Button";
import { CopyForAgent } from "./CopyForAgent";
import { CheckCircle2, CircleAlert, Circle, RefreshCw, XCircle } from "./nucleo-icons";
import { ErrorBanner, Loading, Spinner } from "./ui";

const ICON: Record<CheckStatus, typeof Circle> = { ok: CheckCircle2, info: Circle, warn: CircleAlert, fail: XCircle };

function CheckRow({ item }: { item: DoctorCheck }) {
  const Icon = ICON[item.status];
  const needsAction = item.status === "warn" || item.status === "fail";
  return (
    <div className="settings-row health-row">
      <div className="settings-row-text">
        <span className="settings-row-title health-title">
          <Icon size={14} className={`health-${item.status}`} />
          {item.title}
          <span className={`health-badge health-${item.status}`}>{STATUS_LABEL[item.status]}</span>
        </span>
        <span className="settings-row-desc">{item.detail}</span>
        {item.fix && needsAction && <span className="settings-row-desc health-fix">To fix: {item.fix}</span>}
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
            <h2>Installation health</h2>
            <p>
              What is in place on this computer for scans and pentests: the data folder, Docker, WSL 2, the sandbox images, the model providers and updates.
              Nothing is sent anywhere and no key is shown.
            </p>
          </div>
          <div className="actions">
            {report && <CopyForAgent markdown={() => renderReport(report)} label="Copy report" />}
            <Button className="button" disabled={checking} onClick={() => void load(true)}>
              {checking ? <Spinner size={12} /> : <RefreshCw size={12} />}
              {checking ? "Checking…" : "Check again"}
            </Button>
          </div>
        </div>
        <ErrorBanner message={error} />
        {!report ? (
          !error && <Loading />
        ) : (
          <div className="health-summary" role="status">
            <strong>{headline(report.summary)}</strong>
            {verdict(report).map((line) => (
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
                <h2>{group.title}</h2>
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
              <h2>Where each setting comes from</h2>
              <p>The default, the settings file, or an environment variable. The text of your system instructions and your keys are never listed.</p>
            </div>
          </div>
          <div className="settings-rows">
            {report.settings.map((setting) => (
              <div className="settings-row health-row" key={setting.key}>
                <div className="settings-row-text">
                  <span className="settings-row-title">{setting.key}</span>
                  <span className="settings-row-desc">{originLabel(setting)}</span>
                </div>
                <code className="settings-path">{setting.value}</code>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
