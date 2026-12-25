/**
 * Settings · Provider and first-run setup list well over a hundred providers in two groups. This file holds the two rules behind that,
 * as pure functions so a test can pin them without a page: which group a provider belongs to, and which rows a typed name keeps.
 */

/**
 * "subscription": signs in to the person's own account through the official program installed on this machine; OmniWarrant keeps no
 * key. "key": everything that is paid per use with a key from the provider, saved on this machine.
 */
export type ProviderSection = "subscription" | "key";

/** The only providers that use an installed program and its login. A provider is never put here for any other reason. */
const SUBSCRIPTION_PROVIDERS: ReadonlySet<string> = new Set(["claude-code", "codex"]);

/**
 * The group a provider belongs to, from its reference (`codex`, `openai`, `custom:<id>`, ...). Only Claude Code and Codex are
 * subscriptions. A hosted preset and a saved custom endpoint are both `custom:<id>` and so can never be one, whatever they are named.
 */
export function providerSection(ref: string): ProviderSection {
  return SUBSCRIPTION_PROVIDERS.has(ref) ? "subscription" : "key";
}

/**
 * A name as it is compared when searching: without capitals, accents or punctuation ("Zhipu AI", "zhipu ai" and "ZHIPU-AI" are one
 * name, as are "Mistral" and "mistrál", and "Z.AI" and "zai"). Letters and digits of any script are kept, and so is a space between words.
 */
export function foldName(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a typed name keeps a row. A blank search keeps every row. Otherwise each word typed must be found in one of the row's names
 * (a row can be known by more than one, a saved endpoint by its own name and by its preset's). The order of the words does not matter.
 */
export function matchesProvider(query: string, names: readonly string[]): boolean {
  const words = foldName(query).split(" ").filter(Boolean);
  if (words.length === 0) return true;
  return names.some((name) => {
    const folded = foldName(name);
    return words.every((word) => folded.includes(word));
  });
}

/** What the search needs to know about a row: its reference, which decides its group, and the names it answers to. */
export interface ProviderRowInfo {
  ref: string;
  names: readonly string[];
}

export interface ProviderSections<T> {
  subscription: T[];
  key: T[];
  /** A name was typed and no row in either group answers to it. */
  noMatch: boolean;
}

/**
 * The rows a search keeps, split into the two groups and kept in the order they came in. A group with no row left is empty (the screen
 * leaves out its title too). `noMatch` is true only when a name was typed and both groups are empty, never for a blank search.
 */
export function sectionProviders<T>(rows: readonly T[], query: string, info: (row: T) => ProviderRowInfo): ProviderSections<T> {
  const sections: ProviderSections<T> = { subscription: [], key: [], noMatch: false };
  for (const row of rows) {
    const { ref, names } = info(row);
    if (matchesProvider(query, names)) sections[providerSection(ref)].push(row);
  }
  sections.noMatch = foldName(query) !== "" && sections.subscription.length === 0 && sections.key.length === 0;
  return sections;
}
