import { MAX_SEARCH_CHARS } from "../shared/web-search";
import { withoutHiddenCharacters } from "../shared/hidden-text";
import { maskShapes } from "./sarif-redaction";

/** What a search's words must never carry: exact secrets, and for a pentest the hosts it concerns. */
export interface SearchKeep {
  secrets?: readonly string[];
  forbidden?: readonly string[];
}

/** An address or a web address: a pentest's search never names one, whether it is in its scope or not. */
const ADDRESS = /(?:\b\d{1,3}(?:\.\d{1,3}){3}\b)|(?:\b[a-z][a-z0-9+.-]*:\/\/)|(?:\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,7}\b)/i;

/**
 * The search words as they may leave this computer, or an error that says why they may not. `keep.forbidden` marks a
 * pentest's search, which also never names any address.
 */
export function searchWords(input: unknown, keep: SearchKeep = {}): string {
  const words = withoutHiddenCharacters(typeof input === "string" ? input : "", " ", "").replace(/\s+/g, " ").trim();
  if (words.length < 3 || words.length > MAX_SEARCH_CHARS) throw new Error(`A search is 3 to ${MAX_SEARCH_CHARS} characters of search words.`);
  // Short values are left out: a password of four letters is part of any long enough word.
  const held = (keep.secrets ?? []).filter(secret => secret.length >= 6);
  if (maskShapes(words) !== words || held.some(secret => words.includes(secret))) throw new Error("Those words hold what looks like a secret, so nothing was searched.");
  if (keep.forbidden) {
    const named = keep.forbidden.map(value => value.toLowerCase().trim()).filter(value => value.length > 3 && /[.:]/.test(value));
    if (ADDRESS.test(words) || named.some(host => words.toLowerCase().includes(host))) {
      throw new Error("A search never names a target or an address. Search for the product, the version or the technique instead.");
    }
  }
  return words;
}
