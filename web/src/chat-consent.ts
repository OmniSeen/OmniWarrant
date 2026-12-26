import type { ChatAction, ChatConsentGiven, ChatConsentRequest } from "../../src/shared/chat";
import type { ConsentAnswer } from "./pages/pentests/run-consent";
import { msg, t } from "./i18n";

/**
 * The Assistant's cards that create or start a pentest, resume a run or move a target open the consent
 * dialog before they run (decision 8 in DECISIONS.md). The logic of that step lives here, away from the
 * screen, so tests can reach it; the server checks the same rules again (src/core/chat-consent.ts).
 */

/** What the consent dialog's button says for what running the card does, as a sentence for t(). */
export function consentButton(kind: ChatConsentRequest["kind"]): string {
  switch (kind) {
    case "create": return msg("Create pentest");
    case "create_and_start": return msg("Create and start");
    case "update": return msg("Save changes");
    case "resume": return msg("Resume run");
    case "start": return msg("Start pentest");
  }
}

/** The card's own button: it opens the dialog and runs nothing by itself. */
export const runLabel = (action: Pick<ChatAction, "consent">): string => (action.consent ? msg("Review and run") : msg("Run"));

/**
 * The dialog's answer, which only its confirm button (enabled once the box is ticked and a name is there) sends: the
 * hosts it listed, the excluded hosts it showed in red and who the person named as the authorizer (the dialog opens
 * with the card's own name).
 */
export const consentGiven = (answer: ConsentAnswer): ChatConsentGiven => ({
  agreed: true, targets: [...answer.targets], ...(answer.excluded?.length ? { excluded: [...answer.excluded] } : {}), authorizedBy: answer.authorizedBy.trim(),
  ...(answer.providers?.length ? { providers: [...answer.providers] } : {}), ...(answer.receivers?.length ? { receivers: [...answer.receivers] } : {}), ...(answer.addresses ? { addresses: answer.addresses } : {}),
});

/** The request body for a card's decision. Cancelling never carries consent. */
export function decisionBody(decision: "run" | "cancel", consent?: ChatConsentGiven, secrets?: Record<string, string>): string {
  return JSON.stringify(decision !== "run" ? { decision } : { decision, ...(consent ? { consent } : {}), ...(secrets ? { secrets } : {}) });
}

/** A card that waits but whose time is up shows as expired without waiting for the next reload. */
export function cardState(action: Pick<ChatAction, "state" | "consent" | "expiresAt">, nowMs: number): ChatAction["state"] {
  if (action.state !== "pending" || !action.consent) return action.state;
  const expires = action.expiresAt ? Date.parse(action.expiresAt) : NaN;
  return !Number.isFinite(expires) || expires <= nowMs ? "expired" : action.state;
}

/** "Valid until 3:42 PM." for a waiting card that expires; nothing for the others. */
export function validUntil(action: Pick<ChatAction, "state" | "consent" | "expiresAt">, nowMs: number, format: (date: Date) => string): string | undefined {
  if (cardState(action, nowMs) !== "pending" || !action.expiresAt) return undefined;
  return t("Valid until {time}.", { time: format(new Date(action.expiresAt)) });
}
