import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DEMO_BANNER_TEXT, DEMO_BANNER_TITLE, DEMO_HEADER, DEMO_HEADER_VALUE, isDemoResponse } from "../../src/shared/demo";
import { demoSeen, demoTitle, noteDemo } from "../../web/src/demo-mode";
import { contrastRatio, parseColor } from "./contrast";

/**
 * The page's side of the demonstration: the banner that cannot be missed, and the one thing that turns it on, a header of the server's answers.
 * (The page's drawing has no automated test in this project: what is checked here is the rule and the files that carry it.)
 */

const web = join(import.meta.dir, "../../web/src");
const read = (path: string) => readFileSync(join(web, path), "utf8");

describe("what turns the banner on", () => {
  test("only an answer that carries the server's header, and never the absence of one", () => {
    const plain = new Headers({ "content-type": "application/json" });
    expect(isDemoResponse(plain)).toBe(false);
    expect(isDemoResponse(new Headers({ [DEMO_HEADER]: "0" }))).toBe(false);
    expect(isDemoResponse(new Headers({ [DEMO_HEADER]: "true" }))).toBe(false);
    expect(isDemoResponse(new Headers({ [DEMO_HEADER]: DEMO_HEADER_VALUE }))).toBe(true);
    // Header names are not case sensitive, and the page reads them through the Headers object.
    expect(isDemoResponse(new Headers({ [DEMO_HEADER.toLowerCase()]: DEMO_HEADER_VALUE }))).toBe(true);
  });

  test("an answer without it leaves the page as it was; the first one with it turns the banner on, and later plain answers do not turn it off", () => {
    expect(demoSeen()).toBe(false);
    noteDemo(new Headers());
    noteDemo(new Headers({ [DEMO_HEADER]: "0" }));
    expect(demoSeen()).toBe(false);
    noteDemo(new Headers({ [DEMO_HEADER]: DEMO_HEADER_VALUE }));
    expect(demoSeen()).toBe(true);
    noteDemo(new Headers());
    expect(demoSeen()).toBe(true);
  });

  test("every request of the page's client reads the header of its answer, so no kind of answer can slip by", () => {
    const api = read("api.ts");
    const requests = api.match(/await fetch\(/g) ?? [];
    expect(requests.length).toBeGreaterThanOrEqual(3);
    expect(api.match(/noteDemo\(response\.headers\)/g)?.length).toBe(requests.length);
  });
});

describe("the tab's title", () => {
  test("starts with the word, once", () => {
    expect(demoTitle("OmniWarrant · Local", "Demonstration")).toBe("Demonstration · OmniWarrant · Local");
    expect(demoTitle(demoTitle("OmniWarrant · Local", "Demonstration"), "Demonstration")).toBe("Demonstration · OmniWarrant · Local");
  });
});

describe("the banner", () => {
  const banner = read("components/DemoBanner.tsx");
  const css = read("components/demo-banner.css");

  test("says what the mode is and that nothing on the screen is real", () => {
    expect(DEMO_BANNER_TITLE).toBe("Demonstration");
    expect(DEMO_BANNER_TEXT).toMatch(/made up/i);
    expect(DEMO_BANNER_TEXT).toMatch(/nothing was scanned or tested/i);
    expect(DEMO_BANNER_TEXT).toMatch(/nothing is saved/i);
    expect(DEMO_BANNER_TEXT).toMatch(/nothing is sent/i);
  });

  test("is permanent: no button, no way to close it, no memory of having been closed", () => {
    expect(banner).not.toMatch(/<button|<Button|onClick|dismiss|sessionStorage|localStorage|aria-hidden/i);
    expect(banner).toContain("DEMO_BANNER_TEXT");
    expect(css).not.toMatch(/display:\s*none|visibility:\s*hidden|opacity:\s*0\b/);
    // It is drawn only while the server says the data is made up.
    expect(banner).toMatch(/if \(!demo\) return null/);
  });

  test("sits outside the error boundary, so a page that crashes still says its data was made up", () => {
    const main = read("main.tsx");
    expect(main).toContain("<DemoBanner />");
    expect(main.indexOf("<DemoBanner />")).toBeLessThan(main.indexOf("<ErrorBoundary"));
    expect(main.indexOf("<DemoBanner />")).toBeLessThan(main.indexOf("<App />"));
  });

  test("is above everything else on the page, and readable on its yellow in both themes", () => {
    const zIndexes = (text: string) => [...text.matchAll(/z-index:\s*(\d+)/g)].map(match => Number(match[1]));
    const own = zIndexes(css);
    expect(own).toHaveLength(1);
    const others = (readdirSync(web, { recursive: true }) as string[]).map(String)
      .filter(file => file.endsWith(".css") && !file.endsWith("demo-banner.css"))
      .flatMap(file => zIndexes(read(file)));
    expect(others.length).toBeGreaterThan(5);
    expect(own[0]!).toBeGreaterThan(Math.max(...others));
    const background = css.match(/\.demo-banner\s*{[^}]*background:\s*(#[0-9a-f]{3,8})/i)?.[1];
    const color = css.match(/\.demo-banner\s*{[^}]*[^-]color:\s*(#[0-9a-f]{3,8})/i)?.[1];
    expect(background && color).toBeTruthy();
    expect(contrastRatio(parseColor(color!), parseColor(background!))).toBeGreaterThanOrEqual(7);
  });

  test("makes room for itself: the page is moved down by its height only while it is shown", () => {
    expect(css).toMatch(/:root\[data-demo\]\s*{[^}]*--demo-banner-height:\s*28px/);
    expect(css).toMatch(/:root\[data-demo\] \.app-shell\s*{[^}]*margin-top:\s*var\(--demo-banner-height\)/);
    // Without the attribute nothing about the layout is changed.
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "").split("}").filter(rule => rule.includes("{") && !rule.includes(":root[data-demo]") && rule.includes(".app-shell"))).toEqual([]);
  });
});
