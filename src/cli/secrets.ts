import type { LocalWorkspace } from "../core/workspace";
import { SECRET_KEY_VARIABLE } from "../shared/secrets";
import { disableSecrets, enableSecrets, resetSecrets, rotateSecrets, secretsReport, type SecretsChange, type SecretsReport } from "../core/secrets-files";
import type { CliValues } from "./args";
import { safe } from "./display";

/** `omniwarrant secrets`: turn encryption of the saved secrets on or off, change its key, or forget what a lost key protected. */
export const SECRETS_ACTIONS = ["status", "enable", "disable", "rotate", "reset"] as const;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function keyLine(report: SecretsReport): string {
  const { view } = report;
  if (view.keySource === "environment") return `Key: the ${SECRET_KEY_VARIABLE} variable${report.keyId ? ` (key ${report.keyId})` : ""}`;
  return `Key: ${safe(view.keyFile ?? "")}${report.keyId ? ` (key ${report.keyId})` : view.state === "off" ? " (made when encryption is turned on)" : " (not found)"}`;
}

/** What `omniwarrant secrets` prints without changing anything: the state, where the key is, and how much is sealed. */
export function describeSecrets(report: SecretsReport): string {
  const { view } = report;
  const state = view.state === "on" ? "on (AES-256-GCM)" : view.state === "locked" ? "locked: the key cannot be used" : "off";
  const lines = [
    `Encryption of saved secrets: ${state}`,
    keyLine(report),
    `Saved API keys: ${report.apiKeys.sealed} sealed, ${report.apiKeys.plain} readable`,
    `Test-account passwords, one-time-code secrets and header values: ${report.pentestSecrets.sealed} sealed, ${report.pentestSecrets.plain} readable`,
    `Raw run traces: ${report.traces.sealed} sealed, ${report.traces.plain} readable`,
  ];
  if (view.state === "locked") lines.push(report.unreadable ? `${plural(report.unreadable, "secret")} cannot be opened. Restore the key, or set ${SECRET_KEY_VARIABLE} to it; if it is lost, omniwarrant secrets reset --yes forgets them.` : "Restore the key, or set the variable to it.");
  if (view.state === "off" && report.apiKeys.plain + report.pentestSecrets.plain + report.traces.plain > 0) lines.push("Turn it on with: omniwarrant secrets enable");
  if (view.state === "on" && report.apiKeys.plain + report.pentestSecrets.plain + report.traces.plain > 0) lines.push("Some secrets are still readable. Seal them with: omniwarrant secrets enable");
  return lines.join("\n");
}

function counts(change: SecretsChange, verb: string): string {
  return `${verb} ${plural(change.apiKeys, "saved key")}, ${plural(change.pentestSecrets, "test-account password, one-time-code secret or header value", "test-account passwords, one-time-code secrets and header values")} and ${plural(change.traces, "raw trace")}.`;
}

function failures(change: SecretsChange): string[] {
  return change.failed.length ? [`${plural(change.failed.length, "file")} could not be changed: ${change.failed.slice(0, 5).map(item => `${safe(item.path)} (${item.reason})`).join(", ")}${change.failed.length > 5 ? ", …" : ""}`] : [];
}

export async function runSecrets(workspace: LocalWorkspace, positionals: string[], values: CliValues, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const action = positionals[1] ?? "status";
  const home = workspace.home;
  const out = (text: string) => console.log(text);
  const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  if (action === "status") {
    const report = await secretsReport(home, env);
    return values.json ? json(report) : out(describeSecrets(report));
  }
  if (action === "reset" && !values.yes) {
    throw new Error("omniwarrant secrets reset forgets every saved secret that the key in use cannot open, and it cannot be undone. Use it only when the key is lost. Run it again with --yes to go ahead.");
  }
  const change = action === "enable" ? await enableSecrets(home, env)
    : action === "disable" ? await disableSecrets(home, env)
    : action === "rotate" ? await rotateSecrets(home, env)
    : await resetSecrets(home, env);
  if (values.json) return json({ action, ...change });
  if (action === "enable") {
    const where = change.key?.source === "environment" ? `the ${SECRET_KEY_VARIABLE} variable` : safe(change.key?.file ?? "");
    out([
      "Encryption of saved secrets is on.", counts(change, "Sealed"), `The key (${change.key?.id ?? "?"}) is in ${where}, outside the data folder.`,
      "Keep a copy of it somewhere else: if it is lost, these secrets cannot be read and have to be entered again. A copy or a backup of the data folder alone cannot be read without it; one that also copies the key file can.",
      ...failures(change),
    ].join("\n"));
  } else if (action === "disable") {
    out([change.failed.length ? "Some secrets could not be opened, so encryption stays on for them." : "Encryption of saved secrets is off.", counts(change, "Wrote readable"), "The key file was not deleted: an older backup may still need it.", ...failures(change)].join("\n"));
  } else if (action === "rotate") {
    out([`The key was changed (now ${change.key?.id ?? "?"}) in ${safe(change.key?.file ?? "")}.`, counts(change, "Re-encrypted"), "Older copies of the data folder were sealed with the previous key, which is gone, so they can no longer be read.", ...failures(change)].join("\n"));
  } else {
    out([counts(change, "Forgot"), change.apiKeys + change.pentestSecrets + change.traces ? "Enter them again in Settings." : "Nothing needed forgetting: the key in use opens everything that is sealed.", ...failures(change)].join("\n"));
  }
}
