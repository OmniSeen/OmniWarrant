import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { composite, contrastRatio, parseColor, themeTokens, tokenColor, withoutComments, withoutThemeRules, type Rgb, type Tokens } from "./contrast";

const webSource = join(import.meta.dir, "../../web/src");
/** The stylesheet that holds the theme tokens. */
const THEME_FILE = "styles.css";
const themes = themeTokens(readFileSync(join(webSource, THEME_FILE), "utf8"));

/** The least contrast text may have against what is behind it: WCAG 2.x success criterion 1.4.3, for text at body sizes. */
const TEXT_MINIMUM = 4.5;

/** The text colors: the primary ones, then the muted ones from the strongest to the quietest. */
const TEXT = ["--fg", "--fg-menu", "--fg-strong", "--fg-nav", "--fg-2", "--fg-3", "--fg-4"];
/** What text sits on directly. */
const SURFACES = ["--bg", "--panel", "--raised", "--raised-2", "--menu"];
/** Tints drawn over a surface for hover, chips and menu rows. The light theme's are see-through, so they darken whatever they cover. */
const TINTS = ["--chip", "--hover", "--menu-hover"];

const white: Rgb = { r: 255, g: 255, b: 255 };
const black: Rgb = { r: 0, g: 0, b: 0 };
/** A color as it looks over `base`. */
const over = (text: string, base: Rgb = white): Rgb => composite(parseColor(text), base);
const round = (value: number) => Math.round(value * 100) / 100;

/** Every surface text may sit on in a theme: the surfaces, and each tint over each surface. */
function surfaces(tokens: Tokens): { name: string; color: Rgb }[] {
  const page = composite(tokenColor(tokens, "--bg"), white);
  const plain = SURFACES.map(name => ({ name, color: composite(tokenColor(tokens, name), page) }));
  const tinted = TINTS.flatMap(tint => plain.map(surface => ({ name: `${tint} over ${surface.name}`, color: composite(tokenColor(tokens, tint), surface.color) })));
  return [...plain, ...tinted];
}

/** The ratio of a text token over a surface; a see-through text color is first laid over that surface, as the browser does. */
function ratioOn(tokens: Tokens, text: string, surface: Rgb): number {
  return contrastRatio(composite(tokenColor(tokens, text), surface), surface);
}

describe("the contrast calculation", () => {
  test("gives the ratios WCAG defines", () => {
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, black)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, white)).toBe(1);
    // The two grays on either side of the 4.5:1 line, on white: the best-known pair of the guidelines.
    expect(round(contrastRatio(over("#767676"), white))).toBe(4.54);
    expect(round(contrastRatio(over("#777777"), white))).toBe(4.48);
  });

  test("lays a see-through color over what is behind it before it compares", () => {
    const quiet = over("rgb(25 25 25 / 56%)", over("#fcfcfc"));
    expect(quiet).toEqual({ r: 125, g: 125, b: 125 });
    expect(contrastRatio(over("rgb(25 25 25 / 56%)"), white)).toBeLessThan(contrastRatio(over("rgb(25 25 25 / 80%)"), white));
    expect(over("rgba(0, 0, 0, 0.06)")).toEqual({ r: 240, g: 240, b: 240 });
    expect(over("#ffffff85", black)).toEqual({ r: 133, g: 133, b: 133 });
  });

  test("reads the color syntaxes the tokens use, and refuses the ones it cannot read rather than skipping them", () => {
    expect(parseColor("#fcfcfc")).toEqual({ r: 252, g: 252, b: 252, a: 1 });
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor("#ffffff85").a).toBeCloseTo(0x85 / 255, 5);
    expect(parseColor("rgb(25 25 25 / 56%)")).toEqual({ r: 25, g: 25, b: 25, a: 0.56 });
    expect(parseColor("rgba(25, 25, 25, 0.4)")).toEqual({ r: 25, g: 25, b: 25, a: 0.4 });
    expect(() => parseColor("color-mix(in srgb, red 40%, white)")).toThrow(/Cannot read the color/);
    expect(() => parseColor("rgb(300 0 0)")).toThrow(/Cannot read the color/);
    expect(() => parseColor("#12345")).toThrow(/Cannot read the color/);
  });

  test("follows a token that points at another, and refuses a loop or a token that is not set", () => {
    const tokens: Tokens = { "--a": "var(--b)", "--b": "#102030", "--loop-1": "var(--loop-2)", "--loop-2": "var(--loop-1)" };
    expect(tokenColor(tokens, "--a")).toEqual({ r: 16, g: 32, b: 48, a: 1 });
    expect(() => tokenColor(tokens, "--loop-1")).toThrow(/refers to itself/);
    expect(() => tokenColor(tokens, "--missing")).toThrow(/not set/);
  });

  test("reads the dark theme as the light one with the dark rule laid over it, and ignores every other rule", () => {
    const css = `
      /* a comment with --fg: red; in it */
      :root { --a: #111; --b: #222; color-scheme: light; }
      :root[data-theme="dark"] { --a: #fff; color-scheme: dark; }
      :root[data-theme="dark"] .brand { --a: red; }
      .panel { --a: blue; --b: blue; }
      :root { --c: green; }
    `;
    expect(themeTokens(css)).toEqual({ light: { "--a": "#111", "--b": "#222" }, dark: { "--a": "#fff", "--b": "#222" } });
    expect(() => themeTokens(".panel { --a: blue; }")).toThrow(/no longer sets the theme tokens/);
    const others = withoutThemeRules(css);
    expect(others).toContain("--a: red");
    expect(others).toContain("--b: blue");
    // A second `:root` rule is not one of the two the tokens are read from, so what it sets stays in view of the override check.
    expect(others).toContain("--c: green");
    expect(others).not.toMatch(/#111|#222|#fff|--fg/);
    expect(withoutComments(css)).not.toContain("a comment");
  });
});

describe("the theme tokens in the stylesheet", () => {
  test("define every text color, surface and tint, in both themes", () => {
    expect(themes.dark["--bg"]).not.toBe(themes.light["--bg"]);
    for (const name of [...TEXT, ...SURFACES, ...TINTS]) {
      expect(themes.light[name], `light ${name}`).toBeDefined();
      expect(themes.dark[name], `dark ${name}`).toBeDefined();
    }
  });

  test("would have caught the pairs that were reported as too faint", () => {
    // The values before this was fixed: the figures of the report (over the white of a card, and over black in the dark theme).
    const reported = [
      { text: over("rgb(25 25 25 / 56%)"), surface: white, ratio: 4.06 },
      { text: over("rgb(25 25 25 / 40%)"), surface: white, ratio: 2.52 },
      { text: over("#6e6e6e"), surface: black, ratio: 4.12 },
    ];
    for (const { text, surface, ratio } of reported) {
      expect(round(contrastRatio(text, surface))).toBe(ratio);
      expect(ratio).toBeLessThan(TEXT_MINIMUM);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    describe(`${theme} theme`, () => {
      const tokens = themes[theme];

      test(`every text color reaches ${TEXT_MINIMUM}:1 on every surface, tints included`, () => {
        const all = surfaces(tokens);
        expect(all).toHaveLength(SURFACES.length * (1 + TINTS.length));
        const faint: string[] = [];
        let checked = 0;
        for (const text of TEXT) {
          for (const surface of all) {
            checked++;
            const ratio = ratioOn(tokens, text, surface.color);
            if (ratio < TEXT_MINIMUM) faint.push(`${text} on ${surface.name}: ${round(ratio)}:1`);
          }
        }
        expect(checked).toBe(TEXT.length * all.length);
        expect(faint).toEqual([]);
      });

      test("the muted colors still step down from the strongest to the quietest", () => {
        const page = composite(tokenColor(tokens, "--bg"), white);
        const on = (text: string) => ratioOn(tokens, text, page);
        expect(on("--fg")).toBeGreaterThan(on("--fg-2"));
        expect(on("--fg-strong")).toBeGreaterThan(on("--fg-2"));
        expect(on("--fg-2")).toBeGreaterThanOrEqual(on("--fg-3"));
        expect(on("--fg-3")).toBeGreaterThan(on("--fg-4"));
      });
    });
  }

  test("are set in the two theme rules only, so no other rule quietly gives a text color a value the check does not see", () => {
    const overrides: string[] = [];
    const stylesheets = readdirSync(webSource, { recursive: true }).map(String).filter(name => name.endsWith(".css"));
    expect(stylesheets).toContain(THEME_FILE);
    for (const file of stylesheets) {
      const text = readFileSync(join(webSource, file), "utf8");
      // In the theme file the two theme rules are the ones being checked; in any other file every rule is another rule.
      const others = file === THEME_FILE ? withoutThemeRules(text) : withoutComments(text);
      for (const name of TEXT) {
        if (new RegExp(`(?<![\\w-])${name}\\s*:`).test(others)) overrides.push(`${file} sets ${name}`);
      }
    }
    expect(overrides).toEqual([]);
  });
});
