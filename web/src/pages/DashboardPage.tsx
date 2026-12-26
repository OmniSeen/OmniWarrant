import { Button } from "../components/controls/Button";
import { Tooltip } from "../components/controls/Tooltip";
import { ArrowRight, IconNavOverview, Play, RefreshCw } from "../components/icons";
import { EMPTY_COMMANDS } from "../empty-state";
import { ProviderIcon } from "../components/provider-icons";
import type { ProviderRef } from "../../../src/shared/providers";
import { openNewScan } from "./NewScanPage";
import type { FindingRecord, Report } from "../../../src/shared/contracts";
import { navigate, routeHash } from "../App";
import {
  EmptyState,
  Loading,
  Severity,
  Status,
  duration,
  relative,
} from "../components/ui";
import { t } from "../i18n";
import { severityWord } from "../i18n/words";
import { severityCount } from "../findings-view";
import "./dashboard.css";

const SEVERITIES = ["critical", "high", "medium", "low"] as const;
type Sev = (typeof SEVERITIES)[number];
const rank = (s: string) => {
  const i = SEVERITIES.indexOf(s as Sev);
  return i === -1 ? 4 : i;
};
function Column({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="posture-column" role="group" aria-label={label}>
      <span className="posture-label">{label}</span>
      {children}
    </div>
  );
}

/** Bordered dashboard card (company/app v2 dashboard parts): title, muted meta, "View all". */
function Card({
  title,
  meta,
  href,
  linkLabel = t("View all"),
  className = "",
  children,
}: {
  title: string;
  meta?: React.ReactNode;
  href?: string;
  linkLabel?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={`dash-card ${className}`} aria-label={title}>
      <header>
        <div className="dash-card-title">
          <h2>{title}</h2>
          {meta && <span className="dash-card-meta">{meta}</span>}
        </div>
        {href && (
          <a href={href} className="dash-link">
            {linkLabel}
            <ArrowRight size={12} />
          </a>
        )}
      </header>
      {children}
    </section>
  );
}

/** Local workspace overview: posture numbers, severity mix, projects, recent scans. */
export function DashboardPage({
  scans,
  findings,
  loading,
  refresh,
}: {
  scans: Report[];
  findings: FindingRecord[];
  loading: boolean;
  refresh: () => Promise<void>;
}) {
  const runningIds = new Set(
    scans.filter((s) => s.state === "running").map((s) => s.id),
  );
  const live = findings.filter(
    (f) => f.validation !== "rejected" && !runningIds.has(f.scanId),
  );
  const open = live.filter((f) => f.status === "open");
  const closed = live.length - open.length;
  const bySeverity = Object.fromEntries(
    SEVERITIES.map((s) => [s, open.filter((f) => f.severity === s).length]),
  ) as Record<Sev, number>;
  const urgent = bySeverity.critical + bySeverity.high;
  const validated = open.filter((f) => f.validation === "validated").length;
  const closedText = closed === 1 ? t("1 closed") : t("{count} closed", { count: closed });
  const running = scans.filter((s) => s.state === "running");
  const latest = scans[0];

  const projects = [...new Set(scans.map((s) => s.root))].map((root) => {
    const projectScans = scans.filter((s) => s.root === root);
    const rows = open.filter((f) => f.root === root);
    return {
      name: projectScans[0]!.project,
      root,
      lastScan: projectScans[0]!,
      scans: projectScans.length,
      open: rows.length,
      counts: SEVERITIES.map((s) => ({
        severity: s,
        count: rows.filter((f) => f.severity === s).length,
      })).filter((c) => c.count),
      urgent: rows.filter((f) => rank(f.severity) <= 1).length,
    };
  });
  projects.sort(
    (a, b) =>
      b.urgent - a.urgent || b.open - a.open || a.name.localeCompare(b.name),
  );
  const atRisk = projects.filter((p) => p.urgent > 0).length;
  const top = [...open]
    .sort((a, b) => rank(a.severity) - rank(b.severity))
    .slice(0, 6);

  return (
    <section className="page dash-page">
      <div className="pagebar">
        <div className="page-title">
          <h1>{t("Dashboard")}</h1>
          <span className="muted">
            {projects.length === 1 ? t("1 project on this machine") : t("{count} projects on this machine", { count: projects.length })}
          </span>
        </div>
        <div className="actions">
          {import.meta.env.DEV && (
            // First-run setup shows once per workspace; ?onboarding previews it again.
            <a className="button" href={`?onboarding${window.location.hash}`}>
              {t("Demo onboarding")}
            </a>
          )}
          <Button
            className="button icon-button"
            aria-label={t("Refresh dashboard")}
            onClick={() => void refresh()}
          >
            <RefreshCw size={14} />
          </Button>
          <Button className="button primary" onClick={() => openNewScan()}>
            <Play size={12} />
            {t("Run scan")}
          </Button>
        </div>
      </div>
      {loading ? (
        <Loading />
      ) : scans.length === 0 ? (
        <div className="dash-scroll dash-content">
          <EmptyState
            title={t("Nothing to show yet")}
            icon={IconNavOverview}
            command={EMPTY_COMMANDS.scan}
            action={
              <Button className="button primary" onClick={() => openNewScan()}>
                <Play size={12} />
                {t("Run your first scan")}
              </Button>
            }
          >
            {t("The dashboard adds up your projects, their open findings and your latest scans. It fills in after the first scan.")}
          </EmptyState>
        </div>
      ) : (
        <div className="dash-scroll dash-content">
          <section className="posture" aria-label={t("Security posture")}>
            <Column label={t("Open findings")}>
              <span className="posture-value">{open.length}</span>
              <span className="posture-sub">
                {open.length
                  ? `${validated === 1 ? t("1 validated") : t("{count} validated", { count: validated })} · ${closedText}`
                  : closed
                    ? closedText
                    : t("Nothing found yet")}
              </span>
            </Column>
            <Column label={t("Critical and high")}>
              <span className="posture-row">
                <span className="posture-value">{urgent}</span>
                <span className="posture-dots">
                  <i className="severity-square critical" />
                  {bySeverity.critical}
                  <i className="severity-square high" />
                  {bySeverity.high}
                </span>
              </span>
              <span className={`posture-sub ${urgent ? "worse" : ""}`}>
                {urgent ? t("Fix these first") : t("None open")}
              </span>
            </Column>
            <Column label={t("Projects at risk")}>
              <span className="posture-row">
                <span className="posture-value">{atRisk}</span>
                <span className="posture-of">{t("of {count}", { count: projects.length })}</span>
              </span>
              <span className="posture-sub">
                {atRisk
                  ? t("with a critical or high finding open")
                  : t("No critical or high finding open")}
              </span>
            </Column>
            <Column label={t("Scans")}>
              <span className="posture-row">
                <span className="posture-value">{scans.length}</span>
                {running.length > 0 && <Status value="running" />}
              </span>
              <span className="posture-sub">
                {latest
                  ? `${t("Last ran {when}", { when: relative(latest.startedAt) })} · ${latest.project}`
                  : t("No scans yet")}
              </span>
            </Column>
          </section>

          <div className="dash-row">
            <Card
              title={t("Fix first")}
              meta={urgent ? (urgent === 1 ? t("1 critical or high open") : t("{count} critical or high open", { count: urgent })) : undefined}
              href="#/findings"
            >
              {top.length ? (
                <ul className="dash-list">
                  {top.map((f) => (
                    <li key={f.key}>
                      <a
                        href={routeHash("findings", f.key)}
                        className="dash-item"
                      >
                        <Severity value={f.severity} />
                        <span className="dash-item-main">
                          <span className="truncate">{f.title}</span>
                          <small className="truncate">
                            {f.project} · {f.file}:{f.line}
                          </small>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="dash-empty">{t("No open findings. Nice.")}</p>
              )}
            </Card>
            <Card
              title={t("Open by severity")}
              href="#/findings"
              className="dash-narrow"
              meta={t("{count} total", { count: open.length })}
            >
              <ul className="severity-rows">
                {SEVERITIES.map((s) => (
                  <li key={s}>
                    <i className={`severity-square ${s}`} aria-hidden="true" />
                    <span className="severity-row-label">{severityWord(s)}</span>
                    <span className="severity-row-count">{bySeverity[s]}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          <div className="dash-row">
            <Card
              title={t("Recent scans")}
              meta={running.length ? (running.length === 1 ? t("1 running") : t("{count} running", { count: running.length })) : t("{count} total", { count: scans.length })}
              href="#/scans"
            >
              {scans.length ? (
                <ul className="dash-list">
                  {scans.slice(0, 6).map((scan) => {
                    const pending = scan.state === "running";
                    const count = scan.findings.filter(
                      (f) => f.validation !== "rejected",
                    ).length;
                    return (
                      <li key={scan.id}>
                        <a
                          href={routeHash("scans", scan.id)}
                          className="dash-item"
                        >
                          <Tooltip content={scan.provider ?? "openai"}>
                            <span className="dash-provider" tabIndex={-1}>
                              <ProviderIcon
                                provider={(scan.provider ?? "openai") as ProviderRef}
                                size={13}
                                aria-hidden="true"
                              />
                            </span>
                          </Tooltip>
                          <span className="dash-item-main">
                            <span className="truncate">{scan.project}</span>
                            <small className="truncate">
                              {scan.model} ·{" "}
                              {duration(scan.startedAt, scan.finishedAt)}
                            </small>
                          </span>
                          <Status value={scan.paused ? "paused" : scan.state} />
                          <span className="dash-item-count">
                            {pending
                              ? t("Pending")
                              : count
                                ? count === 1 ? t("{count} finding", { count }) : t("{count} findings", { count })
                                : t("No findings")}
                          </span>
                          <span className="dash-item-time">
                            {relative(scan.startedAt)}
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="dash-empty">
                  {t("No scans yet.")}{" "}
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => openNewScan()}
                  >
                    {t("Run your first scan")}
                  </button>
                </p>
              )}
            </Card>
            <Card
              title={t("Projects")}
              meta={atRisk ? t("{count} at risk", { count: atRisk }) : undefined}
              href="#/scans"
              className="dash-narrow"
            >
              {projects.length ? (
                <ul className="dash-list">
                  {projects.slice(0, 6).map((p) => (
                    <li key={p.root}>
                      <a
                        href={routeHash("scans", p.lastScan.id)}
                        className="dash-item"
                        title={p.root}
                      >
                        <span className="dash-item-main">
                          <span className="truncate">{p.name}</span>
                          <small className="truncate">
                            {t("Scanned {when}", { when: relative(p.lastScan.startedAt) })} · {p.root}
                          </small>
                        </span>
                        <span className="dash-item-side">
                          <span>
                            {p.open ? (p.open === 1 ? t("1 open") : t("{open} open", { open: p.open })) : t("No open findings")}
                          </span>
                          {p.counts.length > 0 && (
                            <small>
                              {p.counts.slice(0, 2).map(({ severity, count }) => (
                                <span key={severity} className={`severity-text ${severity}`}>
                                  {severityCount(count, severity)}
                                </span>
                              ))}
                            </small>
                          )}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="dash-empty">{t("Run a scan to see projects here.")}</p>
              )}
            </Card>
          </div>
        </div>
      )}
    </section>
  );
}
