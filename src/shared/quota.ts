import { z } from "zod";
import { msg } from "./i18n-mark";
import { isCustomRef, providerIds, type ProviderRef } from "./providers";

/**
 * What each connected provider says is left of the person's account, next to the estimates OmniWarrant makes itself
 * (src/core/quota.ts reads it, only when the person asks).
 */

/** One limit of a plan: how much of it is used, and when it starts again. */
export interface QuotaWindow {
  /** English; the dashboard shows it through `tServer`. */
  label: string;
  usedPercent: number;
  resetsAt?: string;
}

/** Money (or a provider's credits) left or spent on the account or the key. */
export interface QuotaBalance {
  kind: "left" | "spent";
  amount: number;
  /** An ISO currency code, or "credits". */
  currency: string;
  /** The limit `amount` is left of, when the provider states one. */
  limit?: number;
}

export interface ProviderQuota {
  provider: ProviderRef;
  name: string;
  /** The plan's name, as the provider writes it. */
  plan?: string;
  windows: QuotaWindow[];
  balances: QuotaBalance[];
  /** Why there is nothing to show, in OmniWarrant's own words. Never a provider's answer or error. */
  reason?: string;
  /** Where the provider shows what OmniWarrant cannot read. Never fetched. */
  billingUrl?: string;
  checkedAt: string;
}
export interface QuotaResponse { quotas: ProviderQuota[] }

export const quotaRequestSchema = z.object({
  provider: z.string().refine(value => (providerIds as readonly string[]).includes(value) || (isCustomRef(value) && /^custom:[a-f0-9-]{36}$/.test(value))).optional(),
}).strict();

export const BILLING_URLS = {
  openai: "https://platform.openai.com/settings/organization/billing/overview",
  anthropic: "https://platform.claude.com/settings/billing",
} as const;

/** The sentences the server writes about a quota, listed here so the dictionaries have them. */
export const quotaText = {
  session: msg("Session limit"),
  weekly: msg("Weekly limit"),
  weeklyAll: msg("Weekly limit (all models)"),
  sessionModel: msg("Session limit, {model}"),
  weeklyModel: msg("Weekly limit, {model}"),
  otherModel: msg("Other limit, {model}"),
  other: msg("Other limit"),
  extra: msg("Extra usage"),
  days: msg("Limit over {days} days"),
  hours: msg("Limit over {hours} hours"),
  minutes: msg("Limit over {minutes} minutes"),
  main: msg("Main limit"),
  second: msg("Second limit"),
  ultra: msg("Daily Ultra allowance"),
  apiKey: msg("A balance cannot be read with an API key: only an admin key sees what was spent. See the provider's billing page."),
  unpublished: msg("No quota is published for {name}."),
  notConnected: msg("This provider is not connected. Set it up in Settings, under Providers."),
  noKey: msg("Add the API key for {name} in Settings."),
  strict: msg("Strict offline mode is on, so OmniWarrant does not ask providers for your quota. Turn the mode off in Settings, under Privacy, to allow this."),
  refusedKey: msg("{name} refused the key, so its quota cannot be read."),
  status: msg("{name} did not answer the quota check (HTTP {status})."),
  unreadable: msg("The quota of {name} could not be read. Try again later."),
  claude: msg("Claude Code did not report a quota. Update Claude Code, then try again."),
  codex: msg("Codex did not report a quota. Check that Codex is up to date and signed in with ChatGPT."),
  none: msg("The provider reported no limit and no balance."),
} as const;
