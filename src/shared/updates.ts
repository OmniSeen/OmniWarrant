import { msg, say } from "./i18n-mark";

/** What the dashboard and the CLI show about updating this copy of OmniWarrant. */
export interface UpdateView {
  current: string;
  /** The newest published version, once a check has succeeded. */
  latest?: string;
  available: boolean;
  /**
   * Whether this copy knows where releases are published and which keys sign them. When false it never asks anyone
   * about updates and installs nothing; `reason` says why.
   */
  configured: boolean;
  /** Where releases are published ("owner/name" on GitHub), when there is a source. */
  repository?: string;
  /** SHA-256 fingerprints (hex) of the release signing keys this copy accepts; empty when it has none. */
  keys: string[];
  /**
   * Set when this copy is the executable of an update whose signature OmniWarrant checked when it installed it: the version,
   * the fingerprint (hex) of the key that signed it, and when it was checked. A signature is checked only then, never when
   * OmniWarrant starts, so a copy installed any other way, replaced since, or run from source has none.
   */
  verified?: { version: string; key: string; at: string };
  /** Whether OmniWarrant can replace its own executable; when false, `reason` says why. */
  canInstall: boolean;
  reason?: string;
  checkedAt?: string;
  /** Whether OmniWarrant checks for a new version on its own. Off unless the person turned it on. */
  automatic: boolean;
  state: "idle" | "downloading" | "installing" | "restarting" | "installed" | "failed";
  /** Share of the download received, 0 to 1. */
  progress?: number;
  error?: string;
}
export interface UpdateResponse { update: UpdateView }

/**
 * The fixed reasons and errors src/core/updates.ts writes in an `UpdateView`, marked here so that the dashboard can translate them
 * (it shows them through `tServer`).
 */
export const UPDATE_REASONS: readonly string[] = [
  msg("Updates are off: this copy of OmniWarrant has no release repository and no signing key yet, so it neither looks for updates nor installs one."),
  msg("Updates are off: this copy of OmniWarrant has no release repository yet, so it neither looks for updates nor installs one."),
  msg("Updates are off: this copy of OmniWarrant has no signing key yet, so it neither looks for updates nor installs one."),
  msg("This copy runs from source. Update it with git."),
  msg("There is no release download for this system."),
  msg("OmniWarrant cannot write to the folder it is installed in. Update it by hand."),
  msg("Could not check for updates. Check your connection and try again."),
];

/** A key fingerprint as people read it: hex in groups of eight, so two can be compared by eye. */
export function formatFingerprint(hex: string): string {
  return hex.match(/.{1,8}/g)?.join(" ") ?? hex;
}

/**
 * What Settings says about updating: a status line, where updates would come from, and the keys that sign them.
 * `target` is the version this tab is installing right now, if any.
 */
export function updateSummary(view: UpdateView | undefined, target?: string): { status: string; source: string; keys: string[] } {
  const source = view?.repository ? `github.com/${view.repository}` : say("None");
  const keys = (view?.keys ?? []).map(formatFingerprint);
  if (!view) return { status: "", source, keys };
  // A reason is a sentence the server wrote: the dashboard translates it before it gets here.
  if (!view.configured) return { status: view.reason ?? say("Updates are off in this copy of OmniWarrant."), source, keys };
  if (target) return { status: say("Updating to {version}…", { version: target }), source, keys };
  if (view.available) return { status: `${say("Version {version} is available.", { version: String(view.latest) })}${view.canInstall || !view.reason ? "" : ` ${view.reason}`}`, source, keys };
  return { status: view.latest ? say("You have the newest version.") : "", source, keys };
}

/** What Settings says about this copy's signature: a title, what OmniWarrant knows, and the key that signed it when it knows. */
export interface SignatureLine { title: string; detail: string; key?: string }

/**
 * "Signed version" appears only for a copy that has a record of the check (`verified`); any other copy is told that
 * OmniWarrant has no record, rather than being passed off as signed or unsigned. Nothing is said while updates are off.
 */
export function signatureSummary(view: UpdateView | undefined): SignatureLine | undefined {
  if (!view?.configured) return undefined;
  const once = say("A signature is checked once, when an update is installed, not each time OmniWarrant starts.");
  const { verified } = view;
  if (!verified) return { title: say("Signature check"), detail: `${once} ${say("OmniWarrant has no record of that check for this copy, which is normal for one installed by the install script, downloaded by hand or built from source.")}` };
  return {
    title: say("Signed version"),
    detail: `${once} ${say("Version {version} came from an update whose signature was checked on {date}, against this key:", { version: verified.version, date: verified.at.slice(0, 10) })}`,
    key: formatFingerprint(verified.key),
  };
}
