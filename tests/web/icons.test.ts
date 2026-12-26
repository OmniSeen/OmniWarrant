import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "../../web/src/components/icons";
import * as navIcons from "../../web/src/components/nav-icons";

const ROOT = join(import.meta.dir, "../..");
const WEB = join(ROOT, "web/src");

type Icon = ComponentType<{ size?: number; className?: string; strokeWidth?: number; style?: Record<string, string> }>;

/** The names the pages ask for. A page that imports a name that is not here, or an icon that goes missing, fails here and in the type check. */
const NAMES = [
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowUpRight", "BackArrow", "Check", "CheckCircle2", "ChevronDown", "ChevronRight", "Circle",
  "CircleAlert", "CircleSlash", "Clock", "Code", "CommandKey", "Compose", "Copy", "Dots", "File", "Folder", "GitHub", "Globe",
  "IconNavBenchmarks", "IconNavHome", "IconNavOverview", "IconNavPentests", "IconNavProjects", "IconNavScans", "IconNavSettings", "IconNavShield", "Key",
  "Lock", "Microchip", "Minus", "Monitor", "Moon", "Notes", "PanelLeftClose", "PanelLeftOpen", "Play", "Plug", "Plus", "RefreshCw",
  "ReturnKey", "Save", "Search", "ShieldCheck", "Square", "Sun", "Target", "Trash", "X", "XCircle",
];

const all = icons as unknown as Record<string, Icon>;
const render = (name: string, props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(all[name]!, props));

/** Every source file under a folder, as [path, text]. */
function sources(dir: string, found: [string, string][] = []): [string, string][] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sources(path, found);
    else if (/\.(tsx?|css|json|html|svg)$/.test(entry)) found.push([relative(ROOT, path).replaceAll("\\", "/"), readFileSync(path, "utf8")]);
  }
  return found;
}

describe("the icon module", () => {
  test("exports exactly the icons the app uses, each a component", () => {
    expect(Object.keys(icons).filter(name => name !== "default").sort()).toEqual([...NAMES].sort());
    for (const name of NAMES) expect(typeof all[name], name).toBe("function");
  });

  test("every icon draws one svg, 16px (the GitHub mark 14px), hidden from screen readers and unfocusable", () => {
    for (const name of NAMES) {
      const markup = render(name);
      const side = name === "GitHub" ? 14 : 16;
      expect(markup.match(/<svg\b/g), name).toHaveLength(1);
      expect(markup, name).toContain(`width="${side}"`);
      expect(markup, name).toContain(`height="${side}"`);
      expect(markup, name).toContain('aria-hidden="true"');
      expect(markup, name).toContain('focusable="false"');
      // It never shrinks inside a flex row.
      expect(markup, name).toMatch(/style="[^"]*flex-shrink:\s*0/);
      // A glyph with nothing in it would be a blank button.
      expect(markup, name).toMatch(/<(path|line|polyline|circle|rect|ellipse|polygon)\b/);
    }
  });

  test("takes a size, a class and a style from the page, and keeps flex-shrink", () => {
    for (const name of NAMES) {
      const markup = render(name, { size: 25, className: "mine", style: { color: "red" } });
      expect(markup, name).toContain('width="25"');
      expect(markup, name).toContain('height="25"');
      expect(markup, name).toMatch(/class="[^"]*\bmine\b/);
      expect(markup, name).toMatch(/style="[^"]*color:\s*red/);
      expect(markup, name).toMatch(/style="[^"]*flex-shrink:\s*0/);
    }
  });

  test("draws a line 2 units wide on the 24-unit grid unless the icon or the page says otherwise", () => {
    expect(render("Search")).toContain('stroke-width="2"');
    expect(render("Search")).toContain('stroke="currentColor"');
    expect(render("Search", { strokeWidth: 1.75 })).toContain('stroke-width="1.75"');
    // The empty-state and scan-header icons ask for a thinner line than the default.
    expect(render("ShieldCheck", { size: 25, strokeWidth: 1.75 })).toContain('stroke-width="1.75"');
    // A glyph with little ink is a little heavier, and the page can still override it.
    expect(render("Play")).toContain('stroke-width="2.33"');
    expect(render("Play", { strokeWidth: 2 })).toContain('stroke-width="2"');
    expect(render("ArrowUp")).toContain('stroke-width="2.33"');
  });

  test("the stop square is solid, the other glyphs are outlines", () => {
    expect(render("Square")).toContain('fill="currentColor"');
    for (const name of NAMES.filter(name => !["Square", "GitHub"].includes(name))) expect(render(name), name).toContain('fill="none"');
  });

  test("the GitHub mark is a solid mark of its own, not a Lucide glyph", () => {
    const markup = render("GitHub");
    expect(markup).toContain('viewBox="0 0 16 16"');
    expect(markup).toContain('fill="currentColor"');
    expect(markup).not.toContain("lucide");
  });

  test("the sidebar takes its entries from the same module", () => {
    expect(Object.keys(navIcons).sort()).toEqual(["IconNavBenchmarks", "IconNavHome", "IconNavOverview", "IconNavPentests", "IconNavProjects", "IconNavScans", "IconNavSettings", "IconNavShield"]);
    for (const [name, icon] of Object.entries(navIcons)) expect(icon === (all[name] as unknown), name).toBe(true);
  });

  test("the sidebar entries are all different, so two links never look the same", () => {
    const drawn = Object.keys(navIcons).map(name => render(name));
    expect(new Set(drawn).size).toBe(drawn.length);
  });
});

describe("where icons come from", () => {
  const files = sources(WEB);

  test("the commercial icon set and its manifest are gone, and nothing imports them", () => {
    expect(existsSync(join(WEB, "components/nucleo-icons.tsx"))).toBe(false);
    expect(existsSync(join(WEB, "components/nucleo-icons.manifest.json"))).toBe(false);
    for (const [path, text] of files) expect(text, path).not.toMatch(/nucleo/i);
    for (const [path, text] of sources(join(ROOT, "tests"))) {
      if (path === "tests/web/icons.test.ts") continue;
      expect(text, path).not.toMatch(/from ["'][^"']*nucleo/i);
    }
  });

  test("the manifest's developer path is not anywhere in the dashboard", () => {
    for (const [path, text] of files) expect(text, path).not.toMatch(/\/Users\/|[A-Za-z]:\\Users\\/);
  });

  test("only the icon module imports the icon library", () => {
    for (const [path, text] of files) {
      if (path === "web/src/components/icons.tsx") continue;
      expect(text, path).not.toMatch(/lucide-react/);
    }
    expect(readFileSync(join(WEB, "components/icons.tsx"), "utf8")).toMatch(/from "lucide-react"/);
  });

  test("no page reaches for another icon library", () => {
    for (const [path, text] of files.filter(([path]) => path.endsWith(".tsx"))) {
      expect(text, path).not.toMatch(/from "[^"]*(?:fontawesome|heroicons|phosphor|tabler|react-icons|feather|radix-ui\/react-icons)/i);
    }
  });

  test("every name a page imports from the module exists in it", () => {
    const known = new Set(Object.keys(icons));
    for (const [path, text] of files.filter(([path]) => path.endsWith(".tsx") || path.endsWith(".ts"))) {
      for (const match of text.matchAll(/import \{([^}]*)\} from "[^"]*\/icons";/g)) {
        for (const name of match[1]!.split(",").map(item => item.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!).filter(Boolean)) {
          if (name === "IconProps") continue;
          expect(known.has(name), `${path}: ${name}`).toBe(true);
        }
      }
    }
  });
});

describe("the icon library", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string> };

  test("lucide-react is pinned to an exact version, and it is the only icon library", () => {
    expect(manifest.dependencies["lucide-react"]).toMatch(/^\d+\.\d+\.\d+$/);
    const libraries = Object.keys(manifest.dependencies).filter(name => /icon|lucide|feather|fontawesome|heroicons|phosphor|tabler|nucleo/i.test(name));
    expect(libraries).toEqual(["lucide-react"]);
  });

  test("the installed copy is under the ISC licence", () => {
    const installed = JSON.parse(readFileSync(join(ROOT, "node_modules/lucide-react/package.json"), "utf8")) as { license: string; version: string };
    expect(installed.license).toBe("ISC");
    expect(installed.version).toBe(manifest.dependencies["lucide-react"]!);
  });

  test("the third-party notices credit Lucide (ISC, with its Feather portions) and the GitHub mark, and no longer a Nucleo manifest", () => {
    const notices = readFileSync(join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
    expect(notices).toMatch(/Lucide/);
    expect(notices).toMatch(/ISC/);
    expect(notices).toMatch(/Feather/);
    expect(notices).toMatch(/Octicons/);
    expect(notices).not.toMatch(/nucleo/i);
  });
});
