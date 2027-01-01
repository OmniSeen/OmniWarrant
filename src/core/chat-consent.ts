import type { ChatAction, ChatConsentGiven, ChatConsentRequest } from "../shared/chat";
import { isNamedAuthorizer } from "../shared/authorizer";
import { AUTHORIZER_REQUIRED, sameTargets, type AssistantRunApproval, type PentestRunApproval } from "../shared/pentest-consent";
import { namesFallback } from "../shared/fallback";
import { namesWebSearch } from "../shared/web-search";
import { checkedTable, type AddressTable } from "../shared/pentest-addresses";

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
export const CONSENT_PROVIDERS_MISMATCH = "Invalid consent: it does not name this card's model providers, so nothing ran. Review the card and confirm again.";
/** The model provider the run would use now is not the one the card named (the default model was changed, or the pentest's fallback). A card in this state never runs. */
export const CARD_PROVIDERS_CHANGED = "Nothing ran: the model provider that would receive the target's data is not the one this card named. Ask the Assistant again for a new card.";
/** The dialog listed other hosts than the pentest would reach (the card's saved request is not what the pentest has). A card in this state never runs. */
export const CONSENT_NOT_CURRENT = "Nothing ran: the consent dialog did not list the hosts this pentest would reach. Ask the Assistant again for a new card.";
export const CONSENT_PROVIDERS_NOT_CURRENT = "Nothing ran: the consent dialog did not name the model providers this pentest would send its data to. Ask the Assistant again for a new card.";

/** The tools whose cards always open the consent dialog: they create a pentest, or start or resume a run. */
const alwaysAsk = new Set(["create_pentest", "start_pentest_run", "resume_pentest_run", "start_benchmark", "resume_assignment", "retest_finding"]);
/** The edits that move what a test may reach or who authorized it; the dashboard asks for consent again for them too. */
const moving = ["targetUrl", "scope", "deny", "authorization"];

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
  /** The excluded hosts it listed in red; absent when the pentest excluded none. */
  excluded?: string[];
  /** The model providers it named as receiving the target's data; absent when the card named none. */
  providers?: string[];
  /** The mailbox and callback receiver it named; absent when it named neither. */
  receivers?: string[];
  authorizedBy: string;
  reference: string;
  /** Where the hosts pointed when the person confirmed, if they asked the dialog to look it up; each address judged again here. */
  addresses?: AddressTable;
}

/** `consent` is set exactly when the card needed it. When `expired` is set the card can never run: it should show as expired. */
export type ConsentCheck = { ok: true; consent?: CardConsent } | { ok: false; expired: boolean; message: string };

/**
 * Whether a "run" for a waiting card may go ahead. A card that needs consent must not have expired, must
 * come with the dialog's answer, and the dialog must have listed the hosts the card names. The answer names
 * who authorized the test (the dialog starts with the card's own name and the person may correct it); an
 * answer that names nobody is refused, so nothing is ever recorded without an authorizer. Cancelling never
 * needs consent, so it is not checked here.
 */
export function checkConsent(action: ChatAction, given: ChatConsentGiven | undefined, chat: string, nowMs: number): ConsentCheck {
  if (!needsConsent(action)) return { ok: true };
  const request = action.consent;
  if (lapsed(action, nowMs) || !request) return { ok: false, expired: true, message: EXPIRED_ERROR };
  if (!given) return { ok: false, expired: false, message: CONSENT_REQUIRED };
  // The dialog must have listed the exclusions as well: consenting to a test is consenting to what it may and may not reach.
  if (!sameTargets(given.targets, request.targets) || !sameTargets(given.excluded ?? [], request.excluded ?? [])) return { ok: false, expired: false, message: CONSENT_MISMATCH };
  // A card for a pentest that has a fallback is confirmed only by a dialog that named every provider, since nobody else would have agreed to
  // the second one. A card with one provider may be answered by a dialog that leaves the list out, as the dashboard's routes allow; one that
  // names providers must name exactly the card's.
  if (request.providers?.length && (namesFallback(request.providers) || namesWebSearch(request.providers) || given.providers?.length) && !sameTargets(given.providers ?? [], request.providers)) {
    return { ok: false, expired: false, message: CONSENT_PROVIDERS_MISMATCH };
  }
  // The decision's schema already refuses a blank name; a caller inside the process is held to the same rule.
  const authorizedBy = typeof given.authorizedBy === "string" ? given.authorizedBy.trim() : "";
  if (!isNamedAuthorizer(authorizedBy)) return { ok: false, expired: false, message: AUTHORIZER_REQUIRED };
  const at = new Date(nowMs).toISOString();
  return {
    ok: true,
    consent: {
      at, chat, card: action.id, targets: [...given.targets], ...(given.excluded?.length ? { excluded: [...given.excluded] } : {}),
      ...(given.providers?.length ? { providers: [...given.providers] } : {}), ...(given.receivers?.length ? { receivers: [...given.receivers] } : {}), authorizedBy, reference: request.reference,
      ...(given.addresses ? { addresses: checkedTable(given.addresses, given.targets, at) } : {}),
    },
  };
}

/**
 * The dialog's answer held to what the pentest itself says. `checkConsent` compares the answer with the request saved on the card, and
 * that request is a field of the chat's file: it is not what a run reaches. Right before the action runs, `live` is built again from the
 * pentest as it stands now (chat-tools.ts), or from what a creating card would save, and the answer must list those hosts, those
 * exclusions and, under the rule `checkConsent` applies, those providers. Returns the consent with the reference the pentest records
 * (never the card's), or throws and nothing runs.
 */
export function boundConsent(consent: CardConsent, live: ChatConsentRequest): CardConsent {
  if (!sameTargets(consent.targets, live.targets) || !sameTargets(consent.excluded ?? [], live.excluded ?? [])) throw new Error(CONSENT_NOT_CURRENT);
  const providers = live.providers ?? [];
  if ((namesFallback(providers) || namesWebSearch(providers) || consent.providers?.length) && !sameTargets(consent.providers ?? [], providers)) throw new Error(CONSENT_PROVIDERS_NOT_CURRENT);
  return { ...consent, reference: live.reference };
}

/**
 * Whether the providers a run would send the target's data to now are exactly those the card named when it was prepared, in the same order
 * (the model's own first). The dialog's answer is compared with the card and with the pentest, but a dialog may leave a single provider
 * out; this is what holds the run to the provider the person was shown, whatever the dialog sent. A card that named none (the model was not
 * set up then) only runs while none is named now.
 */
export function sameCardProviders(named: unknown, live: readonly string[] | undefined): boolean {
  const card = Array.isArray(named) ? named.filter((item): item is string => typeof item === "string") : [];
  const now = live ?? [];
  return card.length === now.length && card.every((name, index) => name === now[index]);
}

/** What a run keeps of an approval given in the Assistant. */
export function runApproval(consent: CardConsent, action: PentestRunApproval["action"]): AssistantRunApproval {
  return {
    via: "assistant", action, at: consent.at, authorizedBy: consent.authorizedBy, reference: consent.reference, targets: [...consent.targets],
    ...(consent.excluded?.length ? { excluded: [...consent.excluded] } : {}), ...(consent.providers?.length ? { providers: [...consent.providers] } : {}), ...(consent.receivers?.length ? { receivers: [...consent.receivers] } : {}), chat: consent.chat, card: consent.card,
    ...(consent.addresses ? { addresses: consent.addresses } : {}),
  };
}
