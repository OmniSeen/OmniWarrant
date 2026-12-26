/** What the desktop window may load, open and be granted (desktop/src/policy.ts). No window and no Electron. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CHROMIUM_SWITCHES, WINDOW_PREFERENCES, dashboardOrigin, destination, downloadAllowed, permissionAllowed, requestAllowed,
  sessionOnlyCookies, shortcut,
} from "../../desktop/src/policy";
import { language, translator } from "../../desktop/src/words";
import { DashboardAccess } from "../../src/server/session";

const ORIGIN = "http://127.0.0.1:6969";
const root = resolve(import.meta.dir, "../..");

describe("the dashboard's origin", () => {
  test("is a port of 127.0.0.1 and nothing else", () => {
    expect(dashboardOrigin("http://127.0.0.1:7001")).toBe("http://127.0.0.1:7001");
    for (const other of ["https://127.0.0.1:7001", "http://localhost:7001", "http://example.com", "http://127.0.0.1.example.com", "http://a:b@127.0.0.1:1", "file:///c:/x", "nothing"]) {
      expect(dashboardOrigin(other), other).toBeUndefined();
    }
  });
});

describe("links and navigation", () => {
  test("only the dashboard stays in the window", () => {
    for (const address of [`${ORIGIN}/`, `${ORIGIN}/#/findings`, `${ORIGIN}/api/health`]) expect(destination(address, ORIGIN), address).toBe("dashboard");
  });

  test("other web addresses go to the person's browser, another port of this machine included", () => {
    for (const address of [
      "https://github.com/x", "http://example.com", "http://127.0.0.1:3000/", "http://localhost:6969/", "https://127.0.0.1:6969/",
      "http://127.0.0.1.example.com:6969/",
    ]) expect(destination(address, ORIGIN), address).toBe("browser");
  });

  test("anything that is not a web address is refused, as is one that carries a password", () => {
    for (const address of [
      "file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "data:text/html,hi", "mailto:a@b.c", "ms-msdt:/id", "smb://host/share",
      "vbscript:x", "about:blank", "chrome://settings", "http://127.0.0.1:6969.example.com/", "\\\\host\\share", "", "not an address", "http://user:pass@example.com/", `http://user@127.0.0.1:6969/`,
    ]) expect(destination(address, ORIGIN), address).toBe("refused");
  });

  test("before the dashboard has said where it is, nothing is the dashboard", () => {
    expect(destination(`${ORIGIN}/`, undefined)).toBe("browser");
    expect(requestAllowed(`${ORIGIN}/`, undefined)).toBe(false);
    expect(permissionAllowed("clipboard-sanitized-write", `${ORIGIN}/`, undefined)).toBe(false);
  });

  test("the window loads the dashboard and what its pages make in memory, nothing from elsewhere", () => {
    for (const address of [`${ORIGIN}/assets/a.js`, `${ORIGIN}/?session=abc`, `blob:${ORIGIN}/0f0f`, "data:image/png;base64,AA=="]) expect(requestAllowed(address, ORIGIN), address).toBe(true);
    for (const address of [
      "https://fonts.googleapis.com/x", "http://127.0.0.1:3000/", "ws://127.0.0.1:6969/", "file:///etc/passwd", "blob:https://evil.example/x",
      "blob:http://127.0.0.1:69690/x",
    ]) expect(requestAllowed(address, ORIGIN), address).toBe(false);
  });

  test("only the dashboard's own files can be saved", () => {
    expect(downloadAllowed(`blob:${ORIGIN}/0f0f`, ORIGIN)).toBe(true);
    expect(downloadAllowed(`${ORIGIN}/report.zip`, ORIGIN)).toBe(true);
    expect(downloadAllowed("https://example.com/setup.exe", ORIGIN)).toBe(false);
    expect(downloadAllowed("data:application/octet-stream;base64,AA==", ORIGIN)).toBe(false);
  });
});

describe("permissions and the page's preferences", () => {
  test("every permission is refused but writing to the clipboard, and that one only for the dashboard", () => {
    expect(permissionAllowed("clipboard-sanitized-write", `${ORIGIN}/`, ORIGIN)).toBe(true);
    expect(permissionAllowed("clipboard-sanitized-write", "https://example.com/", ORIGIN)).toBe(false);
    for (const permission of ["clipboard-read", "media", "geolocation", "notifications", "midi", "openExternal", "fullscreen", "hid", "serial", "usb", "fileSystem"]) {
      expect(permissionAllowed(permission, `${ORIGIN}/`, ORIGIN), permission).toBe(false);
    }
  });

  test("the page is sandboxed, isolated and without Node", () => {
    expect(WINDOW_PREFERENCES).toMatchObject({
      contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: false,
    });
    expect(Object.keys(WINDOW_PREFERENCES)).not.toContain("preload");
    expect(CHROMIUM_SWITCHES).toContain("disable-background-networking");
    expect(CHROMIUM_SWITCHES).toContain("disable-component-update");
  });

  test("main.ts applies these rules, and has no preload, updater or crash report", () => {
    const main = readFileSync(resolve(root, "desktop/src/main.ts"), "utf8");
    for (const wired of [
      "webPreferences: { ...WINDOW_PREFERENCES }", "app.enableSandbox()", "setPermissionCheckHandler", "setPermissionRequestHandler",
      "setDevicePermissionHandler", "onBeforeRequest", "sessionOnlyCookies", "will-download", "will-navigate", "will-redirect",
      "setWindowOpenHandler", "will-attach-webview", "setSpellCheckerEnabled(false)", "requestSingleInstanceLock",
    ]) expect(main, wired).toContain(wired);
    expect(main).not.toMatch(/preload\s*:|autoUpdater|crashReporter|nodeIntegration\s*:\s*true|sandbox\s*:\s*false/);
    // The person's browser is opened from one place, after the rules have said the address is a web page.
    expect(main.match(/openExternal/g)).toHaveLength(1);
    expect(main.match(/openOutside\(/g)).toHaveLength(2);
    // One request is made, to sign in. Nothing of the link is logged, and it is never a page's address.
    expect(main.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(main).not.toMatch(/console\./);
    expect(main).toContain("session.defaultSession.fetch(address.signIn");
    expect(main).not.toMatch(/loadURL\(address\.signIn/);
  });
});

describe("the sign-in cookie", () => {
  test("loses its lifetime, so it is kept in memory only, and keeps every protection", () => {
    const real = new DashboardAccess("a".repeat(64), "b".repeat(64)).newCookie(6969);
    expect(real).toContain("Max-Age=");
    const headers = sessionOnlyCookies({ "Set-Cookie": [real, "x=1; Expires=Wed, 01 Jan 2031 00:00:00 GMT; Secure"], "Cache-Control": ["no-store"] })!;
    expect(headers["Set-Cookie"]![0]).toBe(real.replace(/; Max-Age=\d+/, ""));
    expect(headers["Set-Cookie"]![0]).toContain("HttpOnly");
    expect(headers["Set-Cookie"]![0]).toContain("SameSite=Lax");
    expect(headers["Set-Cookie"]![1]).toBe("x=1; Secure");
    expect(headers["Cache-Control"]).toEqual(["no-store"]);
    expect(sessionOnlyCookies(undefined)).toBeUndefined();
  });
});

describe("the keys of a window without a menu bar", () => {
  const press = (key: string, more: Partial<Parameters<typeof shortcut>[0]> = {}) => shortcut({ type: "keyDown", key, code: "", control: true, meta: false, alt: false, ...more });
  test("reload and zoom", () => {
    expect(press("r")).toBe("reload");
    expect(press("F5", { control: false })).toBe("reload");
    expect(press("+")).toBe("zoom-in");
    expect(press("=")).toBe("zoom-in");
    expect(press("-")).toBe("zoom-out");
    // The 0 key of a French keyboard says "à".
    expect(press("à", { code: "Digit0" })).toBe("zoom-reset");
  });
  test("leaves typing alone, AltGr included", () => {
    expect(press("r", { control: false })).toBeUndefined();
    expect(press("0", { alt: true, code: "Digit0" })).toBeUndefined();
    expect(press("c")).toBeUndefined();
    expect(press("r", { type: "keyUp" })).toBeUndefined();
  });
});

describe("the app's own sentences", () => {
  test("come from the dashboard's dictionaries, English when no language is chosen", () => {
    expect(translator("en")("Close")).toBe("Close");
    expect(translator("fr")("Close")).toBe("Fermer");
    expect(translator("es")("The dashboard stopped answering.")).not.toBe("The dashboard stopped answering.");
    expect(translator("de")("The dashboard stopped answering.")).not.toBe("The dashboard stopped answering.");
    expect(translator("zh")("The dashboard stopped answering.")).not.toBe("The dashboard stopped answering.");
    expect(translator("nope")("Close")).toBe("Close");
    expect(language("constructor")).toBe("en");
    expect(language(null)).toBe("en");
  });
});
