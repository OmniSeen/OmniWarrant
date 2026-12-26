import type { RunPause, RunState } from "../../src/shared/pentest";
import { RETEST_VERDICT_HINT, RETEST_VERDICT_LABEL, isRetestVerdict } from "../../src/shared/retests";
import { isSeverityLevel } from "../../src/shared/severity";
import { STOP_LABELS, type StopCause } from "../../src/shared/stop-cause";
import { STATUS_LABEL, isTriageStatus, type TriageStatus } from "../../src/shared/triage";
import { msg, t } from "./i18n";

/**
 * The one table behind every severity and status badge of the dashboard (components/StatusBadge.tsx draws it): which tone and which
 * words a severity, a finding's triage status, a validation verdict, a retest verdict, a scan's state and a run's state get. A screen
 * never picks a colour for these: it asks this file, so that "False positive" or "Failed" looks the same on every screen, in the light
 * theme and in the dark one. The colours of each tone are the theme tokens of styles.css (the --critical-* family and the --success,
 * --amber and --danger ones); tests/web/status-badge.test.ts holds the table and the stylesheet together.
 *
 * A badge is a coloured marker and its words. The words carry the meaning, so a colour is never the only thing that says it.
 */

/**
 * The four severities have their own tones. The rest say how a thing stands: `success` is done well, `warn` wants a look, `danger` went
 * wrong, `active` is happening now, `muted` was set aside and `neutral` is just a state with no judgement in it.
 */
export const TONES = ["critical", "high", "medium", "low", "success", "warn", "danger", "active", "muted", "neutral"] as const;
export type Tone = typeof TONES[number];
export const isTone = (value: unknown): value is Tone => typeof value === "string" && (TONES as readonly string[]).includes(value);

export interface BadgeView {
  tone: Tone;
  label: string;
  /** What a hover says, for a badge whose words are short of the whole story. */
  title?: string;
  /** A square marker instead of a round one: severities have always been squares, so they are not mistaken for a state. */
  square?: true;
}

const capital = (text: string): string => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text);

/** What a value this build does not know is shown as: its own words, in no tone, so that nothing is hidden and nothing is judged. */
const unknown = (value: string): BadgeView => ({ tone: "neutral", label: value || msg("Unknown") });

/* ── Severity ── */

/** A severity as it is rated: its own tone, a square marker and its name. */
export function severityBadge(value: string): BadgeView {
  return isSeverityLevel(value) ? { tone: value, label: capital(value), square: true } : { ...unknown(capital(value)), square: true };
}

/* ── What a person decided about a finding ── */

/**
 * The tones of the triage statuses (src/shared/triage.ts): a fix is good, a risk accepted is a decision that wants a second look,
 * and a false positive or a duplicate is set aside. The older names keep the tone of the ones that replaced them.
 */
const TRIAGE_TONE: Record<TriageStatus, Tone> = {
  open: "neutral", fixed: "success", false_positive: "muted", risk_accepted: "warn", duplicate: "muted", resolved: "success", dismissed: "muted",
};

/** A finding's triage status, in the words the menus use. */
export function triageBadge(status: string): BadgeView {
  return isTriageStatus(status) ? { tone: TRIAGE_TONE[status], label: STATUS_LABEL[status] } : unknown(status);
}

/**
 * What the independent validation said of a finding: validated is good, uncertain wants a look, and a rejected finding was set aside.
 * A finding still waiting for its verdict is only that.
 */
const VALIDATION: Record<string, BadgeView> = {
  validated: { tone: "success", label: msg("Validated") },
  uncertain: { tone: "warn", label: msg("Uncertain") },
  rejected: { tone: "muted", label: msg("Rejected") },
  pending: { tone: "neutral", label: msg("Pending") },
};
export const validationBadge = (verdict: string): BadgeView => VALIDATION[verdict] ?? unknown(capital(verdict));

/**
 * What the latest retest of a finding said. Reproduced is the one that wants a look; not reproduced is not praised, since it is no
 * proof of a fix (src/shared/retests.ts says why), and an inconclusive attempt decided nothing. The hover is the verdict's own hint.
 */
const RETEST_TONE = { reproduced: "warn", not_reproduced: "muted", inconclusive: "muted" } as const satisfies Record<keyof typeof RETEST_VERDICT_LABEL, Tone>;
export function retestBadge(verdict: string): BadgeView {
  return isRetestVerdict(verdict) ? { tone: RETEST_TONE[verdict], label: RETEST_VERDICT_LABEL[verdict], title: RETEST_VERDICT_HINT[verdict] } : unknown(capital(verdict));
}

/* ── Where a scan or a run stands ── */

/**
 * A code scan's state, and the states of the statuses above, by their stored names. This is what `<Status value>` shows, so a scan, a
 * finding's status and the older triage names read the same wherever they appear.
 */
const STATE: Record<string, BadgeView> = {
  queued: { tone: "neutral", label: msg("Queued") },
  running: { tone: "active", label: msg("Scanning") },
  complete: { tone: "success", label: msg("Completed") },
  partial: { tone: "warn", label: msg("Partial") },
  paused: { tone: "warn", label: msg("Paused") },
  cancelled: { tone: "muted", label: msg("Cancelled") },
  failed: { tone: "danger", label: msg("Failed") },
};
export function statusBadge(value: string): BadgeView {
  const state = STATE[value];
  if (state) return state;
  return isTriageStatus(value) ? triageBadge(value) : unknown(value);
}

/** A scan's badge: a scan stopped at a limit is paused, whatever else it says. */
export const scanBadge = (scan: { state: string; paused?: boolean }): BadgeView => statusBadge(scan.paused ? "paused" : scan.state);

/**
 * A run's state in the words of a pentest: a run that was stopped by hand is "Stopped", and one still going is "Running". Two more states
 * are not stored in the run's state and come from what the run says of itself: "Limit reached" (the run's `paused`) and "Paused" (the
 * owner's hold on every assignment at work, see `runBadge`).
 */
const RUN: Record<RunState, BadgeView> = {
  queued: { tone: "neutral", label: msg("Queued") },
  running: { tone: "active", label: msg("Running") },
  complete: { tone: "success", label: msg("Completed") },
  failed: { tone: "danger", label: msg("Failed") },
  cancelled: { tone: "muted", label: msg("Stopped"), title: msg("Stopped before it finished, by hand or because OmniWarrant was closed.") },
};

/** The words of each limit a run can end at, from the engine's own list of reasons (shared/stop-cause.ts): "Spend limit reached", "Time limit reached"... */
const LIMIT_CAUSE: Record<RunPause, StopCause> = { spend: "spend_cap", time: "deadline", token: "token_cap", turn: "turn_cap" };

const LIMIT_TITLES: Record<RunPause, string> = {
  spend: msg("Stopped at the spend limit with work left. Resume continues this run."),
  time: msg("Stopped at the time limit with work left. Resume continues this run."),
  token: msg("Stopped at the token limit with work left. Resume continues this run."),
  turn: msg("Stopped at the model-turn limit with work left. Resume continues this run."),
};

/** What a hover says of a run that ended at a limit: which one, and that resuming continues the same run (behind its consent dialog). */
function limitBadge(paused: RunPause): BadgeView {
  const cause = LIMIT_CAUSE[paused];
  return { tone: "warn", label: cause ? STOP_LABELS[cause] : msg("Limit reached"), title: LIMIT_TITLES[paused] };
}

/** What the run says of itself beyond its stored state: today, whether the owner holds every assignment at work (web/src/pages/pentests/run-hold.ts reads it from the events). */
export interface RunLive {
  held?: boolean;
}

/**
 * A run's badge, one of five states: Running (the marker breathes), Paused, Stopped, Completed and Limit reached; with Queued and Failed
 * beside them.
 *
 * - A run that ended at a limit with work left is "Limit reached", not completed: resuming continues it.
 * - "Paused" is the owner's word, never the engine's: it shows only for a run that is still running and whose every assignment at work is
 *   held by the owner (src/shared/assignment-control.ts). A pause holds one assignment, not the run, so one held among others working
 *   leaves the run "Running". A run that is not running is never "Paused", whatever `held` says.
 */
export function runBadge(state: RunState, paused?: RunPause, live: RunLive = {}): BadgeView {
  if (paused && state === "complete") return limitBadge(paused);
  if (live.held && state === "running") {
    return { tone: "warn", label: msg("Paused"), title: msg("Every assignment at work is paused by you, so the run is waiting. Resume them from the Assignments tab to go on.") };
  }
  return RUN[state] ?? unknown(String(state));
}
