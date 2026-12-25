import { msg, t } from "../i18n";
import type { ProviderSection } from "../provider-search";
import "./provider-group-head.css";

/** The title and the one sentence of each group of providers. Settings · Provider and first-run setup show the same words. */
export const PROVIDER_SECTION_TEXT: Record<ProviderSection, { title: string; note: string }> = {
  subscription: {
    title: msg("Subscription"),
    note: msg("Sign in with the official program you already use. Your plan's usage limits apply, and OmniWarrant stores no key."),
  },
  key: {
    title: msg("API keys"),
    note: msg("Pay per use with a key from the provider. The key is saved on this machine."),
  },
};

/** The name of a group, for the list's own label. */
export const providerSectionTitle = (section: ProviderSection): string => t(PROVIDER_SECTION_TEXT[section].title);

/** A group's heading and its sentence, above its list. `id` is what the heading is called, so the list can point at it. */
export function ProviderGroupHead({ section, id }: { section: ProviderSection; id?: string }) {
  const text = PROVIDER_SECTION_TEXT[section];
  return (
    <div className="provider-group-head">
      <h3 id={id}>{t(text.title)}</h3>
      <p>{t(text.note)}</p>
    </div>
  );
}
