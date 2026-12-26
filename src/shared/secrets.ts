/**
 * What Settings and the command line say about encrypting the saved secrets at rest. The state comes from
 * src/core/secrets.ts; this file holds no logic of its own except the sentences, so the dashboard and a test can share them.
 * It never holds a key, only where the key is looked for.
 *
 * Every sentence is written whole for each case, so that the dashboard can find it again in one the server built (`tServer`).
 */
import { say } from "./i18n-mark";

/** off: saved as readable text (the default). on: sealed, and the key is there. locked: sealed, and the key cannot be used. */
export type SecretsState = "off" | "on" | "locked";

/** Why sealed secrets cannot be opened: no key anywhere, a key that is not the one that sealed them, or a key that cannot be read. */
export type SecretsProblem = "key-missing" | "wrong-key" | "unreadable-key";

export interface SecretsView {
  state: SecretsState;
  /** Where the key is looked for first: the environment variable when it is set, else the key file. */
  keySource: "environment" | "file";
  /** The key file, when the key does not come from the environment. */
  keyFile?: string;
  /** Why the state is locked. */
  problem?: SecretsProblem;
}

/** The environment variable that holds the key itself (base64 or hex, 32 bytes). It wins over the key file. */
export const SECRET_KEY_VARIABLE = "OMNIWARRANT_SECRET_KEY";

/** The value and the explanation of Settings > Workspace > Saved secrets. */
export function secretsSummary(view: SecretsView): { value: string; detail: string } {
  const environment = view.keySource === "environment";
  const vars = { variable: SECRET_KEY_VARIABLE, file: view.keyFile ?? "secret.key" };
  if (view.state === "on") {
    return {
      value: say("Encrypted at rest"),
      detail: environment
        ? say("Saved API keys, test-account passwords, the secrets behind their one-time codes, request-header values and the raw traces of pentest runs are encrypted at rest with AES-256-GCM. The key is in the {variable} variable, outside the storage directory: keep a copy of it, because without it these secrets cannot be read and have to be entered again. This protects a copy or a backup of the storage directory, not a program running under your account, and not a backup that also copies the key.", vars)
        : say("Saved API keys, test-account passwords, the secrets behind their one-time codes, request-header values and the raw traces of pentest runs are encrypted at rest with AES-256-GCM. The key is in the file {file}, outside the storage directory: keep a copy of it, because without it these secrets cannot be read and have to be entered again. This protects a copy or a backup of the storage directory, not a program running under your account, and not a backup that also copies the key.", vars),
    };
  }
  if (view.state === "locked") return { value: say("Locked"), detail: lockedDetail(view.problem, environment, vars) };
  return {
    value: say("Off"),
    detail: environment
      ? say("Saved API keys, test-account passwords, the secrets behind their one-time codes and request-header values are stored as readable text in the storage directory, which only your account can open. Encrypting them seals them with AES-256-GCM and keeps the key in the {variable} variable, outside the storage directory. It protects a copy or a backup of the storage directory, not a program running under your account. If the key is lost, the secrets have to be entered again.", vars)
      : say("Saved API keys, test-account passwords, the secrets behind their one-time codes and request-header values are stored as readable text in the storage directory, which only your account can open. Encrypting them seals them with AES-256-GCM and keeps the key in the file {file}, outside the storage directory. It protects a copy or a backup of the storage directory, not a program running under your account. If the key is lost, the secrets have to be entered again.", vars),
  };
}

function lockedDetail(problem: SecretsProblem | undefined, environment: boolean, vars: { variable: string; file: string }): string {
  if (problem === "wrong-key") {
    return environment
      ? say("The saved secrets are encrypted and cannot be read. The key found in the {variable} variable is not the one that encrypted them. Restore the key, or set {variable} to it. If it is lost, run omniwarrant secrets reset --yes to forget what it protected, then enter the secrets again.", vars)
      : say("The saved secrets are encrypted and cannot be read. The key found in the file {file} is not the one that encrypted them. Restore the key, or set {variable} to it. If it is lost, run omniwarrant secrets reset --yes to forget what it protected, then enter the secrets again.", vars);
  }
  if (problem === "unreadable-key") {
    return environment
      ? say("The saved secrets are encrypted and cannot be read. The key in the {variable} variable cannot be used. Restore the key, or set {variable} to it. If it is lost, run omniwarrant secrets reset --yes to forget what it protected, then enter the secrets again.", vars)
      : say("The saved secrets are encrypted and cannot be read. The key in the file {file} cannot be used. Restore the key, or set {variable} to it. If it is lost, run omniwarrant secrets reset --yes to forget what it protected, then enter the secrets again.", vars);
  }
  return environment
    ? say("The saved secrets are encrypted and cannot be read. The key is missing: it should be in the {variable} variable. Restore the key, or set {variable} to it. If it is lost, run omniwarrant secrets reset --yes to forget what it protected, then enter the secrets again.", vars)
    : say("The saved secrets are encrypted and cannot be read. The key is missing: it should be in the file {file}. Restore the key, or set {variable} to it. If it is lost, run omniwarrant secrets reset --yes to forget what it protected, then enter the secrets again.", vars);
}
