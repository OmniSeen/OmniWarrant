/**
 * What Settings and the command line say about encrypting the saved secrets at rest. The state comes from
 * src/core/secrets.ts; this file holds no logic of its own except the sentences, so the dashboard and a test can share them.
 * It never holds a key, only where the key is looked for.
 */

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
  const where = view.keySource === "environment" ? `the ${SECRET_KEY_VARIABLE} variable` : `the file ${view.keyFile ?? "secret.key"}`;
  if (view.state === "on") {
    return {
      value: "Encrypted at rest",
      detail: `Saved API keys, test-account passwords, the secrets behind their one-time codes, request-header values and the raw traces of pentest runs are encrypted at rest with AES-256-GCM. The key is in ${where}, outside the storage directory: keep a copy of it, because without it these secrets cannot be read and have to be entered again. This protects a copy or a backup of the storage directory, not a program running under your account, and not a backup that also copies the key.`,
    };
  }
  if (view.state === "locked") {
    const why = view.problem === "wrong-key" ? `The key found in ${where} is not the one that encrypted them.`
      : view.problem === "unreadable-key" ? `The key in ${where} cannot be used.`
      : `The key is missing: it should be in ${where}.`;
    return {
      value: "Locked",
      detail: `The saved secrets are encrypted and cannot be read. ${why} Restore the key, or set ${SECRET_KEY_VARIABLE} to it. If it is lost, run omniwarrant secrets reset --yes to forget what it protected, then enter the secrets again.`,
    };
  }
  return {
    value: "Off",
    detail: `Saved API keys, test-account passwords, the secrets behind their one-time codes and request-header values are stored as readable text in the storage directory, which only your account can open. Encrypting them seals them with AES-256-GCM and keeps the key in ${where}, outside the storage directory. It protects a copy or a backup of the storage directory, not a program running under your account. If the key is lost, the secrets have to be entered again.`,
  };
}
