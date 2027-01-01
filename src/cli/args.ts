import { parseArgs } from "node:util";
import { startScanSchema, type StartScanInput } from "../shared/contracts";
import { safe } from "./display";
import { DOCKER_INSTALL_URL } from "../shared/pentest";
import { pentestCommand, validatePentest } from "./pentest-args";
import { REASON_REQUIRED, currentStatuses, disclosureStates, isDisclosureState, isTriageStatus, severityLevels, type DisclosureState, type SeverityLevel, type TriagePatch, type TriageStatus } from "../shared/triage";

const providerFlags = ["openai", "anthropic", "codex", "claude-code"] as const;
export function parseCli(args: string[]) {
  return parseArgs({ args, allowPositionals: true, strict: true, options: {
    help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
    json: { type: "boolean" }, "no-open": { type: "boolean" }, all: { type: "boolean" },
    openai: { type: "boolean" }, anthropic: { type: "boolean" },
    codex: { type: "boolean" }, "claude-code": { type: "boolean" },
    provider: { type: "string" }, port: { type: "string" }, home: { type: "string" }, model: { type: "string" },
    workers: { type: "string" }, steps: { type: "string" }, reasoning: { type: "string" },
    context: { type: "string" }, "fail-on": { type: "string" }, state: { type: "string" },
    severity: { type: "string" }, yes: { type: "boolean" },
    keep: { type: "string" }, to: { type: "string" },
    reason: { type: "string" }, disclosure: { type: "string" },
    sha256: { type: "string" }, signer: { type: "string" }, "require-signature": { type: "boolean" },
    format: { type: "string" }, sarif: { type: "string" },
  } });
}
export type CliValues = ReturnType<typeof parseCli>["values"];
export function scanOptions(values: CliValues): Omit<StartScanInput, "path"> {
  const selected = providerFlags.filter(flag => values[flag]);
  if (selected.length + (values.provider !== undefined ? 1 : 0) > 1) {
    throw new Error("Choose one provider: --codex, --claude-code, --openai, --anthropic, or --provider ID.");
  }
  const options: Record<string, unknown> = {};
  for (const key of ["provider", "model", "workers", "steps", "reasoning", "context"] as const) {
    if (values[key] !== undefined) options[key] = key === "workers" || key === "steps" ? Number(values[key]) : values[key];
  }
  if (selected[0]) options.provider = selected[0];
  return startScanSchema.omit({ path: true }).parse(options);
}

const aliases: Record<string, string> = { history: "scans", list: "findings", settings: "config" };
export const commandName = (name?: string): string | undefined => name === undefined ? undefined : aliases[name] ?? name;

/* ── Triage: the words the commands take (src/shared/triage.ts) ── */
const STATUS_HELP = currentStatuses.join(", ");
const STATES_HELP = `${STATUS_HELP}, closed (every state but open); resolved and dismissed are the older names`;
const DISCLOSURE_HELP = disclosureStates.join(", ");
const SEVERITY_HELP = severityLevels.join(", ");

/** What `findings --state` takes: a status, or `closed` for every status but open. */
export function parseState(value: string): TriageStatus | "closed" {
  if (value === "closed" || isTriageStatus(value)) return value;
  throw new Error(`Unknown state: ${safe(value)}. Use one of ${STATES_HELP}.`);
}
export function parseDisclosure(value: string): DisclosureState {
  if (isDisclosureState(value)) return value;
  throw new Error(`Unknown disclosure state: ${safe(value)}. Use one of ${DISCLOSURE_HELP}.`);
}
/** The change `omniwarrant status` asks for: a status, a reason, a severity, a disclosure state, or several. */
export function statusChange(status: string | undefined, values: Pick<CliValues, "reason" | "disclosure" | "severity">): TriagePatch {
  if (status === undefined && values.reason === undefined && values.disclosure === undefined && values.severity === undefined) {
    throw new Error("Give a status, --reason, --severity or --disclosure. Use omniwarrant help status.");
  }
  if (values.severity !== undefined && !(severityLevels as readonly string[]).includes(values.severity)) throw new Error(`Unknown severity: ${safe(values.severity)}. Use one of ${SEVERITY_HELP}.`);
  if (status !== undefined && !isTriageStatus(status)) throw new Error(`Unknown status: ${safe(status)}. Use one of ${STATUS_HELP} (resolved and dismissed still work).`);
  return {
    ...(status !== undefined ? { status: status as TriageStatus } : {}),
    ...(values.reason !== undefined ? { reason: values.reason } : {}),
    ...(values.severity !== undefined ? { severity: values.severity as SeverityLevel } : {}),
    ...(values.disclosure !== undefined ? { disclosure: parseDisclosure(values.disclosure) } : {}),
  };
}
/** The store's refusal of a risk accepted without a reason, in the command line's words. */
export const withFlagHint = (error: unknown): unknown =>
  error instanceof Error && error.message === REASON_REQUIRED ? new Error(`${REASON_REQUIRED} Add --reason "why".`) : error;
const commands: Record<string, { usage: string; description: string; flags: string[]; min: number; max: number }> = {
  scan: { usage: "scan [directory]", description: "Scan the current directory, or a supplied project path.\n\nProvider: --codex | --claude-code | --openai | --anthropic | --provider ID\nOptions:  --model ID --workers 1..100 --steps 1..30\n          --reasoning LEVEL --context TEXT --fail-on SEVERITY --json\n          --sarif FILE\n\nExamples:\n  omniwarrant scan\n  omniwarrant scan --codex\n  omniwarrant scan --claude-code\n  omniwarrant scan ../project --openai --model gpt-5-mini\n\nProvider shortcuts apply only to this scan; they do not change saved settings.\n--sarif FILE: when the scan completes, write its confirmed findings to FILE as SARIF 2.1.0 (GitHub code scanning and CI tools read it). The file holds no quoted code, no data flow and no proof of concept, and it masks the credentials it can recognize; the descriptions are the model's own words, so read the file before you share it. Paths are relative to the scanned folder, so scan the repository's root. Nothing is uploaded.\nExit codes: 0 complete, 1 failed/partial, 2 fail-on threshold, 130 cancelled.", flags: [...providerFlags, "provider", "model", "workers", "steps", "reasoning", "context", "fail-on", "json", "sarif"], min: 0, max: 1 },
  dashboard: { usage: "dashboard [start|stop|status]", description: "Without an action, run in the foreground until Ctrl+C.\nstart: start/reuse the background dashboard and open it.\nstop: checkpoint active dashboard scans and stop the server.\nstatus: show whether the dashboard is running.\n\nOptions: --port PORT --no-open (start/foreground) --json (status/stop)", flags: ["port", "no-open", "json"], min: 0, max: 1 },
  app: { usage: "app [--port PORT]", description: "Open the dashboard in a desktop window of its own instead of a browser tab. It starts the background dashboard, or reuses\nthe one that runs, and signs the window in. Closing the window leaves the dashboard, with its scans and pentests, running.\nThe window is made with Electron, which a source checkout downloads only when you ask: bun run desktop:setup.\n\nOptions: --port PORT", flags: ["port"], min: 0, max: 0 },
  scans: { usage: "scans [directory] [--all] [--json]", description: "List scans for the current directory. Supply a path for another project,\nor --all for all projects. Alias: history.", flags: ["all", "json"], min: 0, max: 1 },
  findings: { usage: "findings [directory] [--all] [--severity LEVEL] [--state STATE] [--disclosure STATE] [--format FORMAT] [--sarif FILE] [--json]", description: `List current findings for the current directory, a supplied path, or --all projects.\nSeverity: critical, high, medium, low. State: ${STATES_HELP}.\nDisclosure: ${DISCLOSURE_HELP}.\nFormat: text (the default), json (the same as --json), markdown (the confirmed findings as a task for a coding agent) or sarif (SARIF 2.1.0: the confirmed findings, for GitHub code scanning and CI tools).\n--sarif FILE also writes the SARIF file, whatever format is printed. Markdown and SARIF leave out findings the review did not confirm; the SARIF file holds no quoted code, no data flow and no proof of concept, it masks the credentials it can recognize (the descriptions are the model's own words: read the file before you share it), and a finding you closed carries a suppression. Nothing is uploaded.\n\nExamples:\n  omniwarrant findings --format sarif > results.sarif\n  omniwarrant findings --state open --format markdown\nAlias: list.`, flags: ["all", "severity", "state", "disclosure", "format", "sarif", "json"], min: 0, max: 1 },
  show: { usage: "show <scan-id> [--json]", description: "Show a saved scan from any project.", flags: ["json"], min: 1, max: 1 },
  resume: { usage: "resume <scan-id> [--steps 1..30] [--fail-on LEVEL] [--sarif FILE] [--json]", description: "Resume unfinished work using its saved project, provider, model and settings.\nThe source snapshot must be unchanged. Ctrl+C saves a checkpoint.\n--sarif FILE writes the confirmed findings to FILE as SARIF 2.1.0 once the scan completes (see omniwarrant help scan).", flags: ["steps", "fail-on", "sarif", "json"], min: 1, max: 1 },
  status: { usage: "status <scan-id:finding-id> [STATUS] [--reason TEXT] [--severity LEVEL] [--disclosure STATE] [--json]", description: `Update a finding's triage. Use dashboard status for server status.\nSTATUS: ${STATUS_HELP}.\n--reason TEXT is required for risk_accepted and optional for the others: say why. A new status replaces the earlier reason.\n--severity LEVEL: ${SEVERITY_HELP}. Your rating replaces the model's everywhere; the model's stays on the finding as originalSeverity, and giving its own rating takes yours off.\n--disclosure STATE: where a report of the finding stands (${DISCLOSURE_HELP}). It can be given with a status or alone.\nresolved and dismissed are the older names and still work.\n\nExamples:\n  omniwarrant status SCAN_ID:FINDING_ID false_positive\n  omniwarrant status SCAN_ID:FINDING_ID risk_accepted --reason "Internal tool, behind the VPN"\n  omniwarrant status SCAN_ID:FINDING_ID --disclosure submitted`, flags: ["json", "reason", "severity", "disclosure"], min: 1, max: 2 },
  note: { usage: "note <scan-id:finding-id> <text> [--json]", description: "Save a finding note. Quote text containing spaces; use an empty string to clear it.", flags: ["json"], min: 2, max: 2 },
  providers: { usage: "providers [--json]", description: "Check API-key configuration and existing Codex/Claude Code subscription logins.\nSubscription providers use the installed CLI login without extra configuration.\nomniwarrant doctor repeats this check as one part of its report.", flags: ["json"], min: 0, max: 0 },
  doctor: { usage: "doctor [--json] [--port PORT]", description: "Check this installation and say what to fix: the data folder and its disk space, the dashboard port,\nDocker (command, engine, buildx, socket), WSL 2 on Windows, the sandbox images, the model providers\n(the same check as omniwarrant providers) and updates. It also shows where each setting comes from:\nthe default, the settings file or an environment variable.\nIt only looks at this machine: nothing is sent anywhere, no key is shown and nothing is changed.\n--port PORT checks that port instead of the saved one. With --json the providers are under \"providers\".\nExit codes: 0 no problem found, 1 a check found a problem.", flags: ["json", "port"], min: 0, max: 0 },
  config: { usage: "config [set <key> <value>] [--json]", description: "Show settings, or set provider, model, workers, steps, reasoning, context, port, updateCheck, strictOffline or contextSizes.\nUse reasoning default to clear an override. updateCheck takes on or off and is off until you turn it on.\nstrictOffline takes on or off and is off until you turn it on: when on, OmniWarrant connects only to the chosen model provider.\ncontextSizes takes on or off and is on until you turn it off: when off, a pentest's usage record leaves out the bytes of each part of a request, for runs started or resumed from then on. They are numbers only and stay on this machine.\nConfigure API keys in the dashboard\nor with OPENAI_API_KEY / ANTHROPIC_API_KEY. Alias: settings.", flags: ["json"], min: 0, max: 3 },
  docker: { usage: "docker [status] [--json]", description: "Pentests run in a Docker sandbox.\nShows whether Docker is installed and running, and where to get it when it is missing.\nOmniWarrant does not install Docker for you.", flags: ["json"], min: 0, max: 1 },
  pentest: pentestCommand,
  secrets: { usage: "secrets [status|enable|disable|rotate|reset] [--json] [--yes]", description: "Encrypt the saved API keys, the test-account passwords, the secrets behind their one-time codes and the request-header values of pentests, and the raw traces of their runs, with AES-256-GCM.\nIt is off until you turn it on. The key is not kept in the data folder: it is the OMNIWARRANT_SECRET_KEY variable (base64 or hex, 32 bytes) when that is set, otherwise a secret.key file in your configuration folder, made readable by you only and never overwritten.\nIt protects a copy or a backup of the data folder, not a program running under your account, and not a backup that also copies the key file.\nstatus: show whether it is on, where the key is, and how much is sealed (the default; nothing is changed).\nenable: make the key if there is none, seal what is saved, and seal what is saved from now on. Run it again to seal what is still readable.\ndisable: write everything back as readable text. The key file is kept.\nrotate: seal everything again under a new key (a key file only; a variable is yours to change).\nreset --yes: when the key is lost, forget every secret it protected so that they can be entered again. It cannot be undone.\nA lost key means entering the secrets again; OmniWarrant never makes a new key over sealed data.", flags: ["json", "yes"], min: 0, max: 1 },
  version: { usage: "version", description: "Print the installed OmniWarrant version.", flags: [], min: 0, max: 0 },
  backup: { usage: "backup [list] [--keep N] [--to DIRECTORY] [--json]", description: "Save your data to one dated archive, and keep the newest N backups (10 unless --keep says otherwise).\nIt holds your scans and findings, pentests with their runs and evidence, chats and settings.\nIt leaves out your saved provider keys, the test-account passwords, one-time-code secrets and header values of pentests, key files and account tokens,\nand there is no option that puts them in. A pentest's test accounts are added again after a restore.\nThe archive is written under a temporary name, read back and checked, and only then named; it is readable by you only.\nA backup is refused while a scan or a pentest runs, in any dashboard of this data folder whichever port it uses.\nWhile it works, no scan, pentest run or Assistant answer can be started.\nIt goes to <data folder>/backups, or to --to DIRECTORY (made if it is not there). Never inside the data it saves.\nAn archive of encrypted data cannot be read without its key, which a backup never holds: keep that key somewhere safe, apart from the archive.\nlist: show the backups in the folder (--to names another).", flags: ["keep", "to", "json"], min: 0, max: 1 },
  restore: { usage: "restore <archive> [--yes] [--json]", description: "Check a backup and say what restoring it would do; with --yes, do it.\n<archive> is a file, or the name of a backup in <data folder>/backups. Every file in it is read and checked before anything changes,\nand an archive that is damaged, made by a newer OmniWarrant, or holds anything but this program's own data is refused.\nRestoring replaces your scans, findings, pentests, chats and settings with the archive's. What is here is saved first, as a copy that keeps\nits pentests' test accounts, in <data folder>/backups; restoring that copy goes back. Your saved provider keys are never touched.\nRefused while a scan or a pentest runs, and while a dashboard of this data folder is running, on any port (restore from Settings > Data there instead).\nIt asks again right before it replaces anything, and while it works no scan, pentest run or Assistant answer can be started.\nNothing is started: a pentest still asks for its consent when it is run.", flags: ["yes", "json"], min: 1, max: 1 },
  verify: { usage: "verify <archive> [--sha256 HEX] [--signer FINGERPRINT] [--require-signature] [--json]", description: "Check a pentest run's report bundle (report-bundle.zip) offline. It needs only the archive: no data folder, no dashboard, no key and no network, and it never extracts the archive.\nThe bundle holds the report with credentials masked, the authorization manifest (who authorized what, and when), the journal whose lines are chained by SHA-256, and a signature when the tester turned signing on.\nIt checks that the journal's links are unbroken, that the manifest names its last line, that each file is the one recorded, and that a signature matches the manifest's exact bytes.\nLimits: an archive over 128 MiB, with more than 2000 members, a member over 64 MiB, or more than 256 MiB unpacked, is refused, as is a name that climbs out of a folder, a repeated name, an encrypted member and a size that is not true.\n--sha256 HEX: the SHA-256 of the archive that the sender gave you through a channel you trust. Without it nothing ties this file to the sender's copy, and the output says so.\n--signer FINGERPRINT: the fingerprint of the signing key that the sender gave you the same way.\n--require-signature: exit 3 when the archive checks out but carries no valid signature.\nExit codes: 0 verified, 1 altered, not matching what you supplied, or refused (unreadable, not a bundle, over a limit), 2 usage error, 3 verified but unsigned with --require-signature.\nA pass is tamper-evident, not tamper-proof: anyone who can rewrite every file can make an unsigned record agree again, and a signature shows only that the manifest is unchanged since the holder of that key signed it.\nIt does not prove that the test happened as described, that the capture is authentic, that a finding is correct, or that nothing was left out.", flags: ["sha256", "signer", "require-signature", "json"], min: 1, max: 1 },
  mcp: { usage: "mcp [--port PORT]", description: "Let an AI app of your own (Claude Code, the Claude app, another MCP client) work OmniWarrant. The app starts this command and speaks to it;\nyou do not run it yourself. It starts the dashboard if needed. Nothing works until you switch it on under Settings, Tools. Anything that changes something or\nstarts testing waits for your card in the dashboard.\n--port PORT: the dashboard port.", flags: ["port"], min: 0, max: 0 },
  receiver: { usage: "receiver [--port PORT]", description: "Run your own callback receiver, for pentests of real targets looking for flaws that only show when the target calls out.\nRun it on a server of yours. It listens on 127.0.0.1 only: publish it over https with your own reverse proxy or tunnel,\nthen enter that address and the token under Settings, Tools. It notes what calls /c/<mark> (never the body), keeps the last\n1000 calls in memory, and gives them only to who holds the token. It contacts no one. Ctrl+C stops it.\nThe token is read from OMNIWARRANT_RECEIVER_TOKEN, or made and printed at each start.\n--port PORT: the port to listen on (8787).", flags: ["port"], min: 0, max: 0 },
  signing: { usage: "signing [status|enable|disable] [--json]", description: "Sign the authorization record of each pentest run with an Ed25519 key kept on this machine. It is off until you turn it on.\nThe key is made for this installation: it is not the release key, it is readable by you only, it is outside the data folder, and it is never overwritten.\nstatus: show whether signing is on, where the key is and its fingerprint (the default; nothing is changed).\nenable: make the key if there is none, and sign the manifest of runs started or resumed from now on.\ndisable: stop signing from now on. Reports already signed stay signed and checkable, and the key file is kept.\nA signature shows that a manifest is unchanged since the holder of the key signed it. It does not show who ran the test or that the capture is authentic: give people the key's fingerprint through a channel they trust.\nIf the key is missing when a run starts, the run is not held up: its manifest says that signing could not be done.", flags: ["json"], min: 0, max: 1 },
  update: { usage: "update [check] [--json]", description: "Download the newest OmniWarrant release, check it against its published checksum and signature, and replace this copy.\nA running background dashboard is restarted on the new version. Refused while a scan or pentest is running.\ncheck: only say whether a newer version exists.\nA copy with no release repository or signing key never looks for updates, and says so.\nOmniWarrant checks on its own only if you turn it on: omniwarrant config set updateCheck on", flags: ["json", "port"], min: 0, max: 1 },
};

/** Reject ignored options/extra arguments before touching storage or starting work. */
export function validateCli(positionals: string[], values: CliValues): void {
  const name = commandName(positionals[0]);
  const definition = name === undefined ? { flags: ["port", "no-open"], min: 0, max: 0, usage: "[--port PORT] [--no-open]" } : commands[name];
  if (!definition) throw new Error(`Unknown command: ${safe(name)}. Use omniwarrant help.`);
  const allowed = new Set(["home", "help", "version", ...definition.flags]);
  for (const key of Object.keys(values)) if (!allowed.has(key)) throw new Error(`--${safe(key)} is not supported here. Use omniwarrant help ${name ?? ""}.`);
  const count = Math.max(0, positionals.length - 1);
  if (count < definition.min || count > definition.max) throw new Error(`Usage: omniwarrant ${definition.usage}`);
  if ((name === "scans" || name === "findings") && values.all && count) throw new Error("Choose a project directory or --all, not both.");
  if (name === "dashboard") {
    const action = positionals[1];
    if (action !== undefined && !["start", "stop", "status"].includes(action)) throw new Error("Use omniwarrant dashboard start, stop, or status.");
    if (values["no-open"] && (action === "stop" || action === "status")) throw new Error("--no-open applies to starting the dashboard.");
    if (values.json && action !== "stop" && action !== "status") throw new Error("--json applies to dashboard status or stop.");
  }
  if (name === "update") {
    if (positionals[1] !== undefined && positionals[1] !== "check") throw new Error("Use omniwarrant update or omniwarrant update check.");
    if (values.json && positionals[1] !== "check") throw new Error("--json applies to omniwarrant update check.");
  }
  if (name === "backup") {
    if (positionals[1] !== undefined && positionals[1] !== "list") throw new Error("Use omniwarrant backup, or omniwarrant backup list.");
    if (values.keep !== undefined && positionals[1] === "list") throw new Error("--keep applies to making a backup, not to listing them.");
  }
  if (name === "secrets") {
    const action = positionals[1];
    if (action !== undefined && !["status", "enable", "disable", "rotate", "reset"].includes(action)) throw new Error("Use omniwarrant secrets, or omniwarrant secrets enable, disable, rotate or reset.");
    if (values.yes && action !== "reset") throw new Error("--yes applies to omniwarrant secrets reset.");
  }
  if (name === "signing") {
    const action = positionals[1];
    if (action !== undefined && !["status", "enable", "disable"].includes(action)) throw new Error("Use omniwarrant signing, or omniwarrant signing enable or disable.");
  }
  if (name === "config" && count && (positionals[1] !== "set" || count !== 3)) throw new Error("Use omniwarrant config or omniwarrant config set <key> <value>.");
  if (name === "pentest") validatePentest(positionals, values);
  if (name === "docker" && positionals[1] !== undefined && positionals[1] !== "status") throw new Error(positionals[1] === "install" ? `OmniWarrant does not install Docker. Get it from ${DOCKER_INSTALL_URL}, then run omniwarrant docker status.` : "Use omniwarrant docker status.");
}

export function helpFor(topic?: string): string {
  if (!topic || topic === "help") return help;
  const definition = commands[commandName(topic)!];
  if (!definition) throw new Error(`Unknown help topic: ${safe(topic)}. Use omniwarrant help.`);
  return `Usage: omniwarrant ${definition.usage}\n\n${definition.description}\n\nGlobal: --home DIRECTORY --help --version\nData: ~/.omniwarrant (or OMNIWARRANT_HOME)\n`;
}
export const help = `OmniWarrant — local source scanning and findings

Usage: omniwarrant [command] [options]

Run omniwarrant to open the local dashboard, starting it in the background if needed.

  scan [directory]             Scan the current directory or a supplied project
  scans [directory]            Scan history for this directory (--all for all)
  findings [directory]         Findings for this directory (--all for all)
  show <scan-id>               Show a saved scan
  resume <scan-id>             Resume unfinished work
  status <scan-id:finding-id> [status]  Triage: open, fixed, false_positive, risk_accepted (--reason), duplicate; --disclosure
  note <scan-id:finding-id> <text>
  dashboard [start|stop|status] Manage the dashboard; no action runs foreground
  app                         Open the dashboard in a desktop window (source checkout)
  providers                   Check provider availability
  doctor                      Check the installation: Docker, WSL 2, port, images
  config [set <key> <value>]   Show or update settings (alias: settings)
  docker [status]              Check Docker for pentests
  pentest <list|get|runs|findings|report|cancel>  Read, export and cancel pentests (never starts one)
  backup [list]                Save your data to a dated archive (keys left out), or list the backups
  restore <archive>            Check a backup, and with --yes replace this machine's data with it
  update [check]               Update OmniWarrant to the newest release
  secrets [status|enable|disable|rotate|reset]  Encrypt saved keys and passwords at rest
  verify <archive>             Check a pentest report bundle offline: who authorized it, and that it is unchanged
  mcp [--port PORT]            Let an AI app of your own work OmniWarrant (started by the app)
  receiver [--port PORT]       Run your own callback receiver for blind flaws, on loopback
  signing [status|enable|disable]  Sign each run's authorization record with a key kept on this machine
  help [command]              Show command-specific help
  version                     Print installed version

Examples:
  omniwarrant scan
  omniwarrant scan --codex
  omniwarrant scan --claude-code
  omniwarrant scan --openai --model gpt-5-mini
  omniwarrant scan --anthropic
  omniwarrant findings --format sarif > results.sarif
  omniwarrant dashboard stop
  omniwarrant pentest list --json
  omniwarrant help scan

Scan provider shortcuts override the saved provider for that scan only.
Use --json on reports and lists for automation, and --format sarif or --sarif FILE for GitHub code scanning and CI tools. Global: --home DIRECTORY -h -v
Data: ~/.omniwarrant (or OMNIWARRANT_HOME)
Use saved API keys, OPENAI_API_KEY / ANTHROPIC_API_KEY, or existing CLI logins.
Source excerpts are sent to the selected provider. OmniWarrant has no account, no telemetry and no automatic update check unless you turn on the optional one (it is off by default).
`;
