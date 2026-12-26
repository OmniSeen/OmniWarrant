/*
 * Web search, through the model provider's own search tool. It is off until the person switches it on (Settings > Tools).
 *
 * The model that is working never gets the provider's tool itself: it asks OmniWarrant with a few search words, OmniWarrant
 * checks them (src/core/web-search.ts) and sends one separate request holding only those words to the same provider
 * (src/providers/web-search.ts). So what leaves can be seen and refused first, the results come back as data rather than
 * straight into the model's context, and a page's text can reach nothing that the search request did not hold.
 */

/** The providers whose own search OmniWarrant uses. A custom endpoint, Morph and Codex are not asked to search. */
export const searchesWeb = (provider: string): boolean => provider === "openai" || provider === "anthropic" || provider === "claude-code";

/** The mark on the consent dialog's list of providers when the run may search the web (compare FALLBACK_MARK). */
export const WEB_SEARCH_MARK = " (web search)";
export const namesWebSearch = (providers: readonly string[] | undefined): boolean => !!providers?.some(name => name.endsWith(WEB_SEARCH_MARK));

export const MAX_SEARCH_CHARS = 300;
/** Searches one answer of the Assistant, and one pentest run, may make: each is one more request the provider bills. */
export const MAX_ANSWER_SEARCHES = 5;
export const MAX_RUN_SEARCHES = 30;

export interface WebSource { title: string; url: string }
export interface WebSearchAnswer {
  /** What the search found, written by the provider's model from pages strangers wrote. */
  answer: string;
  sources: WebSource[];
  usage: { input: number; output: number; cached: number };
}
