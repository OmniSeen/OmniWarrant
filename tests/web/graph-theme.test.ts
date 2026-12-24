import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ChainGraph, { Legend } from "../../web/src/pages/pentests/ChainGraph";
import { RELATION_COLORS, currentGraphTheme, graphThemeOf, subscribeToTheme, useGraphTheme, type GraphTheme } from "../../web/src/pages/pentests/graph-theme";
import { EXPLORE_KINDS, RELATION_KINDS, type RelationKind } from "../../web/src/pages/pentests/run-chain";
import { graph } from "../run-chain-fixture";
import { composite, contrastRatio, parseColor, relativeLuminance, themeTokens, tokenColor, withoutComments, type Rgb, type Tokens } from "./contrast";
import { fakePage, type FakeElement } from "./fake-page";

/**
 * The run's graph follows the dashboard's theme. Its colours are custom properties (run-graph-theme.css) in a light and a dark
 * set, and the two stylesheets that draw the graph (run-graph.css for the Routes view, run-chain.css for the Chain view) may use
 * nothing else: a colour written in place would stay as it is when the theme changes, which is the canvas that stayed black on
 * the light theme. What is checked here is what a person would notice: that no colour is written in place, that both themes set
 * every colour, that each text can be read on what it sits on, and that the colours a script paints are the stylesheet's. And that
 * the graph is drawn again when the theme changes while it is open: the hook is drawn into a stand-in page (fake-page.ts) whose
 * theme is changed, and the source of ChainGraph is read for the one thing that cannot be drawn without a browser, that its arrows
 * are built again when the theme changes.
 */

const webSource = join(import.meta.dir, "../../web/src");
const pentests = join(webSource, "pages/pentests");
const read = (file: string) => readFileSync(join(pentests, file), "utf8");
/** A component's source without its comments (blocks, and lines that are only a comment), so a word in a comment is not read as code. */
const codeOf = (source: string) => withoutComments(source).replace(/^[ \t]*\/\/.*$/gm, "");

/** The index where the string, template string or bracketed group that starts at `start` ends: what is inside it is not looked into. */
function endOf(text: string, start: number): number {
  const char = text[start]!;
  let at = start + 1;
  if (char === '"' || char === "'") {
    while (text[at] !== char) at += text[at] === "\\" ? 2 : 1;
    return at;
  }
  if (char === "`") {
    while (text[at] !== "`") {
      if (text[at] === "\\") at++;
      else if (text[at] === "$" && text[at + 1] === "{") at = endOf(text, at + 1);
      at++;
    }
    return at;
  }
  for (; at < text.length; at++) {
    if (`"'\`([{`.includes(text[at]!)) at = endOf(text, at);
    else if (")]}".includes(text[at]!)) return at;
  }
  throw new Error(`Nothing closes the ${char} at ${start}.`);
}

/** The calls of a hook that is given what to compute and what that depends on: the code it computes, and the names it lists. */
function hookCalls(source: string, hook: string): { body: string; dependencies: string[] }[] {
  const calls: { body: string; dependencies: string[] }[] = [];
  for (const match of source.matchAll(new RegExp(`\\b${hook}\\(`, "g"))) {
    const open = match.index + match[0].length - 1;
    const inner = source.slice(open + 1, endOf(source, open));
    // The list is the last bracketed list at the top level of the call: the call ends with it.
    let list: [number, number] | undefined;
    for (let at = 0; at < inner.length; at++) {
      if (!`"'\`([{`.includes(inner[at]!)) continue;
      const end = endOf(inner, at);
      if (inner[at] === "[") list = [at, end];
      at = end;
    }
    if (!list) continue;
    const names = inner.slice(list[0] + 1, list[1]).split(",").map(name => name.trim()).filter(Boolean);
    calls.push({ body: inner.slice(0, list[0]), dependencies: names });
  }
  return calls;
}

const appThemes = themeTokens(readFileSync(join(webSource, "styles.css"), "utf8"));
const themeCss = withoutComments(read("run-graph-theme.css"));
const GRAPH_STYLESHEETS = ["run-graph.css", "run-chain.css"] as const;
const stylesheets = Object.fromEntries(GRAPH_STYLESHEETS.map(file => [file, withoutComments(read(file))]));

/** The custom properties a rule sets, as written. */
function declared(body: string): Tokens {
  const tokens: Tokens = {};
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens[name!] = value!.trim();
  return tokens;
}

/** The two rules of the theme file: the light set (what applies unless the page is dark) and the dark set laid over it. */
function graphRules(css: string): { selectors: string[]; light: Tokens; dark: Tokens } {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: match[1]!.trim(), tokens: declared(match[2]!) }));
  const dark = rules.filter(rule => rule.selector.includes('[data-theme="dark"]'));
  const light = rules.filter(rule => !rule.selector.includes("data-theme"));
  expect(light, "one rule for the light set").toHaveLength(1);
  expect(dark, "one rule for the dark set").toHaveLength(1);
  return { selectors: [light[0]!.selector, dark[0]!.selector], light: light[0]!.tokens, dark: dark[0]!.tokens };
}

/** A component that is only the theme the hook gives it, as text. */
const ThemeProbe = () => useGraphTheme();

const rules = graphRules(themeCss);
const THEMES = ["light", "dark"] as const;
/** What a theme sets: the dashboard's tokens, with the graph's laid over them (the graph's may point at the dashboard's). */
const tokensOf = (theme: GraphTheme): Tokens => ({ ...appThemes[theme], ...(theme === "light" ? rules.light : { ...rules.light, ...rules.dark }) });

const white: Rgb = { r: 255, g: 255, b: 255 };
const colorOf = (theme: GraphTheme, name: string): Rgb => composite(tokenColor(tokensOf(theme), name), white);
const ratio = (theme: GraphTheme, text: string, surface: string) => contrastRatio(colorOf(theme, text), colorOf(theme, surface));
const round = (value: number) => Math.round(value * 100) / 100;

/** The text colours of the graph, and every surface each is drawn on (run-graph.css, run-chain.css). */
const TEXT_ON: readonly (readonly [text: string, surfaces: readonly string[]])[] = [
  ["--rg-fg", ["--rg-node", "--rg-node-strong", "--rg-tested-bg", "--rg-hot-bg", "--rg-claimed-bg"]],
  ["--rg-code", ["--rg-node", "--rg-node-strong", "--rg-tested-bg", "--rg-hot-bg", "--rg-claimed-bg"]],
  ["--rg-muted", ["--rg-node", "--rg-node-strong", "--rg-tested-bg", "--rg-hot-bg", "--rg-claimed-bg"]],
  ["--rg-warn", ["--rg-node", "--rg-node-strong", "--rg-claimed-bg"]],
  ["--rg-hot-fg", ["--rg-hot-bg"]],
  ["--rg-tag-fg", ["--rg-tag-bg"]],
  ["--rg-scope-fg", ["--rg-scope-bg"]],
  ["--rg-gate-fg", ["--rg-gate-bg"]],
  // The state words of a card: green when a step is done, and the colour of its kind when an assignment is claimed.
  ["--success", ["--rg-node"]],
  ["--danger", ["--rg-node"]],
  ["--rg-k-intent", ["--rg-claimed-bg"]],
  // The words of a severity on a finding's card.
  ["--critical-fg", ["--rg-node"]],
  ["--high-fg", ["--rg-node"]],
  ["--medium-fg", ["--rg-node"]],
  ["--low-fg", ["--rg-node"]],
];
const KIND_COLORS = ["goal", "asset", "intent", "fact", "suspect", "finding", "chain", "step", "group"].map(kind => `--rg-k-${kind}`);
/** The colour of each relation's arrow is the colour of the kind of node it leads to; "has" is the quiet structure. */
const RELATION_KIND_TOKEN: Readonly<Record<Exclude<RelationKind, "has">, string>> = {
  targets: "--rg-k-intent", on: "--rg-k-asset", derived_from: "--rg-k-fact", unlocks: "--rg-k-chain", leaked_by: "--rg-k-suspect",
};

describe("the stylesheets of the graph write no colour in place", () => {
  for (const file of GRAPH_STYLESHEETS) {
    test(`${file} uses custom properties for every colour`, () => {
      const css = stylesheets[file]!;
      expect(css.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\(/g) ?? [], "colours written in place").toEqual([]);
      expect(css.match(/(?<![\w-])(?:black|white|gr[ae]y|red|green|blue|orange|yellow|purple)(?![\w-])/g) ?? [], "named colours").toEqual([]);
    });
  }

  test("the components paint no colour of their own either, and the canvas is not forced dark", () => {
    for (const file of ["RunGraph.tsx", "ChainGraph.tsx"]) {
      const source = withoutComments(read(file));
      expect(source.match(/["'`]#[0-9a-fA-F]{3,8}["'`]/g) ?? [], `${file}: colours written in place`).toEqual([]);
      expect(source, file).not.toMatch(/forceColorMode\s*=\s*["']dark["']/);
      expect(source, file).toMatch(/forceColorMode=\{theme\}/);
    }
  });

  test("every custom property they use is set: by the graph's theme, by the dashboard's, or by the stylesheet itself", () => {
    for (const file of GRAPH_STYLESHEETS) {
      const css = stylesheets[file]!;
      const own = new Set(Object.keys(declared(css)));
      const used = new Set([...css.matchAll(/var\(\s*(--[\w-]+)/g)].map(match => match[1]!));
      expect(used.size, `${file} uses custom properties`).toBeGreaterThan(5);
      for (const name of used) {
        if (name.startsWith("--rg-")) {
          expect(rules.light[name], `${file}: ${name} in the light set`).toBeDefined();
          expect(rules.dark[name], `${file}: ${name} in the dark set`).toBeDefined();
        } else if (!own.has(name)) {
          expect(appThemes.light[name], `${file}: ${name} in the dashboard's light theme`).toBeDefined();
          expect(appThemes.dark[name], `${file}: ${name} in the dashboard's dark theme`).toBeDefined();
        }
      }
    }
  });

  test("and every colour the theme sets is used, so none is left behind when a rule stops using it", () => {
    const used = new Set(GRAPH_STYLESHEETS.flatMap(file => [...stylesheets[file]!.matchAll(/var\(\s*(--rg-[\w-]+)/g)].map(match => match[1]!)));
    expect(Object.keys(rules.light).filter(name => !used.has(name))).toEqual([]);
  });
});

describe("the theme of the graph", () => {
  test("sets the same colours in the light and the dark theme, on the wrapper of both views", () => {
    expect(Object.keys(rules.dark).sort()).toEqual(Object.keys(rules.light).sort());
    expect(Object.keys(rules.light).length).toBeGreaterThan(40);
    const [light, dark] = rules.selectors;
    expect(light!.split(",").map(part => part.trim())).toEqual([".rg-wrap", ".rc-wrap"]);
    expect(dark!.split(",").map(part => part.trim())).toEqual([':root[data-theme="dark"] .rg-wrap', ':root[data-theme="dark"] .rc-wrap']);
  });

  test("is light on the light theme and dark on the dark one, canvas and nodes alike", () => {
    // The bug: a canvas that stays black while the rest of the page is light.
    const lightLuminance = (name: string) => relativeLuminance(colorOf("light", name));
    const darkLuminance = (name: string) => relativeLuminance(colorOf("dark", name));
    for (const name of ["--rg-canvas", "--rg-node", "--rg-node-strong", "--rg-minimap", "--rg-tested-bg", "--rg-hot-bg", "--rg-claimed-bg", "--rg-ctl-bg"]) {
      expect(lightLuminance(name), `light ${name}`).toBeGreaterThan(0.7);
      expect(darkLuminance(name), `dark ${name}`).toBeLessThan(0.06);
    }
    expect(darkLuminance("--rg-canvas")).toBe(0);
    // The words are the other way round.
    for (const name of ["--rg-fg", "--rg-code", "--rg-muted"]) {
      expect(lightLuminance(name), `light ${name}`).toBeLessThan(0.2);
      expect(darkLuminance(name), `dark ${name}`).toBeGreaterThan(0.2);
    }
  });

  test("keeps the dark theme as it was drawn before it had a light one", () => {
    const dark = { ...rules.light, ...rules.dark };
    // The values the stylesheets wrote in place when the canvas was always dark.
    expect(dark).toMatchObject({
      "--rg-canvas": "#000000", "--rg-node": "#0d0d0d", "--rg-node-strong": "#111111", "--rg-line": "#2a2a2a", "--rg-line-strong": "#3a3a3a",
      "--rg-fg": "#eeeeee", "--rg-code": "#cccccc", "--rg-muted": "#888888", "--rg-tested-bg": "#07121d", "--rg-hot-fg": "#7cc0ff",
      "--rg-edge": "#2b2b2b", "--rg-minimap": "#0a0a0a", "--rg-untested-opacity": ".6",
    });
  });

  for (const theme of THEMES) {
    describe(`${theme} theme`, () => {
      test("every text reaches 4.5:1 on every surface it is drawn on", () => {
        const faint: string[] = [];
        let checked = 0;
        for (const [text, surfaces] of TEXT_ON) {
          for (const surface of surfaces) {
            checked++;
            const found = ratio(theme, text, surface);
            if (found < 4.5) faint.push(`${text} on ${surface}: ${round(found)}:1`);
          }
        }
        expect(checked).toBe(TEXT_ON.reduce((sum, [, surfaces]) => sum + surfaces.length, 0));
        expect(faint).toEqual([]);
      });

      test("every kind of node can be told from the node it is drawn on, and from the page around the legend", () => {
        const weak: string[] = [];
        for (const name of [...KIND_COLORS, "--rg-k-quiet"]) {
          const found = ratio(theme, name, "--rg-node");
          if (found < 3) weak.push(`${name} on a node: ${round(found)}:1`);
        }
        for (const name of KIND_COLORS) {
          for (const surface of ["--bg", "--panel"]) {
            const found = ratio(theme, name, surface);
            if (found < 3) weak.push(`${name} on ${surface}: ${round(found)}:1`);
          }
        }
        expect(weak).toEqual([]);
      });

      test("the arrows of the chain can be seen on the canvas, and in the legend on the page", () => {
        const weak: string[] = [];
        for (const kind of RELATION_KINDS) {
          const color = composite(parseColor(RELATION_COLORS[theme][kind]), white);
          // "has" is the structure every card hangs on: it is meant to stay quiet, so that the arrows that say something stand out.
          const least = kind === "has" ? 2 : 3;
          for (const surface of ["--rg-canvas", "--bg"]) {
            const found = contrastRatio(color, colorOf(theme, surface));
            if (found < least) weak.push(`${kind} on ${surface}: ${round(found)}:1`);
          }
        }
        expect(weak).toEqual([]);
      });

      test("the arrows of the chain have the colour of what they lead to, as the stylesheet draws that", () => {
        for (const [kind, token] of Object.entries(RELATION_KIND_TOKEN)) {
          const color = colorOf(theme, token);
          const hex = `#${[color.r, color.g, color.b].map(channel => channel.toString(16).padStart(2, "0")).join("")}`;
          expect(RELATION_COLORS[theme][kind as RelationKind], `${theme} ${kind}`).toBe(hex);
        }
      });

      test("an untested route is faded, but not so far that its name cannot be read", () => {
        const opacity = Number(tokensOf(theme)["--rg-untested-opacity"]);
        expect(opacity).toBeGreaterThan(0.5);
        expect(opacity).toBeLessThan(1);
        // What is seen is the route laid over the canvas at that opacity.
        const canvas = colorOf(theme, "--rg-canvas");
        const faded = (name: string) => composite({ ...tokenColor(tokensOf(theme), name), a: opacity }, canvas);
        const surface = composite({ ...tokenColor(tokensOf(theme), "--rg-node"), a: opacity }, canvas);
        expect(contrastRatio(faded("--rg-code"), surface)).toBeGreaterThanOrEqual(theme === "light" ? 4.5 : 3.5);
      });
    });
  }
});

describe("the theme the graph is drawn in", () => {
  test("is dark only when the page says dark, as styles.css has it", () => {
    expect(graphThemeOf("dark")).toBe("dark");
    expect(graphThemeOf("light")).toBe("light");
    // A page that has not set a theme is light, as is one that has set something this version does not know.
    expect(graphThemeOf(undefined)).toBe("light");
    expect(graphThemeOf(null)).toBe("light");
    expect(graphThemeOf("")).toBe("light");
    expect(graphThemeOf("system")).toBe("light");
  });

  test("has a colour for every relation, in both themes, and the themes differ", () => {
    for (const theme of THEMES) {
      expect(Object.keys(RELATION_COLORS[theme]).sort()).toEqual([...RELATION_KINDS].sort());
      for (const color of Object.values(RELATION_COLORS[theme])) expect(color).toMatch(/^#[0-9a-f]{6}$/);
    }
    for (const kind of RELATION_KINDS) expect(RELATION_COLORS.light[kind], kind).not.toBe(RELATION_COLORS.dark[kind]);
  });

  test("is not drawn dark on the light theme: the markup says light, and its arrows are the light ones", () => {
    // Rendered to markup there is no page, so it is the light theme; before this the canvas was forced dark whatever the page was.
    const html = renderToStaticMarkup(createElement(ChainGraph, { graph, live: true, lineage: "", onLineage: () => {}, lead: null, pentestId: "pen", runId: "run" }));
    expect(html).toContain('class="react-flow light"');
    expect(html).not.toContain('class="react-flow dark"');
    expect(html).toContain(`style="background:${RELATION_COLORS.light.on}"`);
    expect(html).not.toContain(RELATION_COLORS.dark.on);
  });

  describe("follows the page", () => {
    let page: ReturnType<typeof fakePage> | undefined;
    afterEach(() => { page?.restore(); page = undefined; });

    test("reads the attribute the dashboard sets on the page, each time it is asked", () => {
      page = fakePage("dark");
      expect(currentGraphTheme()).toBe("dark");
      page.root.dataset.theme = "light";
      expect(currentGraphTheme()).toBe("light");
      page.root.dataset.theme = undefined;
      expect(currentGraphTheme()).toBe("light");
    });

    test("is told when that attribute changes, and only that one, and stops when asked", () => {
      page = fakePage("light");
      let told = 0;
      const stop = subscribeToTheme(() => { told++; });
      expect(page.watching).toHaveLength(1);
      expect(page.watching[0]!.target).toBe(page.root);
      expect(page.watching[0]!.options).toEqual({ attributes: true, attributeFilter: ["data-theme"] });
      page.watching[0]!.notify();
      expect(told).toBe(1);
      stop();
      expect(page.watching[0]!.disconnected).toBe(true);
    });

    test("does nothing, and fails nothing, where there is no page", () => {
      page = fakePage(undefined);
      Reflect.set(globalThis, "document", undefined);
      expect(currentGraphTheme()).toBe("light");
      expect(() => subscribeToTheme(() => {})()).not.toThrow();
    });

    // What a person sees: the dashboard changes its theme while a graph is open, and the graph is drawn again in the new one.
    describe("and a graph that is open is drawn again when the theme changes", () => {
      /** The colour each arrow of a legend is drawn in. */
      const arrows = (drawn: FakeElement) => drawn.find(element => element.getAttribute("class") === "rc-arrow").map(arrow => arrow.style.background);

      test("the hook gives the theme the page is in, then the one it changes to, and back", async () => {
        page = fakePage("light");
        const drawn = await page.mount(createElement(ThemeProbe));
        expect(drawn.textContent).toBe("light");
        page.setTheme("dark");
        expect(drawn.textContent).toBe("dark");
        page.setTheme("light");
        expect(drawn.textContent).toBe("light");
        // A theme this version does not know is the light one, as in styles.css.
        page.setTheme("dark");
        page.setTheme("system");
        expect(drawn.textContent).toBe("light");
      });

      test("the hook starts in the dark theme when the page already is", async () => {
        page = fakePage("dark");
        expect((await page.mount(createElement(ThemeProbe))).textContent).toBe("dark");
      });

      test("the hook watches the page's theme attribute while it is drawn, once, and stops when it is not drawn", async () => {
        page = fakePage("light");
        await page.mount(createElement(ThemeProbe));
        expect(page.watching).toHaveLength(1);
        expect(page.watching[0]!.target).toBe(page.root);
        expect(page.watching[0]!.options).toEqual({ attributes: true, attributeFilter: ["data-theme"] });
        expect(page.watching[0]!.disconnected).toBe(false);
        page.unmount();
        expect(page.watching[0]!.disconnected).toBe(true);
      });

      test("the legend of the chain draws each arrow in the colour of the theme, and in the other one when it changes", async () => {
        page = fakePage("light");
        const counts = Object.fromEntries(EXPLORE_KINDS.map(kind => [kind, kind === "asset" ? 2 : 0])) as Record<(typeof EXPLORE_KINDS)[number], number>;
        const drawn = await page.mount(createElement(Legend, { counts, relations: RELATION_KINDS, grouped: false }));
        const colours = (theme: GraphTheme) => RELATION_KINDS.map(kind => RELATION_COLORS[theme][kind]);
        expect(arrows(drawn)).toEqual(colours("light"));
        page.setTheme("dark");
        expect(arrows(drawn)).toEqual(colours("dark"));
        page.setTheme("light");
        expect(arrows(drawn)).toEqual(colours("light"));
      });
    });
  });

  describe("and the graph itself is told the theme, and builds its arrows from it again when it changes", () => {
    // react-flow cannot be drawn without a browser, so what keeps the arrows in step with the theme is read from the source: the
    // theme is what the hook gives, and it is among what the arrows are built from (a list of what a memo is built from that
    // misses it keeps the arrows, and their heads, in the colour of the theme the graph was opened in).
    const components = ["ChainGraph.tsx", "RunGraph.tsx"] as const;

    for (const file of components) {
      test(`${file} takes the theme from the hook, not from a value of its own`, () => {
        expect(codeOf(read(file))).toMatch(/\bconst theme = useGraphTheme\(\);/);
      });
    }

    test("ChainGraph.tsx builds the arrows (their colour, head and words) from the theme, so it lists the theme as what they depend on", () => {
      const memos = hookCalls(codeOf(read("ChainGraph.tsx")), "useMemo");
      expect(memos.length, "the memos that were found").toBeGreaterThan(5);
      const arrowMemos = memos.filter(memo => memo.body.includes("RELATION_COLORS[theme]"));
      expect(arrowMemos, "the memo that builds the arrows").toHaveLength(1);
      expect(arrowMemos[0]!.dependencies).toContain("theme");
      // Whatever else is built from the theme in this component is built again when it changes.
      for (const memo of memos) if (/\btheme\b/.test(memo.body)) expect(memo.dependencies, memo.body.slice(0, 60)).toContain("theme");
    });

    test("the way the dependencies are read finds a theme that is missing", () => {
      const missing = "const flow = useMemo(() => { const color = RELATION_COLORS[theme][kind]; return color; }, [view, lit]);";
      const listed = "const flow = useMemo(() => ({ color: RELATION_COLORS[theme][kind], a: [1, 2], b: `${x}` }), [view, lit, theme]);";
      expect(hookCalls(missing, "useMemo")[0]!.dependencies).toEqual(["view", "lit"]);
      expect(hookCalls(listed, "useMemo")[0]!.dependencies).toEqual(["view", "lit", "theme"]);
      expect(hookCalls(listed, "useMemo")[0]!.body).toContain("RELATION_COLORS[theme]");
    });
  });
});
