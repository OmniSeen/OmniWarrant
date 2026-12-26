/**
 * Watching a pentest's browser and taking it over, to sign in by hand or pass a captcha or a one-time code. The browser stays
 * in the sandbox (engine/docker/browser_daemon.py): same proxy, scope, pace, marker and non-destructive rules. What the person
 * types is never logged, stored or sent to the model.
 */
import { z } from "zod";
import { msg } from "./i18n-mark";

/** What the server says when there is no browser to reach (marked here so that the dashboard translates it). */
export const BROWSER_UNAVAILABLE = {
  none: msg("This run has no browser to show."),
  sandbox: msg("The pentest's sandbox is not running yet."),
  proxy: msg("The proxy could not be told to keep what you do out of the record, so nothing was done."),
  silent: msg("The browser did not answer."),
};

/** The keys the daemon presses for the person (PERSON_KEYS in browser_daemon.py). */
export const BROWSER_KEYS = ["Enter", "Tab", "Shift+Tab", "Backspace", "Delete", "Escape", "Space", "ArrowUp", "ArrowDown",
  "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Control+a"] as const;

const session = z.string().max(130).optional();
const pixel = z.number().min(0).max(4000);

export const liveBrowserRequestSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("view"), session }).strict(),
  z.object({ do: z.literal("take"), session }).strict(),
  z.object({ do: z.literal("release") }).strict(),
  z.object({ do: z.literal("click"), x: pixel, y: pixel }).strict(),
  z.object({ do: z.literal("type"), text: z.string().min(1).max(2000) }).strict(),
  z.object({ do: z.literal("key"), key: z.enum(BROWSER_KEYS) }).strict(),
  z.object({ do: z.literal("scroll"), amount: z.number().min(-4000).max(4000) }).strict(),
  z.object({ do: z.literal("open"), url: z.string().max(2000).regex(/^https?:\/\//i) }).strict(),
  z.object({ do: z.literal("back") }).strict(),
  z.object({ do: z.literal("reload") }).strict(),
]);
export type LiveBrowserRequest = z.infer<typeof liveBrowserRequestSchema>;

export interface LiveBrowserReply {
  /** 0 done, 1 it failed, 126 refused. */
  code: number;
  text?: string;
  held: boolean;
  seconds_left: number;
  sessions?: string[];
  session?: string;
  url?: string;
  title?: string;
  /** A JPEG of the page, in base64. */
  image?: string;
  /** Where the tester last clicked or typed, in the picture's pixels; `here` is false once the page has changed since. */
  mark?: { x: number; y: number; kind: "click" | "type"; here: boolean };
  /** What was held back while the person drove: dialogs, new tabs, deletions not sent. */
  notes?: string[];
}
export interface LiveBrowserResponse { browser: LiveBrowserReply }

/** One take-over, as the run's record keeps it. */
export interface BrowserTakeover { at: string; until?: string; ended?: "released" | "expired" | "run-ended" }

export class LiveBrowserError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
