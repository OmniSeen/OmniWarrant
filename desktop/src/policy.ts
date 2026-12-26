/**
 * What the desktop window may do, as plain functions. Nothing here needs Electron, so the tests reach every rule without a window
 * (tests/desktop/). main.ts only wires them to Electron. `origin` is the dashboard's own (`http://127.0.0.1:<port>`), and is
 * undefined until the dashboard has said where it is: until then, everything that depends on it is refused.
 */

/** The preferences of the one window: the page is a web page and nothing more. There is no preload script. */
export const WINDOW_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  // On Linux, Chromium's spellchecker downloads its dictionaries from the internet.
  spellcheck: false,
  devTools: false,
  navigateOnDragDrop: false,
} as const;

/** Chromium features that use the network on their own, or that a window showing only this machine has no use for. */
export const CHROMIUM_SWITCHES = [
  "disable-background-networking",
  "disable-component-update",
  "disable-domain-reliability",
  "disable-sync",
  "disable-breakpad",
  "no-pings",
  "no-proxy-server",
] as const;

function parsed(target: string): URL | undefined {
  try { return new URL(target); } catch { return undefined; }
}

/** The origin of the dashboard from the address its command printed: a port of 127.0.0.1 and nothing else. */
export function dashboardOrigin(address: string): string | undefined {
  const url = parsed(address);
  return url && url.protocol === "http:" && url.hostname === "127.0.0.1" && !url.username && !url.password ? url.origin : undefined;
}

/** Where an address belongs: in the window (the dashboard), in the person's own browser (any other web address), or nowhere. */
export type Destination = "dashboard" | "browser" | "refused";

export function destination(target: string, origin: string | undefined): Destination {
  const url = parsed(target);
  if (!url || url.username || url.password) return "refused";
  if (url.protocol !== "http:" && url.protocol !== "https:") return "refused";
  return origin !== undefined && url.origin === origin ? "dashboard" : "browser";
}

/** Whether the window may load an address at all (pages, scripts, images, calls): the dashboard, and what its own pages make in memory. */
export function requestAllowed(target: string, origin: string | undefined): boolean {
  if (target.startsWith("data:")) return true;
  if (origin === undefined) return false;
  return target.startsWith(`blob:${origin}/`) || destination(target, origin) === "dashboard";
}

/** The files a person may save from the window: the ones the dashboard made or serves (a report, an export). */
export function downloadAllowed(target: string, origin: string | undefined): boolean {
  return !target.startsWith("data:") && requestAllowed(target, origin);
}

/** Every permission is refused but writing to the clipboard (the dashboard's Copy buttons), and that one only to the dashboard. */
export function permissionAllowed(permission: string, requester: string, origin: string | undefined): boolean {
  return permission === "clipboard-sanitized-write" && destination(requester, origin) === "dashboard";
}

/**
 * The dashboard's sign-in cookie, kept in memory only: without Max-Age or Expires it is a session cookie, which Chromium does not
 * write to disk. Each start of the app signs in again with a new one-time link.
 */
export function sessionOnlyCookies(headers: Record<string, string[]> | undefined): Record<string, string[]> | undefined {
  if (!headers) return headers;
  return Object.fromEntries(Object.entries(headers).map(([name, values]) => [
    name, name.toLowerCase() === "set-cookie" ? values.map(value => value.replace(/;\s*(?:max-age|expires)=[^;]*/gi, "")) : values,
  ]));
}

/** The keys a browser's menu would give, which a window without a menu bar has to answer itself. */
export type Shortcut = "reload" | "zoom-in" | "zoom-out" | "zoom-reset";

export function shortcut(input: { type: string; key: string; code: string; control: boolean; meta: boolean; alt: boolean }): Shortcut | undefined {
  // AltGr arrives as Ctrl+Alt and types characters: never a shortcut.
  if (input.type !== "keyDown" || input.alt) return undefined;
  if (input.key === "F5") return "reload";
  if (!input.control && !input.meta) return undefined;
  if (input.key.toLowerCase() === "r") return "reload";
  if (input.key === "+" || input.key === "=" || input.code === "NumpadAdd") return "zoom-in";
  if (input.key === "-" || input.code === "NumpadSubtract") return "zoom-out";
  if (input.key === "0" || input.code === "Digit0" || input.code === "Numpad0") return "zoom-reset";
  return undefined;
}
