/**
 * The desktop app: one window that shows the local dashboard, signed in. It only wires Electron to the rules of policy.ts and to the
 * dashboard of dashboard.ts. The dashboard is its own background process: closing the window ends this app and leaves the dashboard,
 * with its scans and pentests, running. No preload script, no update check, no telemetry, and nothing is loaded but the dashboard.
 */
import { app, BrowserWindow, Menu, dialog, session, shell, type WebContents } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findBun, relaunchArguments, startDashboard } from "./dashboard.ts";
import {
  CHROMIUM_SWITCHES, WINDOW_PREFERENCES, dashboardOrigin, destination, downloadAllowed, permissionAllowed, requestAllowed,
  sessionOnlyCookies, shortcut,
} from "./policy.ts";
import { language, translator } from "./words.ts";

const APP_ID = "OmniWarrant.Desktop";
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = resolve(desktop, "../src/cli/index.ts");
const windows = process.platform === "win32";
const icon = join(desktop, "assets", windows ? "icon.ico" : "icon.png");

/** What the app remembers between starts, in its own profile folder: the language and the Bun that worked. */
interface Remembered { language?: string; bun?: string }
const rememberedFile = () => join(app.getPath("userData"), "desktop.json");
function remembered(): Remembered {
  try {
    const value = JSON.parse(readFileSync(rememberedFile(), "utf8")) as Remembered;
    return { language: language(value.language), bun: typeof value.bun === "string" ? value.bun : undefined };
  } catch { return {}; }
}
function remember(change: Remembered): void {
  try { writeFileSync(rememberedFile(), JSON.stringify({ ...remembered(), ...change })); } catch { /* only a convenience */ }
}
const words = () => translator(remembered().language ?? "en");

let window: BrowserWindow | undefined;
/** The dashboard's origin, once it has said where it is. Until then the window loads nothing. */
let origin: string | undefined;
let connecting = false, explaining = false, signedInAgain = false;

const openOutside = (address: string) => { void shell.openExternal(address).catch(() => {}); };

/** The rules every page of the app lives under. */
function guard(contents: WebContents): void {
  const route = (event: { preventDefault(): void }, address: string) => {
    const where = destination(address, origin);
    if (where === "dashboard") return;
    event.preventDefault();
    if (where === "browser") openOutside(address);
  };
  contents.on("will-navigate", event => route(event, event.url));
  contents.on("will-redirect", event => { if (destination(event.url, origin) !== "dashboard") event.preventDefault(); });
  contents.on("will-frame-navigate", event => { if (!event.isMainFrame && destination(event.url, origin) !== "dashboard") event.preventDefault(); });
  contents.on("will-attach-webview", event => event.preventDefault());
  // No second window: a link to the dashboard opens here, any other web link in the person's browser.
  contents.setWindowOpenHandler(({ url }) => {
    const where = destination(url, origin);
    if (where === "browser") openOutside(url);
    else if (where === "dashboard") void contents.loadURL(url).catch(() => {});
    return { action: "deny" };
  });
  contents.on("before-input-event", (event, input) => {
    // On macOS the menu below answers these.
    if (process.platform === "darwin") return;
    const asked = shortcut(input);
    if (!asked) return;
    event.preventDefault();
    if (asked === "reload") contents.reload();
    else contents.setZoomLevel(asked === "zoom-reset" ? 0 : Math.max(-3, Math.min(4, contents.getZoomLevel() + (asked === "zoom-in" ? 0.5 : -0.5))));
  });
  contents.on("context-menu", (_event, params) => {
    const t = words();
    const items: Electron.MenuItemConstructorOptions[] = params.isEditable
      ? [
        { role: "cut", label: t("Cut"), enabled: params.editFlags.canCut },
        { role: "copy", label: t("Copy"), enabled: params.editFlags.canCopy },
        { role: "paste", label: t("Paste"), enabled: params.editFlags.canPaste },
        { role: "selectAll", label: t("Select all") },
      ]
      : params.selectionText ? [{ role: "copy", label: t("Copy") }] : [];
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}

function guardSession(): void {
  const own = session.defaultSession;
  own.setSpellCheckerEnabled(false);
  own.setPermissionCheckHandler((_contents, permission, requester) => permissionAllowed(permission, requester, origin));
  own.setPermissionRequestHandler((_contents, permission, answer, details) => answer(permissionAllowed(permission, details.requestingUrl, origin)));
  own.setDevicePermissionHandler(() => false);
  own.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !requestAllowed(details.url, origin) }));
  own.webRequest.onHeadersReceived((details, answer) => answer({ responseHeaders: sessionOnlyCookies(details.responseHeaders) }));
  own.on("will-download", (event, item) => { if (!downloadAllowed(item.getURL(), origin)) event.preventDefault(); });
}

/** Says what went wrong, and offers to try again. */
async function explain(message: string, detail?: string): Promise<void> {
  if (explaining || !window) return;
  explaining = true;
  const t = words();
  const { response } = await dialog.showMessageBox(window, {
    type: "error", title: "OmniWarrant", message, detail, buttons: [t("Try again"), t("Close")], defaultId: 0, cancelId: 1, noLink: true,
  });
  explaining = false;
  if (response === 0) await connect();
  else app.quit();
}

/** Keeps the Windows shortcut beside the app, and a pinned taskbar button, pointing at what just worked. */
function keepShortcut(bun: string): void {
  if (!windows || !window) return;
  const args = relaunchArguments(desktop, bun);
  const file = join(desktop, "OmniWarrant.lnk");
  try {
    shell.writeShortcutLink(file, existsSync(file) ? "replace" : "create",
      { target: process.execPath, args, cwd: desktop, icon, iconIndex: 0, appUserModelId: APP_ID, description: "OmniWarrant" });
  } catch { /* a folder that cannot be written to: the app works without the shortcut */ }
  window.setAppDetails({ appId: APP_ID, appIconPath: icon, appIconIndex: 0, relaunchCommand: `"${process.execPath}" ${args}`, relaunchDisplayName: "OmniWarrant" });
}

/** Finds or starts the dashboard and signs the window in with a new one-time link. */
async function connect(): Promise<void> {
  if (connecting || !window) return;
  connecting = true;
  try {
    const t = words();
    const bun = findBun({
      told: [app.commandLine.getSwitchValue("ow-bun"), process.env.OMNIWARRANT_BUN],
      path: process.env.PATH, home: homedir(), last: remembered().bun, windows, exists: existsSync,
    });
    if (!bun) return void explain(t("Bun was not found on this computer. Install Bun, or start the app from a terminal with: omniwarrant app"));
    const port = app.commandLine.getSwitchValue("ow-port");
    let address;
    try {
      address = await startDashboard({ bun, cli, cwd: homedir(), env: process.env, port: port || undefined, home: app.commandLine.getSwitchValue("ow-home") || undefined });
    } catch (error) {
      return void explain(t("OmniWarrant could not open the dashboard."), error instanceof Error ? error.message : undefined);
    }
    remember({ bun });
    keepShortcut(bun);
    origin = dashboardOrigin(address.url);
    if (!address.signIn) return void explain(t("A dashboard is running that this window cannot sign in to. Stop it in its original terminal, then open OmniWarrant again."));
    // The one-time code is spent by a plain request of the window's session, which keeps the cookie it is answered with. The page is then
    // loaded at an address without the code: a code never becomes a page's address, which Electron prints when a load fails.
    await session.defaultSession.fetch(address.signIn, { credentials: "include" }).then(answer => answer.arrayBuffer()).catch(() => {});
    // A failure to load is reported by `did-fail-load`.
    await window?.loadURL(`${address.url}/`).catch(() => {});
  } finally { connecting = false; }
}

function open(): void {
  guardSession();
  // No browser menu bar. macOS keeps its own menu, without which copy and paste do not work there.
  Menu.setApplicationMenu(process.platform === "darwin"
    ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }])
    : null);
  app.dock?.setIcon(icon);
  window = new BrowserWindow({
    width: 1320, height: 880, minWidth: 420, minHeight: 500, title: "OmniWarrant", backgroundColor: "#000000", icon,
    webPreferences: { ...WINDOW_PREFERENCES },
  });
  window.on("closed", () => { window = undefined; });
  const contents = window.webContents;
  contents.on("did-fail-load", (_event, code, _description, _address, mainFrame) => {
    // -3 is a load that another one replaced.
    const t = words();
    if (mainFrame && code !== -3) void explain(t("The dashboard stopped answering."));
  });
  contents.on("did-navigate", (_event, _address, status) => {
    // The sign-in page: this window's session is no longer accepted. Sign in again, once.
    if (status === 401 && !signedInAgain) { signedInAgain = true; void connect(); }
    else if (status === 200) signedInAgain = false;
  });
  // The language chosen in the dashboard, for the dialogs and the menu of this app.
  contents.on("did-finish-load", () => {
    if (destination(contents.getURL(), origin) !== "dashboard") return;
    contents.executeJavaScript('localStorage.getItem("omniwarrant-locale")')
      .then(value => remember({ language: language(value) })).catch(() => {});
  });
  void connect();
}

app.setName("OmniWarrant");
app.enableSandbox();
for (const name of CHROMIUM_SWITCHES) app.commandLine.appendSwitch(name);
if (windows) app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.on("web-contents-created", (_event, contents) => guard(contents));
  app.on("window-all-closed", () => app.quit());
  void app.whenReady().then(open);
}
