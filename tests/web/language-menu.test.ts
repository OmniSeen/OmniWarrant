import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LanguageMenu } from "../../web/src/components/LanguageMenu";

/**
 * The language switch at the bottom of the sidebar: a globe and the language's name (the globe alone on the collapsed rail), a button a
 * keyboard reaches, just above the theme switch. Its choices are the five languages; choosing one is setLocale's job (tests/i18n.test.ts).
 */

const WEB = join(import.meta.dir, "../../web/src");
const read = (path: string) => readFileSync(join(WEB, path), "utf8").replaceAll("\r\n", "\n");

describe("the language switch", () => {
  test("is a button with a globe, the current language and a label that says both", () => {
    const html = renderToStaticMarkup(createElement(LanguageMenu, { rail: false }));
    expect(html).toContain("<button");
    expect(html).toContain('aria-label="Language: English"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain("lucide-globe");
    expect(html).toContain('<span lang="en-US">English</span>');
    expect(html).not.toContain("title=");
  });

  test("on the collapsed rail the name is its tooltip, and the style sheet hides the word", () => {
    const html = renderToStaticMarkup(createElement(LanguageMenu, { rail: true }));
    expect(html).toContain('title="Language: English"');
    expect(html).toContain('class="sidebar-link sidebar-language"');
    expect(read("styles.css")).toContain(".sidebar-collapsed .sidebar-link span {\n  display: none;\n}");
  });

  test("lists every language in its own words, and choosing one saves it as Settings does", () => {
    const source = read("components/LanguageMenu.tsx");
    expect(source).toContain("{LOCALES.map((entry) => (");
    expect(source).toContain("<span lang={entry.intl}>{entry.label}</span>");
    expect(source).toContain("setLocale(savedLocale(String(next)))");
    expect(read("components/LanguageRow.tsx")).toContain("setLocale(savedLocale(next))");
  });

  test("sits just above the theme switch, in the sidebar and so in the phone's drawer", () => {
    const menu = read("components/SidebarMenu.tsx");
    expect(menu).toMatch(/<\/a>\n\s*<LanguageMenu rail=\{rail\} \/>\n\s*\{rail \? \(/);
    const app = read("App.tsx");
    expect(app.indexOf("<NavDrawer")).toBeLessThan(app.indexOf("<SidebarLinks"));
    expect(app.indexOf("<SidebarLinks")).toBeLessThan(app.indexOf("</NavDrawer>"));
  });
});
