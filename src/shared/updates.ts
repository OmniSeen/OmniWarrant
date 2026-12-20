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

/** A key fingerprint as people read it: hex in groups of eight, so two can be compared by eye. */
export function formatFingerprint(hex: string): string {
  return hex.match(/.{1,8}/g)?.join(" ") ?? hex;
}

/**
 * What Settings says about updating: a status line, where updates would come from, and the keys that sign them.
 * `target` is the version this tab is installing right now, if any.
 */
export function updateSummary(view: UpdateView | undefined, target?: string): { status: string; source: string; keys: string[] } {
  const source = view?.repository ? `github.com/${view.repository}` : "None";
  const keys = (view?.keys ?? []).map(formatFingerprint);
  if (!view) return { status: "", source, keys };
  if (!view.configured) return { status: view.reason ?? "Updates are off in this copy of OmniWarrant.", source, keys };
  if (target) return { status: `Updating to ${target}…`, source, keys };
  if (view.available) return { status: `Version ${view.latest} is available.${view.canInstall || !view.reason ? "" : ` ${view.reason}`}`, source, keys };
  return { status: view.latest ? "You have the newest version." : "", source, keys };
}
