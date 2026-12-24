import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MOBILE_NAV_MAX_WIDTH, MOBILE_NAV_QUERY, linkClosesDrawer } from "../../web/src/mobile-nav";

const web = join(import.meta.dir, "../../web/src");
const read = (path: string) => readFileSync(join(web, path), "utf8");
const css = read("mobile.css").replaceAll("\r\n", "\n");

describe("the phone breakpoint", () => {
  test("is the width below which the sidebar becomes a drawer", () => {
    expect(MOBILE_NAV_MAX_WIDTH).toBe(720);
    expect(MOBILE_NAV_QUERY).toBe("(max-width: 720px)");
  });

  test("is the only width mobile.css switches at, so the drawer and the cards always come together", () => {
    const widths = [...css.matchAll(/@media[^{]*\(\s*(max|min)-width:\s*(\d+)px\s*\)/g)].map((match) => `${match[1]}-width ${match[2]}`);
    expect(widths.length).toBeGreaterThan(0);
    expect(new Set(widths)).toEqual(new Set([`max-width ${MOBILE_NAV_MAX_WIDTH}`]));
  });
});

describe("a link inside the drawer", () => {
  test("closes it when it goes to a page of the dashboard, the current one included", () => {
    expect(linkClosesDrawer("#/scans")).toBe(true);
    expect(linkClosesDrawer("#/pentests/abc/runs/r1")).toBe(true);
    expect(linkClosesDrawer("#/", "_self")).toBe(true);
    expect(linkClosesDrawer("#/settings", null)).toBe(true);
  });

  test("leaves it open when it opens somewhere else", () => {
    expect(linkClosesDrawer("https://example.test/docs", "_blank")).toBe(false);
    expect(linkClosesDrawer("https://example.test/docs")).toBe(false);
    expect(linkClosesDrawer("#/scans", "_blank")).toBe(false);
  });

  test("leaves it open when there is nothing to follow", () => {
    expect(linkClosesDrawer(null)).toBe(false);
    expect(linkClosesDrawer(undefined)).toBe(false);
    expect(linkClosesDrawer("")).toBe(false);
    expect(linkClosesDrawer("mailto:someone@example.test")).toBe(false);
  });
});

/** Where the rules of the cards are written: the column a cell of each list's table is placed by. */
const LISTS = [
  { table: "scans-table", page: "pages/ScansPage.tsx" },
  { table: "pentests-table", page: "pages/pentests/PentestList.tsx" },
  { table: "projects-table", page: "pages/ProjectsPage.tsx" },
  { table: "scope-table", page: "pages/ScopePage.tsx" },
] as const;

/** Every rule of mobile.css as selectors and a body (it has no nesting but its one media block). */
function rules(): { selectors: string[]; body: string }[] {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "");
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: match[1]!.split(",").map((selector) => selector.trim()),
    body: match[2]!,
  }));
}

/** The columns of a table in its page: its header cells, plain or sortable. */
function columns(page: string, table: string): number {
  const source = read(page);
  const start = source.indexOf(`className="${table}"`);
  expect(start).toBeGreaterThan(-1);
  const head = source.slice(start, source.indexOf("</thead>", start));
  return [...head.matchAll(/<th[\s>/]|<SortHeader[\s>/]/g)].length;
}

describe("the lists as stacked cards", () => {
  for (const { table, page } of LISTS) {
    test(`${table}: every column of the table has a place in its card`, () => {
      const count = columns(page, table);
      expect(count).toBeGreaterThan(3);
      const placed = new Set<number>();
      for (const { selectors, body } of rules()) {
        if (!/\border:\s*-?\d+/.test(body)) continue;
        for (const selector of selectors) {
          const match = selector.match(new RegExp(`\\.${table} tbody td:nth-child\\((\\d+)\\)`));
          if (match) placed.add(Number(match[1]));
        }
      }
      // A column added to the table without a place in the card would land first, ahead of the name.
      expect([...placed].sort((a, b) => a - b)).toEqual(Array.from({ length: count }, (_, index) => index + 1));
    });
  }

  test("no cell of a table is hidden on a phone", () => {
    for (const { selectors, body } of rules()) {
      if (!/\bdisplay:\s*none\b/.test(body)) continue;
      for (const selector of selectors) expect(selector).not.toMatch(/\btd\b|\btbody\b/);
    }
  });

  test("the names of the tables are still the ones the pages use", () => {
    for (const { table, page } of LISTS) {
      expect(read(page)).toContain(`className="${table}"`);
      expect(css).toContain(`.${table}`);
    }
  });

  test("the pentests list keeps its sort buttons, shown as a row above the cards", () => {
    expect(css).toMatch(/\.table-scroll \.pentests-table thead\s*\{[^}]*display:\s*block/);
  });

  test("a project's scan count says what it counts on a card, and only there", () => {
    expect(read("pages/ProjectsPage.tsx")).toContain('className="scans-word"');
    expect(css).toMatch(/\n\.scans-word\s*\{\s*display:\s*none;/);
    expect(css).toMatch(/\.main \.scans-word\s*\{\s*display:\s*inline;/);
  });
});

describe("the drawer", () => {
  test("is drawn by the shell on a phone only, and the bar and the drawer have their styles", () => {
    const app = read("App.tsx");
    expect(app).toContain("enabled={mobile}");
    expect(app).toContain("{mobile && <MobileBar");
    const component = read("components/MobileNav.tsx");
    expect(component).toContain("MOBILE_NAV_QUERY");
    for (const name of ["mobile-bar", "nav-drawer", "nav-drawer-backdrop", "nav-drawer-close"]) {
      expect(component).toContain(name);
      expect(css).toContain(`.${name}`);
    }
  });

  test("shows the labels: on a phone the sidebar is never the icon rail", () => {
    expect(read("App.tsx")).toContain("const rail = !mobile && (collapsed || railForced);");
  });

  test("sits under the window it opens (Release notes, Find), whose backdrop is 40", () => {
    const z = (selector: string) => Number(css.match(new RegExp(`${selector.replaceAll(".", "\\.")}\\s*\\{[^}]*z-index:\\s*(\\d+)`))?.[1]);
    expect(z(".nav-drawer")).toBeLessThan(40);
    expect(z(".dialog-backdrop.nav-drawer-backdrop")).toBeLessThan(z(".nav-drawer"));
  });

  test("closes with Escape and a tap outside, which the dialog it is built on provides", () => {
    const component = read("components/MobileNav.tsx");
    expect(component).toContain('from "@base-ui/react/dialog"');
    expect(component).not.toMatch(/modal=\{false\}|disablePointerDismissal/);
  });
});

describe("the style sheet", () => {
  test("is the last one the page loads, so that it wins over the desktop rules of the same weight", () => {
    const main = read("main.tsx");
    const imports = [...main.matchAll(/^import\s+(?:[^;]*?from\s+)?"([^"]+)";/gm)].map((match) => match[1]);
    expect(imports.at(-1)).toBe("./mobile.css");
    expect(imports.indexOf("./mobile.css")).toBeGreaterThan(imports.indexOf("./styles.css"));
  });

  test("adds no colour, address or icon of its own", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/url\(|@import|https?:\/\//);
  });
});
