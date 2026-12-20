import type { ChatAction, ChatConsentGiven } from "../shared/chat";
import type { PentestRunApproval } from "../shared/pentest-consent";

/**
 * The Assistant's cards that create a pentest, start or resume a run, or move a pentest's target run only
 * after the person ticks the box in the consent dialog (decision 8 in DECISIONS.md), the same dialog the
 * dashboard uses. The dashboard's click is what builds the consent; this module is where the server refuses
 * a card that arrives without it, with the wrong hosts, or after the card has expired.
 */

/** How long such a card stays valid: it is meant to be answered now, not on another day. */
export const CONSENT_CARD_MINUTES = 30;

export const EXPIRED_ERROR = "This action is no longer available: its card expired. Ask the Assistant again for a new one.";
export const CONSENT_REQUIRED = "This action requires your confirmation in the consent dialog. Use the card's Review and run button, tick the box and confirm.";
export const CONSENT_MISMATCH = "Invalid consent: it does not name this card's targets, so nothing ran. Review the card and confirm again.";

/** The tools whose cards always open the consent dialog: they create a pentest, or start or resume a run. */
const alwaysAsk = new Set(["create_pentest", "start_pentest_run", "resume_pentest_run"]);
/** The edits that move what a test may reach or who authorized it; the dashboard asks for consent again for them too. */
const moving = ["targetUrl", "scope", "authorization"];

/** Whether this card may only run once the person has consented in the dialog. Decided by what it does, not by what the card says. */
export function needsConsent(card: Pick<ChatAction, "tool" | "payload">): boolean {
  if (alwaysAsk.has(card.tool)) return true;
  if (card.tool !== "update_pentest") return false;
  const patch = card.payload.patch;
  return !!patch && typeof patch === "object" && moving.some(key => key in patch);
}

/** When a card prepared at `nowMs` stops being valid. */
export const consentExpiry = (nowMs: number): string => new Date(nowMs + CONSENT_CARD_MINUTES * 60_000).toISOString();

/**
 * A card that is still waiting but can no longer run: past its time, or prepared before cards carried
 * the consent dialog. A card that needs consent and has no expiry is treated as expired, never as valid.
 */
export function lapsed(action: ChatAction, nowMs: number): boolean {
  if (action.state !== "pending" || !needsConsent(action)) return false;
  if (!action.consent || !action.expiresAt) return true;
  const expires = Date.parse(action.expiresAt);
  return !Number.isFinite(expires) || expires <= nowMs;
}

/** The person's consent to one card, as the server checked it. */
export interface CardConsent {
  /** When the person confirmed. */
  at: string;
  chat: string;
  card: string;
  /** The hosts the dialog listed. */
  targets: string[];
  authorizedBy: string;
  reference: string;
}

/** `consent` is set exactly when the card needed it. When `expired` is set the card can never run: it should show as expired. */
export type ConsentCheck = { ok: true; consent?: CardConsent } | { ok: false; expired: boolean; message: string };

const sameTargets = (shown: readonly string[], expected: readonly string[]): boolean => {
  const a = [...shown].sort(), b = [...expected].sort();
  return a.length === b.length && a.every((target, index) => target === b[index]);
};

/**
 * Whether a "run" for a waiting card may go ahead. A card that needs consent must not have expired, must
 * come with the dialog's answer, and the dialog must have listed the hosts the card names. Cancelling never
 * needs consent, so it is not checked here.
 */
export function checkConsent(action: ChatAction, given: ChatConsentGiven | undefined, chat: string, nowMs: number): ConsentCheck {
  if (!needsConsent(action)) return { ok: true };
  const request = action.consent;
  if (lapsed(action, nowMs) || !request) return { ok: false, expired: true, message: EXPIRED_ERROR };
  if (!given) return { ok: false, expired: false, message: CONSENT_REQUIRED };
  if (!sameTargets(given.targets, request.targets)) return { ok: false, expired: false, message: CONSENT_MISMATCH };
  return { ok: true, consent: { at: new Date(nowMs).toISOString(), chat, card: action.id, targets: [...given.targets], authorizedBy: request.authorizedBy, reference: request.reference } };
}

/** What a run keeps of an approval given in the Assistant. */
export function runApproval(consent: CardConsent, action: PentestRunApproval["action"]): PentestRunApproval {
  return { via: "assistant", action, at: consent.at, authorizedBy: consent.authorizedBy, reference: consent.reference, targets: [...consent.targets], chat: consent.chat, card: consent.card };
}
