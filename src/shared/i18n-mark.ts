/**
 * The two pieces of the translation layer that the server's code can use too (web/src/i18n/ holds the rest, which needs a browser).
 *
 * `msg("...")` marks a sentence for translation where it is written but shown somewhere else (a table of words, a constant, a message
 * built by code the server runs as well). It returns the sentence unchanged and never translates. The dashboard's parity check
 * (scripts/i18n-check.ts) counts every `msg("...")` as a key that needs a French sentence, and the screen that shows it writes
 * `t(sentence)` (web/src/i18n/index.ts).
 */

/** What a sentence can be filled in with: `{name}` in the sentence takes the value of `name`. */
export type TVars = Readonly<Record<string, string | number>>;

export function msg(sentence: string): string {
  return sentence;
}

/** A sentence with its placeholders filled. A placeholder with no value stays as written, so a mistake shows instead of vanishing. */
export function fill(text: string, vars?: TVars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : whole));
}
