import { useState } from "react";
import { projectOptions } from "../project-options";
import { Button } from "../components/controls/Button";
import { Checkbox } from "../components/controls/Checkbox";
import { Select } from "../components/controls/Select";
import { File, GitHub, Globe, Play, RefreshCw } from "../components/icons";
import { EMPTY_COMMANDS } from "../empty-state";
import { openNewScan } from "./NewScanPage";
import { routeHash } from "../App";
import { currentQuery, useUrlState } from "../url-state";
import { EmptyState, Loading } from "../components/ui";
import { CopyForAgent } from "../components/CopyForAgent";
import { mixedFindingsMarkdown } from "../agent-markdown";
import { FindingsInbox, isPentestFinding, type InboxFinding } from "../components/FindingsInbox";
import { ExportDialog } from "../components/ExportDialog";
import { t } from "../i18n";

export function FindingsPage({
  findings,
  loading,
  selectedId,
  refresh,
}: {
  /** Code-scan findings and pentest findings, side by side. */
  findings: InboxFinding[];
  loading: boolean;
  selectedId?: string;
  refresh: () => Promise<void>;
}) {
  // Filters live in the URL, so a refresh or a shared link shows the same list.
  const [project, setProject] = useUrlState("project", "all");
  const [rejected, setRejected] = useUrlState("rejected", "");
  const includeRejected = rejected === "1";
  const setIncludeRejected = (value: boolean) => setRejected(value ? "1" : "");
  // One filter for where findings come from: all, every code scan, every pentest, or one project or pentest.
  const code = findings.filter((finding) => !isPentestFinding(finding));
  const pentests = [...new Map(findings.filter(isPentestFinding).map((finding) => [finding.engagementId, finding.engagementName])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));
  const projects = projectOptions(code as { root: string; project: string }[]);
  // The saved clients (src/shared/scope-library.ts) whose pentests have findings: one more way to narrow the list, and the export.
  const clients = [...new Map(findings.filter(isPentestFinding).flatMap((finding) => (finding.clientId ? [[finding.clientId, finding.clientName ?? finding.clientId] as const] : []))).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));
  const inScope = (finding: InboxFinding) => {
    if (project === "all") return true;
    if (project.startsWith("client:")) return isPentestFinding(finding) && finding.clientId === project.slice("client:".length);
    if (isPentestFinding(finding)) return project === "pentests" || project === `pentest:${finding.engagementId}`;
    return project === "code" || finding.root === project;
  };
  const scoped = findings.filter(
    (finding) => (includeRejected || finding.validation !== "rejected") && inScope(finding),
  );
  const open = scoped.filter((finding) => finding.status === "open").length;
  // The Export window: the keys ticked in the list when it was asked for there, none when it was asked for from the page's own button.
  const [exporting, setExporting] = useState<string[] | null>(null);
  const header = (
    <div className="inbox-topbar">
      <div className="page-title">
        <h1>{t("Findings")}</h1>
        <span className="muted">{t("{open} open", { open })}</span>
      </div>
      <div className="actions">
        <label className="checkbox-label">
          <Checkbox
            checked={includeRejected}
            onCheckedChange={setIncludeRejected}
            aria-label={t("Include rejected findings")}
          />
          {t("Include rejected")}
        </label>
        <CopyForAgent
          disabled={!open}
          label={open > 1 ? t("Copy {count} open for Agent", { count: open }) : t("Copy for Agent")}
          markdown={() => mixedFindingsMarkdown(scoped.filter((finding) => finding.status === "open"))}
        />
        <Button className="button" disabled={!findings.length} onClick={() => setExporting([])}>
          <File size={13} />
          {t("Export…")}
        </Button>
        <Button
          className="button icon-button"
          aria-label={t("Refresh findings")}
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} />
        </Button>
      </div>
    </div>
  );
  const projectFilter = (
    <Select
      className="inbox-project"
      aria-label={t("Filter by project")}
      value={project}
      onValueChange={setProject}
      options={[
        { value: "all", label: pentests.length ? t("All findings") : t("All projects"), icon: <GitHub size={14} /> },
        ...(pentests.length && projects.length
          ? [
              { value: "code", label: t("All code scans"), icon: <GitHub size={14} /> },
              { value: "pentests", label: t("All pentests"), icon: <Globe size={14} /> },
            ]
          : []),
        ...projects.map((option) => ({ ...option, icon: <GitHub size={14} /> })),
        ...pentests.map(([id, name]) => ({ value: `pentest:${id}`, label: name, icon: <Globe size={14} /> })),
        ...clients.map(([id, name]) => ({ value: `client:${id}`, label: t("Client: {name}", { name }), icon: <Globe size={14} /> })),
      ]}
    />
  );
  return (
    <section className="page">
      {loading ? (
        <>
          {header}
          <Loading />
        </>
      ) : findings.length === 0 && !selectedId ? (
        <>
          {header}
          <EmptyState
            title={t("No findings yet")}
            icon={File}
            command={EMPTY_COMMANDS.scan}
            action={
              <Button className="button primary" onClick={() => openNewScan()}>
                <Play size={12} />
                {t("Scan a project")}
              </Button>
            }
          >
            {t("Findings from your latest project scans and pentests will appear here. Scan a project to get the first ones.")}
          </EmptyState>
        </>
      ) : (
        <FindingsInbox
          findings={scoped}
          selectedId={selectedId}
          hrefFor={(key) => `${routeHash("findings", key)}${currentQuery()}`}
          listHref={`${routeHash("findings")}${currentQuery()}`}
          groupBy="project"
          loadMissing
          onSaved={() => refresh()}
          listHeader={projectFilter}
          detailHeader={header}
          onExport={setExporting}
        />
      )}
      {exporting && (
        <ExportDialog findings={findings} selected={exporting} defaultStatus="open" onClose={() => setExporting(null)} />
      )}
    </section>
  );
}
