import { describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalWorkspace } from "../../src/core/workspace";
import { startDashboard } from "../../src/server";
import { securityHeaders } from "../../src/server/security";
import { MARK_BODY_PATH, MARK_DOT_PATH, MARK_PATH, MARK_VIEW_BOX } from "../../web/src/brand-mark";
import { composite, contrastRatio, parseColor, themeTokens, tokenColor, type Rgb, type Tokens } from "./contrast";

const root = join(import.meta.dir, "../..");
const web = join(root, "web");
const favicon = readFileSync(join(web, "public/favicon.svg"), "utf8");
const page = readFileSync(join(web, "index.html"), "utf8");
const styles = readFileSync(join(web, "src/styles.css"), "utf8");
const themes = themeTokens(styles);

const white: Rgb = { r: 255, g: 255, b: 255 };
const round = (value: number) => Math.round(value * 100) / 100;

/** The text and source files of the dashboard: its page, its public files and everything under web/src. */
function dashboardSources(): { file: string; text: string }[] {
  const names = [
    "index.html",
    ...readdirSync(join(web, "src"), { recursive: true }).map(name => `src/${String(name).replaceAll("\\", "/")}`),
    ...readdirSync(join(web, "public")).map(name => `public/${name}`),
  ];
  return names
    .filter(name => /\.(tsx?|css|html|js|svg|json)$/.test(name))
    .map(name => ({ file: `web/${name}`, text: readFileSync(join(web, name), "utf8") }));
}

describe("the geometry of the mark", () => {
  const grid = Number(MARK_VIEW_BOX.split(" ")[2]);
  const points = (path: string) => path.match(/[\d.]+ [\d.]+/g)!.map(pair => pair.split(" ").map(Number) as [number, number]);

  test("sits on a square grid with room to spare on every side, so that it is never clipped at any size", () => {
    expect(MARK_VIEW_BOX).toBe("0 0 240 240");
    const all = points(MARK_PATH).flat();
    expect(Math.min(...all)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...all)).toBeLessThanOrEqual(grid - 3);
  });

  test("is made of closed outlines, with the pupil on its own so that the welcome screen can bring it in last", () => {
    expect(MARK_PATH).toBe(MARK_BODY_PATH + MARK_DOT_PATH);
    expect(MARK_PATH).toMatch(/^(M[\d. LQ]+Z)+$/);
    // The pupil sits in the middle of the mark, not out on the crest.
    for (const [x, y] of points(MARK_DOT_PATH)) expect(Math.hypot(x - grid / 2, y - grid / 2)).toBeLessThan(grid / 4);
  });
});

describe("the tab icon", () => {
  test("draws the same mark as the app does, in the accent color of each theme", () => {
    expect(/<path d="([^"]+)"/.exec(favicon)?.[1]).toBe(MARK_PATH);
    expect(favicon).toContain(`viewBox="${MARK_VIEW_BOX}"`);
    expect(favicon).toContain("fill-rule:evenodd");
    const light = /path\{fill:(#[0-9a-f]{6});/i.exec(favicon)?.[1];
    const dark = /prefers-color-scheme:dark\)\{path\{fill:(#[0-9a-f]{6})\}/i.exec(favicon)?.[1];
    expect(light?.toLowerCase()).toBe(themes.light["--accent"]?.toLowerCase());
    expect(dark?.toLowerCase()).toBe(themes.dark["--accent"]?.toLowerCase());
  });

  test("is a small drawing and nothing else: no script, no picture, no event handler and no address to load from", () => {
    expect(favicon.length).toBeLessThan(20_000);
    expect(favicon).not.toMatch(/<script|<image|<foreignObject|<use\b|\son\w+\s*=|\bhref\s*=|url\(|@import|<!ENTITY|<!DOCTYPE/i);
    // The one address in it is the XML namespace, which is a name and not something the browser fetches.
    expect(favicon.match(/https?:\/\/[^"'\s)]+/g)).toEqual(["http://www.w3.org/2000/svg"]);
  });

  test("is named in the page, from the root of this origin and so also on a deep link, and the page keeps its title", () => {
    expect(page).toMatch(/<title>OmniWarrant · Local<\/title>/);
    expect(page).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg" \/>/);
    expect(page).toContain('<meta name="application-name" content="OmniWarrant" />');
    expect(page).not.toMatch(/https?:\/\//);
    expect(page).not.toMatch(/openhack/i);
  });

  test("is served by the dashboard as an image from its own origin, and not as the page", async () => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-brand-")));
    const webDir = join(folder, "web");
    await mkdir(webDir);
    // What `vite build` makes of web/: the page, and the files of web/public beside it.
    await copyFile(join(web, "index.html"), join(webDir, "index.html"));
    await copyFile(join(web, "public/favicon.svg"), join(webDir, "favicon.svg"));
    const workspace = new LocalWorkspace({ home: join(folder, "home") });
    const server = startDashboard({ workspace, webDir, port: 0 });
    try {
      const served = await fetch(`http://127.0.0.1:${server.port}/favicon.svg`);
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toMatch(/^image\/svg\+xml/);
      expect(served.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await served.text()).toBe(favicon);
      // The policy lets a page and its tab draw images from this origin only.
      expect(securityHeaders["Content-Security-Policy"]).toContain("img-src 'self' data:");
    } finally {
      await server.stop(true);
      await workspace.shutdown();
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("the accent color", () => {
  const SURFACES = ["--bg", "--panel", "--raised", "--raised-2", "--menu"];
  const TINTS = ["--chip", "--hover", "--menu-hover"];

  /** Every surface the mark may sit on in a theme: the surfaces, and each tint over each surface (as the theme contrast test counts them). */
  function surfaces(tokens: Tokens): { name: string; color: Rgb }[] {
    const page = composite(tokenColor(tokens, "--bg"), white);
    const plain = SURFACES.map(name => ({ name, color: composite(tokenColor(tokens, name), page) }));
    const tinted = TINTS.flatMap(tint => plain.map(surface => ({ name: `${tint} over ${surface.name}`, color: composite(tokenColor(tokens, tint), surface.color) })));
    return [...plain, ...tinted];
  }

  for (const theme of ["light", "dark"] as const) {
    test(`is set in the ${theme} theme and reaches 4.5:1 on every surface, tints included, so it may carry text as well as the mark`, () => {
      const tokens = themes[theme];
      expect(tokens["--accent"], `${theme} --accent`).toBeDefined();
      const faint = surfaces(tokens)
        .map(surface => ({ name: surface.name, ratio: contrastRatio(composite(tokenColor(tokens, "--accent"), surface.color), surface.color) }))
        .filter(({ ratio }) => ratio < 4.5)
        .map(({ name, ratio }) => `--accent on ${name}: ${round(ratio)}:1`);
      expect(faint).toEqual([]);
    });
  }

  test("is a color of its own: neither the text color nor a severity color, so that it is never read as a verdict", () => {
    for (const theme of ["light", "dark"] as const) {
      const tokens = themes[theme];
      const accent = parseColor(tokens["--accent"]!);
      for (const other of ["--fg", "--fg-strong", "--critical", "--high", "--medium", "--low", "--success", "--danger", "--amber"]) {
        if (tokens[other] === undefined) continue;
        const color = tokenColor(tokens, other);
        expect([color.r, color.g, color.b], `${theme} ${other}`).not.toEqual([accent.r, accent.g, accent.b]);
      }
    }
  });
});

describe("the app", () => {
  const sources = dashboardSources();

  test("no longer carries the mark it started from: no drawing, no name and no gold of it is left in the dashboard", () => {
    expect(sources.length).toBeGreaterThan(50);
    const leftovers: string[] = [];
    const old = [
      // The upstream mark's two drawings (outline data and the two grids they were drawn on), and the gold gradient of its Assistant variant.
      /M1 108V90\.25H73\.75/,
      /M234\.458 678\.512/,
      /-14 -6\.5 193 193/,
      /198 198 800 800/,
      /#e8b04a|#ffe29a|#b9801f/i,
      // The names of the components that drew them.
      /\bGroundMark\b|\bGoldGroundMark\b|\bOmniWarrantLogo\b|ground-mark|omniwarrant-logo/,
    ];
    for (const { file, text } of sources) {
      for (const pattern of old) if (pattern.test(text)) leftovers.push(`${file} matches ${pattern}`);
    }
    expect(leftovers).toEqual([]);
  });

  test("draws the one mark everywhere it shows one: sidebar, welcome screen, Assistant, home, not-found page and palette", () => {
    const read = (file: string) => readFileSync(join(web, file), "utf8");
    const component = read("src/components/OmniWarrantMark.tsx");
    expect(component).toContain("MARK_PATH");
    expect(component).toContain('fill="currentColor"');
    expect(component).toContain('fillRule="evenodd"');
    // The sidebar's brand, the home page, the not-found page and the welcome screen's header use the plain mark.
    for (const file of ["src/App.tsx", "src/pages/HomePage.tsx", "src/components/StatusPage.tsx", "src/components/Onboarding.tsx"]) {
      expect(read(file), file).toMatch(/import \{[^}]*\bOmniWarrantMark\b[^}]*\} from "[./]+(?:components\/)?OmniWarrantMark"/);
    }
    // The welcome screen builds its own animation from the same shapes.
    const welcome = read("src/components/Onboarding.tsx");
    expect(welcome).toContain("MARK_BODY_PATH");
    expect(welcome).toContain("MARK_DOT_PATH");
    expect(welcome).toContain("MARK_VIEW_BOX");
    // The Assistant, in the sidebar and in the palette, is the accent mark.
    expect(read("src/App.tsx")).toMatch(/page: "home", label: msg\("OmniWarrant Assistant"\), Icon: OmniWarrantAccentMark/);
    expect(read("src/components/FindPalette.tsx")).toMatch(/page: "home", label: msg\("OmniWarrant Assistant"\), icon: <OmniWarrantAccentMark /);
    // The accent mark takes its color from the stylesheet: a sidebar link sets `color` on its icons, which would win over currentColor.
    expect(styles).toMatch(/\.omniwarrant-mark-accent\s*\{\s*fill:\s*var\(--accent\);\s*\}/);
  });

  test("has no page, link or style left for the hosted offer's Pro page", () => {
    for (const gone of ["web/src/pages/ProPage.tsx", "web/src/pages/pro.css", "web/public/pro"]) {
      expect(existsSync(join(root, gone)), gone).toBe(false);
    }
    const readme = readFileSync(join(root, "README.md"), "utf8");
    const found: string[] = [];
    for (const { file, text } of [...sources, { file: "README.md", text: readme }]) {
      if (/ProPage|pro\.css|#\/pro\b|["'`]\/pro\/|web\/public\/pro|OmniWarrant Pro\b/.test(text)) found.push(file);
    }
    expect(found).toEqual([]);
    // No route of the app is named "pro" either: a link to it would land on the not-found page.
    expect(readFileSync(join(web, "src/App.tsx"), "utf8")).not.toMatch(/["']pro["']/);
  });
});
