/**
 * Colors and contrast, for the tests that check the dashboard's theme tokens (web/src/styles.css).
 *
 * The contrast ratio is WCAG 2.x's: (L1 + 0.05) / (L2 + 0.05), where L is the relative luminance of the lighter and of
 * the darker color. Text needs 4.5:1 to be read comfortably at body sizes (success criterion 1.4.3).
 */

/** An opaque color: each channel from 0 to 255. */
export type Rgb = { r: number; g: number; b: number };
/** A color that may let what is behind it show through: `a` runs from 0 (nothing) to 1 (opaque). */
export type Rgba = Rgb & { a: number };
/** A stylesheet's custom properties, by name (`--fg-3`), with the value as written. */
export type Tokens = Record<string, string>;

/** Reads `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(r g b / a)` and `rgb(r, g, b)` / `rgba(r, g, b, a)`; alpha as a number or a percentage. */
export function parseColor(text: string): Rgba {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value);
  if (hex) {
    const digits = hex[1]!.length <= 4 ? [...hex[1]!].map(digit => digit + digit).join("") : hex[1]!;
    const byte = (index: number) => Number.parseInt(digits.slice(index * 2, index * 2 + 2), 16);
    return { r: byte(0), g: byte(1), b: byte(2), a: digits.length === 8 ? byte(3) / 255 : 1 };
  }
  const call = /^rgba?\(([^)]*)\)$/.exec(value);
  if (call) {
    const parts = call[1]!.split(/[\s,/]+/).filter(Boolean);
    if (parts.length === 3 || parts.length === 4) {
      const [r, g, b] = parts.slice(0, 3).map(Number) as [number, number, number];
      const alpha = parts[3];
      const a = alpha === undefined ? 1 : alpha.endsWith("%") ? Number.parseFloat(alpha) / 100 : Number(alpha);
      if ([r, g, b].every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 255) && Number.isFinite(a) && a >= 0 && a <= 1) return { r, g, b, a };
    }
  }
  throw new Error(`Cannot read the color "${text}". Teach tests/web/contrast.ts this syntax before a token uses it, or the contrast of that token goes unchecked.`);
}

/** What shows when `top` is drawn over an opaque `base`, in whole channel values, as a screen draws it. */
export function composite(top: Rgba, base: Rgb): Rgb {
  const mix = (above: number, below: number) => Math.round(above * top.a + below * (1 - top.a));
  return { r: mix(top.r, base.r), g: mix(top.g, base.g), b: mix(top.b, base.b) };
}

function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** WCAG's relative luminance: 0 for black, 1 for white. */
export function relativeLuminance(color: Rgb): number {
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** The contrast ratio of two opaque colors, from 1 (the same) to 21 (black on white). It does not matter which is the text. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [first, second] = [relativeLuminance(a), relativeLuminance(b)];
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** The custom properties declared in one rule's body. */
function declarations(body: string): Tokens {
  const tokens: Tokens = {};
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens[name!] = value!.trim();
  return tokens;
}

/** A stylesheet's text without its comments, so a word in a comment is not read as a rule. */
export const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
/** The two rules that hold the theme tokens, each at the start of a line: `:root` (light) and `:root[data-theme="dark"]`. */
const LIGHT_RULE = /^[ \t]*:root\s*\{([^}]*)\}/m;
const DARK_RULE = /^[ \t]*:root\[data-theme="dark"\]\s*\{([^}]*)\}/m;

/**
 * The tokens of each theme: the light ones are `:root`'s, the dark ones are those with `:root[data-theme="dark"]`'s laid
 * over them, since a token the dark rule does not set keeps its light value.
 */
export function themeTokens(css: string): { light: Tokens; dark: Tokens } {
  const bare = withoutComments(css);
  const light = LIGHT_RULE.exec(bare);
  const dark = DARK_RULE.exec(bare);
  if (!light || !dark) throw new Error('The stylesheet no longer sets the theme tokens in `:root` and `:root[data-theme="dark"]`. Point this check at wherever they are now.');
  return { light: declarations(light[1]!), dark: { ...declarations(light[1]!), ...declarations(dark[1]!) } };
}

/**
 * The theme stylesheet without its comments and without the two rules `themeTokens` reads (the first of each, and only
 * the first: a second `:root` rule is another rule, and what it sets is not read as a theme token). What is left is every
 * other rule's declarations.
 */
export function withoutThemeRules(css: string): string {
  return withoutComments(css).replace(LIGHT_RULE, "").replace(DARK_RULE, "");
}

/** The color of a token, following `var(--other)` to the color it stands for. */
export function tokenColor(tokens: Tokens, name: string, trail: readonly string[] = []): Rgba {
  if (trail.includes(name)) throw new Error(`The token ${name} refers to itself: ${[...trail, name].join(" -> ")}.`);
  const value = tokens[name];
  if (value === undefined) throw new Error(`The token ${name} is not set.`);
  const reference = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
  return reference ? tokenColor(tokens, reference[1]!, [...trail, name]) : parseColor(value);
}
