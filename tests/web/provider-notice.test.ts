import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { noProviderReady, showsProviderNotice } from "../../web/src/provider-notice";

const web = join(import.meta.dir, "../../web/src");

describe("the notice that no AI is connected", () => {
  test("is shown when settings were read and not one provider is ready", () => {
    expect(noProviderReady({ providers: [{ ready: false }, { ready: false }] })).toBe(true);
    expect(noProviderReady({ providers: [] })).toBe(true);
  });

  test("is not shown as soon as one provider is ready, whichever it is", () => {
    expect(noProviderReady({ providers: [{ ready: false }, { ready: true }] })).toBe(false);
    expect(noProviderReady({ providers: [{ ready: true }] })).toBe(false);
  });

  test("says nothing before the settings are read, so it never flashes", () => {
    expect(noProviderReady(undefined)).toBe(false);
  });

  test("is drawn on every page except the Settings tab where a provider is connected", () => {
    for (const page of ["home", "dashboard", "scans", "findings", "pentests", "scope", "projects"]) {
      expect(showsProviderNotice(page, undefined)).toBe(true);
    }
    expect(showsProviderNotice("settings", undefined)).toBe(false);
    expect(showsProviderNotice("settings", "provider")).toBe(false);
    expect(showsProviderNotice("settings", "privacy")).toBe(true);
    expect(showsProviderNotice("settings", "limits")).toBe(true);
  });

  test("is drawn by the app shell above every page, and points at the Settings page", () => {
    const app = readFileSync(join(web, "App.tsx"), "utf8");
    const mainAt = app.indexOf('<main id="main-content"');
    const bannerAt = app.indexOf("<NoProviderBanner");
    expect(mainAt).toBeGreaterThan(-1);
    // Inside <main>, before the pages and before the error banner.
    expect(bannerAt).toBeGreaterThan(mainAt);
    expect(bannerAt).toBeLessThan(app.indexOf("<ErrorBanner message={error} />"));
    expect(app).toContain('<NoProviderBanner page={route.page} tab={route.id} href={routeHash("settings")} />');
  });

  test("the banner links to Settings and asks the server for the settings again on each page and on focus", () => {
    const banner = readFileSync(join(web, "components/NoProviderBanner.tsx"), "utf8");
    expect(banner).toContain("href={href}");
    expect(banner).toContain('request<SettingsResponse>("/settings"');
    expect(banner).toContain("[page, tab]");
    expect(banner).toContain('addEventListener("focus"');
    // A failed read must never show the banner: the error is swallowed and the old state kept.
    expect(banner).toContain(".catch(() => {})");
  });
});
