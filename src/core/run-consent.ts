import { isNamedAuthorizer } from "../shared/authorizer";
import { AUTHORIZER_REQUIRED, consentTargets, sameTargets, type DashboardRunApproval, type RunConsent } from "../shared/pentest-consent";
import { namesFallback } from "../shared/fallback";
import { namesWebSearch } from "../shared/web-search";
import { checkedTable } from "../shared/pentest-addresses";
import type { PentestEngagement } from "../shared/pentest";

/**
 * Every way of starting or resuming a run from the dashboard's own pages goes through the consent dialog
 * (web/src/pages/pentests/PentestConsent.tsx). The dialog's click is what builds the answer; this module is
 * where the server refuses an answer that does not name the hosts the pentest will reach now, and where the
 * answer becomes the dated record a run keeps of it. The Assistant's cards have their own check, with the same
 * rule for the hosts (src/core/chat-consent.ts).
 */

/** The dialog listed other hosts than the pentest has now: it was edited after the dialog opened, in another tab. */
export const CONSENT_STALE = "This pentest's targets changed after the consent dialog listed them, so nothing ran. Review the targets and confirm again.";

/** The dialog listed other excluded hosts than the pentest has now (they were edited after it opened, in another tab). */
export const CONSENT_STALE_EXCLUDED = "This pentest's excluded hosts changed after the consent dialog listed them, so nothing ran. Review the excluded hosts and confirm again.";

/**
 * The dialog named other model providers than the run would send the target's data to now (the pentest's fallback was changed after the
 * dialog opened, in another tab), or a pentest with a fallback was started from a dialog that did not name it.
 */
export const CONSENT_STALE_PROVIDERS = "This pentest's model providers changed after the consent dialog named them, so nothing ran. Review the providers and confirm again.";

export type RunConsentCheck = { ok: true; approval: DashboardRunApproval } | { ok: false; message: string };

/**
 * The record of one consent given in the dashboard: when the server read it, who the person named, the
 * pentest's reference, and the hosts the dialog listed. Refused when those hosts are not the ones the pentest
 * would reach (its scope, or the target's own host when it has none), so a record never names hosts the
 * person did not see. The table of addresses the dialog showed, when there was one, is kept after the server judged
 * each address again.
 *
 * `providers` is what the run would send the target's data to now (the model's own provider, then its fallback's: src/shared/fallback.ts).
 * A pentest with a fallback is never started from a dialog that did not name it, since nobody then agreed to the second provider; a
 * dialog that names providers must name exactly these. A pentest with one provider may leave the list out, as the dialogs of earlier
 * versions did: the data goes where it always went.
 */
export function dashboardApproval(
  consent: RunConsent,
  action: DashboardRunApproval["action"],
  pentest: Pick<PentestEngagement, "targetUrl" | "scope" | "authorization"> & { deny?: readonly string[] },
  nowMs: number,
  providers?: readonly string[],
): RunConsentCheck {
  // The route's schema already refuses an answer that names nobody; a caller inside the process is held to the same rule.
  if (!isNamedAuthorizer(consent.authorizedBy)) return { ok: false, message: AUTHORIZER_REQUIRED };
  if (!sameTargets(consent.targets, consentTargets(pentest.targetUrl, pentest.scope))) return { ok: false, message: CONSENT_STALE };
  const at = new Date(nowMs).toISOString();
  // The dialog must also have shown what the owner excluded: the person confirms what the test may and may not reach.
  if (!sameTargets(consent.excluded ?? [], pentest.deny ?? [])) return { ok: false, message: CONSENT_STALE_EXCLUDED };
  // And which providers receive the target's data: a second one is something the person has to have seen.
  if (providers && (namesFallback(providers) || namesWebSearch(providers) || consent.providers?.length) && !sameTargets(consent.providers ?? [], providers)) return { ok: false, message: CONSENT_STALE_PROVIDERS };
  return {
    ok: true,
    approval: {
      via: "dashboard", action, at,
      authorizedBy: consent.authorizedBy.trim(), reference: (pentest.authorization.reference ?? "").trim(), targets: [...consent.targets],
      ...(consent.excluded?.length ? { excluded: [...consent.excluded] } : {}),
      ...(consent.providers?.length ? { providers: [...consent.providers] } : {}),
      ...(consent.mcp?.length ? { mcp: consent.mcp.map(server => ({ ...server })) } : {}),
      ...(consent.receivers?.length ? { receivers: [...consent.receivers] } : {}),
      ...(consent.addresses ? { addresses: checkedTable(consent.addresses, consent.targets, at) } : {}),
    },
  };
}
