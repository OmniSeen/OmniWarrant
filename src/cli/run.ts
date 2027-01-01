import { z } from "zod";
import { providerStatuses } from "../providers";
import { providerDefinitions } from "../shared/providers";
import { LocalWorkspace } from "../core/workspace";
import { runDashboard, startDashboardBackground, getDashboardStatus, stopDashboard, signInNote } from "./dashboard";
import { readCredentials } from "../core/credentials";
import { rank, severities } from "../harnesses/code-scanning/types";
import { settingsPatchSchema } from "../shared/contracts";
import { parseCli, scanOptions, helpFor, commandName, validateCli, parseState, parseDisclosure, statusChange, withFlagHint } from "./args";
import { runReceiver } from "./receiver";
import { runMcp } from "./mcp";
import { printScans, printFindings, printScan, safe } from "./display";
import { checkSarifTarget, leftOutNote, outputFormat, renderFindings, requireScans, sarifTarget, unfinishedScanNotes, writeSarif } from "./export";

import { startScanProgress } from "./scan-progress";
import { Docker, type DockerStatus } from "../harnesses/pentest/docker";
import { DOCKER_INSTALL_URL } from "../shared/pentest";
import { version } from "../../package.json";
import { Updater } from "../core/updates";
import { runDoctor, type DoctorDependencies } from "./doctor";
import { runBackup, runRestore, type BackupDependencies } from "./backup";
import { runSecrets } from "./secrets";
import { runSigning } from "./signing";
import { runPentest, type PentestCliDependencies } from "./pentest";
import { VerifyUsageError, runVerify } from "./verify";
import { openDesktopApp, type DesktopDependencies } from "./app";

/** What a test can replace in a command: Docker and the machine `doctor` looks at. */
export interface CliDependencies { doctor?: DoctorDependencies; backup?: BackupDependencies; pentest?: PentestCliDependencies; desktop?: DesktopDependencies }

export async function runCli(args: string[], injectedWorkspace?: LocalWorkspace, dependencies: CliDependencies = {}) {
  // `verify` ends with a status of its own: a mistake in how it was written is status 2, apart from a check that failed.
  let parsed: ReturnType<typeof parseCli>;
  try { parsed = parseCli(args); }
  catch (error) { throw args[0] === "verify" ? new VerifyUsageError(error instanceof Error ? error.message : "Usage: omniwarrant verify <archive>") : error; }
  const {values, positionals} = parsed;
  if (positionals[0] === "help") {
    if (positionals.length > 2) throw new Error("Usage: omniwarrant help [command]");
    return console.log(helpFor(positionals[1]));
  }
  if (values.help) return console.log(helpFor(positionals[0]));
  if (values.version) return console.log(version);
  try { validateCli(positionals, values); }
  catch (error) { throw commandName(positionals[0]) === "verify" && error instanceof Error ? new VerifyUsageError(error.message) : error; }
  const command = commandName(positionals[0]);
  if (command === "version") return console.log(version);
  // Looking at an archive needs no data folder: nothing is read from, converted in or written to it.
  if (command === "verify") return runVerify(positionals, values);
  // The window starts the dashboard itself, which reads the data folder then.
  if (command === "app") return openDesktopApp(values, dependencies.desktop);
  // The callback receiver keeps everything in memory: it too needs no data folder.
  if (command === "receiver") return runReceiver(values.port);
  const workspace = injectedWorkspace ?? new LocalWorkspace({home: values.home});
  // An AI app starts this and speaks to it on standard input and output; the dashboard it talks to reads the data folder.
  if (command === "mcp") return runMcp(workspace, z.coerce.number().int().min(1).max(65535).parse(values.port ?? (await workspace.getConfiguration()).port));
  // Before anything reads the data folder: bring it to this version, or refuse data from a newer one. Exempt are `update`
  // (installing the newer OmniWarrant is the way out), `docker`, and `dashboard status` and `stop`: none of them reads
  // the data, and a dashboard that a newer OmniWarrant started must still be possible to look at and to stop. `doctor` only
  // looks too: it changes nothing, and it is the command that has to be able to say that the data is too new.
  // `restore` replaces the data, so converting what it is about to replace would be wasted, and could fail on the very damage it is there to undo.
  const looksOnly = command === "update" || command === "docker" || command === "doctor" || command === "restore" || (command === "dashboard" && (positionals[1] === "status" || positionals[1] === "stop"));
  if (!looksOnly) await workspace.prepareData();
  const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  const requireArg = (index: number, description: string) => {
    const value = positionals[index]; if (value === undefined) throw new Error(`Missing ${description}. Use omniwarrant --help.`); return value;
  };
  if (command === undefined) {
    const settings = await workspace.getConfiguration();
    const port = z.coerce.number().int().min(1).max(65535).parse(values.port ?? settings.port);
    const dashboard = await startDashboardBackground(workspace, port, {open: !values["no-open"]});
    console.log(`OmniWarrant dashboard: ${dashboard.url}`);
    // With no browser opened, the way in is a sign-in link.
    const note = values["no-open"] && dashboard.state === "running" ? await signInNote(workspace.home, port) : undefined;
    if (note) console.log(note);
    return;
  }
  if (command === "dashboard") {
    const settings = await workspace.getConfiguration();
    const port = z.coerce.number().int().min(1).max(65535).parse(values.port ?? settings.port);
    const action = positionals[1];
    if (action === "start") {
      const dashboard = await startDashboardBackground(workspace, port, {open: !values["no-open"]});
      console.log(`OmniWarrant dashboard: ${dashboard.url}`);
      const note = values["no-open"] && dashboard.state === "running" ? await signInNote(workspace.home, port) : undefined;
      return note ? console.log(note) : undefined;
    }
    if (action === "status" || action === "stop") {
      const status = await (action === "stop" ? stopDashboard(workspace, port) : getDashboardStatus(workspace, port));
      return values.json ? json(status) : console.log(`Dashboard: ${status.state} · ${status.url}${status.detail ? `\n${safe(status.detail)}` : ""}`);
    }
    return runDashboard(workspace, port, values["no-open"]);
  }
  if (command === "update") {
    const updater = new Updater({home: workspace.home, outbound: workspace.outbound});
    const view = await updater.view({check: true});
    if (positionals[1] === "check" && values.json) return json(view);
    if (!view.configured) throw new Error(view.reason ?? "Updates are off in this copy of OmniWarrant.");
    if (!view.latest) throw new Error(view.error ?? "Could not check for updates. Check your connection and try again.");
    if (!view.available) return console.log(`OmniWarrant ${view.current} is up to date.`);
    if (positionals[1] === "check") return console.log(`OmniWarrant ${view.latest} is available. You have ${view.current}.\nRun: omniwarrant update`);
    const port = z.coerce.number().int().min(1).max(65535).parse(values.port ?? (await workspace.getConfiguration()).port);
    const dashboard = await getDashboardStatus(workspace, port);
    // Updating restarts the dashboard, which would stop work in progress.
    if (dashboard.activeScans > 0) throw new Error("A scan or pentest is running. Update when it finishes.");
    if (!view.canInstall) throw new Error(view.reason ?? "This copy cannot update itself.");
    console.log(`Downloading OmniWarrant ${view.latest}…`);
    await updater.install();
    console.log(`Updated OmniWarrant ${view.current} to ${view.latest}.`);
    // Work may have started in the dashboard while this downloaded; restarting would stop it.
    const now = await getDashboardStatus(workspace, port);
    if (now.state === "running" && now.activeScans > 0) return console.log("A scan or pentest started in the dashboard meanwhile, so it was left running on the old version.\nWhen it finishes, run: omniwarrant dashboard stop, then omniwarrant");
    if (now.state === "running") {
      await stopDashboard(workspace, port);
      const started = await startDashboardBackground(workspace, port, {open: false});
      console.log(`Restarted the dashboard: ${started.url}`);
    } else if (now.state === "unmanaged") console.log("Restart the dashboard to use the new version.");
    return;
  }
  if (command === "scan" || command === "resume") {
    const threshold = values["fail-on"] ? z.enum(severities).parse(values["fail-on"]) : undefined;
    const options = scanOptions(values);
    // Where the SARIF file will go is looked at now: a scan that has been paid for must not end in a file that cannot be written.
    const sarifFile = sarifTarget(values);
    if (sarifFile) await checkSarifTarget(sarifFile);
    const progress = values.json ? undefined : startScanProgress(id => workspace.getScan(id));
    let id: string | undefined, stopping = false;
    const cancel = () => { stopping = true; progress?.cancel(); if (id) void workspace.cancelScan(id).catch(() => {}); };
    process.once("SIGINT", cancel); process.once("SIGTERM", cancel);
    try {
      if (command === "resume" && [values.provider, values.model, values.workers, values.reasoning, values.context].some(value => value !== undefined)) throw new Error("Resumed scans keep their saved configuration. Only --steps can be changed.");
      const scan = command === "scan" ? await workspace.startScan({path: positionals[1] ?? process.cwd(), ...options}) : await workspace.resumeScan(requireArg(1,"scan ID"), {steps: options.steps});
      id = scan.id;
      if (stopping) await workspace.cancelScan(id);
      progress?.attach(scan);
      const result = await workspace.waitForScan(scan.id);
      progress?.stop();
      if (values.json) json(result); else printScan(result);
      process.exitCode = result.state === "cancelled" ? 130 : result.state === "complete" ? 0 : 1;
      if (result.state === "complete" && threshold) {
        const findings = await workspace.listFindings(result.root);
        if (findings.some(f => f.scanId === result.id && f.status === "open" && f.validation === "validated" && rank(f.severity) <= rank(threshold))) process.exitCode = 2;
      }
      // Only a scan that completed says what its code holds: a file from a stopped or failed one would tell GitHub that the alerts it lacks are fixed.
      if (sarifFile && result.state === "complete") {
        const scanned = await workspace.listScanFindings(result.id), written = await writeSarif(sarifFile, scanned);
        console.error(`SARIF written to ${safe(sarifFile)}: ${written} result${written === 1 ? "" : "s"}.`);
        const note = leftOutNote(scanned);
        if (note) console.error(note);
      } else if (sarifFile) console.error(`No SARIF file was written: the scan did not complete (${result.state}). Resume it, or run omniwarrant findings --sarif ${safe(sarifFile)} to write the findings it has.`);
    } finally { progress?.stop(); process.removeListener("SIGINT",cancel); process.removeListener("SIGTERM",cancel); await workspace.shutdown(); }
    return;
  }
  if (command === "scans" || command === "history") { const scans = await workspace.listScans(values.all ? undefined : positionals[1] ?? process.cwd()); return values.json ? json(scans) : printScans(scans); }
  if (command === "show") { const scan = await workspace.getScan(requireArg(1,"scan ID")); return values.json ? json(scan) : printScan(scan); }
  if (command === "findings" || command === "list") {
    const severity = values.severity ? z.enum(severities).parse(values.severity) : undefined;
    const state = values.state ? parseState(values.state) : undefined;
    const disclosure = values.disclosure ? parseDisclosure(values.disclosure) : undefined;
    const format = outputFormat(values), sarifFile = sarifTarget(values);
    if (sarifFile) await checkSarifTarget(sarifFile);
    const scope = values.all ? undefined : positionals[1] ?? process.cwd();
    const findings = (await workspace.listFindings(scope)).filter(f => (!severity || f.severity === severity)
      && (!state || (state === "closed" ? f.status !== "open" : f.status === state)) && (!disclosure || (f.disclosure ?? "none") === disclosure));
    if (format === "sarif" || sarifFile) {
      const scans = await workspace.listScans(scope);
      requireScans(scans, !!values.all);
      for (const caution of unfinishedScanNotes(scans)) console.error(caution);
    }
    if (sarifFile) {
      const written = await writeSarif(sarifFile, findings);
      console.error(`SARIF written to ${safe(sarifFile)}: ${written} result${written === 1 ? "" : "s"}.`);
    }
    // What a report leaves out is said on the error stream, so that it never lands in the report itself.
    const note = format === "markdown" || format === "sarif" || sarifFile ? leftOutNote(findings) : undefined;
    if (note) console.error(note);
    return format === "text" ? printFindings(findings) : console.log(renderFindings(format, findings));
  }
  if (command === "status" || command === "note") {
    const key = requireArg(1,"finding key"), parts = key.split(":");
    if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("Use the full scan-id:finding-id key from omniwarrant findings.");
    // A status, a reason and a disclosure state can come together; a note is text of its own.
    const change = command === "status" ? statusChange(positionals[2], values) : {note:requireArg(2,"note text")};
    const finding = await workspace.updateFinding(parts[0],parts[1],change).catch(error => { throw withFlagHint(error); });
    return values.json ? json(finding) : console.log("Finding updated.");
  }
  if (command === "docker") {
    const docker = new Docker();
    const show = (status: DockerStatus) => values.json ? json(status) : console.log(safe(status.state === "ready" ? `${status.detail}. Pentests can run.` : status.state === "missing" ? `${status.detail}\nGet Docker: ${DOCKER_INSTALL_URL}` : status.detail));
    return show(await docker.status());
  }
  if (command === "doctor") { await runDoctor(workspace, values, dependencies.doctor); return; }
  // Reads and cancels pentests, and ends with a status of its own, like `verify`. It has no way to start or resume a run.
  if (command === "pentest") return runPentest(workspace, positionals, values, dependencies.pentest);
  if (command === "backup") return runBackup(workspace, positionals, values, dependencies.backup);
  if (command === "restore") return runRestore(workspace, positionals, values, dependencies.backup);
  if (command === "secrets") return runSecrets(workspace, positionals, values);
  if (command === "signing") return runSigning(workspace, positionals, values);
  if (command === "providers") {
    const providers = await providerStatuses(true, await readCredentials(workspace.home), (await workspace.getConfiguration()).customEndpoints ?? []);
    return values.json ? json(providers) : console.log(providers.map(provider => `${provider.id} ${provider.ready ? "ready" : "setup required"}\n  ${safe(provider.detail)}`).join("\n\n"));
  }
  if (command === "config") {
    if (positionals[1] === "set") {
      const key = requireArg(2,"setting name"), raw = requireArg(3,"setting value");
      if (key === "telemetry") throw new Error("OmniWarrant has no telemetry, so there is nothing to turn off.");
      const flag = /^(on|true|yes)$/i.test(raw) ? true : /^(off|false|no)$/i.test(raw) ? false : raw;
      const value = key === "reasoning" && raw === "default" ? null : ["workers","steps","port"].includes(key) ? Number(raw) : key === "updateCheck" || key === "strictOffline" || key === "contextSizes" || key === "staticAnalysis" || key === "binaryAnalysis" ? flag : raw;
      const patch = settingsPatchSchema.parse({[key]:value});
      await workspace.updateSettings(patch);
    } else if (positionals[1]) throw new Error("Use omniwarrant config or omniwarrant config set <key> <value>.");
    return json(await workspace.getSettings());
  }
  throw new Error(`Unknown command: ${safe(command)}. Use omniwarrant --help.`);
}
