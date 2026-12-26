/**
 * Whether the hosted practice sites answer, as the live check finds them (src/core/practice-status.ts). The check is off until the
 * person turns it on in the list of practice targets; until then nothing is sent to these sites and nothing is known about them.
 */

/** "error": the site answered with HTTP 404 or 500 and above. "down": it did not answer. */
export type PracticeSiteState = "available" | "error" | "down";

export interface PracticeSiteStatus {
  /** The id of the entry in HOSTED_PRACTICE_TARGETS. */
  id: string;
  state: PracticeSiteState;
  /** The HTTP status behind the state, when an answer came. */
  status?: number;
  /** When the site was last tried (ISO 8601). */
  checkedAt: string;
}

export interface PracticeStatusView {
  /** The setting is on. */
  enabled: boolean;
  /** Strict offline mode is on: nothing is asked. */
  blocked?: boolean;
  sites: PracticeSiteStatus[];
}

/** How often the dashboard asks while the list is open. */
export const PRACTICE_CHECK_EVERY_MS = 60_000;
