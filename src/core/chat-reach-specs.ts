import { z } from "zod";
import { codeTools } from "../shared/code-tools";
import { EXPORT_FORMATS } from "../shared/findings-export";
import { disclosureStates, triageStatuses } from "../shared/triage";

/**
 * The tools that give the Assistant, and an AI app connected by MCP, the rest of the dashboard (chat-reach.ts runs them). They are
 * kept apart so that chat-tools.ts can list them without the two files needing each other to load. The reading ones run at once; every
 * one that changes something is in `reachCardTools` and waits for the person's Run / Cancel card.
 */

const text = (max: number) => z.string().max(max);
const id = text(200).min(1);
const onOff = z.enum(["unchanged", "on", "off"]);

export const reachReadSpecs = [
  { name: "get_status", description: "How this installation is doing. health: the full installation check. privacy: every connection OmniWarrant can make and what it sends. providers: whether each model provider answered lately. accounts: the Codex and Claude Code programs and their accounts. usage: tokens and cost of pentests over `days`. tools: the optional code analysis tools and whether a vulnerability database key is saved. mcp_servers: the MCP servers the user added.", args: z.object({
    part: z.enum(["health", "privacy", "providers", "accounts", "usage", "tools", "mcp_servers"]), days: z.number().int().min(0).max(365).describe("For usage: how many days back; 0 for 30"),
  }) },
  { name: "get_price", description: "The price used for one provider's model, per million tokens, and where it comes from.", args: z.object({ provider: text(80).min(1), model: text(200).min(1) }) },
  { name: "get_report", description: "The written report, as Markdown, of one code scan or of one finished pentest run.", args: z.object({
    kind: z.enum(["scan", "pentest_run"]), scan_id: text(200).describe("For a scan; else empty"), pentest_id: text(200).describe("For a pentest run; else empty"), run_id: text(200).describe("For a pentest run; else empty"),
  }) },
  { name: "get_run_data", description: "What a pentest kept about a run. activity: what the testers did and what the safeguards refused. traffic: the recorded requests; exchange: one of them in full (item = its id), credentials masked. coverage: what was tested. access_matrix: what each test account could reach. record: who authorized the run and on what. usage: tokens and cost. retests: the retests of one issue (item = issueId of a finding). imports: the scan files imported into the pentest (needs no run).", args: z.object({
    pentest_id: id, run_id: text(200).describe("Empty for imports and retests"), part: z.enum(["activity", "traffic", "exchange", "coverage", "access_matrix", "record", "usage", "retests", "imports"]), item: text(200).describe("The exchange or issue id; else empty"),
  }) },
  { name: "get_pentest_memory", description: "What earlier pentests remember about each target and in general, as Settings shows it.", args: z.object({}) },
] as const;

export const reachCardSpecs = [
  { name: "update_findings", description: "Triage several findings at once. Keys from list_findings, comma-separated. Shown to the user as a Run / Cancel card.", args: z.object({
    keys: text(20000).min(1), status: z.enum(["unchanged", ...triageStatuses]), reason: text(2000).describe("Required with risk_accepted; else may be empty"), disclosure: z.enum(["unchanged", ...disclosureStates]),
  }) },
  { name: "export_files", description: "Make a file of findings or of a report and save it in OmniWarrant's exports folder on this computer. findings takes `format` and, to export only some, `keys`; scan_report takes scan_id; the pentest_ kinds take pentest_id and run_id. Shown to the user as a Run / Cancel card.", args: z.object({
    what: z.enum(["findings", "scan_report", "pentest_report", "pentest_bundle", "pentest_sarif", "pentest_har"]), format: z.enum(EXPORT_FORMATS), keys: text(20000).describe("Comma-separated finding keys; empty for all"),
    scan_id: text(200), pentest_id: text(200), run_id: text(200),
  }) },
  { name: "open_finding_source", description: "Open a code finding's file at its line in the user's editor. Shown to the user as a Run / Cancel card.", args: z.object({ key: text(400).min(1) }) },
  { name: "steer_assignment", description: "Pause or cancel one assignment of a pentest run that is working (get_pentest_run lists them). Shown to the user as a Run / Cancel card.", args: z.object({
    pentest_id: id, run_id: id, assignment_id: id, action: z.enum(["pause", "cancel"]), reason: text(500).describe("Why, required to cancel"),
  }) },
  { name: "resume_assignment", description: "Resume one paused assignment of a pentest run. Shown as a card; running it opens the consent dialog where the user confirms they are authorized, as resuming a run does.", args: z.object({ pentest_id: id, run_id: id, assignment_id: id }) },
  { name: "retest_finding", description: "Replay the proof of one pentest issue to see whether it is fixed (issue_id of a finding marked retestable). It sends requests to the target. Shown as a card; running it opens the consent dialog where the user confirms they are authorized.", args: z.object({ pentest_id: id, issue_id: id }) },
  { name: "manage_scan_imports", description: "Add or remove results another tool produced (nmap, httpx, ffuf, nuclei, or an API description) in a saved pentest. They become unverified leads, never findings. Shown to the user as a Run / Cancel card.", args: z.object({
    pentest_id: id, action: z.enum(["add", "remove"]), path: text(4096).describe("To add: the file's full path"), format: text(40).describe("auto, or the file's format"), import_id: text(40).describe("To remove: its id from get_run_data imports"),
  }) },
  { name: "edit_pentest_memory", description: "Change or erase what pentests remember (get_pentest_memory). Shown to the user as a Run / Cancel card.", args: z.object({
    action: z.enum(["set_general_notes", "set_target_notes", "forget_target", "forget_general", "forget_all"]), target_id: text(40), notes: text(8000),
  }) },
  { name: "edit_saved_scope", description: "Change the Scope page: create, rename or delete a client, or edit a saved scope (ids from list_scopes). Empty fields stay as they are. Shown to the user as a Run / Cancel card.", args: z.object({
    action: z.enum(["update_scope", "create_client", "rename_client", "delete_client"]), id: text(200).describe("The scope or client id; empty to create"), name: text(120), notes: text(2000),
    authorized_by: text(200), authorized_on: text(10), valid_until: text(10), reference: text(200), hosts: text(4000), excluded_hosts: text(4000),
  }) },
  { name: "manage_subscription", description: "The Codex and Claude Code programs and their accounts: install one, open its sign-in window, add or remove an account, or change the order. The user types any password in that window, never here. Shown to the user as a Run / Cancel card.", args: z.object({
    provider: z.enum(["codex", "claude-code"]), action: z.enum(["install", "signin", "add", "remove", "move"]), account: text(200).describe("The account's id from get_status accounts; empty for the main one"), direction: z.enum(["none", "up", "down"]),
  }) },
  { name: "test_provider", description: "Send one very small request to a provider's model to check it answers. It costs a little. Shown to the user as a Run / Cancel card.", args: z.object({ provider: text(80).min(1), model: text(200) }) },
  { name: "build_analyser", description: "Build the image of one optional code analysis tool, which downloads it. Shown to the user as a Run / Cancel card.", args: z.object({ tool: z.enum(codeTools) }) },
  { name: "manage_mcp_server", description: "Switch on, switch off, remove or test an MCP server the user already added (get_status mcp_servers). Adding one is done by the user in Settings. Shown to the user as a Run / Cancel card.", args: z.object({ server: text(80).min(1), action: z.enum(["enable", "disable", "remove", "test"]) }) },
  { name: "set_options", description: "The other options of Settings. unchanged, 0 and empty leave a value as it is. pentest_fallback_provider: a provider ref, or none to remove it. A price needs price_provider, price_model and both amounts per million tokens. Shown to the user as a Run / Cancel card.", args: z.object({
    pentest_memory: onOff, static_analysis: onOff, binary_analysis: onOff, web_search: onOff, vuln_lookups: onOff, context_sizes: onOff, strict_offline: onOff,
    scan_steps: z.number().int().min(0).max(30), pentest_fallback_provider: text(80),
    price_provider: text(80), price_model: text(200), price_input_usd: z.number().min(0).max(10000), price_output_usd: z.number().min(0).max(10000),
    context_provider: text(80), context_window_k: z.number().int().min(0).max(100000),
  }) },
  { name: "manage_custom_endpoint", description: "Add or remove a custom model endpoint (an OpenAI-compatible server such as Ollama). A key, if it needs one, is typed by the user in Settings. Shown to the user as a Run / Cancel card.", args: z.object({
    action: z.enum(["add", "remove"]), name: text(60).min(1), base_url: text(2048), api: z.enum(["chat_completions", "responses"]),
  }) },
] as const;

export const reachReadTools: ReadonlySet<string> = new Set(reachReadSpecs.map(spec => spec.name));
export const reachCardTools: ReadonlySet<string> = new Set(reachCardSpecs.map(spec => spec.name));
/** Of the card tools, those that start or resume testing: the consent dialog stands behind the card. */
export const reachConsentTools: ReadonlySet<string> = new Set(["resume_assignment", "retest_finding"]);
