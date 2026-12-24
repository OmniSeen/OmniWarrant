/**
 * The dashboard's theme: what a person can choose, where the choice is kept, and which theme is drawn.
 *
 * web/public/theme-boot.js applies the same rules before the first paint, so a saved light theme does not start dark and
 * flip once the app has loaded. It cannot import this file (it is a plain script served on its own, because the page's
 * Content-Security-Policy allows no inline script): tests/web/theme-boot.test.ts runs both against the same cases, so a
 * change to one fails the test until the other follows.
 */

/** "system" follows the operating system's light or dark setting. */
export type ThemeChoice = "system" | "light" | "dark";
/** The theme that is drawn: a choice with "system" settled. It is the value of the page's data-theme attribute. */
export type ResolvedTheme = "light" | "dark";

/** Where the choice is kept, in this browser's localStorage. */
export const THEME_STORAGE_KEY = "omniwarrant-theme";
/** What "system" asks the browser. */
export const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The choice a saved value stands for. A first run, or a value this version does not know, is dark. */
export function savedThemeChoice(saved: string | null): ThemeChoice {
  return saved === "light" || saved === "system" ? saved : "dark";
}

/** The theme to draw for a choice, given whether the operating system is set to dark. */
export function resolveTheme(choice: ThemeChoice, systemDark: boolean): ResolvedTheme {
  return choice === "system" ? (systemDark ? "dark" : "light") : choice;
}
