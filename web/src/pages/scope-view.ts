import { clientInputSchema, scopeInputSchema, scopeStatus, splitEntries, type Scope, type ScopeInput } from "../../../src/shared/scope-library";
import { t, tServer } from "../i18n";

/**
 * The Scope page's rules, apart from the screen (ScopePage.tsx), so the tests reach them: what a form starts with, what it sends, why it
 * cannot be saved yet, and how a scope's dates and hosts read. The checks are the server's own (src/shared/scope-library.ts), so the
 * page never says yes to something the server refuses.
 */

/** What the scope form holds: every field as text, as it is typed. */
export interface ScopeDraft {
  name: string;
  /** A client's id, or "" for none. */
  clientId: string;
  authorizedBy: string;
  authorizedOn: string;
  /** "" for no end date. */
  validUntil: string;
  reference: string;
  proof: string;
  /** Hosts, one per line or separated by commas or spaces. */
  include: string;
  exclude: string;
  notes: string;
}

/** A new scope: dated today, for the client that the page is filtered to. Nobody is named as the authorizer until a person types a name. */
export function emptyScopeDraft(today: string, clientId = ""): ScopeDraft {
  return { name: "", clientId, authorizedBy: "", authorizedOn: today, validUntil: "", reference: "", proof: "", include: "", exclude: "", notes: "" };
}

export function draftFromScope(scope: Scope): ScopeDraft {
  return {
    name: scope.name, clientId: scope.clientId ?? "", authorizedBy: scope.authorizedBy, authorizedOn: scope.authorizedOn, validUntil: scope.validUntil ?? "",
    reference: scope.reference, proof: scope.proof, include: scope.include.join("\n"), exclude: scope.exclude.join("\n"), notes: scope.notes,
  };
}

/** What saving the form sends. */
export function bodyFromDraft(draft: ScopeDraft): ScopeInput {
  return {
    name: draft.name, clientId: draft.clientId || null, authorizedBy: draft.authorizedBy, authorizedOn: draft.authorizedOn.trim(),
    validUntil: draft.validUntil.trim() || null, reference: draft.reference, proof: draft.proof,
    include: splitEntries(draft.include), exclude: splitEntries(draft.exclude), notes: draft.notes,
  };
}

/** A check's sentence, written once in src/shared, in the page's language; `otherwise` when there is none. */
const sentence = (message: string | undefined, otherwise: string) => (message === undefined ? otherwise : tServer(message));

/** Why the form cannot be saved yet, as a sentence, or null. */
export function scopeDraftProblem(draft: ScopeDraft): string | null {
  const parsed = scopeInputSchema.safeParse(bodyFromDraft(draft));
  return parsed.success ? null : sentence(parsed.error.issues[0]?.message, t("This scope cannot be saved."));
}

/** Why a client's name cannot be saved yet, or null. */
export function clientDraftProblem(draft: { name: string; notes: string }): string | null {
  const parsed = clientInputSchema.safeParse(draft);
  return parsed.success ? null : sentence(parsed.error.issues[0]?.message, t("This client cannot be saved."));
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (day: string) => Math.round(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / DAY_MS);
/** How many days from `today` to `day` (negative when it has passed). */
export const daysBetween = (today: string, day: string): number => dayNumber(day) - dayNumber(today);

/** How many days before the end of a scope the page starts saying that it is about to end. */
export const ENDING_SOON_DAYS = 14;

/** What a scope's dates say, in a few words. */
export function validityText(scope: Pick<Scope, "validUntil">, today: string): string {
  const date = scope.validUntil;
  if (date === null) return t("No end date");
  if (scopeStatus(scope, today) === "expired") return t("Expired on {date}", { date });
  const left = daysBetween(today, date);
  if (left === 0) return t("Valid until {date}, which is today", { date });
  if (left > ENDING_SOON_DAYS) return t("Valid until {date}", { date });
  return left === 1 ? t("Valid until {date} (1 day left)", { date }) : t("Valid until {date} ({count} days left)", { date, count: left });
}

/** The hosts of a scope on one line: the first few, then how many more. */
export function hostsLine(include: readonly string[], shown = 3): string {
  if (!include.length) return t("No hosts");
  return include.length <= shown ? include.join(", ") : t("{list} and {count} more", { list: include.slice(0, shown).join(", "), count: include.length - shown });
}
