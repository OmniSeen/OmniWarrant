/**
 * The pieces of the translation layer that the server's code can use too (web/src/i18n/ holds the rest, which needs a browser).
 *
 * `msg("...")` marks a sentence for translation where it is written but shown somewhere else (a table of words, a constant, a message
 * built by code the server runs as well). It returns the sentence unchanged and never translates; the screen that shows it writes
 * `t(sentence)` (web/src/i18n/index.ts).
 *
 * `say("... {count} ...", { count })` is for a sentence that shared code builds and the dashboard shows as it is. In the server and the
 * command line it answers in English; in the dashboard, which installs its translator when it starts (web/src/i18n/install.ts), it
 * answers in the page's language. Never use it for anything that is saved, sent to a model or compared: those stay English.
 *
 * The dashboard's parity check (scripts/i18n-check.ts) counts every `msg("...")` and `say("...")` as a key that needs a translation.
 */

/** What a sentence can be filled in with: `{name}` in the sentence takes the value of `name`. */
export type TVars = Readonly<Record<string, string | number>>;

export type Translate = (key: string, vars?: TVars) => string;

export function msg(sentence: string): string {
  return sentence;
}

/** A sentence with its placeholders filled. A placeholder with no value stays as written, so a mistake shows instead of vanishing. */
export function fill(text: string, vars?: TVars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : whole));
}

/**
 * The end of a key that only tells two meanings of one English word apart, such as `Open@@state` beside `Open` (the button). It is
 * never shown: English, and a language with no entry, show the key without it. For the dashboard's own `t()` calls only.
 */
export function withoutContext(key: string): string {
  return key.replace(/@@[a-z0-9-]+$/, "");
}

let translator: Translate = (key, vars) => fill(key, vars);
let numberTag = "en-US";

/** The dashboard hands over its translator and the tag it writes numbers with, once, before any screen is drawn. */
export function setSharedTranslator(translate: Translate, tag: string): void {
  translator = translate;
  numberTag = tag;
}

/** A sentence built by shared code: English outside the dashboard, the page's language inside it. */
export function say(sentence: string, vars?: TVars): string {
  return translator(sentence, vars);
}

/** A number as the page's language writes it (English outside the dashboard). */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return value.toLocaleString(numberTag, options);
}
