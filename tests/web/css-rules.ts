import { withoutComments } from "./contrast";

/**
 * A small reader of a stylesheet's rules, for the tests that check the dashboard's layout figures against the room a window gives.
 *
 * It reads style rules and `@media` blocks of `min-width` / `max-width` conditions in px, nothing more: a rule under any other
 * condition (`hover`, `pointer`, `prefers-reduced-motion`) is kept but never applies, and every other at-rule (`@font-face`,
 * `@keyframes`) is skipped. It does not weigh selectors against each other: a figure is the one the LAST rule that names exactly
 * that selector gives, in the order the files are listed. The tests say which selectors they rely on being heavy enough.
 */

export interface CssRule {
  selectors: string[];
  declarations: Record<string, string>;
  /** The window widths the rule applies to: from `minWidth` to `maxWidth`, both included. */
  minWidth: number;
  maxWidth: number;
  /** Under a condition other than a width: the rule never applies here. */
  other: boolean;
}

/** Splits at `separator`, but not inside parentheses or quotes (a `url(data:...;...)` has semicolons). */
function split(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function declarationsOf(body: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of split(body, ";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    result[part.slice(0, colon).trim()] = part.slice(colon + 1).trim().replace(/\s+/g, " ");
  }
  return result;
}

/** The index of the `}` that closes the `{` at `open`. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === "{") depth++;
    else if (text[index] === "}" && --depth === 0) return index;
  }
  throw new Error("A rule in the stylesheet is never closed.");
}

type Bounds = Pick<CssRule, "minWidth" | "maxWidth" | "other">;

function narrowed(bounds: Bounds, condition: string): Bounds {
  const next = { ...bounds };
  for (const part of condition.replace(/^@media\s*/, "").split(/\s+and\s+/)) {
    const match = /^\(\s*(min|max)-width\s*:\s*(\d+)px\s*\)$/.exec(part.trim());
    if (!match) next.other = true;
    else if (match[1] === "min") next.minWidth = Math.max(next.minWidth, Number(match[2]));
    else next.maxWidth = Math.min(next.maxWidth, Number(match[2]));
  }
  return next;
}

/** The style rules of a stylesheet, in source order, each with the window widths it applies to. */
export function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const walk = (block: string, bounds: Bounds) => {
    let from = 0;
    while (from < block.length) {
      const open = block.indexOf("{", from);
      if (open === -1) break;
      const close = closing(block, open);
      const prelude = block.slice(from, open).trim();
      const body = block.slice(open + 1, close);
      if (prelude.startsWith("@media")) walk(body, narrowed(bounds, prelude));
      else if (!prelude.startsWith("@")) {
        rules.push({ selectors: split(prelude, ",").map((selector) => selector.trim().replace(/\s+/g, " ")), declarations: declarationsOf(body), ...bounds });
      }
      from = close + 1;
    }
  };
  walk(withoutComments(css), { minWidth: 0, maxWidth: Infinity, other: false });
  return rules;
}

/** The rules that apply in a window `width` px wide. */
export function rulesAt(rules: readonly CssRule[], width: number): CssRule[] {
  return rules.filter((rule) => !rule.other && width >= rule.minWidth && width <= rule.maxWidth);
}

/** What the last rule that names exactly `selector` and sets `property` gives it in a window `width` px wide; undefined if none does. */
export function valueAt(rules: readonly CssRule[], width: number, selector: string, property: string): string | undefined {
  let found: string | undefined;
  for (const rule of rulesAt(rules, width)) {
    if (rule.selectors.includes(selector) && property in rule.declarations) found = rule.declarations[property];
  }
  return found;
}

/** A length in whole px: "240px" is 240, "0" is 0. */
export function px(value: string | undefined): number {
  const match = value === undefined ? null : /^(-?\d+(?:\.\d+)?)(?:px)?$/.exec(value.trim());
  if (!match) throw new Error(`Cannot read "${value}" as a length in px.`);
  return Number(match[1]);
}

/** The left and right of a padding or margin shorthand of one to four values. */
export function sides(value: string | undefined): { left: number; right: number } {
  const parts = (value ?? "").trim().split(/\s+/).map(px);
  const [top, right = top, , left = right] = parts;
  if (top === undefined || right === undefined || left === undefined) throw new Error(`Cannot read "${value}" as a padding.`);
  return { left, right };
}
