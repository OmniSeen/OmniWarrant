// The dashboard's translation layer: `t("English sentence")` shows the sentence in the language chosen in Settings > Workspace.
//
// The language is read once, when this module loads, and does not change while a page is open: `setLocale` saves the choice and
// reloads the page. That keeps `t` usable anywhere (components, constants at the top of a module, helpers that are not React)
// without hooks or re-rendering. The rules are in translate.ts, the French sentences in locales/fr.json, and the way to add a
// sentence or a language in README.md beside this file.
import fr from "./locales/fr.json";
import { DEFAULT_LOCALE, intlTag, LOCALE_STORAGE_KEY, type Locale, savedLocale, translate, type TVars } from "./translate";

export { DEFAULT_LOCALE, LOCALES, msg, type Locale, type TVars } from "./translate";

const DICTIONARIES: Record<Locale, Readonly<Record<string, string>>> = { en: {}, fr: fr as Record<string, string> };

function readLocale(): Locale {
  // Tests and tools that import a screen's helpers have no window: they get the default, which is English.
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  try {
    return savedLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
  } catch {
    // Storage is blocked: the default stands.
    return DEFAULT_LOCALE;
  }
}

/** The language of this page. */
export const locale: Locale = readLocale();

if (typeof document !== "undefined") document.documentElement.lang = locale;

/** The tag for `Intl` and `toLocaleString` in this page's language. */
export const intlLocale = intlTag(locale);

/**
 * What to hand to `Intl.DateTimeFormat` and `toLocaleString` for dates: nothing in English (the browser's own format, as before the
 * language could be chosen) and the language's tag otherwise, so that a date in French reads as one.
 */
export const dateLocale: string | undefined = locale === DEFAULT_LOCALE ? undefined : intlLocale;

const dictionary = DICTIONARIES[locale];

/** A sentence in this page's language, or in English when it has not been translated. */
export function t(key: string, vars?: TVars): string {
  return translate(dictionary, key, vars);
}

/** Saves the language and reloads the page, which is how the new language takes effect. A language already shown does nothing. */
export function setLocale(next: Locale): void {
  if (next === locale) return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // Storage is blocked: nothing can be kept, so the reload would change nothing.
    return;
  }
  window.location.reload();
}
