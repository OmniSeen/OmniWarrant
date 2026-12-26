import { Button } from "./controls/Button";
import { Checkbox } from "./controls/Checkbox";
import { Select } from "./controls/Select";
import { Tooltip } from "./controls/Tooltip";
import { Input } from "./controls/Input";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleSlash,
  Search,
} from "./icons";
import type { FindingRecord } from "../../../src/shared/contracts";
import { proofBasisOf } from "../../../src/shared/proof";
import {
  inboxEvidenceLevel, inboxVerification, levelFilterOptions, matchesLevel, matchesVerification, verificationFilterOptions,
} from "../../../src/shared/verification";
import { DISCLOSURE_LABEL } from "../../../src/shared/triage";
import {
  GROUP_LABEL, groupChoices, groupFindings, groupTitle, hostFilterOptions, hostOfFinding, isPentestFinding, matchesHost, matchesType, resolveFilter,
  resolveGroupBy, typeFilterOptions, type FindingGroup, type GroupBy, type InboxFinding,
} from "../findings-view";
import { useTriageForm } from "../use-triage-form";
import {
  checkState, disclosureFilterOptions, disclosureOf, isClosed, matchesDisclosure, selectedAmong, toggleAll, toggleKey,
} from "../triage-view";
import { BulkTriage } from "./BulkTriage";
import { DisclosureField, SeverityField, StatusField, TriageNotes } from "./TriageFields";
import { PentestFindingDetail } from "./PentestFindingDetail";
import { MeasuredImpact, ProofBadge } from "./ProofBadge";
import { LiveBadge, LiveNote } from "./LiveBadge";
import { EvidenceLevelChip } from "./EvidenceLevel";
import { SourceLocation } from "./SourceLocation";
import { CweChip } from "./CweChip";
import { SeverityCounters } from "./SeverityCounters";
import { Globe, GitHub } from "./icons";
import { replaceRoute } from "../App";
import { useUrlState } from "../url-state";
import { errorMessage, request } from "../api";
import { validationBadge } from "../status-badge";
import { StatusBadge } from "./StatusBadge";
import { EmptyState, ErrorBanner, Loading, Severity, Status, dateTime } from "./ui";
import { CopyForAgent } from "./CopyForAgent";
import { FindingMarkdown, CodeSnippet, ValidationReason } from "./FindingContent";
import { IssuePills } from "./IssuePills";
import { OccurrencePill, SweepSection } from "./SweepBlock";
import { findingMarkdown } from "../agent-markdown";
import "../pages/findings.css";
import { msg, t, tServer } from "../i18n";
/**
 * What a code scan writes about a proof of concept (src/harnesses/code-scanning: poc-warnings.ts and scanner.ts): the server writes
 * it in English and tServer finds it again by these.
 */
export const POC_SERVER_SENTENCES = [
  msg("The model did not return a usable proof of concept."),
  msg("It contacts {hosts}, named in the proof of concept itself rather than taken from BASE_URL."),
  msg("It contacts {hosts} and others, named in the proof of concept itself rather than taken from BASE_URL."),
  msg("It runs downloaded code, or commands that change or delete things on this machine."),
] as const;
/** A file name per proof-of-concept language, so the snippet is highlighted as that language. */
const POC_FILE: Record<string, string> = { bash: "poc.sh", python: "poc.py", javascript: "poc.js", http: "poc.http" };

export type OpenClosed = "open" | "closed" | "all";
export { isPentestFinding, type GroupBy, type InboxFinding };
/** A flattened list entry: a group header, or a finding row under it. */
type InboxItem =
  | { type: "header"; group: FindingGroup; closed: boolean }
  | { type: "row"; finding: InboxFinding; group: FindingGroup };
/** Where a finding was found: its file and line, or the endpoint the pentest exercised. */
const locationOf = (finding: InboxFinding) =>
  isPentestFinding(finding) ? finding.endpoint : `${finding.file}:${finding.line}`;

const NARROW_QUERY = "(max-width: 760px)";
function useNarrow() {
  const [narrow, setNarrow] = useState(
    () => window.matchMedia?.(NARROW_QUERY).matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.(NARROW_QUERY);
    if (!media) return;
    const change = () => setNarrow(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return narrow;
}

/** Selects a finding without adding a history entry (keyboard + auto-select). */
function foundAt(finding: InboxFinding): string | undefined {
  if (isPentestFinding(finding)) return dateTime(finding.foundAt);
  const stamp = Number(finding.scanId.split("-")[0]);
  return Number.isFinite(stamp) && stamp > 0
    ? dateTime(new Date(stamp).toISOString())
    : undefined;
}

/**
 * Two-pane findings inbox (company/app vulnerabilities inbox): searchable,
 * grouped list on the left, the selected finding on the right. Used by the
 * Findings page (grouped by project) and scan detail (grouped by severity).
 */
export function FindingsInbox({
  findings,
  selectedId,
  hrefFor,
  listHref,
  groupBy,
  searchPlaceholder = t("Find a finding…"),
  initialOpenClosed = "open",
  onSaved,
  loadMissing = false,
  showScanLink = true,
  backLabel = t("Findings"),
  emptyDetail,
  emptyListText,
  listHeader,
  detailHeader,
  onExport,
}: {
  findings: InboxFinding[];
  selectedId?: string;
  hrefFor: (key: string) => string;
  listHref: string;
  groupBy: GroupBy;
  searchPlaceholder?: string;
  initialOpenClosed?: OpenClosed;
  onSaved: (finding: InboxFinding) => Promise<void>;
  /** Fetch a selected finding that is not in `findings` (older scans). */
  loadMissing?: boolean;
  showScanLink?: boolean;
  backLabel?: string;
  /** Detail pane when there are no findings at all (e.g. a clean scan). */
  emptyDetail?: ReactNode;
  emptyListText?: string;
  /** Pinned above the search field (e.g. the Findings page project filter). */
  listHeader?: ReactNode;
  /** Bar above the detail pane (company/app v2 inbox); shown above the list when narrow. */
  detailHeader?: ReactNode;
  /** Opens the Export window for the findings ticked in the list; the bar of ticked findings offers it when the page can. */
  onExport?: (keys: string[]) => void;
}) {
  const narrow = useNarrow();
  // Search and filters live in the URL, so a refresh keeps the same list.
  const [query, setQuery] = useUrlState("search", "");
  const [severity, setSeverity] = useUrlState("severity", "all");
  const [stateParam, setOpenClosed] = useUrlState("state", initialOpenClosed);
  const openClosed = (["open", "closed", "all"].includes(stateParam) ? stateParam : initialOpenClosed) as OpenClosed;
  // Off by default: uncertain findings are still worth a look.
  const [validatedParam, setValidatedParam] = useUrlState("validated", "");
  const validatedOnly = validatedParam === "1";
  // Where a report of the finding stands: any, or one of none, submitted, accepted, rejected, duplicate.
  const [disclosure, setDisclosure] = useUrlState("disclosure", "all");
  // How far a pentest finding's proof went (0 to 4) and whether it counts as verified; a code scan has no level and is never verified.
  const [levelParam, setLevel] = useUrlState("level", "all");
  const [verificationParam, setVerification] = useUrlState("verification", "all");
  // Only a list with a pentest finding in it has the two filters: a list of code findings has no level to filter, and an old link must not hide it.
  const hasPentest = useMemo(() => findings.some(isPentestFinding), [findings]);
  const level = hasPentest ? levelParam : "all";
  const verification = hasPentest ? verificationParam : "all";
  // The kind of weakness (its CWE) and the host a finding was found on: each offers what the list holds, and a link made for another list filters nothing here.
  const [typeParam, setType] = useUrlState("type", "all");
  const [hostParam, setHost] = useUrlState("host", "all");
  const typeOptions = useMemo(() => typeFilterOptions(findings), [findings]);
  const hostOptions = useMemo(() => hostFilterOptions(findings), [findings]);
  const type = resolveFilter(typeOptions, typeParam);
  const host = resolveFilter(hostOptions, hostParam);
  // How the list is grouped: the page's own grouping unless the URL asks for another one the list offers.
  const [groupParam, setGroup] = useUrlState("group", groupBy);
  const groupChoicesList = useMemo(() => groupChoices(findings, groupBy), [findings, groupBy]);
  const activeGroup = resolveGroupBy(groupParam, groupChoicesList, groupBy);
  // The findings ticked for a change of status; only ones the list shows now stay ticked.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [historical, setHistorical] = useState<InboxFinding>();
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fromList = findings.find((finding) => finding.key === selectedId);
  const hasListedFinding = !!fromList;
  useEffect(() => {
    setHistorical(undefined);
    setDetailError(null);
    setDetailLoading(false);
    // Older code-scan findings load on demand; pentest findings are always listed.
    if (!selectedId || hasListedFinding || !loadMissing || selectedId.split(":").length !== 2) return;
    const controller = new AbortController();
    setDetailLoading(true);
    void request<{ finding: FindingRecord }>(
      `/findings/${encodeURIComponent(selectedId)}`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted) setHistorical(result.finding);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setDetailError(errorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [selectedId, hasListedFinding, loadMissing]);
  const selected =
    fromList || (historical?.key === selectedId ? historical : undefined);

  const groups = useMemo<FindingGroup[]>(() => {
    const needle = query.trim().toLowerCase();
    const kept = findings.filter((finding) => {
      if (severity !== "all" && finding.severity !== severity) return false;
      if (validatedOnly && finding.validation !== "validated") return false;
      if (!matchesDisclosure(finding, disclosure)) return false;
      if (!matchesLevel(inboxEvidenceLevel(finding), level)) return false;
      if (!matchesVerification(inboxVerification(finding), verification)) return false;
      if (!matchesType(finding, type)) return false;
      if (!matchesHost(finding, host)) return false;
      const closed = isClosed(finding);
      if (openClosed === "open" && closed) return false;
      if (openClosed === "closed" && !closed) return false;
      if (!needle) return true;
      const place = isPentestFinding(finding) ? finding.engagementName : finding.project;
      return `${finding.title} ${locationOf(finding)} ${place} ${finding.cwe} ${hostOfFinding(finding)}`.toLowerCase().includes(needle);
    });
    return groupFindings(kept, activeGroup);
  }, [findings, severity, validatedOnly, disclosure, level, verification, type, host, openClosed, query, activeGroup]);
  // Every finding the filters keep, also in a group that is folded: what "select all" means.
  const listedKeys = useMemo(() => groups.flatMap((group) => group.rows.map((row) => row.key)), [groups]);
  useEffect(() => {
    setTicked((current) => {
      const kept = selectedAmong(current, listedKeys);
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [listedKeys]);
  const chosen = selectedAmong(ticked, listedKeys);

  const collapsedSig = JSON.stringify(collapsed);
  const isCollapsed = (group: FindingGroup) =>
    !!collapsed[group.key] && !group.rows.some((row) => row.key === selectedId);
  const visibleRows = useMemo(
    () => groups.flatMap((group) => (isCollapsed(group) ? [] : group.rows)),
    // isCollapsed depends on collapsed + selectedId; groups covers the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [groups, collapsedSig, selectedId],
  );
  // One flat list of header + row items, so the long list can be virtualized
  // while keeping groups, collapse/expand and keyboard nav intact.
  const items = useMemo<InboxItem[]>(() => {
    const out: InboxItem[] = [];
    for (const group of groups) {
      const closed = isCollapsed(group);
      out.push({ type: "header", group, closed });
      if (!closed) for (const finding of group.rows) out.push({ type: "row", finding, group });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, collapsedSig, selectedId]);
  const visibleCount = groups.reduce((sum, g) => sum + g.rows.length, 0);
  const firstKey = visibleRows[0]?.key;

  // Virtualize the flat item list: only rows near the viewport are in the DOM.
  const rowVirtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => listRef.current,
    estimateSize: (index) => (items[index]!.type === "header" ? 36 : 58),
    overscan: 10,
    getItemKey: (index) => {
      const item = items[index]!;
      return item.type === "header" ? `h:${item.group.key}` : `r:${item.finding.key}`;
    },
  });
  // Scroll the selected row into view through the virtualizer (it may be unmounted).
  useEffect(() => {
    if (!selectedId) return;
    const index = items.findIndex((item) => item.type === "row" && item.finding.key === selectedId);
    if (index >= 0) rowVirtualizer.scrollToIndex(index, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, items]);

  // Auto-select the first visible finding on wide screens.
  useEffect(() => {
    if (!selectedId && !narrow && firstKey) replaceRoute(hrefFor(firstKey));
    // hrefFor is recreated by callers each render; the route is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, narrow, firstKey]);

  // ↑/↓ moves the selection (`/` focuses the search, app-wide in Shortcuts).
  const keyState = useRef({ visibleRows, selectedId, hrefFor });
  keyState.current = { visibleRows, selectedId, hrefFor };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const typing =
        !!target?.closest(
          "input, textarea, select, [contenteditable], [role='listbox'], [role='option'], [role='combobox'], [role='dialog']",
        ) || !!target?.isContentEditable;
      if (typing || (event.key !== "ArrowDown" && event.key !== "ArrowUp"))
        return;
      const {
        visibleRows: rows,
        selectedId: current,
        hrefFor: href,
      } = keyState.current;
      if (!rows.length) return;
      event.preventDefault();
      const index = rows.findIndex((row) => row.key === current);
      const next =
        index === -1
          ? 0
          : Math.min(
              rows.length - 1,
              Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)),
            );
      replaceRoute(href(rows[next]!.key));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  let detail: ReactNode;
  if (detailLoading) detail = <Loading />;
  else if (selectedId && selected && isPentestFinding(selected))
    detail = (
      <PentestFindingDetail
        key={selected.key}
        finding={selected}
        onSaved={async (finding) => {
          setHistorical(finding);
          await onSaved(finding);
        }}
      />
    );
  else if (selectedId && selected && !isPentestFinding(selected))
    detail = (
      <FindingDetail
        key={selected.key}
        finding={selected}
        showScanLink={showScanLink}
        hrefFor={hrefFor}
        onSaved={async (finding) => {
          setHistorical(finding);
          await onSaved(finding);
        }}
      />
    );
  else if (selectedId)
    detail = (
      <div className="inbox-detail-empty">
        <ErrorBanner message={detailError} />
        <EmptyState title={t("Finding not found")}>
          <a href={listHref}>{t("Back to the list.")}</a>
        </EmptyState>
      </div>
    );
  else if (!findings.length && emptyDetail) detail = emptyDetail;
  else
    detail = (
      <div className="inbox-detail-empty">
        <EmptyState title={t("No finding selected")}>
          {t("Pick a finding from the list to see its details.")}
        </EmptyState>
      </div>
    );

  return (
    <div
      className="findings-inbox"
      data-selected={selectedId ? "true" : "false"}
    >
      <aside className="inbox-list" aria-label={t("Findings")}>
        {narrow && detailHeader}
        {listHeader}
        <label className="inbox-search">
          <Search size={14} />
          <Input
            ref={searchRef}
            type="search"
            data-page-search=""
            aria-keyshortcuts="/"
            aria-label={searchPlaceholder}
            placeholder={searchPlaceholder}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.currentTarget.blur();
            }}
          />
          {!query && <kbd aria-hidden="true">/</kbd>}
        </label>
        <div className="inbox-filters">
          <div className="inbox-tabs" role="group" aria-label={t("Status")}>
            {(["open", "closed", "all"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={openClosed === value}
                onClick={() => setOpenClosed(value)}
              >
                {value === "open"
                  ? t("Open")
                  : value === "closed"
                    ? t("Closed")
                    : t("All")}
              </button>
            ))}
          </div>
          <div className="inbox-filters-end">
            <label className="checkbox-label inbox-validated">
              <Checkbox
                checked={validatedOnly}
                onCheckedChange={(checked) => setValidatedParam(checked ? "1" : "")}
                aria-label={t("Show only validated findings")}
              />
              {t("Validated")}
            </label>
            <Select
              className="inbox-severity"
              aria-label={t("Filter severity")}
              value={severity}
              onValueChange={setSeverity}
              options={[
                { value: "all", label: t("Severity") },
                { value: "critical", label: t("Critical") },
                { value: "high", label: t("High") },
                { value: "medium", label: t("Medium") },
                { value: "low", label: t("Low") },
              ]}
            />
          </div>
        </div>
        <div className="inbox-filters inbox-select-row">
          <label className="checkbox-label inbox-select-all">
            <Checkbox
              checked={checkState(ticked, listedKeys) === "all"}
              indeterminate={checkState(ticked, listedKeys) === "some"}
              disabled={!listedKeys.length}
              onCheckedChange={(on) => setTicked((current) => toggleAll(current, listedKeys, on))}
              aria-label={t("Select every finding in the list")}
            />
            {t("Select all")}
          </label>
          <Select
            className="inbox-severity"
            aria-label={t("Filter disclosure")}
            prefix={t("Disclosure")}
            value={disclosure}
            onValueChange={setDisclosure}
            options={disclosureFilterOptions()}
          />
        </div>
        {hasPentest && (
          <div className="inbox-filters inbox-proof-row">
            <Select
              className="inbox-severity"
              aria-label={t("Filter proof level")}
              prefix={t("Level")}
              value={level}
              onValueChange={setLevel}
              options={levelFilterOptions()}
            />
            <Select
              className="inbox-severity"
              aria-label={t("Filter verification")}
              prefix={t("Verification")}
              value={verification}
              onValueChange={setVerification}
              options={verificationFilterOptions()}
            />
          </div>
        )}
        {(typeOptions.length > 2 || hostOptions.length > 2 || groupChoicesList.length > 1) && (
          <div className="inbox-filters inbox-proof-row">
            {typeOptions.length > 2 && (
              <Select
                className="inbox-severity inbox-type"
                aria-label={t("Filter weakness type")}
                prefix={t("Type")}
                value={type}
                onValueChange={setType}
                options={typeOptions}
              />
            )}
            {hostOptions.length > 2 && (
              <Select
                className="inbox-severity inbox-type"
                aria-label={t("Filter host")}
                prefix={t("Host")}
                value={host}
                onValueChange={setHost}
                options={hostOptions}
              />
            )}
            {groupChoicesList.length > 1 && (
              <Select
                className="inbox-severity"
                aria-label={t("Group findings by")}
                prefix={t("Group by")}
                value={activeGroup}
                onValueChange={setGroup}
                options={groupChoicesList.map((value) => ({ value, label: t(GROUP_LABEL[value]) }))}
              />
            )}
          </div>
        )}
        {chosen.length > 0 && (
          <div className="inbox-bulk" role="region" aria-label={t("Selected findings")}>
            <span>{t("{length} selected", { length: chosen.length })}</span>
            <span className="inbox-bulk-actions">
              <Button className="button" onClick={() => setBulkOpen(true)}>
                {t("Change status…")}
              </Button>
              {onExport && (
                <Button className="button" onClick={() => onExport(chosen)}>
                  {t("Export…")}
                </Button>
              )}
              <Button className="button" onClick={() => setTicked(new Set())}>
                {t("Clear")}
              </Button>
            </span>
          </div>
        )}
        {bulkOpen && chosen.length > 0 && (
          <BulkTriage
            keys={chosen}
            onClose={() => setBulkOpen(false)}
            onDone={async (updated) => {
              setBulkOpen(false);
              setTicked(new Set());
              if (updated[0]) await onSaved(updated[0]);
            }}
          />
        )}
        <div className="inbox-groups" ref={listRef}>
          {findings.length === 0 && emptyListText ? (
            <p className="inbox-empty-text">{emptyListText}</p>
          ) : groups.length === 0 ? (
            <EmptyState title={t("No matching findings")}>
              {type !== "all" || host !== "all"
                ? t("No finding has this type or host together with the other filters. Set the type and host to Any, or change a filter.")
                : level !== "all"
                ? t("No finding has this proof level. Code scan findings have none: a scan reads source and runs nothing.")
                : validatedOnly && !query && severity === "all"
                ? t("No validated findings here. Turn off Validated to see uncertain ones.")
                : openClosed === "open" && !query && severity === "all"
                ? t("Nothing is open. Findings you triaged are under Closed.")
                : t("Try another search or filter.")}
            </EmptyState>
          ) : (
            <div className="inbox-virtual" style={{ height: rowVirtualizer.getTotalSize() }}>
              {rowVirtualizer.getVirtualItems().map((virtual) => {
                const item = items[virtual.index]!;
                return (
                  <div
                    key={virtual.key}
                    ref={rowVirtualizer.measureElement}
                    data-index={virtual.index}
                    className="inbox-virtual-item"
                    style={{ transform: `translateY(${virtual.start}px)` }}
                  >
                    {item.type === "header" ? (
                      <button
                        type="button"
                        className="inbox-group-header"
                        aria-expanded={!item.closed}
                        aria-label={groupTitle(item.group, activeGroup, dateTime)}
                        onClick={() =>
                          setCollapsed((prev) => ({
                            ...prev,
                            [item.group.key]: !item.closed,
                          }))
                        }
                      >
                        <span className="inbox-group-label">
                          {item.closed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                          {activeGroup === "severity" ? (
                            <Severity value={item.group.key} />
                          ) : (
                            <Tooltip content={item.group.root || item.group.label}>
                              <span className="inbox-project-chip">
                                {item.group.pentest ? <Globe size={12} /> : <GitHub size={12} />}
                                <span className="truncate">{groupTitle(item.group, activeGroup, dateTime)}</span>
                              </span>
                            </Tooltip>
                          )}
                        </span>
                        <span className="inbox-group-end">
                          {activeGroup !== "severity" && <SeverityCounters counts={item.group.counts} compact />}
                          <span className="inbox-count">{item.group.rows.length}</span>
                        </span>
                      </button>
                    ) : (
                      <div className="inbox-row-wrap">
                        <span className="inbox-row-check">
                          <Checkbox
                            checked={ticked.has(item.finding.key)}
                            onCheckedChange={(on) => setTicked((current) => toggleKey(current, item.finding.key, on))}
                            aria-label={t("Select {title}", { title: item.finding.title })}
                          />
                        </span>
                        <FindingRow
                          finding={item.finding}
                          href={hrefFor(item.finding.key)}
                          showSeverity={activeGroup !== "severity"}
                          selected={item.finding.key === selectedId}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <footer className="inbox-footer">
          <span className="inbox-keys">
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            {t("to navigate")}
          </span>
          <span>
            {t("{visibleCount} · Grouped by", { visibleCount })} {t(GROUP_LABEL[activeGroup]).toLowerCase()}
          </span>
        </footer>
      </aside>
      <div className="inbox-detail">
        {!narrow && detailHeader}
        {narrow && selectedId && (
          <div className="inbox-back">
            <a
              className="icon-button"
              aria-label={t("Back to {place}", { place: backLabel })}
              href={listHref}
            >
              <ArrowLeft size={15} />
            </a>
            <span>{backLabel}</span>
          </div>
        )}
        {detail}
      </div>
    </div>
  );
}

function StatusIcon({ status }: { status: string }) {
  // Fixed (and the older Resolved) is done; a risk accepted is still there, and says so; false positives, duplicates and dismissals are set aside.
  if (status === "resolved" || status === "fixed")
    return <Check size={14} className="row-status row-resolved" />;
  if (status === "risk_accepted")
    return <CircleAlert size={14} className="row-status row-accepted" />;
  if (status === "dismissed" || status === "false_positive" || status === "duplicate")
    return <CircleSlash size={14} className="row-status" />;
  return <Circle size={14} className="row-status" />;
}

function FindingRow({
  finding,
  selected,
  href,
  showSeverity,
}: {
  finding: InboxFinding;
  selected: boolean;
  href: string;
  showSeverity: boolean;
}) {
  return (
    <a
      href={href}
      className="inbox-row"
      data-key={finding.key}
      data-closed={isClosed(finding) ? "true" : undefined}
      aria-current={selected ? "true" : undefined}
    >
      <span className="inbox-row-icon">
        <StatusIcon status={finding.status} />
      </span>
      <span className="inbox-row-body">
        <span className="inbox-row-title">{finding.title}</span>
        <span className="inbox-row-meta">
          <span className="truncate">
            {locationOf(finding)} · {finding.cwe}
          </span>
          {showSeverity && <Severity value={finding.severity} />}
          {finding.validation === "rejected" && <StatusBadge {...validationBadge("rejected")} />}
          {isClosed(finding) && <Status value={finding.status} />}
          {disclosureOf(finding) !== "none" && (
            <span className="row-disclosure">{t(DISCLOSURE_LABEL[disclosureOf(finding)])}</span>
          )}
          <ProofBadge basis={proofBasisOf(finding)} short />
          <EvidenceLevelChip level={inboxEvidenceLevel(finding)} />
          {!isPentestFinding(finding) && finding.live && <LiveBadge check={finding.live} short />}
          {isPentestFinding(finding) && <IssuePills finding={finding} />}
          {!isPentestFinding(finding) && finding.validation === "validated" && <OccurrencePill sweep={finding.sweep} />}
        </span>
      </span>
    </a>
  );
}

export function FindingDetail({
  finding,
  onSaved,
  showScanLink = true,
  hrefFor,
}: {
  finding: FindingRecord;
  onSaved: (finding: FindingRecord) => Promise<void>;
  showScanLink?: boolean;
  /** Where another finding of the same scan is shown; the sweep links to the ones it filed. */
  hrefFor?: (key: string) => string;
}) {
  const form = useTriageForm(finding, `/findings/${encodeURIComponent(finding.key)}`, onSaved);
  const found = foundAt(finding);
  const location = `${finding.file}:${finding.line}${finding.endLine !== finding.line ? `–${finding.endLine}` : ""}`;
  return (
    <form noValidate className="inbox-detail-scroll" onSubmit={form.save}>
      <div className="finding-detail">
        <header className="fd-header">
          <h2 className="fd-title">{finding.title}</h2>
          <div className="fd-actions">
            {form.changed && (
              <Button className="button primary" type="submit" disabled={form.busy}>
                {form.busy ? t("Saving…") : t("Save changes")}
              </Button>
            )}
            <CopyForAgent
              markdown={() => findingMarkdown(finding, finding.root)}
            />
            {showScanLink && (
              <a
                href={`#/scans/${encodeURIComponent(finding.scanId)}`}
                className="button"
              >
                {t("View scan")}
                <ArrowUpRight size={13} />
              </a>
            )}
          </div>
        </header>
        <div className="fd-chips">
          <Severity value={finding.severity} />
          <CweChip cwe={finding.cwe} info={finding.cweInfo} />
          <SourceLocation findingKey={finding.key} location={location} />
          {finding.validation === "validated" && <OccurrencePill sweep={finding.sweep} />}
        </div>
        {finding.sweepOf && (
          <p className="fd-sweep-origin">
            {t("Found by the sweep of another confirmed finding, which has the same root cause.")}
            {hrefFor && <> <a href={hrefFor(`${finding.scanId}:${finding.sweepOf}`)}>{t("Open that finding")}</a></>}
          </p>
        )}
        <div className="fd-meta">
          <StatusField form={form} />
          <DisclosureField form={form} />
          <SeverityField form={form} />
          <div className="fd-meta-item">
            <span className="fd-meta-label">{t("Project")}</span>
            <Tooltip content={finding.root || finding.project}>
              <span className="fd-meta-value truncate">{finding.project}</span>
            </Tooltip>
          </div>
          <div className="fd-meta-item">
            <span className="fd-meta-label">{t("Validation")}</span>
            <StatusBadge {...validationBadge(finding.validation)} />
          </div>
          <div className="fd-meta-item">
            <span className="fd-meta-label">{t("Proof basis")}</span>
            <ProofBadge basis={proofBasisOf(finding)} />
          </div>
          {finding.live && (
            <div className="fd-meta-item">
              <span className="fd-meta-label">{t("On the target")}</span>
              <LiveBadge check={finding.live} />
            </div>
          )}
          {found && <span className="fd-found">{t("Found {found}", { found })}</span>}
        </div>
        {finding.live && <LiveNote check={finding.live} />}
        <section className="fd-section">
          <h3>{t("Description")}</h3>
          <FindingMarkdown file={finding.file}>{finding.summary}</FindingMarkdown>
        </section>
        <section className="fd-section">
          <h3>{t("Impact")}</h3>
          <FindingMarkdown file={finding.file}>{finding.impact}</FindingMarkdown>
          <MeasuredImpact text={undefined} emptyText={t("Not measured: a scan reads the code and runs nothing.")} />
        </section>
        <section className="fd-section">
          <h3>{t("Evidence")}</h3>
          <CodeSnippet
            title={t("Vulnerable code")}
            location={location}
            language={finding.file}
            source={finding.evidence}
            startLine={
              finding.evidence.trimEnd().split("\n").length ===
              finding.endLine - finding.line + 1
                ? finding.line
                : undefined
            }
          />
        </section>
        <section className="fd-section">
          <h3>{t("Data flow")}</h3>
          <FindingMarkdown file={finding.file}>{finding.dataFlow}</FindingMarkdown>
        </section>
        {finding.poc && (
          <section className="fd-section">
            <h3>{t("Proof of concept")}</h3>
            {finding.poc.status === "written" && finding.poc.script ? (
              <>
                <FindingMarkdown file={finding.file}>{`${t("Written by the model from this code. Read it before you run it.")}${finding.poc.warnings?.length ? `\n\n**${t("Check first:")}**\n${finding.poc.warnings.map(warning => `- ${tServer(warning)}`).join("\n")}` : ""}`}</FindingMarkdown>
                {finding.poc.prerequisites && <FindingMarkdown file={finding.file}>{`**${t("Before you run it:")}** ${finding.poc.prerequisites}`}</FindingMarkdown>}
                <CodeSnippet source={finding.poc.script} language={POC_FILE[finding.poc.language ?? "bash"]} />
                {finding.poc.expected && <FindingMarkdown file={finding.file}>{`**${t("Expected result:")}** ${finding.poc.expected}`}</FindingMarkdown>}
              </>
            ) : (
              <FindingMarkdown file={finding.file}>{`${t("None was written:")} ${finding.poc.reason ? tServer(finding.poc.reason) : t("the model did not return one.")}`}</FindingMarkdown>
            )}
          </section>
        )}
        <section className="fd-section">
          <h3>{t("Recommended fix")}</h3>
          <FindingMarkdown file={finding.file}>{finding.remediation}</FindingMarkdown>
        </section>
        <SweepSection finding={finding} hrefFor={hrefFor} />
        <section className="fd-section">
          <ValidationReason reason={finding.validationReason} file={finding.file} verdicts={finding.verdicts} />
        </section>
        <TriageNotes form={form} helper={t("Status, reason, disclosure and notes apply to matching findings in future scans. A status is your own assessment: OmniWarrant does not check it.")} />
      </div>
    </form>
  );
}
