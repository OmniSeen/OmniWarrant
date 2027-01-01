import { randomUUID } from "node:crypto";
import { z } from "zod";
import { controlRefusal, readIntents, type AssignmentControlRequest } from "../shared/assignment-control";
import type { CodeTool, CodeToolsResponse } from "../shared/code-tools";
import { bulkTriagePatchSchema, settingsPatchSchema, type BulkTriagePatch, type SettingsView } from "../shared/contracts";
import type { ProviderHealthMap } from "../shared/fallback";
import { exportRequestSchema, type ExportRequest } from "../shared/findings-export";
import type { PriceView } from "../shared/prices";
import type { PrivacyView } from "../shared/privacy";
import type { ProviderTestResult } from "../shared/provider-test";
import {
  customEndpointSchema, customRef, endpointAddress, providerLabel,
  type ProviderRef, type SubscriptionActionInput, type SubscriptionActionResponse, type SubscriptionsResponse,
} from "../shared/providers";
import { scanImportSchema } from "../shared/scan-import";
import { clientInputSchema, clientPatchSchema, scopeInputSchema, scopePatchSchema } from "../shared/scope-library";
import type { DoctorReport } from "../shared/doctor";
import type { ToolsView } from "../shared/tools";
import type { UsageOverview } from "../shared/usage";
import type { DashboardMemory } from "../server/pentest-memory";
import { pentestFindingsSarif } from "./sarif";
import type { McpRegistry } from "./mcp/registry";
import { runApproval, type CardConsent } from "./chat-consent";
import { findAssignment } from "./chat-steering";
import { reachConsentTools } from "./chat-reach-specs";
import {
  CONSENT_LINE, asProvider, authorizer, consentNow, excludedLine, findingLink, inScope, outsideScope, pentestsOutside, providersLine, scanLink, settingsOutside,
  type ChatActions, type ChatScope, type ChatToolResult, type PreparedAction,
} from "./chat-tools";

/**
 * The rest of the dashboard, for the Assistant and for an AI app connected by MCP (their tools are listed in chat-reach-specs.ts).
 * Reading runs at once. Anything that changes something is prepared into a card that shows it whole, and runs only when the person
 * presses Run. Resuming an assignment and retesting an issue send requests to a target, so they also open the consent dialog.
 *
 * What stays with the person, on purpose: typing a password, an API key, a token or a mailbox password; letting an AI app in
 * (`mcpAccess`); answering a consent dialog; adding an MCP server, which is a program that runs on this computer; installing an
 * update or stopping the dashboard; and erasing a chat, which is the record of what the AI did.
 */

/** What the dashboard can do that no other part of ChatActions holds. Each one is what a screen of the dashboard calls. */
export interface ReachActions {
  doctor(): Promise<DoctorReport>;
  privacy(): Promise<PrivacyView>;
  providerHealth(): Promise<ProviderHealthMap>;
  subscriptions(): Promise<SubscriptionsResponse>;
  subscriptionAction(id: "codex" | "claude-code", input: SubscriptionActionInput): Promise<SubscriptionActionResponse>;
  usage(days: number): Promise<UsageOverview>;
  toolsView(): Promise<ToolsView>;
  analysers(): Promise<CodeToolsResponse>;
  buildAnalyser(tool: CodeTool): Promise<CodeToolsResponse>;
  modelPrice(provider: ProviderRef, model: string): Promise<PriceView>;
  testProvider(provider: ProviderRef, model?: string): Promise<ProviderTestResult>;
  mcp: Pick<McpRegistry, "list" | "setEnabled" | "remove" | "test">;
  memory: DashboardMemory;
  updateFindings(patch: BulkTriagePatch): Promise<unknown[]>;
  openSource(scanId: string, findingId: string): Promise<void>;
  scanReport(scanId: string): Promise<{ name: string; text: string }>;
  exportFindings(request: ExportRequest): Promise<{ name: string; body: string | Uint8Array; count: number }>;
  /** Saves a file in OmniWarrant's exports folder and returns its full path. */
  writeExport(name: string, body: string | Uint8Array): Promise<string>;
}

const MAX_TEXT = 150_000;
const MAX_ITEMS = 200;

const need = (actions: ChatActions): ReachActions => {
  if (!actions.reach) throw new Error("That part of the dashboard is not available here.");
  return actions.reach;
};
const method = <T>(value: T | undefined): T => {
  if (!value) throw new Error("That part of the dashboard is not available here.");
  return value;
};
const str = (value: unknown) => String(value ?? "").trim();
const required = (value: unknown, what: string) => {
  const found = str(value);
  if (!found) throw new Error(`Say ${what}.`);
  return found;
};
const words = (value: unknown) => [...new Set(str(value).split(/[\s,]+/).filter(Boolean))];
const runLink = (pentest: string, run?: string) => `#/pentests/${encodeURIComponent(pentest)}${run ? `/runs/${encodeURIComponent(run)}` : ""}`;
const changed = (what: string) => new Error(`${what} changed after this card was shown. Ask again for a new card.`);
const cap = (value: string) => (value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}\n[cut: the rest is on the screen]` : value);

/** A long list is cut to its last entries, and says how many there were. */
function bounded(value: unknown): unknown {
  if (Array.isArray(value)) return value.length > MAX_ITEMS ? { total: value.length, lastShown: value.slice(-MAX_ITEMS) } : value;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, Array.isArray(item) && item.length > MAX_ITEMS ? { total: item.length, lastShown: item.slice(-MAX_ITEMS) } : item]));
}

/* ── Reading ────────────────────────────────────────────────────────────── */

export async function runReach(actions: ChatActions, name: string, a: Record<string, unknown>, scope?: ChatScope): Promise<ChatToolResult> {
  if (name === "get_status") {
    if (scope) throw settingsOutside(scope);
    const reach = need(actions);
    const part = str(a.part);
    const result = part === "health" ? await reach.doctor()
      : part === "privacy" ? await reach.privacy()
      : part === "providers" ? await reach.providerHealth()
      : part === "accounts" ? await reach.subscriptions()
      : part === "usage" ? await reach.usage(Number(a.days) || 30)
      : part === "tools" ? { ...await reach.toolsView(), analysers: await reach.analysers() }
      : part === "mcp_servers" ? (await reach.mcp.list()).map(({ id, name: server, transport, enabled }) => ({ id, name: server, transport, enabled }))
      : undefined;
    if (result === undefined) throw new Error("Unknown part.");
    return { result: bounded(result), step: "Checked the status" };
  }
  if (name === "get_price") {
    return { result: await need(actions).modelPrice(asProvider(required(a.provider, "the provider")), required(a.model, "the model")), step: "Read a price" };
  }
  if (name === "get_report") {
    if (a.kind === "scan") {
      const scan = await actions.getScan(required(a.scan_id, "the scan"));
      if (scope && !inScope(scope, scan.root)) throw outsideScope(scope);
      return { result: { report: cap((await need(actions).scanReport(scan.id)).text), link: scanLink(scan.id) }, step: "Read a report" };
    }
    if (scope) throw pentestsOutside(scope);
    const pentest = required(a.pentest_id, "the pentest"), run = required(a.run_id, "the run");
    return { result: { report: cap(await method(actions.pentests.reportMarkdown).call(actions.pentests, pentest, run)), link: runLink(pentest, run) }, step: "Read a report" };
  }
  if (name === "get_run_data") {
    if (scope) throw pentestsOutside(scope);
    const pentests = actions.pentests, id = required(a.pentest_id, "the pentest"), part = str(a.part);
    const run = () => required(a.run_id, "the run");
    const result = part === "imports" ? await method(pentests.scanImports).call(pentests, id)
      : part === "retests" ? await method(pentests.retestHistory).call(pentests, id, required(a.item, "the issue"))
      : part === "activity" ? await method(pentests.runActivity).call(pentests, id, run())
      : part === "traffic" ? await method(pentests.runTraffic).call(pentests, id, run())
      : part === "exchange" ? await method(pentests.runExchange).call(pentests, id, run(), required(a.item, "the exchange"))
      : part === "coverage" ? await method(pentests.runCoverage).call(pentests, id, run())
      : part === "access_matrix" ? await method(pentests.runAccessMatrix).call(pentests, id, run())
      : part === "record" ? await method(pentests.runRecord).call(pentests, id, run())
      : part === "usage" ? await method(pentests.runUsage).call(pentests, id, run())
      : undefined;
    if (result === undefined) throw new Error("Unknown part.");
    return { result: bounded(result), step: "Opened a run's records" };
  }
  if (name === "get_pentest_memory") {
    if (scope) throw pentestsOutside(scope);
    return { result: await need(actions).memory.view(), step: "Read the pentest memory" };
  }
  throw new Error(`Unknown tool ${name}.`);
}

/* ── Cards ──────────────────────────────────────────────────────────────── */

const card = (tool: string, title: string, detail: string[], payload: Record<string, unknown>): PreparedAction => ({ tool, title, detail, payload });

const onOffOptions = [
  // [argument, setting, default, label, what switching it on means]
  ["pentest_memory", "pentestMemory", true, "Pentest memory", "Pentests reuse what earlier ones learned. It stays on this computer."],
  ["static_analysis", "staticAnalysis", false, "Static analysis tools", "Code audits also run the optional analysis tools."],
  ["binary_analysis", "binaryAnalysis", false, "Binary analysis", "Code audits also read compiled files."],
  ["web_search", "webSearch", false, "Web search", "Search words go to your model provider's own search tool."],
  ["vuln_lookups", "vulnLookups", false, "Vulnerability lookups", "Product names and versions are sent to the public advisory databases."],
  ["context_sizes", "contextSizes", true, "Request sizes in usage records", "Usage records also count the bytes of each part of a request, on this computer."],
  ["strict_offline", "strictOffline", false, "Strict offline mode", "OmniWarrant then connects only to your model provider and this computer."],
] as const;

async function prepareOptions(actions: ChatActions, a: Record<string, unknown>): Promise<PreparedAction> {
  const current = await actions.getSettings();
  const changes: Record<string, unknown> = {}, lines: string[] = [];
  for (const [arg, key, fallback, label, meaning] of onOffOptions) {
    const asked = a[arg];
    if (asked !== "on" && asked !== "off") continue;
    if ((current[key] ?? fallback) === (asked === "on")) continue;
    changes[key] = asked === "on";
    lines.push(asked === "on" ? `${label}: on. ${meaning}` : `${label}: off.${key === "strictOffline" ? " OmniWarrant can again connect to the other hosts you switched on." : ""}`);
  }
  const steps = Number(a.scan_steps);
  if (steps && steps !== current.steps) { changes.steps = steps; lines.push(`Steps per agent: ${current.steps} → ${steps}`); }
  const fallback = str(a.pentest_fallback_provider);
  if (fallback) {
    const next = fallback === "none" ? null : { provider: asProvider(fallback) };
    changes.pentestFallback = next;
    lines.push(next ? `New pentests fall back to ${providerLabel(next.provider, current.customEndpoints)}, which then also receives the target's data.` : "New pentests have no fallback provider.");
  }
  if (str(a.price_provider) || str(a.price_model)) {
    const provider = asProvider(required(a.price_provider, "the provider of the price")), model = required(a.price_model, "the model of the price");
    const input = Number(a.price_input_usd), output = Number(a.price_output_usd);
    const others = (current.modelPrices ?? []).filter(price => price.provider !== provider || price.model !== model);
    changes.modelPrices = [...others, { provider, model, input, output }];
    lines.push(`Price of ${model} (${providerLabel(provider, current.customEndpoints)}): $${input} in, $${output} out per million tokens. Spend limits are estimated with it.`);
  }
  const windowK = Number(a.context_window_k);
  if (windowK) {
    const provider = asProvider(required(a.context_provider, "the provider of the context window"));
    changes.providerContext = { ...current.providerContext, [provider]: { ...current.providerContext?.[provider], windowK } };
    lines.push(`Context window of ${providerLabel(provider, current.customEndpoints)}: ${windowK}K tokens.`);
  }
  if (!lines.length) throw new Error("Nothing to change: Settings already have those values.");
  const valid = settingsPatchSchema.safeParse(changes);
  if (!valid.success) throw new Error(valid.error.issues.slice(0, 3).map(issue => `${issue.path.join(".") || "settings"}: ${issue.message}`).join(" "));
  return card("set_options", "Change options", lines, { changes, before: before(current, Object.keys(changes)) });
}

const before = (current: SettingsView, keys: string[]) => JSON.stringify(keys.sort().map(key => [key, (current as unknown as Record<string, unknown>)[key] ?? null]));

export async function prepareReach(actions: ChatActions, name: string, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  const pentests = actions.pentests;
  switch (name) {
    case "update_findings": {
      const keys = words(a.keys);
      const patch = bulkTriagePatchSchema.parse({
        keys,
        ...(a.status && a.status !== "unchanged" ? { status: a.status } : {}),
        ...(str(a.reason) ? { reason: str(a.reason) } : {}),
        ...(a.disclosure && a.disclosure !== "unchanged" ? { disclosure: a.disclosure } : {}),
      });
      const [code, tested] = await Promise.all([actions.listFindings(), scope ? [] : pentests.findings()]);
      const known = new Map<string, { title: string; status: string; root?: string }>([...code, ...tested].map(finding => [finding.key, finding]));
      const found = patch.keys.map(key => {
        const finding = known.get(key);
        if (!finding) throw scope ? outsideScope(scope) : new Error(`There is no finding ${key}. Use keys from list_findings.`);
        if (scope && !inScope(scope, str(finding.root))) throw outsideScope(scope);
        return finding;
      });
      return card(name, `Triage ${found.length} findings`, [
        ...found.slice(0, 20).map(finding => `${finding.title} (now ${finding.status})`),
        ...(found.length > 20 ? [`and ${found.length - 20} more`] : []),
        ...(patch.status ? [`New status: ${patch.status}`] : []), ...(patch.reason ? [`Reason: ${patch.reason}`] : []), ...(patch.disclosure ? [`Report state: ${patch.disclosure}`] : []),
      ], { patch, before: found.map(finding => finding.status) });
    }
    case "export_files": {
      const what = str(a.what);
      if (scope && what !== "scan_report") throw pentestsOutside(scope);
      if (what === "findings") {
        const keys = words(a.keys);
        const request = exportRequestSchema.parse({ format: a.format, scope: keys.length ? "selected" : "all", ...(keys.length ? { keys } : {}) });
        return card(name, `Export ${keys.length ? `${keys.length} findings` : "all findings"} as ${request.format}`, ["The file is saved in OmniWarrant's exports folder on this computer. Nothing is sent."], { what, request });
      }
      if (what === "scan_report") {
        const scan = await actions.getScan(required(a.scan_id, "the scan"));
        if (scope && !inScope(scope, scan.root)) throw outsideScope(scope);
        return card(name, `Save the report of the scan of ${scan.project}`, ["Saved in OmniWarrant's exports folder on this computer."], { what, scanId: scan.id });
      }
      const id = required(a.pentest_id, "the pentest"), runId = required(a.run_id, "the run");
      const { pentest } = await pentests.get(id);
      const run = await pentests.getRun(id, runId);
      if (run.state === "running" || run.state === "queued") throw new Error("This run is still working. Export it when it ends.");
      return card(name, `Save files of a pentest run of ${pentest.targetUrl}`, [
        `What: ${what.replace("pentest_", "")}`, "Saved in OmniWarrant's exports folder on this computer. Test account credentials are left out.",
      ], { what, pentestId: id, runId });
    }
    case "open_finding_source": {
      const [scanId = "", findingId = "", more] = required(a.key, "the finding").split(":");
      if (!findingId || more !== undefined) throw new Error("Only a code finding has a file to open.");
      const finding = await actions.getFinding(scanId, findingId);
      if (scope && !inScope(scope, finding.root)) throw outsideScope(scope);
      return card(name, `Open the file of "${finding.title}"`, [`Project: ${finding.root}`, "It opens in your editor."], { scanId, findingId });
    }
    case "steer_assignment": {
      if (scope) throw pentestsOutside(scope);
      method(pentests.controlAssignment);
      const { pentest } = await pentests.get(String(a.pentest_id));
      const run = await pentests.getRun(pentest.id, String(a.run_id));
      const item = findAssignment(readIntents(run.events), a.assignment_id);
      const verb = a.action === "cancel" ? "cancel" : "pause";
      const refusal = controlRefusal(verb, item.data);
      if (refusal) throw new Error(refusal);
      const reason = verb === "cancel" ? required(a.reason, "why it is cancelled") : "";
      const label = item.label.replace(/\s+/g, " ").trim().slice(0, 120);
      return card(name, `${verb === "cancel" ? "Cancel" : "Pause"} the assignment "${label}"`, [`Pentest: ${pentest.name}`, ...(reason ? [`Reason: ${reason}`] : [])],
        { id: pentest.id, runId: run.id, intent: item.id, action: verb, reason });
    }
    case "resume_assignment": {
      if (scope) throw pentestsOutside(scope);
      method(pentests.controlAssignment);
      const { pentest } = await pentests.get(String(a.pentest_id));
      const run = await pentests.getRun(pentest.id, String(a.run_id));
      const item = findAssignment(readIntents(run.events), a.assignment_id);
      const refusal = controlRefusal("resume", item.data);
      if (refusal) throw new Error(refusal);
      const providers = await pentests.consentProviders?.(pentest.id);
      const label = item.label.replace(/\s+/g, " ").trim().slice(0, 120);
      return {
        ...card(name, `Resume the assignment "${label}"`, [
          `Pentest: ${pentest.name}`, `Scope: ${pentest.scope.length ? pentest.scope.join(", ") : "the target's host"}`, ...excludedLine(pentest.deny),
          `Authorized by: ${authorizer(pentest.authorization)}`, ...providersLine(providers), CONSENT_LINE,
        ], { id: pentest.id, runId: run.id, intent: item.id, revision: pentest.updatedAt, providers: [...(providers ?? [])] }),
        consent: consentNow("resume", pentest, providers),
      };
    }
    case "retest_finding": {
      if (scope) throw pentestsOutside(scope);
      method(pentests.retestIssue);
      const { pentest } = await pentests.get(String(a.pentest_id));
      const issue = required(a.issue_id, "the issue");
      const finding = (await pentests.findings()).find(item => item.issueId === issue && item.key.startsWith(`${pentest.id}:`));
      if (!finding?.retestable) throw new Error("That issue has no proof that can be replayed. Use the issueId of a finding marked retestable.");
      return {
        ...card(name, `Retest "${finding.title}"`, [
          `Pentest: ${pentest.name}`, `Scope: ${pentest.scope.length ? pentest.scope.join(", ") : "the target's host"}`, ...excludedLine(pentest.deny),
          `Authorized by: ${authorizer(pentest.authorization)}`, "Its proof of concept is sent to the target again.", CONSENT_LINE,
        ], { id: pentest.id, issue, revision: pentest.updatedAt }),
        consent: consentNow("start", pentest, undefined),
      };
    }
    case "manage_scan_imports": {
      if (scope) throw pentestsOutside(scope);
      const { pentest } = await pentests.get(String(a.pentest_id));
      if (a.action === "remove") {
        method(pentests.removeScanImport);
        const importId = required(a.import_id, "the import");
        return card(name, `Remove an import from ${pentest.name}`, [`Import: ${importId}`, "Its leads are removed."], { id: pentest.id, importId });
      }
      method(pentests.importScan);
      const request = scanImportSchema.parse({ path: a.path, ...(str(a.format) ? { format: str(a.format) } : {}) });
      return card(name, `Import a scan file into ${pentest.name}`, [`File: ${request.path}`, "What it reports becomes unverified leads inside the scope, never findings."], { id: pentest.id, request });
    }
    case "edit_pentest_memory": {
      if (scope) throw pentestsOutside(scope);
      const memory = need(actions).memory, what = str(a.action);
      if (what === "set_general_notes") return card(name, "Change the general pentest notes", [`New notes: ${str(a.notes) || "(empty)"}`], { what, notes: str(a.notes) });
      if (what === "forget_general") return card(name, "Forget the general pentest memory", ["This can't be undone."], { what });
      if (what === "forget_all") return card(name, "Forget everything pentests remember", ["Every target and the general notes. This can't be undone."], { what });
      const target = (await memory.view()).targets.find(item => item.id === str(a.target_id));
      if (!target) throw new Error("Nothing is remembered under that id. Use one from get_pentest_memory.");
      if (what === "forget_target") return card(name, `Forget ${target.origin}`, ["This can't be undone."], { what, targetId: target.id });
      return card(name, `Change the notes about ${target.origin}`, [`New notes: ${str(a.notes) || "(empty)"}`], { what: "set_target_notes", targetId: target.id, notes: str(a.notes) });
    }
    case "edit_saved_scope": {
      if (scope) throw pentestsOutside(scope);
      const library = method(actions.scopes), what = str(a.action);
      if (what === "create_client") {
        const client = clientInputSchema.parse({ name: a.name, notes: str(a.notes) });
        return card(name, `Add the client ${client.name}`, client.notes ? [`Notes: ${client.notes}`] : [], { what, client });
      }
      const all = await library.list();
      if (what === "update_scope") {
        const entry = all.scopes.find(item => item.id === str(a.id));
        if (!entry) throw new Error("There is no saved scope with that id. Use one from list_scopes.");
        const patch = scopePatchSchema.parse(Object.fromEntries(Object.entries({
          name: str(a.name), authorizedBy: str(a.authorized_by), authorizedOn: str(a.authorized_on), validUntil: str(a.valid_until),
          reference: str(a.reference), notes: str(a.notes), include: words(a.hosts), exclude: words(a.excluded_hosts),
        }).filter(([, value]) => value.length)));
        if (!Object.keys(patch).length) throw new Error("Nothing to change.");
        // The scope as it would be saved is checked now, so that a card never shows what Run would then refuse.
        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...kept } = entry;
        const merged = scopeInputSchema.safeParse({ ...kept, ...patch });
        if (!merged.success) throw new Error(merged.error.issues.slice(0, 3).map(issue => issue.message).join(" "));
        return card(name, `Edit the scope ${entry.name}`, [
          ...Object.entries(patch).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : value}`),
          "A record of what was agreed. Using it in a pentest never counts as confirming that pentest.",
        ], { what, id: entry.id, patch, before: JSON.stringify(entry) });
      }
      const client = all.clients.find(item => item.id === str(a.id));
      if (!client) throw new Error("There is no client with that id. Use one from list_scopes.");
      if (what === "delete_client") return card(name, `Delete the client ${client.name}`, ["This can't be undone."], { what, id: client.id, before: JSON.stringify(client) });
      const patch = clientPatchSchema.parse({ ...(str(a.name) ? { name: str(a.name) } : {}), ...(str(a.notes) ? { notes: str(a.notes) } : {}) });
      if (!Object.keys(patch).length) throw new Error("Nothing to change.");
      return card(name, `Edit the client ${client.name}`, Object.entries(patch).map(([key, value]) => `${key}: ${value}`), { what: "rename_client", id: client.id, patch, before: JSON.stringify(client) });
    }
    case "manage_subscription": {
      if (scope) throw settingsOutside(scope);
      need(actions);
      const provider = a.provider === "codex" ? "codex" as const : "claude-code" as const, program = provider === "codex" ? "Codex" : "Claude Code";
      const action = str(a.action) as SubscriptionActionInput["action"], account = str(a.account);
      const input: SubscriptionActionInput = { action, ...(account ? { account } : {}), ...(action === "move" ? { by: a.direction === "up" ? -1 as const : 1 as const } : {}) };
      const meaning: Record<SubscriptionActionInput["action"], string[]> = {
        install: [`Downloads and installs the ${program} program from its maker.`],
        signin: ["A sign-in window opens. Type your password there, never in this chat."],
        add: [`Adds another ${program} account; sign in to it in the window that opens.`],
        remove: ["Removes that account from OmniWarrant."],
        move: [`Moves that account ${a.direction === "up" ? "up" : "down"} in the order they are used.`],
      };
      if (!meaning[action]) throw new Error("Unknown action.");
      return card(name, `${program}: ${action}${account ? ` (${account})` : ""}`, meaning[action], { provider, input });
    }
    case "test_provider": {
      if (scope) throw settingsOutside(scope);
      need(actions);
      const provider = asProvider(required(a.provider, "the provider")), model = str(a.model);
      const settings = await actions.getSettings();
      return card(name, `Test ${providerLabel(provider, settings.customEndpoints)}`, [`Sends one very small request${model ? ` to ${model}` : ""}. It costs a little.`], { provider, model });
    }
    case "build_analyser": {
      if (scope) throw settingsOutside(scope);
      need(actions);
      return card(name, `Build the ${str(a.tool)} analysis tool`, ["Downloads and builds its image with Docker."], { tool: a.tool });
    }
    case "manage_mcp_server": {
      if (scope) throw settingsOutside(scope);
      const server = (await need(actions).mcp.list()).find(item => item.name === str(a.server) || item.id === str(a.server));
      if (!server) throw new Error("No MCP server has that name. The user adds one in Settings.");
      const action = str(a.action);
      const verbs: Record<string, [string, string]> = {
        enable: ["Switch on", "The Assistant can then call its tools, each on a card."], disable: ["Switch off", "Its tools are no longer offered."],
        remove: ["Remove", "This can't be undone."], test: ["Test", "Its program is started, or its address is asked, to list its tools."],
      };
      const [verb, meaning] = method(verbs[action]);
      return card(name, `${verb} the MCP server ${server.name}`, [meaning], { id: server.id, name: server.name, action });
    }
    case "set_options": {
      if (scope) throw settingsOutside(scope);
      return prepareOptions(actions, a);
    }
    case "manage_custom_endpoint": {
      if (scope) throw settingsOutside(scope);
      const current = await actions.getSettings(), list = current.customEndpoints ?? [], label = required(a.name, "the endpoint's name");
      const existing = list.find(item => item.name.toLowerCase() === label.toLowerCase());
      if (a.action === "remove") {
        if (!existing) throw new Error("There is no custom endpoint with that name.");
        if (current.provider === customRef(existing.id)) throw new Error("That endpoint is the default provider. Choose another default first.");
        return card(name, `Remove the endpoint ${existing.name}`, [`Address: ${endpointAddress(existing.baseUrl)}`], { endpoints: list.filter(item => item.id !== existing.id), before: before(current, ["customEndpoints"]) });
      }
      if (existing) throw new Error("An endpoint already has that name.");
      const endpoint = customEndpointSchema.parse({ id: randomUUID(), name: label, baseUrl: str(a.base_url), api: a.api, auth: "none" });
      return card(name, `Add the endpoint ${endpoint.name}`, [
        `Address: ${endpointAddress(endpoint.baseUrl)}`,
        "If you make it the provider of a scan or a pentest, source excerpts or the target's data are sent to that address.",
        "It is added without a key. Add one in Settings if it needs one.",
      ], { endpoints: [...list, endpoint], before: before(current, ["customEndpoints"]) });
    }
    default: throw new Error(`${name} does not need confirmation.`);
  }
}

/* ── Running a card ─────────────────────────────────────────────────────── */

const filePayload = z.object({ what: z.string(), request: z.unknown().optional(), scanId: z.string().optional(), pentestId: z.string().optional(), runId: z.string().optional() });

async function performExport(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link?: string }> {
  const p = filePayload.parse(payload), reach = need(actions), pentests = actions.pentests;
  const saved = async (name: string, body: string | Uint8Array, link?: string) => ({ result: `Saved ${await reach.writeExport(name, body)}`, ...(link ? { link } : {}) });
  if (p.what === "findings") {
    const made = await reach.exportFindings(exportRequestSchema.parse(p.request));
    return saved(made.name, made.body, "#/findings");
  }
  if (p.what === "scan_report") {
    const made = await reach.scanReport(String(p.scanId));
    return saved(made.name, made.text, scanLink(String(p.scanId)));
  }
  const id = String(p.pentestId), runId = String(p.runId), short = runId.slice(0, 8), link = runLink(id, runId);
  if (p.what === "pentest_report") return saved(`pentest-report-${short}.md`, await method(pentests.reportMarkdown).call(pentests, id, runId), link);
  if (p.what === "pentest_sarif") return saved(`pentest-${short}.sarif`, JSON.stringify(pentestFindingsSarif(await pentests.runFindings(id, runId)), null, 2), link);
  if (p.what === "pentest_bundle") {
    const bundle = await method(pentests.reportBundle).call(pentests, id, runId);
    return saved(bundle.name, new Uint8Array(await Bun.file(bundle.path).arrayBuffer()), link);
  }
  if (p.what === "pentest_har") {
    // Never with the credentials: a chat does not get to write them to a file.
    const har = await method(pentests.runHar).call(pentests, id, runId, { includeCredentials: false });
    return saved(har.name, har.text, link);
  }
  throw new Error("Unknown file.");
}

async function samePentest(actions: ChatActions, payload: Record<string, unknown>) {
  const { pentest } = await actions.pentests.get(String(payload.id));
  if (payload.revision === undefined || pentest.updatedAt !== payload.revision) throw changed(pentest.name);
  return pentest;
}

export async function performReach(actions: ChatActions, action: { tool: string; payload: Record<string, unknown> }, consent?: CardConsent): Promise<{ result: string; link?: string }> {
  const p = action.payload, pentests = actions.pentests;
  if (reachConsentTools.has(action.tool) && !consent) throw new Error("This needs your confirmation in the consent dialog.");
  switch (action.tool) {
    case "update_findings": {
      const patch = bulkTriagePatchSchema.parse(p.patch);
      const known = new Map([...await actions.listFindings(), ...await pentests.findings()].map(finding => [finding.key, finding.status]));
      if (patch.keys.some((key, index) => known.get(key) !== (p.before as string[])[index])) throw changed("A finding");
      await need(actions).updateFindings(patch);
      return { result: `Updated ${patch.keys.length} findings.`, link: findingLink(patch.keys[0]!) };
    }
    case "export_files": return performExport(actions, p);
    case "open_finding_source":
      await need(actions).openSource(String(p.scanId), String(p.findingId));
      return { result: "Opened the file in your editor." };
    case "steer_assignment": {
      const asked: AssignmentControlRequest = p.action === "cancel" ? { action: "cancel", reason: String(p.reason) } : { action: "pause" };
      await method(pentests.controlAssignment).call(pentests, String(p.id), String(p.runId), String(p.intent), asked);
      return { result: p.action === "cancel" ? "Asked to cancel the assignment." : "Asked to pause the assignment.", link: runLink(String(p.id), String(p.runId)) };
    }
    case "resume_assignment": {
      const pentest = await samePentest(actions, p);
      const providers = await pentests.consentProviders?.(pentest.id);
      if (JSON.stringify(providers ?? []) !== JSON.stringify(p.providers ?? [])) throw changed("The model provider");
      const approval = runApproval(consent!, "resume-assignment");
      await method(pentests.controlAssignment).call(pentests, pentest.id, String(p.runId), String(p.intent), { action: "resume", approval });
      return { result: "Asked to resume the assignment.", link: runLink(pentest.id, String(p.runId)) };
    }
    case "retest_finding": {
      const pentest = await samePentest(actions, p);
      const run = await method(pentests.retestIssue).call(pentests, pentest.id, String(p.issue), runApproval(consent!, "start"));
      return { result: "Started the retest.", link: runLink(pentest.id, run.id) };
    }
    case "manage_scan_imports": {
      const id = String(p.id);
      if (p.importId) {
        await method(pentests.removeScanImport).call(pentests, id, String(p.importId));
        return { result: "Removed the import.", link: runLink(id) };
      }
      await method(pentests.importScan).call(pentests, id, scanImportSchema.parse(p.request));
      return { result: "Imported the file's leads into the pentest.", link: runLink(id) };
    }
    case "edit_pentest_memory": {
      const memory = need(actions).memory;
      if (p.what === "set_general_notes") await memory.editGeneral({ notes: p.notes });
      else if (p.what === "forget_general") await memory.clearGeneral();
      else if (p.what === "forget_all") await memory.clear();
      else if (p.what === "forget_target") await memory.removeTarget(String(p.targetId));
      else {
        const target = (await memory.view()).targets.find(item => item.id === p.targetId);
        if (!target) throw changed("The memory");
        const { sites, mapped, tried, found, refused } = target;
        await memory.editTarget(target.id, { sites, mapped, tried, found, refused, notes: p.notes });
      }
      return { result: "Updated the pentest memory.", link: "#/settings" };
    }
    case "edit_saved_scope": {
      const library = method(actions.scopes);
      if (p.what === "create_client") await library.createClient(clientInputSchema.parse(p.client));
      else {
        const all = await library.list();
        const entry = (p.what === "update_scope" ? all.scopes : all.clients).find(item => item.id === p.id);
        if (JSON.stringify(entry) !== p.before) throw changed("That entry");
        if (p.what === "update_scope") await method(library.updateScope).call(library, String(p.id), p.patch);
        else if (p.what === "delete_client") await method(library.removeClient).call(library, String(p.id));
        else await method(library.updateClient).call(library, String(p.id), p.patch);
      }
      return { result: "Updated the Scope page.", link: "#/scope" };
    }
    case "manage_subscription": {
      const done = await need(actions).subscriptionAction(p.provider === "codex" ? "codex" : "claude-code", p.input as SubscriptionActionInput);
      const login = done.login;
      return { result: login ? (login.opened ? "Opened the sign-in window." : `Run this to sign in: ${login.command}`) : "Done.", link: "#/settings" };
    }
    case "test_provider": {
      const answer = await need(actions).testProvider(asProvider(String(p.provider)), str(p.model) || undefined);
      return { result: JSON.stringify(answer).slice(0, 600), link: "#/settings" };
    }
    case "build_analyser":
      await need(actions).buildAnalyser(p.tool as CodeTool);
      return { result: "Built the analysis tool.", link: "#/settings" };
    case "manage_mcp_server": {
      const mcp = need(actions).mcp, id = String(p.id);
      if (!(await mcp.list()).some(item => item.id === id && item.name === p.name)) throw changed("The MCP server");
      if (p.action === "test") return { result: `It answered with ${(await mcp.test(id)).length} tools.`, link: "#/settings" };
      if (p.action === "remove") await mcp.remove(id);
      else await mcp.setEnabled(id, p.action === "enable");
      return { result: "Done.", link: "#/settings" };
    }
    case "set_options": {
      const changes = settingsPatchSchema.parse(p.changes);
      if (before(await actions.getSettings(), Object.keys(changes)) !== p.before) throw changed("Settings");
      await actions.updateSettings(changes);
      return { result: "Updated the options.", link: "#/settings" };
    }
    case "manage_custom_endpoint": {
      if (before(await actions.getSettings(), ["customEndpoints"]) !== p.before) throw changed("Settings");
      await actions.updateSettings(settingsPatchSchema.parse({ customEndpoints: p.endpoints }));
      return { result: "Updated the custom endpoints.", link: "#/settings" };
    }
    default: throw new Error(`Unknown action ${action.tool}.`);
  }
}
