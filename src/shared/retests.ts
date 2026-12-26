import { z } from "zod";
import { msg, say } from "./i18n-mark";
import { runConsentSchema } from "./pentest-consent";
import { retestVerdicts, type Retest, type RetestVerdict } from "./verification";

/**
 * The Retest button of a pentest finding: the request it sends, what the history card shows of each attempt, and the words for both, so that
 * the dashboard and its tests say the same thing. What a retest is: the engine replays the proof-of-concept script of one issue on record,
 * and then its control run, with no model (src/harnesses/pentest/engine/src/ph4/retest_run.py). Each attempt is kept (src/harnesses/pentest/retests.ts).
 *
 * A verdict is a statement about a script on one day. "Not reproduced" is not "fixed": the engine says it only for a script that ended with
 * exit code 1 and printed no network, proxy or script error, and even that script may have met a route that moved or a session that expired.
 * Any other end is inconclusive. So nothing here ever sets a status. The card may offer to mark a finding fixed after an attempt that did
 * not reproduce it, and only the owner's own save makes it so; an attempt that could not conclude never offers it.
 */

/**
 * What the dashboard sends to retest one issue: the issue, and the consent dialog's answer. A retest sends real traffic to the targets, so the
 * server refuses it without the answer, the same one a run is started or resumed with (src/core/run-consent.ts).
 */
export const retestRequestSchema = z.object({
  issue: z.string().trim().min(1).max(100),
  consent: runConsentSchema,
}).strict();
export type RetestRequest = z.infer<typeof retestRequestSchema>;

/** One attempt as the history card shows it. The two outputs are what the script and its control run printed, with the credentials masked. */
export interface RetestAttemptView {
  /** The run that made the attempt. */
  run: string;
  /** When that run ended (ISO, UTC). */
  at: string;
  verdict: RetestVerdict;
  /** One sentence, in the engine's words, for why. */
  reason: string;
  output: string;
  controlOutput: string;
}

/** The attempts to retest one issue, the latest first. */
export interface RetestHistory {
  issue: string;
  attempts: RetestAttemptView[];
}
export interface RetestHistoryResponse { history: RetestHistory }

export const RETEST_VERDICT_LABEL: Readonly<Record<RetestVerdict, string>> = {
  reproduced: msg("Reproduced"), not_reproduced: msg("Not reproduced"), inconclusive: msg("Inconclusive"),
};

/** What each verdict does and does not say. */
export const RETEST_VERDICT_HINT: Readonly<Record<RetestVerdict, string>> = {
  reproduced: msg("The script showed the effect again and its control run did not: the flaw is still there."),
  not_reproduced: msg("The script ran to its end with exit code 1, the one it gives when the effect is absent, and printed no network, proxy or script error. That can mean the flaw is fixed, or that the route moved, the session expired or the request was refused: read the output before deciding."),
  inconclusive: msg("The script could not reach a verdict: it did not finish in time, its control run passed too, it ended with another exit code than 1 or printed a network, proxy or script error (the target down, a refused request, a crash), or it could not be used. Nothing is decided by this attempt."),
};

export const isRetestVerdict = (value: unknown): value is RetestVerdict => (retestVerdicts as readonly unknown[]).includes(value);
export const retestVerdictLabel = (verdict: string): string => (isRetestVerdict(verdict) ? RETEST_VERDICT_LABEL[verdict] : verdict);

/** What the card says a retest is, under its title. */
export const RETEST_INTRO = msg("Replays this issue's saved proof-of-concept script, then its control run, against the targets you confirm. It uses no model and tests nothing else. A result is about that script on that day: only you decide that a finding is fixed.");
/** Said in the consent dialog, under the targets. */
export const RETEST_CONSENT_NOTE = msg("This replays one saved proof-of-concept script and its control run against the targets above. It uses no model and tests nothing else.");
export const NO_ISSUE_REASON = msg("This finding is not filed under an issue yet. It is as soon as its run has finished.");
export const NO_SCRIPT_REASON = msg("No proof-of-concept script is on record for this flaw, so there is nothing to replay. Run the pentest again to prove it.");
export const RUN_IN_PROGRESS_REASON = msg("Another run of this pentest is in progress.");

/** Why the Retest button cannot be pressed for a finding, or undefined when it can. */
export function retestBlock(finding: { issueId?: string; retestable?: true }, running: boolean): string | undefined {
  if (!finding.issueId) return say(NO_ISSUE_REASON);
  if (!finding.retestable) return say(NO_SCRIPT_REASON);
  return running ? say(RUN_IN_PROGRESS_REASON) : undefined;
}

const when = (value: string): number => { const time = Date.parse(value); return Number.isFinite(time) ? time : 0; };

/** The latest attempt: the one made last, and of two made at the same moment the one listed last. Undefined when there is none. */
export function latestRetest<T extends Pick<Retest, "at">>(retests: readonly T[] | undefined): T | undefined {
  let latest: T | undefined;
  for (const item of retests ?? []) if (!latest || when(item.at) >= when(latest.at)) latest = item;
  return latest;
}

/**
 * The attempts made after the finding was made. A flaw that a later run found again is a new finding of the same issue, and an attempt
 * made before that says nothing of it (the proof level reads retests the same way, src/shared/verification.ts). Every attempt when the
 * moment of the finding is not known.
 */
export function retestsSince<T extends Pick<Retest, "at">>(attempts: readonly T[] | undefined, foundAt: string | undefined): T[] {
  const floor = foundAt === undefined ? Number.NaN : Date.parse(foundAt);
  return (attempts ?? []).filter(item => !Number.isFinite(floor) || when(item.at) > floor);
}

/** The attempts of a history, the latest first. */
export const newestFirst = <T extends Pick<Retest, "at">>(attempts: readonly T[]): T[] =>
  attempts.map((item, index) => ({ item, index })).sort((a, b) => when(b.item.at) - when(a.item.at) || b.index - a.index).map(({ item }) => item);

export interface FixProposal {
  /** The attempt that did not reproduce the flaw. */
  run: string;
  at: string;
  /** What the card says, with what the owner has to have checked. */
  text: string;
  /** The engine's reason for that attempt, which names the script's exit code: the card shows it beside the offer. Absent when the attempt carries none. */
  reason?: string;
}

export const FIX_PROPOSAL_TEXT = msg("The latest retest did not reproduce this finding. If you read its output and are satisfied that the flaw is fixed, you can mark the finding fixed. That is your own assessment: it is not recorded until you save it, and OmniWarrant never does it for you.");

/**
 * Whether the history may offer to mark a finding fixed: its latest attempt did not reproduce the flaw, and the owner has not decided
 * anything about it yet. An attempt that could not conclude never makes the offer, and neither does one that reproduced the flaw, nor an
 * earlier attempt that a later one has taken the place of, nor one made before the run that found the flaw again (`foundAt`, when the finding
 * was made). It only offers: the status changes when the owner saves it.
 */
export function fixProposal(attempts: readonly (Pick<RetestAttemptView, "run" | "at" | "verdict"> & { reason?: string })[], status: string, foundAt?: string): FixProposal | undefined {
  if (status !== "open") return undefined;
  const latest = latestRetest(retestsSince(attempts, foundAt));
  return latest?.verdict === "not_reproduced"
    ? { run: latest.run, at: latest.at, text: say(FIX_PROPOSAL_TEXT), ...(latest.reason ? { reason: latest.reason } : {}) }
    : undefined;
}

/** What the history says when a finding is marked fixed and its latest retest still reproduced the flaw. */
export const STILL_REPRODUCED_TEXT = msg("This finding is marked fixed, but its latest retest still reproduced the flaw. Check the fix, then retest again. Its status stays as you set it: only you change it.");

export interface FixDoubt {
  run: string;
  at: string;
  text: string;
}

/**
 * A warning for a finding the owner marked fixed whose latest attempt reproduced the flaw. It only says so: the status is the owner's, and
 * nothing here reopens a finding or changes it (a finding that a later run proves again is reopened by the run, issues.ts). An attempt that
 * did not reproduce the flaw, or could not conclude, raises none.
 */
export function fixDoubt(attempts: readonly Pick<RetestAttemptView, "run" | "at" | "verdict">[], status: string, foundAt?: string): FixDoubt | undefined {
  if (status !== "fixed" && status !== "resolved") return undefined;
  const latest = latestRetest(retestsSince(attempts, foundAt));
  return latest?.verdict === "reproduced" ? { run: latest.run, at: latest.at, text: say(STILL_REPRODUCED_TEXT) } : undefined;
}
