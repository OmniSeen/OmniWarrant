/**
 * The few sentences the desktop app says itself (its dialogs and its right-click menu), in the dashboard's languages and from the
 * dashboard's own dictionaries (web/src/i18n/locales). The English sentence is the key, as in the dashboard, and `bun run i18n`
 * checks these calls too. The language is the one chosen in the dashboard; English until one is.
 */
import de from "../../web/src/i18n/locales/de.json" with { type: "json" };
import es from "../../web/src/i18n/locales/es.json" with { type: "json" };
import fr from "../../web/src/i18n/locales/fr.json" with { type: "json" };
import zh from "../../web/src/i18n/locales/zh.json" with { type: "json" };
import { fill, type TVars } from "../../src/shared/i18n-mark.ts";

const DICTIONARIES = { en: {}, fr, es, de, zh } as Record<string, Record<string, string>>;

/** The language a saved value stands for: a value that is not one of them is English. */
export function language(value: unknown): string {
  return typeof value === "string" && Object.hasOwn(DICTIONARIES, value) ? value : "en";
}

export function translator(code: string): (key: string, vars?: TVars) => string {
  const dictionary = DICTIONARIES[language(code)]!;
  return (key, vars) => fill(Object.hasOwn(dictionary, key) ? dictionary[key]! : key, vars);
}
