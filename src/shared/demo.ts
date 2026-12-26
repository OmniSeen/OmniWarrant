/**
 * The demonstration mode: a dashboard served from made-up data, so that the screens can be seen, tested and photographed without a
 * model provider, a scan, a sandbox or a target (src/demo/).
 *
 * It exists only as a development flag (`bun run dev:demo`). It is never on by default and no setting, file or environment variable turns it
 * on: `bun scripts/dev.ts --demo` is the one way. This file holds what the server and the page share, so that a test can read the words and the
 * rules without a screen: how a demonstration's responses are marked, what the permanent banner says, and which requests it refuses.
 *
 * Nothing in a demonstration is real. Nothing was scanned, nothing was sent to any target, no model was asked, and nothing is saved.
 */

import { msg } from "./i18n-mark";

/** The header every response of a demonstration carries. The page shows its permanent banner as soon as it sees one. */
export const DEMO_HEADER = "X-OmniWarrant-Demo";
export const DEMO_HEADER_VALUE = "1";

/** The banner's two parts: the word that names the mode, and what it means. */
export const DEMO_BANNER_TITLE = msg("Demonstration");
export const DEMO_BANNER_TEXT = msg("Everything on this screen is made up. Nothing was scanned or tested, nothing is saved, and nothing is sent anywhere.");

/** What a request that would change, start or send something is told. */
export const DEMO_REFUSAL = msg("This is a demonstration with made-up data. Nothing can be changed, started or sent from it.");
/** What a request for a part the demonstration has no data for is told. */
export const DEMO_UNAVAILABLE = msg("This part of OmniWarrant has no data in the demonstration (not found).");

/** A part of the application the demonstration has no data for. The server answers it as not found. */
export class DemoUnavailable extends Error {
  constructor() { super(DEMO_UNAVAILABLE); this.name = "DemoUnavailable"; }
}

/** What the demonstration's workspace throws when something is asked to change, start or send. The server refuses these first; this is the second lock. */
export class DemoRefusal extends Error {
  constructor() { super(DEMO_REFUSAL); this.name = "DemoRefusal"; }
}

/** True when the response comes from a demonstration server. */
export function isDemoResponse(headers: { get(name: string): string | null }): boolean {
  return headers.get(DEMO_HEADER) === DEMO_HEADER_VALUE;
}

/**
 * Reads a demonstration refuses all the same. Files it would hand out: a SARIF file, a HAR file or a report bundle made from made-up data could
 * be mistaken for a real one once it leaves the screen with its banner. And the list of editors installed on this machine, which is found by
 * looking at the machine: nothing of it belongs in a demonstration.
 */
const REFUSED_READS = /^\/api\/(?:scans\/[^/]+\/sarif|pentests\/[^/]+\/runs\/[^/]+\/(?:sarif|har|bundle)|editors)$/;

/**
 * Why a request is refused in a demonstration, or undefined when it may go on. Only a plain GET (or HEAD) of something shown on a screen
 * goes on: every change, start, stop, export, key, folder choice and download is refused before it reaches the data.
 */
export function demoRequestError(method: string, path: string): string | undefined {
  if (method !== "GET" && method !== "HEAD") return DEMO_REFUSAL;
  if (REFUSED_READS.test(path)) return DEMO_REFUSAL;
  return undefined;
}

/**
 * The one way to start a demonstration: the flag on the development script, `bun scripts/dev.ts --demo` (`bun run dev:demo`). An environment
 * variable, a setting or a file does not turn it on, so a demonstration is never on by default and cannot be left on by mistake.
 */
export const DEMO_FLAG = "--demo";
export function demoRequested(argv: readonly string[]): boolean {
  return argv.includes(DEMO_FLAG);
}

/** The port a demonstration's API listens on unless OMNIWARRANT_DEV_API_PORT says otherwise: not the real dashboard's, so the two can run together. */
export const DEMO_API_PORT = 6971;
