import type { LocalWorkspace } from "../core/workspace";
import { SIGNED_NOTE } from "../shared/authorization-record";
import { SIGNING_KEY_FILE_VARIABLE, disableSigning, enableSigning, signingState, type SigningState } from "../core/record-signing";
import type { CliValues } from "./args";
import { safe } from "./display";

/** `omniwarrant signing`: sign the authorization record of each run with a key kept on this machine, or stop doing so. */
export const SIGNING_ACTIONS = ["status", "enable", "disable"] as const;

/** What `omniwarrant signing` prints without changing anything. */
export function describeSigning(state: SigningState & { problem?: string }): string {
  const key = state.key === "ready" ? `Key: ${safe(state.keyFile)} (fingerprint ${state.keyId})`
    : state.key === "missing" ? `Key: ${safe(state.keyFile)} (${state.enabled ? "not found" : "made when signing is turned on"})`
    : `Key: ${safe(state.keyFile)} cannot be used. ${safe(state.reason ?? "")}`.trim();
  const lines = [`Signing of authorization records: ${state.enabled ? "on" : "off"}`, key];
  if (state.problem) lines.push(`${safe(state.problem)} Runs started now say in their manifest that signing could not be done.`);
  else if (state.enabled && state.key !== "ready") lines.push("Runs started now are not signed, and say so in their manifest. Restore the key file, or turn signing off.");
  else if (state.enabled) lines.push("Runs started or resumed from now on have their manifest signed each time it is written.");
  else lines.push("Turn it on with: omniwarrant signing enable");
  return lines.join("\n");
}

export async function runSigning(workspace: LocalWorkspace, positionals: string[], values: Pick<CliValues, "json">, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const action = positionals[1] ?? "status";
  const home = workspace.home;
  const out = (text: string) => console.log(text);
  const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  if (action === "status") {
    const state = await signingState(home, env);
    return values.json ? json(state) : out(describeSigning(state));
  }
  if (action === "enable") {
    const state = await enableSigning(home, env);
    if (values.json) return json(state);
    return out([
      "Signing of authorization records is on.",
      `${state.created ? "A key was made" : "The key that was already there is used"}: ${safe(state.keyFile)} (fingerprint ${state.keyId}), readable by you only and outside the data folder.`,
      "It is a key of this installation: it is not the release key, and it never leaves this machine. Keep a copy somewhere safe if you want to keep signing as the same installation; give the fingerprint to the people who will check your reports.",
      SIGNED_NOTE,
      `${SIGNING_KEY_FILE_VARIABLE} names another place for the key file.`,
    ].join("\n"));
  }
  const state = await disableSigning(home, env);
  if (values.json) return json(state);
  out(["Signing of authorization records is off.", "Reports already signed stay signed and can still be checked. The key file was not deleted: turn signing on again to use it."].join("\n"));
}
