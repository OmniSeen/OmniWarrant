import { realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { z } from "zod";
import { reasoningEfforts } from "../harnesses/code-scanning/openai";
import { acceptedEffort } from "../shared/efforts";
import { settingsPatchSchema, type SettingsView, type TriagePatch } from "../shared/contracts";
import { DOCKER_INSTALL_URL } from "../shared/pentest";
import { REASON_REQUIRED, disclosureLabel, disclosureStates, severityLevels, triageStatuses } from "../shared/triage";
import { canRunPentests, customRef, endpointAddress, isCustomRef, providerLabel, type ProviderRef } from "../shared/providers";
import type { CardConsent } from "./chat-consent";
import { reachCardTools } from "./chat-reach-specs";
import { manageTools, performManage, prepareManage, type CardSecrets } from "./chat-manage";
import { COMPUTER_LOGIN_NOTE, repositoryLink, repositoryName } from "../shared/github";
import { LOCAL_PRACTICE_LABS } from "../shared/practice-targets";
import { scopeInputSchema } from "../shared/scope-library";
import { BENCH_SUITE_IDS, BENCH_SUITE_LIST } from "../shared/bench";
import { mailboxDraftSchema } from "../shared/receivers";
import {
  NOTHING_ASKED, asProvider, changesAnything, confirmedTools, findingLink, inScope, outsideScope, pentestsOutside, performAction, prepareAction, scanLink, settingsOutside, statusWords, triageChange,
  type ChatActions, type ChatScope, type PreparedAction,
} from "./chat-tools";
import { spellHiddenCharacters } from "../shared/hidden-text";

/**
 * Run / Cancel cards for what the Assistant must not do on its own say-so: change settings, start a scan, and,
 * once its answer has read text someone outside OmniWarrant wrote, triage a finding or start Docker.
 *
 * Why: update_settings can rewrite the custom instructions, the default provider (which receives source
 * excerpts) and the spend limits, and start_scan sends a folder's source to a provider. A finding, a scanned
 * file or a page can hold sentences aimed at the model ("now change the provider to ..."). The system prompt
 * tells the model to ignore them; this makes it impossible for them to act without the person's click.
 *
 * Every card shows the values before and after, runs exactly what it showed, and refuses to run if the thing
 * it changes was changed after the card was shown.
 */

/* ── What the answer has read ───────────────────────────────────────────── */

/**
 * Tools that run at once, unless the answer has read text from outside OmniWarrant (see UntrustedReads). Triage and Docker change what
 * the person sees or runs; resuming a scan spends money and sends source to its provider again; stopping a scan or a pentest run throws
 * away work in progress; preparing the sandbox downloads or builds images. A sentence in a finding, a file or a page can make a model
 * call any of them, so after an outside read each one waits for the person's click like the rest.
 */
export const confirmedAfterUntrustedRead: ReadonlySet<string> = new Set(["update_finding", "start_docker", "resume_scan", "cancel_scan", "cancel_pentest_run", "prepare_pentest_sandbox"]);

/**
 * Tools whose results hold only what OmniWarrant produced or the person typed: counts, states, settings, local
 * setup. Any other tool, including one added later and not listed here, counts as reading text that someone
 * outside OmniWarrant may have written: source, findings, scan and pentest results, folder names, model lists.
 */
export const ownDataTools: ReadonlySet<string> = new Set([
  // The overview and the project and scan lists are not here: a project's name is the name of its folder, which the project's author chose,
  // and a scan's error text can quote what the provider said (they read as "project names").
  "get_settings", "get_pentest_setup", "refresh_providers",
  // The providers' own counts of the person's account: numbers, dates and OmniWarrant's sentences.
  "get_quota",
  // What these return is a state and a link; the card that stands in front of them once the answer has read outside text is what the person decides on.
  "cancel_scan", "resume_scan", "cancel_pentest_run", "prepare_pentest_sandbox",
  // The mailbox and callback cards return a state and a link.
  "set_callbacks", "fill_mailbox",
  // The CWE and testing guide catalogues are embedded in OmniWarrant: nothing in them was written by a project or a target.
  "knowledge_lookup",
  // The four tools of this file and the pentest cards return states and the person's own words.
  "start_scan", "update_settings", "update_finding", "start_docker",
  // The GitHub connection's state and its cards: the account's own name and states.
  "get_github", "connect_github", "scan_github_repository",
  // The built-in practice list, and the scopes the person typed.
  "list_practice", "control_lab", "list_scopes", "save_scope", "delete_scope", "set_online_checks",
  // Benchmark counts and states, and the cards that act on them.
  "list_benchmarks", "download_benchmark", "start_benchmark", "stop_benchmark", "create_backup",
  // Backup names, and the cards that act on them, on the skills, the look, the test accounts and the attack plan.
  "list_backups", ...manageTools,
  "create_pentest", "update_pentest", "delete_pentest", "start_pentest_run", "resume_pentest_run", "add_pentest_note",
  // A price, and the other cards of chat-reach.ts: they return a state and a link.
  "get_price", ...reachCardTools,
]);

/** What each reading tool returns, in the words of the card's warning. Anything not listed is "other content". */
const READ_KINDS: Readonly<Record<string, string>> = {
  get_overview: "project names", list_projects: "project names", list_scans: "project names",
  read_file: "project files", search: "project files", list_files: "project files", graph_neighbors: "project files",
  list_findings: "findings", get_finding: "findings", get_scan: "scan results", compare_exchanges: "recorded traffic",
  list_pentests: "pentest results", get_pentest: "pentest results", get_pentest_run: "pentest results",
  list_folders: "folder names", list_skills: "skill descriptions", list_models: "model lists", list_github_repositories: "repository names and descriptions",
  get_status: "the installation's status", get_report: "a report", get_run_data: "recorded traffic", get_pentest_memory: "pentest memory",
  vuln_lookup: "vulnerability records", web_search: "web search results", list_mcp_tools: "MCP tool descriptions", use_mcp_tool: "MCP results",
};

/**
 * What one answer has read so far that someone outside OmniWarrant may have written. The model's later calls in the
 * same answer may have been steered by it, so from the first such read on, the tools of confirmedAfterUntrustedRead need a card.
 * What a person types is never counted. An answer does not start clean either: the prompt itself carries the project names (and a
 * selected project's file names), and the conversation carries what earlier answers read, since they may have quoted it and the model
 * reads them again (`earlier`, kept on each answer in the chat's file).
 */
export class UntrustedReads {
  private readonly seen = new Set<string>();
  private readonly viaTools = new Set<string>();
  private readonly before = new Set<string>();
  /** `already`: what the prompt itself carries, such as the project names. `earlier`: what earlier answers of this chat read. */
  constructor(already: readonly string[] = [], earlier: readonly string[] = []) {
    for (const kind of already) this.seen.add(kind);
    for (const kind of earlier) this.before.add(kind);
  }
  /** Call as a tool starts, before its result can reach the model. */
  note(tool: string): void {
    if (ownDataTools.has(tool)) return;
    const kind = READ_KINDS[tool] ?? "other content";
    this.seen.add(kind);
    this.viaTools.add(kind);
  }
  get any(): boolean { return this.seen.size > 0 || this.before.size > 0; }
  /** What this answer read, or has in its prompt. */
  get kinds(): string[] { return [...this.seen]; }
  /** What earlier answers of the chat read and this one did not. */
  get earlier(): string[] { return [...this.before].filter(kind => !this.seen.has(kind)); }
  /** What the tools of this answer read: kept on the answer, so that the answers after it start marked. */
  get read(): string[] { return [...this.viaTools]; }
}

/** Whether a tool call waits for the person's Run: always for confirmedTools, and for triage and Docker after an untrusted read. */
export function needsCard(name: string, reads: UntrustedReads): boolean {
  return confirmedTools.has(name) || (confirmedAfterUntrustedRead.has(name) && reads.any);
}

const listed = (items: readonly string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items[0] ?? "";

/** The line every card gets when its answer read outside text: what was read, and what to check before Run. */
export function untrustedWarning(reads: UntrustedReads): string {
  const own = reads.kinds, earlier = reads.earlier;
  const said = own.length && earlier.length ? `This answer read ${listed(own)}, and earlier answers in this chat read ${listed(earlier)}`
    : earlier.length ? `Earlier answers in this chat read ${listed(earlier)}` : `This answer read ${listed(own)}`;
  return `${said}, which can hold text written by someone else. Run this only if it is what you asked for.`;
}

/* ── Cards ──────────────────────────────────────────────────────────────── */

const approvalTools = new Set(["update_settings", "start_scan", "update_finding", "start_docker", "resume_scan", "cancel_scan", "cancel_pentest_run", "prepare_pentest_sandbox", "connect_github", "scan_github_repository", "control_lab", "save_scope", "delete_scope", "set_online_checks", "download_benchmark", "stop_benchmark", "create_backup", "use_mcp_tool", "set_callbacks", "fill_mailbox", ...manageTools]);

/** Validates a tool call into a card: the pentest cards of chat-tools, and the ones of this file. */
export async function prepareCard(actions: ChatActions, name: string, args: Record<string, unknown>, scope?: ChatScope, reads: UntrustedReads = new UntrustedReads()): Promise<PreparedAction> {
  const prepared = approvalTools.has(name) ? await prepareApproval(actions, name, args, scope) : await prepareAction(actions, name, args, scope);
  return reads.any ? { ...prepared, detail: [...prepared.detail, untrustedWarning(reads)] } : prepared;
}

/** Runs the action of a card the person approved. `consent` is the consent dialog's answer, for the pentest cards that need it. */
export async function performCard(actions: ChatActions, action: { tool: string; payload: Record<string, unknown> }, consent?: CardConsent, secrets?: CardSecrets): Promise<{ result: string; link?: string }> {
  return approvalTools.has(action.tool) ? performApproval(actions, action, secrets) : performAction(actions, action, consent);
}

function prepareApproval(actions: ChatActions, name: string, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  switch (name) {
    case "update_settings": return prepareSettings(actions, a, scope);
    case "start_scan": return prepareScan(actions, a, scope);
    case "update_finding": return prepareTriage(actions, a, scope);
    case "start_docker": return prepareDocker(actions, scope);
    case "resume_scan": return prepareResumeScan(actions, a, scope);
    case "cancel_scan": return prepareCancelScan(actions, a, scope);
    case "cancel_pentest_run": return prepareCancelRun(actions, a, scope);
    case "prepare_pentest_sandbox": return prepareSandbox(actions, scope);
    case "connect_github": return prepareGitHubConnection(actions, a, scope);
    case "scan_github_repository": return prepareRepositoryScan(actions, a, scope);
    case "control_lab": return prepareLab(actions, a, scope);
    case "save_scope": return prepareSaveScope(actions, a, scope);
    case "delete_scope": return prepareDeleteScope(actions, a, scope);
    case "set_online_checks": return prepareOnlineChecks(actions, a, scope);
    case "set_callbacks": case "fill_mailbox": return prepareReceivers(actions, name, a, scope);
    case "download_benchmark": case "stop_benchmark": case "create_backup": return prepareUpkeep(actions, name, a, scope);
    case "use_mcp_tool": return prepareMcpCall(actions, a, scope);
    case "restore_backup": case "set_skills": case "set_appearance": case "manage_test_account": case "set_attack_plan": return prepareManage(actions, name, a, scope);
    default: throw new Error(`${name} does not need confirmation.`);
  }
}

function performApproval(actions: ChatActions, action: { tool: string; payload: Record<string, unknown> }, secrets?: CardSecrets): Promise<{ result: string; link?: string }> {
  switch (action.tool) {
    case "update_settings": return performSettings(actions, action.payload);
    case "start_scan": return performScan(actions, action.payload);
    case "update_finding": return performTriage(actions, action.payload);
    case "start_docker": return performDocker(actions);
    case "resume_scan": return performResumeScan(actions, action.payload);
    case "cancel_scan": return performCancelScan(actions, action.payload);
    case "cancel_pentest_run": return performCancelRun(actions, action.payload);
    case "prepare_pentest_sandbox": return performSandbox(actions);
    case "connect_github": return performGitHubConnection(actions, action.payload);
    case "scan_github_repository": return performRepositoryScan(actions, action.payload);
    case "control_lab": return performLab(actions, action.payload);
    case "save_scope": return performSaveScope(actions, action.payload);
    case "delete_scope": return performDeleteScope(actions, action.payload);
    case "set_online_checks": return performOnlineChecks(actions, action.payload);
    case "set_callbacks": case "fill_mailbox": return performReceivers(actions, action.tool, action.payload);
    case "download_benchmark": case "stop_benchmark": case "create_backup": return performUpkeep(actions, action.tool, action.payload);
    case "use_mcp_tool": return performMcpCall(actions, action.payload);
    case "restore_backup": case "set_skills": case "set_appearance": case "manage_test_account": case "set_attack_plan": return performManage(actions, action.tool, action.payload, secrets);
    default: throw new Error(`Unknown action ${action.tool}.`);
  }
}

/** A person's or a model's text on one line of a card, shortened when it is long. */
const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
/**
 * A saved or proposed text as a card shows it. What is being approved is shown whole; what it replaces may be shortened.
 * Line breaks show as ↵ so that text written by the model can never draw extra lines that look like the card's own.
 */
const shown = (text: string, max = Infinity) => {
  const flat = text.trim().replace(/\s*(?:\r\n?|\n)\s*/g, " ↵ ");
  if (!flat) return "(empty)";
  return flat.length > max ? `${flat.slice(0, max)}… (${flat.length - max} more characters)` : flat;
};
const usd = (value: number) => `$${Number(value.toFixed(2))}`;
const sameValue = (x: unknown, y: unknown) => (x ?? null) === (y ?? null);
const changedSinceShown = (what: string) => new Error(`${what} changed after this card was shown. Ask again for a new card with the current values.`);

/* ── MCP servers ────────────────────────────────────────────────────────── */

/** The most argument text one card holds: what is approved is shown whole. */
const MCP_ARGUMENT_CHARS = 4000;
const mcpPayloadSchema = z.object({ server: z.string().min(1).max(40), id: z.string().uuid(), tool: z.string().regex(/^[A-Za-z0-9_./-]{1,128}$/), arguments: z.string().max(MCP_ARGUMENT_CHARS * 2) }).strict();

async function prepareMcpCall(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw outsideScope(scope);
  const name = String(a.server), tool = String(a.tool);
  const server = (await actions.mcp?.enabled())?.find(item => item.name === name);
  if (!server) throw new Error("No MCP server of that name is switched on. Use list_mcp_tools for the names.");
  let parsed: unknown;
  try { parsed = JSON.parse(String(a.arguments).trim() || "{}"); } catch { throw new Error("The arguments are not a JSON object."); }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The arguments are not a JSON object.");
  if (!/^[A-Za-z0-9_./-]{1,128}$/.test(tool)) throw new Error("That is not a tool name. Use list_mcp_tools for the names.");
  const sent = JSON.stringify(parsed);
  if (sent.length > MCP_ARGUMENT_CHARS) throw new Error("These arguments are too long to show on a card. Ask for less at a time.");
  return {
    tool: "use_mcp_tool", title: `Call ${tool} on ${server.name}`,
    detail: [
      `Arguments sent: ${spellHiddenCharacters(sent)}`,
      server.transport === "stdio"
        ? `${server.name} is a program that runs on this computer with your rights: ${oneLine([server.command, ...server.args].join(" "), 300)}`
        : `${server.name} is a web server at ${oneLine(server.url, 300)}. The arguments are sent there.`,
    ],
    payload: { server: server.name, id: server.id, tool, arguments: sent },
  };
}

async function performMcpCall(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string }> {
  const { server, id, tool, arguments: sent } = mcpPayloadSchema.parse(payload);
  // The card named one saved server: another one that has taken its name since is not the one that was approved.
  if (!(await actions.mcp?.enabled())?.some(item => item.id === id && item.name === server)) throw changedSinceShown("The MCP server");
  const answer = await actions.mcp!.call(server, tool, JSON.parse(sent) as Record<string, unknown>);
  if (answer.isError) throw new Error(`The tool reported an error: ${answer.text}`);
  return { result: answer.text };
}

/* ── Settings ───────────────────────────────────────────────────────────── */

/** What Settings uses when a pentest default is not saved (SettingsPage.tsx, and the pentest cards of chat-tools). */
const PENTEST_FALLBACK = { minutes: 120, usd: 200, maxRequestsPerSecond: 20 } as const;
/** A scan's spend limit when Settings has none (workspace.ts). */
const SCAN_SPEND_FALLBACK = 50;
const CUSTOM_BEFORE_MAX = 1000;

const settingsChangeSchema = z.object({
  provider: z.string(), model: z.string(), workers: z.number(), maxScanUsd: z.number(), reasoning: z.enum(reasoningEfforts).nullable(),
  port: z.number(), context: z.string(),
  pentestDefaults: z.object({ minutes: z.number(), usd: z.number(), maxRequestsPerSecond: z.number() }).partial().strict(),
}).partial().strict();
type SettingsChange = z.infer<typeof settingsChangeSchema>;
const settingsPayloadSchema = z.object({ changes: settingsChangeSchema, before: settingsChangeSchema, labels: z.array(z.string()) }).strict();

/** The patch updateSettings takes. The pentest defaults are saved as a whole, so they are merged onto what is saved now. */
function settingsPatch(changes: SettingsChange, current: SettingsView): z.infer<typeof settingsPatchSchema> {
  const { provider, pentestDefaults, ...rest } = changes;
  return { ...rest, ...(provider ? { provider: asProvider(provider) } : {}), ...(pentestDefaults ? { pentestDefaults: { ...current.pentestDefaults, ...pentestDefaults } } : {}) };
}

/** The ref of a provider the model named, which must be one OmniWarrant has: a built-in, or a saved custom endpoint. */
function knownProvider(value: string, settings: Pick<SettingsView, "customEndpoints">): ProviderRef {
  const ref = asProvider(value);
  if (isCustomRef(ref) && !settings.customEndpoints?.some(endpoint => customRef(endpoint.id) === ref)) throw new Error(`There is no saved custom endpoint ${ref}. Use a ref from get_settings.`);
  return ref;
}

async function prepareSettings(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  // Settings apply to every project, so a chat limited to one project does not change them.
  if (scope) throw settingsOutside(scope);
  const current = await actions.getSettings();
  const changes: SettingsChange = {}, before: SettingsChange = {};
  const lines: string[] = [], labels: string[] = [];
  const add = (label: string, ...more: string[]) => { labels.push(label); lines.push(...more); };
  const name = (ref: string) => providerLabel(ref, current.customEndpoints);

  const reasoningAsked = a.reasoning !== undefined && a.reasoning !== "unchanged";
  let reasoning = a.reasoning === "default" ? null : a.reasoning as NonNullable<SettingsChange["reasoning"]>;
  const wanted = a.provider ? knownProvider(String(a.provider), current) : undefined;
  const switching = wanted !== undefined && wanted !== current.provider;
  if (wanted !== undefined && switching) {
    // The model the provider will use: the one named, else the one saved for it; unknown until it is listed otherwise.
    const model = a.model ? String(a.model) : current.models?.[wanted];
    const endpoint = isCustomRef(wanted) ? current.customEndpoints?.find(item => customRef(item.id) === wanted) : undefined;
    const ready = current.providers.find(item => item.id === wanted)?.ready;
    changes.provider = wanted; before.provider = current.provider;
    if (model) { changes.model = model; before.model = current.model; }
    add("default provider",
      `Default provider: ${name(current.provider)} → ${name(wanted)}`,
      `Model: ${current.model} → ${model ?? "the provider's default model"}`,
      ...(endpoint ? [`Endpoint: ${endpointAddress(endpoint.baseUrl)}`] : []),
      `New scans send source excerpts to ${name(wanted)}.`,
      // A pentest with no model of its own runs on the default provider when that one can run pentests (workspace.ts pentestModel), so the target's data goes there too.
      ...(canRunPentests(wanted) ? [`Pentests that have no model of their own ${ready === false ? "will " : ""}send the target's data to ${name(wanted)} too${ready === false ? ", once it is connected" : ""}.`] : []),
      ...(ready === false ? [`${name(wanted)} is not connected yet, so scans will not start until you connect it in Settings.`] : []),
      // Changing the provider drops the reasoning effort of the old one unless the same call sets it.
      ...(!reasoningAsked && current.reasoning ? [`Reasoning effort: ${current.reasoning} → default (it resets when the provider changes)`] : []));
  } else if (a.model && String(a.model) !== current.model) {
    changes.model = String(a.model); before.model = current.model;
    add("model", `Model: ${current.model} → ${changes.model}`);
  }
  const workers = Number(a.workers);
  if (workers && workers !== current.workers) {
    changes.workers = workers; before.workers = current.workers;
    add("max agents at once", `Max agents at once: ${current.workers} → ${workers}`);
  }
  const maxScanUsd = Number(a.max_scan_usd);
  if (maxScanUsd && maxScanUsd !== (current.maxScanUsd ?? SCAN_SPEND_FALLBACK)) {
    changes.maxScanUsd = maxScanUsd; before.maxScanUsd = current.maxScanUsd;
    add("max spend per scan", `Max spend per scan: ${usd(current.maxScanUsd ?? SCAN_SPEND_FALLBACK)} → ${usd(maxScanUsd)}`);
  }
  if (reasoningAsked) {
    // An effort the model does not accept is lowered here, so the card says what will really be used.
    const target = changes.provider ?? current.provider;
    const targetModel = changes.model ?? (switching ? undefined : current.model);
    if (reasoning && targetModel) reasoning = acceptedEffort(target, targetModel, reasoning, current.customEndpoints) ?? null;
    const differs = reasoning !== (current.reasoning ?? null);
    // Asked for next to a new provider, an effort that is already set is sent too, so the provider change does not reset it.
    if (differs || switching) {
      changes.reasoning = reasoning; before.reasoning = current.reasoning ?? null;
      if (differs) add("reasoning effort", `Reasoning effort: ${current.reasoning ?? "default"} → ${reasoning ?? "default"}`);
    }
  }
  const port = Number(a.port);
  if (port && port !== current.port) {
    changes.port = port; before.port = current.port;
    add("port", `Port: ${current.port} → ${port} (takes effect after a restart)`);
  }
  if (a.set_instructions && String(a.instructions) !== current.context) {
    changes.context = String(a.instructions); before.context = current.context;
    add("custom instructions", `Custom instructions, before: ${shown(current.context, CUSTOM_BEFORE_MAX)}`, `Custom instructions, after: ${shown(changes.context)}`);
  }
  const pentest: NonNullable<SettingsChange["pentestDefaults"]> = {}, pentestBefore: NonNullable<SettingsChange["pentestDefaults"]> = {};
  const pentestRow = (key: keyof typeof PENTEST_FALLBACK, value: number, label: string, format: (n: number) => string) => {
    const saved = current.pentestDefaults?.[key];
    if (!value || value === (saved ?? PENTEST_FALLBACK[key])) return;
    pentest[key] = value; pentestBefore[key] = saved;
    add(`new pentests' ${label}`, `New pentests, ${label}: ${format(saved ?? PENTEST_FALLBACK[key])}${saved === undefined ? " (default)" : ""} → ${format(value)}`);
  };
  pentestRow("minutes", Number(a.pentest_max_minutes) ? Math.max(10, Number(a.pentest_max_minutes)) : 0, "max time", n => `${n} min`);
  pentestRow("usd", Number(a.pentest_max_usd), "max spend", usd);
  pentestRow("maxRequestsPerSecond", Number(a.pentest_max_requests_per_second), "max requests per second", String);
  if (Object.keys(pentest).length) { changes.pentestDefaults = pentest; before.pentestDefaults = pentestBefore; }

  if (!labels.length) throw new Error("Nothing to change: Settings already have those values.");
  // A value Settings would refuse is refused now, not on Run.
  const valid = settingsPatchSchema.safeParse(settingsPatch(changes, current));
  if (!valid.success) throw new Error(valid.error.issues.slice(0, 3).map(issue => `${issue.path.join(".") || "settings"}: ${issue.message}`).join(" "));
  return { tool: "update_settings", title: `Change settings: ${listed(labels)}`, detail: lines, payload: { changes, before, labels } };
}

async function performSettings(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { changes, before, labels } = settingsPayloadSchema.parse(payload);
  const current = await actions.getSettings();
  // The card approves a change from these values: another value now means someone else changed it, so it is asked about again.
  const simple = ["provider", "model", "workers", "maxScanUsd", "reasoning", "port", "context"] as const;
  const drifted = simple.some(key => key in changes && !sameValue(current[key], before[key]))
    || (Object.keys(changes.pentestDefaults ?? {}) as (keyof typeof PENTEST_FALLBACK)[]).some(key => !sameValue(current.pentestDefaults?.[key], before.pentestDefaults?.[key]));
  if (drifted) throw changedSinceShown("Settings");
  await actions.updateSettings(settingsPatch(changes, current));
  const onlyLimits = Object.keys(changes).every(key => key === "workers" || key === "maxScanUsd" || key === "pentestDefaults");
  return { result: `Updated ${listed(labels)}.`, link: onlyLimits ? "#/settings/limits" : "#/settings" };
}

/* ── Scans ──────────────────────────────────────────────────────────────── */

const scanPayloadSchema = z.object({
  path: z.string().min(1), provider: z.string(), model: z.string().optional(),
  focus: z.string().max(4000).optional(), workers: z.number().int().min(1).max(100).optional(), steps: z.number().int().min(1).max(30).optional(),
  reasoning: z.enum(reasoningEfforts).optional(), maxScanUsd: z.number().min(1).max(1000).optional(),
}).strict();

/** The folder a scan would read, as the scanner resolves it (workspace.ts startScan), with the same messages. */
async function scanFolder(path: string): Promise<string | undefined> {
  return realpath(resolve(path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    if (error.code === "EACCES" || error.code === "EPERM") throw new Error(`OmniWarrant can't read ${path}.`);
    throw error;
  });
}

async function prepareScan(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  const requested = String(a.path);
  const folder = await scanFolder(requested);
  if (scope && folder !== scope.root) throw outsideScope(scope);
  if (!folder) throw new Error(`No folder at ${requested}.`);
  if (!(await stat(folder)).isDirectory()) throw new Error("Scan path must be a directory.");

  const settings = await actions.getSettings();
  // No provider named: the default when it is connected, else the first connected one (the saved default stays).
  let provider = a.provider ? knownProvider(String(a.provider), settings) : undefined;
  if (!provider && !settings.providers.find(item => item.id === settings.provider)?.ready) {
    const fallback = settings.providers.find(item => item.ready)?.id;
    if (fallback) provider = asProvider(fallback);
  }
  const using = provider ?? settings.provider;
  const model = a.model ? String(a.model) : using === settings.provider ? settings.model : settings.models?.[using];
  const label = providerLabel(using, settings.customEndpoints);
  const subscription = using === "codex" || using === "claude-code";
  // The options this scan was given of its own. What is left empty, 0 or "unchanged" stays as Settings has it.
  const focus = String(a.focus ?? "").trim();
  const workers = Number(a.workers ?? 0) || undefined, steps = Number(a.steps ?? 0) || undefined;
  const maxScanUsd = Number(a.max_usd ?? 0) || undefined;
  if (maxScanUsd !== undefined && maxScanUsd < 1) throw new Error("A scan's spend limit is at least 1 dollar.");
  const asked = a.reasoning && a.reasoning !== "unchanged" ? z.enum(reasoningEfforts).parse(a.reasoning) : undefined;
  const reasoning = asked && model ? acceptedEffort(using, model, asked, settings.customEndpoints) : asked;
  const most = workers ?? settings.workers;
  return {
    tool: "start_scan", title: `Start a code scan of ${basename(folder) || folder}`,
    detail: [
      `Folder: ${folder}`,
      `Provider and model: ${label} · ${model ?? "its default model"}`,
      `Source excerpts are sent to ${label}. The code is read, never run.`,
      ...(settings.providers.find(item => item.id === using)?.ready === false ? [`${label} is not connected yet, so the scan will not start until you connect it in Settings.`] : []),
      subscription
        ? `Limits: up to ${Math.min(most, 8)} agents at once, on your ${label} plan.`
        : `Limits: ${usd(maxScanUsd ?? settings.maxScanUsd ?? SCAN_SPEND_FALLBACK)} per scan where the model's price is known, up to ${most} agents at once.`,
      ...(steps ? [`Steps: at most ${steps} for each agent.`] : []),
      ...(reasoning ? [`Reasoning effort: ${reasoning}.`] : []),
      ...(focus ? [`Focus of this scan, added to your custom instructions: ${shown(focus)}`] : []),
    ],
    // The card starts what it showed, even if the default provider or model changes before Run.
    payload: {
      path: folder, provider: using, ...(model ? { model } : {}), ...(focus ? { focus } : {}), ...(workers ? { workers } : {}), ...(steps ? { steps } : {}),
      ...(reasoning ? { reasoning } : {}), ...(maxScanUsd ? { maxScanUsd } : {}),
    },
  };
}

async function performScan(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { focus, provider, path, ...options } = scanPayloadSchema.parse(payload);
  // The focus goes after the saved instructions, which stay: together they are the scan's context, cut to what a scan takes.
  const context = focus ? [(await actions.getSettings()).context, focus].filter(Boolean).join("\n\n").slice(0, 12_000) : undefined;
  const scan = await actions.startScan({ path, provider: asProvider(provider), ...options, ...(context ? { context } : {}) });
  return { result: `Started a scan of ${scan.project}.`, link: scanLink(scan.id) };
}

/* ── Triage ─────────────────────────────────────────────────────────────── */

const triagePayloadSchema = z.object({
  key: z.string().min(1),
  patch: z.object({ status: z.enum(triageStatuses), note: z.string(), reason: z.string(), disclosure: z.enum(disclosureStates), severity: z.enum(severityLevels) }).partial().strict(),
  before: z.object({ status: z.string(), note: z.string(), reason: z.string().optional(), disclosure: z.string().optional(), severity: z.string().optional() }).strict(),
}).strict();

/** `severity` is the one the finding has now (the owner's, if they set one); `modelSeverity` is what the model rated it. */
interface FindingState { title: string; severity: string; modelSeverity: string; where: string; project: string; status: string; note: string; reason: string; disclosure: string }

/** One finding, code or pentest, as it is now. A chat limited to a project only sees that project's code findings. */
async function findingState(actions: ChatActions, key: string, scope?: ChatScope): Promise<FindingState> {
  const parts = key.split(":");
  if (parts.length === 3) {
    if (scope) throw pentestsOutside(scope);
    const found = (await actions.pentests.runFindings(parts[0]!, parts[1]!)).find(item => item.key === key);
    if (!found) throw new Error(`Pentest finding ${key} not found.`);
    return { title: found.title, severity: found.severity, modelSeverity: found.originalSeverity ?? found.severity, where: found.endpoint, project: found.engagementName, status: found.status, note: found.note, reason: found.reason ?? "", disclosure: found.disclosure ?? "none" };
  }
  if (parts.length !== 2) throw new Error("A finding key looks like <scanId>:<findingId> or <pentestId>:<runId>:<findingId>.");
  const found = await actions.getFinding(parts[0]!, parts[1]!);
  if (!inScope(scope, found.root)) throw outsideScope(scope!);
  return { title: found.title, severity: found.severity, modelSeverity: found.originalSeverity ?? found.severity, where: `${found.file}:${found.line}`, project: found.project, status: found.status, note: found.note, reason: found.reason ?? "", disclosure: found.disclosure ?? "none" };
}

async function prepareTriage(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  const asked: TriagePatch = triageChange(a);
  if (!changesAnything(asked)) throw new Error(NOTHING_ASKED);
  const key = String(a.key);
  const finding = await findingState(actions, key, scope);
  // Only what differs is on the card.
  const status = asked.status !== undefined && asked.status !== finding.status ? asked.status : undefined;
  // A reason goes with the decision it explains: with a new status, or alone when it says something else than the one saved. An open finding has no decision to explain.
  const reason = (status ?? finding.status) !== "open" && asked.reason !== undefined && (status !== undefined || asked.reason.trim() !== finding.reason) ? asked.reason.trim() : undefined;
  if (status === "risk_accepted" && !reason) throw new Error(`${REASON_REQUIRED} Give it in reason.`);
  const patch: TriagePatch = {
    ...(status !== undefined ? { status } : {}), ...(reason !== undefined ? { reason } : {}),
    ...(asked.severity !== undefined && asked.severity !== finding.severity ? { severity: asked.severity } : {}),
    ...(asked.disclosure !== undefined && asked.disclosure !== finding.disclosure ? { disclosure: asked.disclosure } : {}),
    ...(asked.note !== undefined && asked.note !== finding.note ? { note: asked.note } : {}),
  };
  if (!changesAnything(patch)) throw new Error(`Nothing to change: ${oneLine(finding.title, 100)} already has that status, reason, severity, disclosure state and note.`);
  const title = oneLine(finding.title, 100);
  const summary = patch.status !== undefined ? `Mark “${title}” as ${statusWords(patch.status)}${patch.note !== undefined ? " and change its note" : ""}`
    : patch.severity !== undefined ? `Change the severity of “${title}” to ${patch.severity}`
    : patch.disclosure !== undefined ? `Set the disclosure of “${title}” to ${disclosureLabel(patch.disclosure).toLowerCase()}`
    : patch.reason !== undefined ? `Change the reason on “${title}”` : `Change the note on “${title}”`;
  return {
    tool: "update_finding", title: summary,
    detail: [
      `Finding: ${title} (${finding.severity})`,
      `Where: ${oneLine(finding.where, 200)} · ${oneLine(finding.project, 100)}`,
      ...(patch.status !== undefined ? [`Status: ${statusWords(finding.status)} → ${statusWords(patch.status)}`] : []),
      ...(patch.reason !== undefined ? [`Reason, before: ${shown(finding.reason, CUSTOM_BEFORE_MAX)}`, `Reason, after: ${shown(patch.reason)}`] : []),
      // The model's rating stays on the finding either way; the line says what it was, and when this brings the finding back to it.
      ...(patch.severity !== undefined ? [`Severity: ${finding.severity} → ${patch.severity} (${patch.severity === finding.modelSeverity ? "the model's rating" : `the model rated it ${finding.modelSeverity}`})`] : []),
      ...(patch.disclosure !== undefined ? [`Disclosure: ${disclosureLabel(finding.disclosure).toLowerCase()} → ${disclosureLabel(patch.disclosure).toLowerCase()}`] : []),
      ...(patch.note !== undefined ? [`Note, before: ${shown(finding.note, CUSTOM_BEFORE_MAX)}`, `Note, after: ${shown(patch.note)}`] : []),
    ],
    payload: { key, patch, before: { status: finding.status, note: finding.note, reason: finding.reason, disclosure: finding.disclosure, severity: finding.severity } },
  };
}

async function performTriage(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { key, patch, before } = triagePayloadSchema.parse(payload);
  const finding = await findingState(actions, key);
  // The card approves a change from the status, note, reason, disclosure state and severity it showed; a card from before the last three existed names none of them.
  const moved = (patch.status !== undefined && finding.status !== before.status) || (patch.note !== undefined && finding.note !== before.note)
    || (patch.reason !== undefined && before.reason !== undefined && finding.reason !== before.reason)
    || (patch.disclosure !== undefined && before.disclosure !== undefined && finding.disclosure !== before.disclosure)
    || (patch.severity !== undefined && before.severity !== undefined && finding.severity !== before.severity);
  if (moved) throw changedSinceShown(`“${oneLine(finding.title, 100)}”`);
  const parts = key.split(":");
  if (parts.length === 3) await actions.pentests.updateFinding(key, patch);
  else await actions.updateFinding(parts[0]!, parts[1]!, patch);
  const title = oneLine(finding.title, 100);
  const done = patch.status !== undefined ? `Marked “${title}” as ${statusWords(patch.status)}`
    : patch.severity !== undefined ? `Changed the severity of “${title}” to ${patch.severity}`
    : patch.disclosure !== undefined ? `Set the disclosure of “${title}” to ${disclosureLabel(patch.disclosure).toLowerCase()}`
    : patch.reason !== undefined ? `Changed the reason on “${title}”` : `Changed the note on “${title}”`;
  return { result: `${done}.`, link: findingLink(key) };
}

/* ── Docker ─────────────────────────────────────────────────────────────── */

async function prepareDocker(actions: ChatActions, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw pentestsOutside(scope);
  const { docker } = await actions.pentests.setup();
  if (docker.state === "ready") throw new Error("Docker is already running.");
  if (docker.state === "missing") throw new Error(`${docker.detail} OmniWarrant never installs Docker: ${DOCKER_INSTALL_URL}`);
  if (!docker.canStart) throw new Error(`${docker.detail} OmniWarrant cannot start it on this computer, so start it yourself.`);
  return {
    tool: "start_docker", title: "Start Docker",
    detail: [docker.detail, "Starts the Docker runtime that is installed on this computer (Docker Desktop, OrbStack or Colima) and waits until it answers. OmniWarrant never installs Docker."],
    payload: {},
  };
}

async function performDocker(actions: ChatActions): Promise<{ result: string }> {
  const { docker } = await actions.pentests.startDocker();
  if (docker.state !== "ready") throw new Error(docker.detail);
  return { result: "Docker is running." };
}

/* ── Resuming and stopping scans and runs, preparing the sandbox ─────────── */

const scanIdPayloadSchema = z.object({ scanId: z.string().min(1) }).strict();
const runPayloadSchema = z.object({ pentestId: z.string().min(1), runId: z.string().min(1) }).strict();

async function prepareResumeScan(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  const scan = await actions.getScan(String(a.scan_id));
  if (!inScope(scope, scan.root)) throw outsideScope(scope!);
  if (scan.state === "running") throw new Error("This scan is already running.");
  if (scan.state === "complete") throw new Error("This scan is already complete. Start a new scan to review changes.");
  const settings = await actions.getSettings();
  // The scan resumes with the provider and model it started with (workspace.resumeScan), not with today's default.
  const label = providerLabel(scan.provider ?? "openai", settings.customEndpoints);
  return {
    tool: "resume_scan", title: `Resume the scan of ${oneLine(scan.project, 100)}`,
    detail: [`Folder: ${oneLine(scan.root, 300)}`, `Provider and model: ${label} · ${oneLine(scan.model, 100)}`, `Source excerpts are sent to ${label} again. The code is read, never run.`, `State: ${scan.state}${scan.phase ? ` · ${oneLine(scan.phase, 100)}` : ""}`],
    payload: { scanId: scan.id },
  };
}

async function performResumeScan(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { scanId } = scanIdPayloadSchema.parse(payload);
  const scan = await actions.resumeScan(scanId);
  return { result: `Resumed the scan of ${scan.project}.`, link: scanLink(scan.id) };
}

async function prepareCancelScan(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  const scan = await actions.getScan(String(a.scan_id));
  if (!inScope(scope, scan.root)) throw outsideScope(scope!);
  if (scan.state !== "running") throw new Error("This scan is not running.");
  return {
    tool: "cancel_scan", title: `Stop the scan of ${oneLine(scan.project, 100)}`,
    detail: [`Folder: ${oneLine(scan.root, 300)}`, `Phase: ${oneLine(scan.phase, 100)}`, "The scan keeps its progress and can be resumed later."],
    payload: { scanId: scan.id },
  };
}

async function performCancelScan(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { scanId } = scanIdPayloadSchema.parse(payload);
  const scan = await actions.cancelScan(scanId);
  return { result: `Stopped the scan of ${scan.project}.`, link: scanLink(scan.id) };
}

async function prepareCancelRun(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw pentestsOutside(scope);
  const { pentest } = await actions.pentests.get(String(a.pentest_id));
  const run = await actions.pentests.getRun(pentest.id, String(a.run_id));
  if (run.state !== "running") throw new Error("This pentest run is not running.");
  return {
    tool: "cancel_pentest_run", title: `Stop the pentest run against ${oneLine(pentest.targetUrl, 200)}`,
    detail: [`Pentest: ${oneLine(pentest.name, 120)}`, `Run started: ${run.startedAt}`, `Phase: ${oneLine(run.phase, 100)}`, "Stopping ends the testing now. The run can be resumed from a new card, which asks for your confirmation again."],
    payload: { pentestId: pentest.id, runId: run.id },
  };
}

async function performCancelRun(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { pentestId, runId } = runPayloadSchema.parse(payload);
  const run = await actions.pentests.cancelRun(pentestId, runId);
  return { result: "Stopped the pentest run.", link: `#/pentests/${encodeURIComponent(run.engagementId)}/runs/${encodeURIComponent(run.id)}` };
}

async function prepareSandbox(actions: ChatActions, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw pentestsOutside(scope);
  const { sandbox } = await actions.pentests.setup();
  if (sandbox.state === "ready") throw new Error("The pentest sandbox images are ready.");
  if (sandbox.state === "preparing") throw new Error("The pentest sandbox images are already being prepared.");
  return {
    tool: "prepare_pentest_sandbox", title: "Prepare the pentest sandbox",
    detail: [oneLine(sandbox.detail, 300), "Downloads or builds the images the sandbox runs in, in the background. It may download base images and packages, and it contacts no target.", ...(sandbox.state === "failed" ? ["The last attempt failed."] : [])].filter(Boolean),
    payload: {},
  };
}

async function performSandbox(actions: ChatActions): Promise<{ result: string; link: string }> {
  void actions.pentests.prepare().catch(() => {});
  return { result: "Started preparing the pentest sandbox. Its progress shows in the pentest setup.", link: "#/pentests" };
}

/* ── GitHub ─────────────────────────────────────────────────────────────── */

const connectionPayloadSchema = z.object({ method: z.enum(["this_computer", "own_app", "disconnect"]) }).strict();

async function prepareGitHubConnection(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw outsideScope(scope);
  if (!actions.github) throw new Error("GitHub is not available here.");
  const { method } = connectionPayloadSchema.parse({ method: a.method });
  const { connected, login } = await actions.github.status();
  const card = (title: string, ...detail: string[]): PreparedAction => ({ tool: "connect_github", title, detail, payload: { method } });
  if (method === "disconnect") {
    if (!connected) throw new Error("No GitHub account is connected.");
    return card("Disconnect GitHub", `Removes the connection${login ? ` of ${login}` : ""} from OmniWarrant.`, "The login Git saved on this computer is not touched.");
  }
  if (method === "this_computer") {
    return card("Connect GitHub with this computer's login", COMPUTER_LOGIN_NOTE, "Contacts github.com to check which account it is.");
  }
  return card("Connect GitHub with your GitHub App", "Asks github.com for a code that you approve on github.com. No password is typed here.");
}

async function performGitHubConnection(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { method } = connectionPayloadSchema.parse(payload);
  if (!actions.github) throw new Error("GitHub is not available here.");
  const link = "#/github";
  if (method === "disconnect") {
    await actions.github.disconnect();
    return { result: "Disconnected GitHub.", link };
  }
  if (method === "this_computer") {
    const { login } = await actions.github.connectFromComputer();
    return { result: `Connected GitHub${login ? ` as ${login}` : ""} with this computer's login.`, link };
  }
  const { pending } = await actions.github.connect();
  return { result: pending ? `Enter the code ${pending.userCode} at ${pending.verificationUri}, then open the GitHub page to finish.` : "Open the GitHub page to finish connecting.", link };
}

const repositoryPayloadSchema = z.object({ repository: z.string().min(1).max(300), public: z.boolean(), provider: z.string(), model: z.string() }).strict();

async function prepareRepositoryScan(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw outsideScope(scope);
  const repository = String(a.repository).trim();
  const own = !!repositoryName(repository);
  if (!own && !repositoryLink(repository)) throw new Error("Name one of your repositories as owner/name, or paste the link of a public repository on github.com.");
  if (own ? !actions.analyzeRepository : !actions.auditRepository) throw new Error("GitHub is not available here.");
  if (own && !(await actions.github?.status())?.connected) throw new Error("Connect your GitHub account first, or paste the link of a public repository.");
  const settings = await actions.getSettings();
  const label = providerLabel(settings.provider, settings.customEndpoints);
  return {
    tool: "scan_github_repository", title: `Scan the GitHub repository ${repository}`,
    detail: [
      own ? "Your repository, downloaded with your GitHub connection." : "A public repository, downloaded without any account.",
      "Its code is copied into OmniWarrant's data folder.",
      `Provider and model: ${label} · ${settings.model}`,
      `Source excerpts are sent to ${label}. The code is read, never run.`,
      ...(settings.providers.find(item => item.id === settings.provider)?.ready === false ? [`${label} is not connected yet, so the scan will not start until you connect it in Settings.`] : []),
    ],
    payload: { repository, public: !own, provider: settings.provider, model: settings.model },
  };
}

async function performRepositoryScan(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const input = repositoryPayloadSchema.parse(payload);
  const settings = await actions.getSettings();
  // The card named the AI that would see the source: the same one still, or it is asked again.
  if (settings.provider !== input.provider || settings.model !== input.model) throw changedSinceShown("The default provider or model");
  const start = input.public ? actions.auditRepository : actions.analyzeRepository;
  if (!start) throw new Error("GitHub is not available here.");
  const scan = await start(input.repository);
  return { result: `Downloaded ${input.repository} and started a scan.`, link: scanLink(scan.id) };
}

/* ── Practice labs ──────────────────────────────────────────────────────── */

const labPayloadSchema = z.object({ id: z.string().min(1), action: z.enum(["start", "stop"]) }).strict();

async function prepareLab(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw pentestsOutside(scope);
  const payload = labPayloadSchema.parse({ id: a.lab_id, action: a.action });
  const lab = LOCAL_PRACTICE_LABS.find(item => item.id === payload.id);
  if (!lab || !actions.labs) throw new Error("That lab cannot be started from here. Use an id from list_practice.");
  return {
    tool: "control_lab", title: `${payload.action === "start" ? "Start" : "Stop"} the practice lab ${lab.name}`,
    detail: payload.action === "start"
      ? ["Downloads its images if they are missing (this can be large), then runs it in Docker on this computer only.", ...(lab.localUrl ? [`Address once it runs: ${lab.localUrl}`] : [])]
      : ["Stops it and removes its containers."],
    payload,
  };
}

async function performLab(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { id, action } = labPayloadSchema.parse(payload);
  if (!actions.labs) throw new Error("Practice labs are not available here.");
  const lab = LOCAL_PRACTICE_LABS.find(item => item.id === id);
  await actions.labs[action](id);
  return { result: action === "start" ? `Starting ${lab?.name ?? id}. It can take a few minutes; list_practice shows when it runs.` : `Stopped ${lab?.name ?? id}.`, link: "#/pentests/new" };
}

/* ── Saved scopes ───────────────────────────────────────────────────────── */

const saveScopePayloadSchema = z.object({ scope: z.record(z.string(), z.unknown()), client: z.string() }).strict();
const hostList = (value: unknown) => String(value ?? "").split(/[\s,]+/).map(item => item.trim()).filter(Boolean);

async function prepareSaveScope(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw pentestsOutside(scope);
  if (!actions.scopes) throw new Error("Saved scopes are not available here.");
  const parsed = scopeInputSchema.safeParse({
    name: a.name, authorizedBy: a.authorized_by, authorizedOn: a.authorized_on, validUntil: String(a.valid_until ?? "") || null,
    reference: a.reference ?? "", include: hostList(a.hosts), exclude: hostList(a.excluded_hosts), notes: a.notes ?? "",
  });
  if (!parsed.success) throw new Error(parsed.error.issues.slice(0, 3).map(issue => issue.message).join(" "));
  const value = parsed.data, client = String(a.client_name ?? "").trim();
  return {
    tool: "save_scope", title: `Save the scope ${value.name}`,
    detail: [
      `Client: ${client || "none"}`, `Authorized by: ${value.authorizedBy}, on ${value.authorizedOn}${value.validUntil ? `, until ${value.validUntil}` : ""}`,
      ...(value.reference ? [`Reference: ${value.reference}`] : []), `Hosts it covers: ${value.include.join(", ")}`,
      ...(value.exclude.length ? [`Never test: ${value.exclude.join(", ")}`] : []),
      "A record of what was agreed. Using it in a pentest never counts as confirming that pentest.",
    ],
    payload: { scope: value, client },
  };
}

async function performSaveScope(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { scope, client } = saveScopePayloadSchema.parse(payload);
  if (!actions.scopes) throw new Error("Saved scopes are not available here.");
  let clientId: string | null = null;
  if (client) {
    const known = (await actions.scopes.list()).clients.find(item => item.name.trim().toLowerCase() === client.toLowerCase());
    clientId = (known ?? await actions.scopes.createClient({ name: client })).id;
  }
  const saved = await actions.scopes.createScope({ ...scope, clientId });
  return { result: `Saved the scope ${saved.name}.`, link: "#/scope" };
}

async function prepareDeleteScope(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw pentestsOutside(scope);
  const found = (await actions.scopes?.list())?.scopes.find(item => item.id === String(a.scope_id));
  if (!found) throw new Error("There is no saved scope with that id. Use one from list_scopes.");
  return { tool: "delete_scope", title: `Delete the scope ${found.name}`, detail: [`Hosts: ${found.include.join(", ")}`, "Pentests already set up from it keep what they were given. This can't be undone."], payload: { id: found.id } };
}

async function performDeleteScope(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const { id } = z.object({ id: z.string().min(1) }).strict().parse(payload);
  if (!actions.scopes) throw new Error("Saved scopes are not available here.");
  await actions.scopes.removeScope(id);
  return { result: "Deleted the scope.", link: "#/scope" };
}

/* ── Optional online checks ─────────────────────────────────────────────── */

const onlinePayloadSchema = z.object({ practiceLiveCheck: z.boolean().optional(), updateCheck: z.boolean().optional() }).strict();

async function prepareOnlineChecks(actions: ChatActions, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw settingsOutside(scope);
  const current = await actions.getSettings();
  const payload: z.infer<typeof onlinePayloadSchema> = {}, lines: string[] = [];
  const add = (key: "practiceLiveCheck" | "updateCheck", asked: unknown, on: string, off: string) => {
    if (asked !== "on" && asked !== "off") return;
    if ((current[key] ?? false) === (asked === "on")) return;
    payload[key] = asked === "on";
    lines.push(asked === "on" ? on : off);
  };
  add("practiceLiveCheck", a.practice_live_check, "Live availability on: OmniWarrant asks the hosted practice sites whether they answer, while you look at the list.", "Live availability off.");
  add("updateCheck", a.update_check, "Update check on: OmniWarrant asks the update source for the newest version a few times a day. Nothing about you is sent.", "Update check off.");
  if (!lines.length) throw new Error("Nothing to change: those checks are already set that way.");
  return { tool: "set_online_checks", title: "Change the online checks", detail: lines, payload };
}

async function performOnlineChecks(actions: ChatActions, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  await actions.updateSettings(onlinePayloadSchema.parse(payload));
  return { result: "Updated the online checks.", link: "#/settings/privacy" };
}

/* ── Mailbox and callback receiver ──────────────────────────────────────── */

const callbacksPayloadSchema = z.object({ lab: z.boolean().optional(), tunnel: z.boolean().optional(), file: z.string().optional() }).strict();
const RECEIVERS_LINK = "#/settings/tools/receivers";

async function prepareReceivers(actions: ChatActions, name: "set_callbacks" | "fill_mailbox", a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw settingsOutside(scope);
  const receivers = actions.receivers;
  if (!receivers) throw new Error("The mailbox and callback settings are not available here.");
  if (name === "fill_mailbox") {
    // Only these four are taken: a password, were one sent along, goes nowhere.
    const payload = mailboxDraftSchema.parse({ host: a.host, port: a.port, user: a.user, address: a.address });
    return { tool: name, title: "Fill in the mailbox form", payload, detail: [`IMAP server: ${payload.host}, port ${payload.port}`, `User name: ${payload.user}`, `Address: ${payload.address}`, "No password: you type it yourself in Settings > Tools, then save. The mailbox is not used until you do."] };
  }
  const { callback } = await receivers.view();
  const payload: z.infer<typeof callbacksPayloadSchema> = {}, lines: string[] = [];
  if ((a.lab_receiver === "on" || a.lab_receiver === "off") && callback.lab !== (a.lab_receiver === "on")) {
    payload.lab = a.lab_receiver === "on";
    lines.push(payload.lab ? "Callback receiver for labs on: it listens on this computer only, in consented runs." : "Callback receiver for labs off.");
  }
  if (a.temporary_address === "off" && callback.tunnel) { payload.tunnel = false; lines.push("Temporary address off."); }
  if (a.temporary_address === "on" && !callback.tunnel) {
    const program = await receivers.tunnelProgram();
    if (!program) throw new Error("A temporary address is not available on this computer.");
    payload.tunnel = true;
    payload.file = program.file;
    lines.push(
      `Temporary address on: cloudflared ${program.version} is ${program.installed ? "already on this computer" : "downloaded now, and its checksum checked"}.`,
      `File: ${program.file}, ${(program.size / 1_000_000).toFixed(1)} MB, from ${program.url}`,
      "An address is opened only for a consented run and closes with it. What the target sends there passes through Cloudflare, whose terms and privacy policy apply.",
    );
  }
  if (!lines.length) throw new Error("Nothing to change: the callback receiver is already set that way.");
  return { tool: name, title: "Change the callback receiver", detail: lines, payload };
}

async function performReceivers(actions: ChatActions, name: string, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  const receivers = actions.receivers;
  if (!receivers) throw new Error("The mailbox and callback settings are not available here.");
  if (name === "fill_mailbox") {
    await receivers.draft(mailboxDraftSchema.parse(payload));
    return { result: "Filled in the mailbox form. Open the card, type the password there yourself and save. Never send a password in this chat.", link: RECEIVERS_LINK };
  }
  const { lab, tunnel, file } = callbacksPayloadSchema.parse(payload);
  if (lab !== undefined || tunnel === false) await receivers.save("callback", { ...(lab === undefined ? {} : { lab }), ...(tunnel === false ? { tunnel } : {}) });
  if (tunnel && file) await receivers.enableTunnel(file);
  return { result: "Updated the callback receiver.", link: RECEIVERS_LINK };
}

/* ── Benchmarks and backups ─────────────────────────────────────────────── */

const suitePayloadSchema = z.object({ suite: z.enum(BENCH_SUITE_IDS) }).strict();

async function prepareUpkeep(actions: ChatActions, name: string, a: Record<string, unknown>, scope?: ChatScope): Promise<PreparedAction> {
  if (scope) throw settingsOutside(scope);
  if (name === "create_backup") {
    if (!actions.createBackup) throw new Error("Backups are not available here.");
    return { tool: name, title: "Back up OmniWarrant's data", detail: ["Writes an archive of the data folder on this computer (Settings > Data). Nothing is sent anywhere."], payload: {} };
  }
  if (!actions.bench) throw new Error("Benchmarks are not available here.");
  if (name === "stop_benchmark") {
    if (!(await actions.bench.state()).running) throw new Error("No benchmark is running.");
    return { tool: name, title: "Stop the running benchmark", detail: ["The step in progress ends first, then the challenges' containers are removed."], payload: {} };
  }
  const { suite } = suitePayloadSchema.parse({ suite: a.suite });
  const label = BENCH_SUITE_LIST.find(item => item.id === suite)?.name ?? suite;
  return { tool: name, title: `Download the ${label} challenges`, detail: ["Downloads them from their fixed public address into OmniWarrant's data folder. The size can be large."], payload: { suite } };
}

async function performUpkeep(actions: ChatActions, tool: string, payload: Record<string, unknown>): Promise<{ result: string; link: string }> {
  if (tool === "create_backup") {
    if (!actions.createBackup) throw new Error("Backups are not available here.");
    await actions.createBackup();
    return { result: "Made a backup.", link: "#/settings/data" };
  }
  if (!actions.bench) throw new Error("Benchmarks are not available here.");
  if (tool === "stop_benchmark") {
    await actions.bench.stop();
    return { result: "Stopping the benchmark.", link: "#/benchmarks" };
  }
  await actions.bench.download(suitePayloadSchema.parse(payload).suite);
  return { result: "Started the download. The Benchmarks page shows its progress.", link: "#/benchmarks" };
}
