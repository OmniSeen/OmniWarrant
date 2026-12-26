/**
 * The rules of the interface's translation, apart from the browser (index.ts) so the tests reach them: which languages
 * exist, which one a saved value stands for, and how a sentence is looked up and filled in.
 *
 * The English sentence is the key. `t("Cancel")` looks "Cancel" up in the dictionary of the active language and, when there is
 * no entry, shows the key itself: a sentence that is not translated yet is shown in English and never breaks the screen.
 * A placeholder is written `{name}`: `t("{count} hosts", { count: 3 })`.
 */

import { fill, withoutContext, type TVars } from "../../../src/shared/i18n-mark";

export { fill, msg, withoutContext, type TVars } from "../../../src/shared/i18n-mark";

/** The languages the dashboard can be shown in. English is the source of every key and has no dictionary. */
export type Locale = "en" | "fr" | "es" | "de" | "zh";

/** What a first run, an unknown saved value or a browser without storage gets (decision 4 of DECISIONS.md: English by default). */
export const DEFAULT_LOCALE: Locale = "en";

/** The languages, each named in its own language: the selector never translates these names. `intl` is the tag for Intl calls. */
export const LOCALES: readonly { code: Locale; label: string; intl: string }[] = [
  { code: "en", label: "English", intl: "en-US" },
  { code: "fr", label: "Français", intl: "fr-FR" },
  { code: "es", label: "Español", intl: "es-ES" },
  { code: "de", label: "Deutsch", intl: "de-DE" },
  { code: "zh", label: "中文", intl: "zh-CN" },
];

/** Where the choice is kept, in this browser's localStorage (like the theme's, `omniwarrant-theme`). */
export const LOCALE_STORAGE_KEY = "omniwarrant-locale";

/** The language a saved value stands for. Nothing saved, or a value this version does not know, is the default. */
export function savedLocale(saved: string | null | undefined): Locale {
  return LOCALES.find((entry) => entry.code === saved)?.code ?? DEFAULT_LOCALE;
}

/** The tag to hand to `Intl` and `toLocaleString` for a language, such as "fr-FR". */
export function intlTag(locale: Locale): string {
  return LOCALES.find((entry) => entry.code === locale)?.intl ?? "en-US";
}

/** The placeholder names of a sentence, sorted and without repeats: `{count} of {total}` gives `["count", "total"]`. */
export function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? ""))].sort();
}

/**
 * The sentence in a dictionary, or the key (without its `@@context`, when it has one) when the dictionary has no entry for it. The lookup is on the dictionary's own
 * properties only: a key such as "constructor" or "__proto__" is a sentence like any other, never something inherited.
 */
export function translate(dictionary: Readonly<Record<string, string>>, key: string, vars?: TVars): string {
  return fill(Object.hasOwn(dictionary, key) ? (dictionary[key] ?? withoutContext(key)) : withoutContext(key), vars);
}
