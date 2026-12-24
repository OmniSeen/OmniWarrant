import { msg, t } from "./index";

/**
 * The words that every screen uses for a finding's severity, so that a list, a menu and a group header say the same thing in the same
 * language. The levels themselves (`critical`, `high`, `medium`, `low`) are what is saved and what the server sends: never translated.
 */
const SEVERITY_WORDS: Readonly<Record<string, string>> = {
  critical: msg("Critical"),
  high: msg("High"),
  medium: msg("Medium"),
  low: msg("Low"),
};

/** A severity level as a person reads it ("critical" is "Critical", or its translation). A level this build does not know is shown capitalized, as it is. */
export function severityWord(level: string): string {
  if (Object.hasOwn(SEVERITY_WORDS, level)) return t(SEVERITY_WORDS[level] ?? level);
  return `${level.charAt(0).toUpperCase()}${level.slice(1)}`;
}
