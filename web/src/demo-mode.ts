import { useSyncExternalStore } from "react";
import { isDemoResponse } from "../../src/shared/demo";

/**
 * Whether this tab is looking at a demonstration (src/demo/): made-up data served by `bun run dev:demo`.
 *
 * The page does not decide it: the server says so in a header on every answer (src/shared/demo.ts), and the first answer that carries it turns
 * the banner on for good. Nothing turns it off again: a page that has once been served made-up data keeps saying so until it is reloaded, so
 * the banner cannot go away while made-up numbers are still on the screen. The dashboard `omniwarrant` starts never sends the header.
 */

let demo = false;
const listeners = new Set<() => void>();

/** Reads the headers of one answer of the dashboard's server. Called for every answer the page gets. */
export function noteDemo(headers: { get(name: string): string | null }): void {
  if (demo || !isDemoResponse(headers)) return;
  demo = true;
  for (const listener of listeners) listener();
}

export function useDemoMode(): boolean {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => demo);
}

/** The tab's title in a demonstration: the word comes first, so a list of tabs and a screenshot of one both say it. */
export function demoTitle(title: string, word: string): string {
  return title.startsWith(`${word} · `) ? title : `${word} · ${title}`;
}

/** Whether an answer has said so yet, for code that is not a component (and for tests). */
export const demoSeen = (): boolean => demo;
