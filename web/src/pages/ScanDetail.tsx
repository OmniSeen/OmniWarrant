import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/controls/Button";
import { Tooltip } from "../components/controls/Tooltip";
import { providerLabel, type ProviderRef } from "../../../src/shared/providers";
import type { FindingRecord, Report } from "../../../src/shared/contracts";
import { cacheReads, cacheReadsNote } from "../../../src/shared/scan-cache";
import {
  ChevronRight,
  File,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  CircleAlert,
} from "../components/icons";
import { ProviderIcon } from "../components/provider-icons";
import { ProviderQuota } from "../components/ProviderQuota";
import { CopyForAgent } from "../components/CopyForAgent";
import { BudgetGauges } from "../components/BudgetGauges";
import { scanGauges } from "../../../src/shared/run-budget";
import { gaugeNotes, gaugeRows } from "./pentests/run-gauges";
import { openNewScan } from "./NewScanPage";
import { openPublicAudit } from "./GitHubPage";
import { findingsMarkdown } from "../agent-markdown";
import { FindingsInbox } from "../components/FindingsInbox";
import { ExportDialog } from "../components/ExportDialog";
import { ReportPanel } from "../components/ReportView";
import { CountCheck, SweepBlock } from "../components/SweepBlock";
import { RuleChecksCard } from "../components/RuleChecksCard";
import { routeHash } from "../App";
import { currentQuery, useUrlState } from "../url-state";
import { request, ApiError } from "../api";
import { dateTime, duration, ErrorBanner, relative, Status } from "../components/ui";
import { hasStaticRisk, staticRiskCell } from "../static-risk";
import { dateLocale, msg, t, tServer } from "../i18n";

/**
 * The fixed status lines the scanner writes about a scan (src/harnesses/code-scanning), shown here through tServer(): marked so that
 * the dictionaries hold them. A line this build does not know is shown as it is.
 */
const SCANNER_STATUS_LINES: readonly string[] = [
  msg("Mapping project"), msg("Mapping trust boundaries"), msg("Hunting · validation · judging"), msg("Comparing findings"), msg("Source assignments complete"),
  msg("Finding comparison incomplete"), msg("Review stopped · incomplete coverage"), msg("Review finished · some agents failed"), msg("Scan needs attention"),
  msg("Scan interrupted"), msg("Paused · spend limit reached"), msg("Paused · usage limit reached"),
  msg("Source review finished. Resume to retry the final duplicate comparison."), msg("Interrupted. Completed tasks and partial findings were saved."), msg("Scan failed."),
  msg("One or more agents failed."), msg("{detail} Partial findings are saved; resume retries unfinished tasks."),
  msg("Paused at this scan's ${limit} spend limit. Resume to continue from where it stopped."),
];

type Task = NonNullable<Report["execution"]>["tasks"][number];
type Tone = "running" | "success" | "danger" | "warning" | "muted";

const STAGES: { key: string; label: string; roles: Task["role"][] }[] = [
  { key: "recon", label: t("Recon"), roles: ["planner"] },
  { key: "review", label: t("Source review"), roles: ["research"] },
  { key: "validation", label: t("Validation"), roles: ["advocate", "validator"] },
  { key: "judging", label: t("Judging"), roles: ["judge"] },
  { key: "proof", label: t("Proof of concept"), roles: ["proof"] },
  { key: "sweep", label: t("Sweep"), roles: ["sweep"] },
];

const SCAN_STATUS: Record<Report["state"], { label: string; tone: Tone }> = {
  running: { label: t("Scanning"), tone: "running" },
  complete: { label: t("Completed"), tone: "success" },
  partial: { label: t("Partial"), tone: "warning" },
  failed: { label: t("Failed"), tone: "danger" },
  cancelled: { label: t("Cancelled"), tone: "muted" },
};

const TASK_STATUS: Record<Task["state"], { label: string; tone: Tone }> = {
  queued: { label: t("Queued"), tone: "muted" },
  blocked: { label: t("Blocked"), tone: "muted" },
  running: { label: t("Running"), tone: "running" },
  complete: { label: t("Done"), tone: "success" },
  limited: { label: t("Limited"), tone: "warning" },
  failed: { label: t("Failed"), tone: "danger" },
};

const DONE: Task["state"][] = ["complete", "limited", "failed"];

function seconds(value: number) {
  if (!value) return "";
  return value < 60 ? t("{seconds}s", { seconds: value }) : t("{minutes}m {seconds}s", { minutes: Math.floor(value / 60), seconds: value % 60 });
}

function compact(value: number) {
  return value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 10_000
      ? `${Math.round(value / 1000)}k`
      : value.toLocaleString(dateLocale);
}

function StatusDot({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span className={`dot-status tone-${tone}`}>
      <i aria-hidden="true" />
      {label}
    </span>
  );
}

function stageStatus(tasks: Task[]): { label: string; tone: Tone } {
  if (tasks.some((task) => task.state === "running"))
    return { label: t("Running"), tone: "running" };
  if (tasks.some((task) => task.state === "failed")) {
    if (tasks.some((task) => task.state === "queued"))
      return { label: t("In progress"), tone: "running" };
    return tasks.some((task) => task.state === "complete" || task.state === "limited")
      ? { label: t("Partial"), tone: "warning" }
      : { label: t("Failed"), tone: "danger" };
  }
  if (tasks.every((task) => DONE.includes(task.state)))
    return tasks.some((task) => task.state === "limited")
      ? { label: t("Limited"), tone: "warning" }
      : { label: t("Done"), tone: "success" };
  if (tasks.some((task) => DONE.includes(task.state)))
    return { label: t("In progress"), tone: "running" };
  return { label: t("Queued"), tone: "muted" };
}

function Disclosure({
  open,
  onToggle,
  children,
  className = "",
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`disclosure ${className}`}
      aria-expanded={open}
      onClick={onToggle}
    >
      <ChevronRight size={12} className="disclosure-chevron" />
      {children}
    </button>
  );
}

function Progress({ scan }: { scan: Report }) {
  const tasks = scan.execution?.tasks ?? [];
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const stages = STAGES.map((stage) => ({
    ...stage,
    tasks: tasks.filter((task) => stage.roles.includes(task.role)),
  })).filter((stage) => stage.tasks.length);
  const done = tasks.filter((task) => DONE.includes(task.state)).length;
  const percent = tasks.length ? (done / tasks.length) * 100 : 0;
  const tone = SCAN_STATUS[scan.state].tone;

  return (
    <section className="card" aria-label={t("Scan progress")}>
      <header className="card-header">
        <h3>{t("Progress")}</h3>
        <span className="muted truncate">{tServer(scan.phase)}</span>
        <span className="spacer" />
        {tasks.length > 0 && (
          <span className="muted nowrap">
            {tasks.length === 1 ? t("{done} of 1 tasks", { done }) : t("{done} of {total} tasks", { done, total: tasks.length })}
          </span>
        )}
      </header>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={t("Tasks complete")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
      >
        <div
          className={`progress-fill tone-${tone}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      {scan.inventory.limited && (
        <p className="card-note">
          {t("Source inventory was limited; coverage is partial.")}
        </p>
      )}
      {stages.length > 0 && (
        <ul className="stage-list">
          {stages.map((stage) => {
            const status = stageStatus(stage.tasks);
            const stageDone = stage.tasks.filter((task) =>
              DONE.includes(task.state),
            ).length;
            const open =
              toggled[stage.key] ??
              (status.tone === "running" || status.tone === "danger");
            // Source review tasks are listed in the order they are read, with why: the most exposed files first.
            const showRisk = stage.key === "review" && hasStaticRisk(stage.tasks);
            return (
              <li key={stage.key} className="stage">
                <Disclosure
                  open={open}
                  onToggle={() =>
                    setToggled({ ...toggled, [stage.key]: !open })
                  }
                  className="stage-row"
                >
                  <span className="stage-name">{stage.label}</span>
                  <span className="muted nowrap">
                    {stageDone}/{stage.tasks.length}
                  </span>
                  <span className="spacer" />
                  {status.tone !== "success" && (
                    <span className="stage-bar" aria-hidden="true">
                      <span
                        className={`tone-${status.tone}`}
                        style={{
                          width: `${(stageDone / stage.tasks.length) * 100}%`,
                        }}
                      />
                    </span>
                  )}
                  <span className="stage-status">
                    <StatusDot {...status} />
                  </span>
                </Disclosure>
                {open && (
                  <ul className="task-list">
                    {showRisk && (
                      <li className="task-row task-row-head" aria-hidden="true">
                        <span className="truncate">{t("Read in this order")}</span>
                        <span className="task-risk">{t("Static risk")}</span>
                        <span className="task-time">{t("Time")}</span>
                        <span className="stage-status" />
                      </li>
                    )}
                    {stage.tasks.map((task) => {
                      const risk = showRisk ? staticRiskCell(task.risk) : undefined;
                      return (
                        <li className="task-row" key={task.id}>
                          <span className="truncate">{task.title}</span>
                          {risk && (
                            <span className="task-risk muted" title={risk.detail}>
                              <span className="sr-only">{t("Static risk:")} </span>
                              {risk.text}
                            </span>
                          )}
                          <span className={showRisk ? "muted nowrap task-time" : "muted nowrap"}>
                            {seconds(task.elapsed)}
                          </span>
                          <span className="stage-status">
                            <StatusDot {...TASK_STATUS[task.state]} />
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Activity({ scan }: { scan: Report }) {
  const [open, setOpen] = useState(false);
  const events = scan.events.slice(-60).reverse();
  if (!events.length) return null;
  return (
    <section className="card" aria-label={t("Activity")}>
      <Disclosure
        open={open}
        onToggle={() => setOpen(!open)}
        className="card-header"
      >
        <h3>{t("Activity")}</h3>
        <span className="muted nowrap">{scan.events.length === 1 ? t("1 events") : t("{count} events", { count: scan.events.length })}</span>
        {!open && (
          <span className="muted truncate activity-latest">
            · {events[0]?.message}
          </span>
        )}
      </Disclosure>
      {open && (
        <ul className="activity-list">
          {events.map((event, index) => (
            <li className="activity-row" key={`${event.at}-${index}`}>
              <time>{new Date(event.at).toLocaleTimeString(dateLocale)}</time>
              <span>{event.message}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detail-fact">
      <span className="fact-label">{label}</span>
      <span className="fact-value">{children}</span>
    </div>
  );
}

/** Scan findings with their triage state; refetched as the scan changes. */
function useScanFindings(scan: Report) {
  const [records, setRecords] = useState<FindingRecord[]>();
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const loadedScan = useRef<string | undefined>(undefined);
  const signature = `${scan.id}|${scan.findings.length}|${scan.state}|${scan.findings
    .map((f) => f.validation)
    .join(",")}`;
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    // A new verdict refreshes the list in place; only another scan starts empty.
    if (loadedScan.current !== scan.id) setRecords(undefined);
    loadedScan.current = scan.id;
    setError(null);
    void request<{ findings: FindingRecord[] }>(
      `/scans/${encodeURIComponent(scan.id)}/findings`,
      { signal },
    )
      .then((result) => result.findings)
      .catch(async (failure) => {
        // Dashboards started before this route existed: read each finding.
        if (!(failure instanceof ApiError) || failure.status !== 404)
          throw failure;
        return Promise.all(
          scan.findings.map((finding) =>
            request<{ finding: FindingRecord }>(
              `/findings/${encodeURIComponent(`${scan.id}:${finding.id}`)}`,
              { signal },
            ).then((result) => result.finding),
          ),
        );
      })
      .then((list) => {
        if (!signal.aborted) setRecords(list);
      })
      .catch(() => {
        if (!signal.aborted) {
          setRecords(undefined);
          setError(t("Could not load saved findings and triage. Retry to edit findings safely."));
        }
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { records, reload, error };
}

/** A scan's estimated spend; small scans cost less than a cent. */
const scanCost = (usd: number) => usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;

function Overview({ scan }: { scan: Report }) {
  const provider = (scan.provider ?? "openai") as ProviderRef;
  const tokens = scan.usage.input + scan.usage.output;
  const cache = cacheReads(scan);
  return (
    <div className="detail-scroll scan-body">
      {scan.error &&
        (scan.paused ? (
          <p className="scan-note" role="status">{tServer(scan.error)}</p>
        ) : scan.state === "cancelled" ? (
          <p className="scan-note" role="status">
            {tServer(scan.error)} {t("Resume to finish validating and judging.")}
          </p>
        ) : (
          <ErrorBanner message={tServer(scan.error)} />
        ))}
      <section className="card" aria-label={t("Scan details")}>
        <div className="detail-facts">
          <Fact label={t("Project")}>
            <Tooltip content={scan.root}>
              <span tabIndex={0}>{scan.project}</span>
            </Tooltip>
          </Fact>
          <Fact label={t("Status")}>
            <Status value={scan.paused ? "paused" : scan.state} />
          </Fact>
          <Fact label={t("Started")}>{dateTime(scan.startedAt)}</Fact>
          <Fact label={t("Duration")}>
            {duration(scan.startedAt, scan.finishedAt)}
          </Fact>
          <Fact label={t("Provider")}>
            <span className="fact-provider">
              <ProviderIcon provider={provider} size={13} />
              {providerLabel(provider)}
            </span>
          </Fact>
          <Fact label={t("Model")}>
            <code>{scan.model}</code>
          </Fact>
          <Fact label={t("Files")}>{scan.inventory.files.toLocaleString(dateLocale)}</Fact>
          <Fact label={t("Tokens")}>{tokens.toLocaleString(dateLocale)}</Fact>
          {cache && (
            <Fact label={t("Read from cache")}>
              <Tooltip content={cacheReadsNote(cache)}>
                <span tabIndex={0}>{cache.tokens.toLocaleString(dateLocale)}</span>
              </Tooltip>
            </Fact>
          )}
          <Fact label={t("Estimated cost")}>
            {scan.usage.costUsd === undefined ? (
              <Tooltip content={t("No price for this model (enter one in Settings, Provider), or the scan was saved before cost was recorded.")}>
                <span tabIndex={0}>{t("Unknown")}</span>
              </Tooltip>
            ) : (
              <Tooltip content={t("Estimated from the model's token prices: the one you entered, else the provider's published or OmniWarrant's built-in price.")}>
                <span tabIndex={0}>{scanCost(scan.usage.costUsd)}</span>
              </Tooltip>
            )}
          </Fact>
          <Fact label={t("Provider quota")}>
            <ProviderQuota provider={provider} />
          </Fact>
        </div>
        {scan.audit && (
          <div className="detail-path">
            <span className="fact-label">{scan.audit.authorizedBy ? t("Audit authorized by") : t("Audited repository")}</span>
            <span>{scan.audit.authorizedBy && scan.audit.confirmedAt ? `${scan.audit.authorizedBy} · ${dateTime(scan.audit.confirmedAt)} · ` : ""}<code>{scan.audit.link}</code></span>
          </div>
        )}
        <div className="detail-path">
          <span className="fact-label">{t("Directory")}</span>
          <code>{scan.root}</code>
        </div>
      </section>
      <Progress scan={scan} />
      <SweepBlock scan={scan} hrefFor={(key) => `${routeHash("scans", scan.id, key)}${currentQuery()}`} />
      <RuleChecksCard scan={scan} />
      <Activity scan={scan} />
    </div>
  );
}

export function ScanDetail({
  scan,
  number,
  findingId,
  busy,
  error,
  onAction,
  onRefresh,
}: {
  scan: Report;
  number?: number;
  findingId?: string;
  busy: boolean;
  error: string | null;
  onAction: (action: "resume" | "cancel") => void;
  onRefresh: () => Promise<void>;
}) {
  const { records, reload, error: findingsError } = useScanFindings(scan);
  // While the scan runs, show only findings the judge has already ruled on;
  // a pending one can still be rejected. A resumed scan keeps its judged
  // findings in view while it re-checks the rest.
  const running = scan.state === "running";
  const listed = (records ?? []).filter(
    (f) => f.validation !== "rejected" && !(running && f.validation === "pending"),
  );
  const judging = running ? (records ?? []).filter((f) => f.validation === "pending").length : 0;
  const open = listed.filter((f) => f.status === "open");
  const [viewParam, setViewParam] = useUrlState("view", "findings");
  const view = viewParam === "progress" ? "overview" : viewParam === "report" ? "report" : "findings";
  const setView = (next: "findings" | "overview" | "report") => setViewParam(next === "overview" ? "progress" : next === "report" ? "report" : "findings");
  // The Export window: the keys ticked in the list when it was asked for there, none when it was asked for from the page's own button.
  const [exporting, setExporting] = useState<string[] | null>(null);
  const tasks = scan.execution?.tasks ?? [];
  const done = tasks.filter((task) =>
    ["complete", "limited", "failed"].includes(task.state),
  ).length;
  const provider = (scan.provider ?? "openai") as ProviderRef;
  const ruleLeads = scan.local ? scan.local.components.vulnerable.length + scan.local.secrets.leads.length + scan.local.secrets.more + scan.local.ci.leads.length + scan.local.ci.more : 0;
  // What the scan has used against its spend limit, as the scan's own record says; read only, like the rest of the page.
  const gauges = scanGauges({
    live: running, usage: scan.usage, budget: scan.budget, paused: scan.paused, elapsedSeconds: scan.execution?.elapsed, cachedTokens: cacheReads(scan)?.tokens,
  });
  return (
    <>
      <header className="pagebar scan-bar">
        <div className="scan-bar-main">
          <nav className="breadcrumb" aria-label={t("Breadcrumb")}>
            <a href="#/scans">{t("Scans")}</a>
            <ChevronRight size={10} aria-hidden="true" />
            <span aria-current="page">
              {t("Scan {id}", { id: number ? `#${number}` : scan.id.slice(0, 8) })}
            </span>
          </nav>
          <Tooltip content={scan.root}>
            <h1 className="page-heading" tabIndex={0}>
              {scan.project}
            </h1>
          </Tooltip>
          <span className="scan-bar-meta">
            <Status value={scan.paused ? "paused" : scan.state} />
            <span className="fact-provider">
              <ProviderIcon provider={provider} size={12} />
              <code>{scan.model}</code>
            </span>
            <span>{duration(scan.startedAt, scan.finishedAt)}</span>
            <Tooltip content={dateTime(scan.startedAt)}>
              <span tabIndex={0}>{relative(scan.startedAt)}</span>
            </Tooltip>
          </span>
          <BudgetGauges rows={gaugeRows(gauges, { labels: { turns: t("Requests") } })} notes={gaugeNotes(gauges, "scan")} />
        </div>
        <div className="actions">
          {scan.state === "running" ? (
            <Button
              className="button tone-danger-text"
              disabled={busy}
              onClick={() => onAction("cancel")}
            >
              <Square size={10} />
              {t("Stop scan")}
            </Button>
          ) : (
            ["failed", "partial", "cancelled"].includes(scan.state) && (
              <Button
                className="button"
                disabled={busy}
                onClick={() => onAction("resume")}
              >
                <Play size={11} />
                {t("Resume scan")}
              </Button>
            )
          )}
          {scan.state !== "running" && (
            <Button className="button" disabled={busy} onClick={() => scan.audit ? openPublicAudit(scan.audit.link) : openNewScan({ path: scan.root, again: true })}>
              <RefreshCw size={12} />
              {t("Run again")}
            </Button>
          )}
          {open.length > 0 && (
            <CopyForAgent
              label={
                open.length > 1
                  ? t("Copy {count} for Agent", { count: open.length })
                  : t("Copy for Agent")
              }
              markdown={() =>
                findingsMarkdown(open, {
                  project: scan.project,
                  root: scan.root,
                })
              }
            />
          )}
          <Button
            className="button"
            disabled={!records?.length}
            title={records?.length ? undefined : t("There is no finding to export.")}
            onClick={() => setExporting([])}
          >
            <File size={13} />
            {t("Export…")}
          </Button>
          <Button
            className="button icon-button"
            aria-label={t("Refresh scan")}
            onClick={() => {
              reload();
              void onRefresh();
            }}
          >
            <RefreshCw size={14} />
          </Button>
        </div>
      </header>
      <nav className="view-tabs" aria-label={t("Scan views")}>
        <button
          type="button"
          aria-pressed={view === "findings"}
          onClick={() => setView("findings")}
        >
          {t("Findings")} <span>{listed.length || ""}{judging ? ` · ${t("{count} being judged", { count: judging })}` : ""}</span>
        </button>
        <button
          type="button"
          aria-pressed={view === "overview"}
          onClick={() => setView("overview")}
        >
          {t("Progress")} <span>{tasks.length ? `${done}/${tasks.length}` : ""}</span>
        </button>
        <button
          type="button"
          aria-pressed={view === "report"}
          onClick={() => setView("report")}
        >
          {t("Report")}
        </button>
      </nav>
      <ErrorBanner message={error} />
      {scan.paused && scan.state !== "running" && (
        <div className="scan-running-notice" role="status">
          <CircleAlert size={14} aria-hidden="true" />
          <span>
            {t("Paused at this scan's ${limit} spend limit. Resume continues from where it stopped, with a fresh ${limit}; nothing is lost or repeated.", { limit: scan.paused.limitUsd })}
          </span>
          <Button className="button" disabled={busy} onClick={() => onAction("resume")}>
            <Play size={11} />
            {t("Resume scan")}
          </Button>
        </div>
      )}
      {view === "findings" && scan.state === "running" && listed.length > 0 && (
        <div className="scan-running-notice" role="status">
          <CircleAlert size={14} aria-hidden="true" />
          <span>
            {t("This scan is still running, so these findings are not final. More can appear, duplicates are merged and some can change or drop out before it finishes.")}
          </span>
        </div>
      )}
      {view === "findings" && (
        <CountCheck
          scan={scan}
          action={
            scan.findings.some((finding) => finding.sweep) ? (
              <Button className="button" onClick={() => setView("overview")}>
                {t("Sweep details")}
                <ChevronRight size={11} />
              </Button>
            ) : undefined
          }
        />
      )}
      {view === "report" ? (
        <div className="detail-scroll scan-body">
          <ReportPanel
            key={scan.id}
            source={`/scans/${encodeURIComponent(scan.id)}/report`}
            version={`${scan.state}|${scan.findings.length}|${scan.findings.map((f) => f.validation).join(",")}|${records?.map((f) => `${f.status}${f.severity}`).join(",") ?? ""}`}
            emptyText={t("No report could be made for this scan.")}
            findings={records}
            within={{ scanId: scan.id }}
            labels={{ filtered: t("Findings of this scan in the list"), all: t("All findings of this scan") }}
            defaultStatus="all"
          />
        </div>
      ) : view === "overview" ? (
        <Overview scan={scan} />
      ) : findingsError ? (
        <div className="scan-empty">
          <ErrorBanner message={findingsError} />
          <Button className="button" onClick={reload}>{t("Retry")}</Button>
        </div>
      ) : (
        <FindingsInbox
          key={scan.id}
          findings={listed}
          selectedId={findingId}
          hrefFor={(key) => `${routeHash("scans", scan.id, key)}${currentQuery()}`}
          listHref={`${routeHash("scans", scan.id)}${currentQuery()}`}
          groupBy="severity"
          initialOpenClosed="all"
          onExport={setExporting}
          searchPlaceholder={t("Find a finding in this scan…")}
          showScanLink={false}
          backLabel={number ? t("Scan {id}", { id: `#${number}` }) : t("Scan")}
          emptyListText={
            records === undefined
              ? t("Loading findings…")
              : scan.state === "running"
                ? t("Findings appear here once they're judged.")
                : t("No findings in this scan.")
          }
          emptyDetail={
            <div className="scan-empty">
              <div className="scan-empty-icon">
                <ShieldCheck size={20} strokeWidth={1.85} />
              </div>
              <h2>
                {records === undefined
                  ? t("Loading findings…")
                  : scan.state === "running"
                    ? t("Scanning")
                    : t("No findings")}
              </h2>
              <p>
                {scan.state === "running"
                  ? t("Each finding shows here once the council has validated and judged it, so nothing you see is later rejected. You can leave this page.")
                  : scan.findings.length
                    ? t("Every candidate was rejected during validation.")
                    : t("The reviewers reported no vulnerability in what they read. That does not mean there is none: the overview says what was checked and what was not.")}
                {ruleLeads > 0 && <> {t("The checks by rule have {count} leads, listed in the overview.", { count: ruleLeads })}</>}
              </p>
              <Button className="button" onClick={() => setView("overview")}>
                {t("View progress")}
                <ChevronRight size={11} />
              </Button>
            </div>
          }
          onSaved={async () => {
            reload();
            await onRefresh();
          }}
        />
      )}
      {exporting && (
        <ExportDialog
          findings={records ?? []}
          selected={exporting}
          defaultStatus="all"
          within={{ scanId: scan.id }}
          labels={{ filtered: t("Findings of this scan in the list"), all: t("All findings of this scan") }}
          onClose={() => setExporting(null)}
        />
      )}
    </>
  );
}
