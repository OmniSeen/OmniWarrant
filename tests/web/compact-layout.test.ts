import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRules, px, rulesAt, sides, valueAt, type CssRule } from "./css-rules";

/**
 * web/src/compact-layout.css holds the figures that make the run header, the scans table, a run's Assignments and its Trace
 * fit a 1024px window (U6). A browser draws them; these tests do the sum the browser does, from the stylesheets' own figures,
 * so that a change to a column width, a gap or the sidebar that brings the cut-off back fails here.
 */

const webSource = join(import.meta.dir, "../../web/src");
const read = (file: string) => readFileSync(join(webSource, file), "utf8");

/** The rules as the browser loads them: the pages' stylesheets, then the shell's (styles.css), then the compact one, as main.tsx orders them. */
const base: CssRule[] = [...parseRules(read("pages/findings.css")), ...parseRules(read("pages/pentests/pentests.css")), ...parseRules(read("styles.css"))];
const compact = parseRules(read("compact-layout.css"));
const all = [...base, ...compact];

/** A figure as the compact stylesheet sets it where it does, otherwise as the others do. `names` are the compact rule's selector, then the one it overrides. */
function figure(width: number, property: string, ...names: [string, string?]): string | undefined {
  const [heavier, lighter] = names;
  return valueAt(compact, width, heavier, property) ?? (lighter ? valueAt(base, width, lighter, property) : undefined);
}

/** What a vertical scrollbar takes from a scrolling area (the widest classic scrollbars; overlay ones take nothing). */
const SCROLLBAR = 15;
/** The main panel's border, on each side. */
const PANEL_BORDER = 1;

/** The width of the page inside the main panel, in a window `width` px wide: the window less the sidebar, the frame's right padding and the panel's border. */
function pageWidth(width: number): number {
  const sidebar = px(valueAt(all, width, ".sidebar", "width"));
  const frame = sides(valueAt(all, width, ".main-frame", "padding")).right;
  return width - sidebar - frame - 2 * PANEL_BORDER;
}

/** The width of a bordered table card (1px each side) inside a page area that scrolls with padding `padding`, less its scrollbar. */
const cardRoom = (width: number, padding: { left: number; right: number }) => pageWidth(width) - padding.left - padding.right - 2 - SCROLLBAR;

describe("the reader of stylesheets these tests use", () => {
  const css = `
    /* a comment { with: braces } */
    .a, .b .c { width: 10px; background: url("data:image/png;base64,AAAA"); }
    @media (max-width: 800px) { .a { width: 20px } }
    @media (min-width: 500px) and (max-width: 900px) { .a { width: 30px; } .d { flex: 1 1 100%; } }
    @media (hover: hover) { .a { width: 40px } }
    @font-face { font-family: X; src: url(x.woff2); }
    @keyframes spin { from { opacity: 0 } to { opacity: 1 } }
    .a { height: 5px }
  `;
  const rules = parseRules(css);

  test("gives the figure the last rule that names the selector gives, for the window width asked", () => {
    expect(valueAt(rules, 1000, ".a", "width")).toBe("10px");
    expect(valueAt(rules, 700, ".a", "width")).toBe("30px");
    expect(valueAt(rules, 400, ".a", "width")).toBe("20px");
    expect(valueAt(rules, 500, ".a", "width")).toBe("30px");
    expect(valueAt(rules, 901, ".a", "width")).toBe("10px");
    expect(valueAt(rules, 1000, ".b .c", "width")).toBe("10px");
    expect(valueAt(rules, 700, ".d", "flex")).toBe("1 1 100%");
    expect(valueAt(rules, 1000, ".d", "flex")).toBeUndefined();
    expect(valueAt(rules, 1000, ".a", "height")).toBe("5px");
  });

  test("keeps a rule under any other condition out of every width, and skips what is not a style rule", () => {
    expect(rules.some((rule) => rule.other && rule.selectors.includes(".a"))).toBe(true);
    expect(rulesAt(rules, 600).some((rule) => rule.declarations.width === "40px")).toBe(false);
    expect(rules.some((rule) => rule.selectors.some((selector) => selector.startsWith("@") || selector === "from"))).toBe(false);
  });

  test("keeps a semicolon inside a url, and reads lengths and paddings", () => {
    expect(valueAt(rules, 1000, ".a", "background")).toBe('url("data:image/png;base64,AAAA")');
    expect(px("240px")).toBe(240);
    expect(px("0")).toBe(0);
    expect(() => px("calc(100% - 64px)")).toThrow();
    expect(sides("8px 8px 8px 0")).toEqual({ left: 0, right: 8 });
    expect(sides("24px 32px 48px")).toEqual({ left: 32, right: 32 });
    expect(sides("6px 16px")).toEqual({ left: 16, right: 16 });
    expect(sides("12px")).toEqual({ left: 12, right: 12 });
  });
});

describe("the compact stylesheet", () => {
  test("is loaded after the shell's and the pages' stylesheets, so that it wins over them at equal weight", () => {
    const main = read("main.tsx");
    const at = (needle: string) => {
      const index = main.indexOf(needle);
      expect(index, needle).toBeGreaterThan(-1);
      return index;
    };
    // The app's pages (and their stylesheets) are loaded by the first import; the shell's and the controls' follow it.
    expect(at('import "./compact-layout.css"')).toBeGreaterThan(at('import { App } from "./App"'));
    expect(at('import "./compact-layout.css"')).toBeGreaterThan(at('import "./styles.css"'));
    expect(at('import "./compact-layout.css"')).toBeGreaterThan(at('import "./components/controls/controls.css"'));
    // The phone layout comes after it, so that on a phone it wins over this one.
    expect(at('import "./mobile.css"')).toBeGreaterThan(at('import "./compact-layout.css"'));
  });

  test("depends on window width alone: no rule under another condition, and none sets display on what the narrow-screen rules hide", () => {
    expect(compact.length).toBeGreaterThan(0);
    expect(compact.filter((rule) => rule.other)).toEqual([]);
    // styles.css hides the details line in a narrow window with `display: none`; a `display` here would show it again.
    expect(compact.filter((rule) => rule.selectors.some((selector) => selector.startsWith(".scan-bar-meta")) && "display" in rule.declarations)).toEqual([]);
  });

  test("leaves a wide window as it was: nothing for the table, the assignments or the trace applies past the widths the figures below prove", () => {
    for (const width of [1400, 1600, 1920]) {
      const applying = rulesAt(compact, width).flatMap((rule) => rule.selectors);
      expect(applying.filter((selector) => /scans-table|run-assignments|run-trace/.test(selector)), `${width}px`).toEqual([]);
    }
  });
});

describe("the header of a scan, a pentest or a run", () => {
  test("lets the buttons drop under the title instead of squeezing the details line until it is cut off", () => {
    for (const width of [800, 1024, 1920]) {
      expect(valueAt(compact, width, ".scan-bar", "flex-wrap"), `${width}px`).toBe("wrap");
    }
    // The title block never shrinks below its basis, because the line wraps first; the basis is wide enough for a status, a model, a provider and a cost.
    const basis = /^\d+ \d+ (\d+)px$/.exec(valueAt(compact, 1024, ".scan-bar-main", "flex") ?? "");
    expect(basis).not.toBeNull();
    expect(Number(basis![1])).toBeGreaterThanOrEqual(320);
    expect(valueAt(compact, 1024, ".scan-bar > .actions", "flex-wrap")).toBe("wrap");
  });

  test("wraps the details line between its items, and no longer hides what does not fit", () => {
    expect(valueAt(compact, 1024, ".scan-bar-meta", "flex-wrap")).toBe("wrap");
    expect(valueAt(compact, 1024, ".scan-bar-meta", "overflow")).toBe("visible");
    // Before: one line, clipped at the edge, which is how "Demo provider" read "Dem…".
    expect(valueAt(base, 1024, ".scan-bar-meta", "overflow")).toBe("hidden");
    expect(valueAt(base, 1024, ".scan-bar-meta", "flex-wrap")).toBeUndefined();
  });

  /** The rules, in either stylesheet, that name an item of the details line or something inside one (the model's provider and name in a scan's). */
  const insideMeta = (rule: CssRule) => rule.selectors.some((selector) => /^\.scan-bar-meta\s|^\.fact-provider\b/.test(selector));

  test("an item longer than the line wraps inside its own box, since nothing clips it any more", () => {
    // styles.css keeps the line on one line, and every item inherits that. With the clipping gone, such an item (a retest's finding
    // title of a hundred characters, a long model name) would run over the buttons or out of the page.
    expect(valueAt(base, 1024, ".scan-bar-meta", "white-space")).toBe("nowrap");
    expect(valueAt(compact, 1024, ".scan-bar-meta", "white-space")).toBe("normal");
    expect(valueAt(compact, 1024, ".scan-bar-meta", "overflow-wrap")).toBe("anywhere");
    // An item is no wider than the line and may be narrower than its text.
    expect(valueAt(compact, 1024, ".scan-bar-meta > *", "max-width")).toBe("100%");
    expect(valueAt(compact, 1024, ".scan-bar-meta > *", "min-width")).toBe("0");
    // Nothing in the line puts the single line back: no rule for an item or for what is inside one sets `nowrap`, or clips, in the compact window.
    for (const rule of rulesAt(all, 1024).filter(insideMeta)) {
      expect(rule.declarations["white-space"] ?? "normal", rule.selectors.join(", ")).not.toMatch(/nowrap|pre/);
      expect(rule.declarations["text-overflow"], rule.selectors.join(", ")).toBeUndefined();
      expect(rule.declarations.overflow ?? "visible", rule.selectors.join(", ")).toBe("visible");
    }
  });

  test("lets the model's name inside a scan's provider cell shrink and wrap, and keeps the provider's mark whole", () => {
    // The name is a `code` inside `.fact-provider`, not a child of the line, so the rule for the line's children never reaches it.
    expect(valueAt(compact, 1024, ".scan-bar-meta .fact-provider code", "min-width")).toBe("0");
    expect(valueAt(compact, 1024, ".scan-bar-meta .fact-provider > svg", "flex-shrink")).toBe("0");
    const detail = read("pages/ScanDetail.tsx");
    const meta = detail.slice(detail.indexOf('<span className="scan-bar-meta">'));
    const provider = meta.slice(meta.indexOf('<span className="fact-provider">'));
    expect(provider.slice(0, provider.indexOf("</span>"))).toContain("<code>{scan.model}</code>");
  });

  test("the retest's title and a run's model are items of the line itself, which the rule for its children reaches", () => {
    const page = read("pages/pentests/PentestRunPage.tsx");
    const meta = page.slice(page.indexOf('<span className="scan-bar-meta">'));
    expect(meta.slice(0, meta.indexOf("</span>\n          <BudgetGauges"))).toMatch(/<span title=\{t\("[^"]*"\)\}>\{t\("Retest: \{title\}", \{ title: run\.retest\.title \}\)\}<\/span>/);
    expect(meta).toContain("<code>{run.model}</code>");
  });
});

describe("the scans table", () => {
  /** The table's room in a window `width` px wide: its card is the page less 32px each side (styles.css), and its scrollbar takes its share. */
  function tableRoom(width: number): number {
    const margin = /^calc\(100% - (\d+)px\)$/.exec(valueAt(all, width, ".table-scroll", "width") ?? "");
    expect(margin, "the table's width").not.toBeNull();
    return pageWidth(width) - Number(margin![1]) - 2 - SCROLLBAR;
  }
  /** The columns other than Project: Scan, Provider, Status, Findings and Started. */
  const columns = (width: number) => [1, 3, 4, 5, 6].map((index) => px(figure(width, "width", `.scans-table th:nth-child(${index})`, `.scans-table th:nth-child(${index})`)));
  /** The least a project name and its path may have. */
  const PROJECT_MINIMUM = 100;

  test("before: the table needed more than a 1024px window offers, so its Findings column was cut off", () => {
    expect(px(valueAt(base, 1024, ".scans-table", "min-width"))).toBeGreaterThan(tableRoom(1024));
  });

  test("after: the table and its columns fit a 1024px window, with room left for the scrollbar of a long list", () => {
    const minimum = px(valueAt(all, 1024, ".scans-table", "min-width"));
    expect(minimum).toBeLessThanOrEqual(tableRoom(1024));
    const fixed = columns(1024).reduce((sum, value) => sum + value, 0);
    expect(columns(1024).every((value) => value > 0)).toBe(true);
    expect(fixed + PROJECT_MINIMUM).toBeLessThanOrEqual(minimum);
  });

  /**
   * The least each column may be, its 12px left padding included, for what it holds. A column that folds its content into a second
   * line still needs the widest thing that cannot be folded; the figures use 7px for a character of the table's 13px text and 6.6px for
   * its 12px text (badges, dates).
   */
  const FLOORS: { name: string; index: number; floor: number }[] = [
    // "#9999".
    { name: "Scan", index: 1, floor: 50 },
    // The provider's mark (14px), its gap (10px) and a name such as "Claude Code"; the model's name under it is cut with an ellipsis.
    { name: "Provider", index: 3, floor: 120 },
    // One badge, "Completed": its padding, marker, gap and nine characters of 12px text. The time it took folds under it.
    { name: "Status", index: 4, floor: 112 },
    // One severity with its count, "999 Critical": the square (8px), its gap (6px) and twelve characters. The others fold under it.
    { name: "Findings", index: 5, floor: 120 },
    // "29d ago" on one line; a date such as "Sep 30, 2026" is two words a line.
    { name: "Started", index: 6, floor: 80 },
  ];

  test("gives each column the least its content needs, in every window the compact table is used", () => {
    // The widest of the compact range, the narrowest above the phone layout, and 1024px between them.
    for (const width of [721, 1024, 1320]) {
      for (const { name, index, floor } of FLOORS) {
        const column = px(figure(width, "width", `.scans-table th:nth-child(${index})`, `.scans-table th:nth-child(${index})`));
        expect(column, `${name} at ${width}px`).toBeGreaterThanOrEqual(floor);
      }
    }
  });

  test("the floors are sums of what the columns hold and still leave the table room to give Project its minimum", () => {
    const floors = FLOORS.reduce((sum, column) => sum + column.floor, 0);
    expect(floors + PROJECT_MINIMUM).toBeLessThanOrEqual(px(valueAt(all, 1024, ".scans-table", "min-width")));
    expect(floors + PROJECT_MINIMUM).toBeLessThanOrEqual(tableRoom(1024));
    // Every column of the table has a floor, but Project, which takes what is left.
    expect(FLOORS.map((column) => column.index).sort()).toEqual([1, 3, 4, 5, 6]);
  });

  test("still scrolls as a whole, not column by column, in a window too narrow for it", () => {
    expect(px(valueAt(all, 800, ".scans-table", "min-width"))).toBeGreaterThan(tableRoom(800));
    expect(valueAt(base, 800, ".table-scroll", "overflow")).toBe("auto");
  });

  test("leaves the phone layout alone, where each row is a card", () => {
    for (const width of [375, 720]) {
      const applying = rulesAt(compact, width).flatMap((rule) => rule.selectors);
      expect(applying.filter((selector) => selector.includes("scans-table")), `${width}px`).toEqual([]);
    }
  });

  test("folds what does not fit a column into a second line: the state and its time, and the severities", () => {
    expect(valueAt(compact, 1024, ".scans-table .scan-status", "flex-wrap")).toBe("wrap");
    expect(valueAt(compact, 1024, ".scans-table .severity-summary", "flex-wrap")).toBe("wrap");
  });

  test("is left as it was in a window wide enough for it, up to the first width its own minimum fits", () => {
    const first = (rule: CssRule) => rule.selectors.includes(".scans-table") && rule.maxWidth !== Infinity;
    const breakpoint = compact.find(first)!.maxWidth;
    expect(breakpoint).toBeGreaterThan(1024);
    for (const width of [breakpoint + 1, 1440, 1920]) {
      expect(valueAt(compact, width, ".scans-table", "min-width"), `${width}px`).toBeUndefined();
      expect(px(valueAt(base, width, ".scans-table", "min-width")), `${width}px`).toBeLessThanOrEqual(tableRoom(width));
    }
  });
});

describe("a run's Assignments", () => {
  /** The least of its row an assignment's name should have to be read at all. */
  const NAME_WANTED = 200;
  const room = (width: number) => cardRoom(width, sides(valueAt(all, width, ".pentest-scroll", "padding")));
  /** The gap between cells, across: a single value is both, two are row then column. */
  const columnGap = (value: string | undefined) => px((value ?? "0").split(" ").at(-1));
  const folded = (width: number) => (valueAt(compact, width, ".run-assignments .run-col-target", "flex") ?? "").endsWith("100%");

  /** What the cells of a row take on its first line, with the compact stylesheet or without it, and so what is left for the assignment's name. */
  function nameRoom(width: number, withCompact: boolean): { name: number; line: number } {
    const get = (property: string, heavier: string, lighter: string) => (withCompact ? valueAt(compact, width, heavier, property) : undefined) ?? valueAt(base, width, lighter, property);
    const target = withCompact && folded(width) ? 0 : px(get("width", ".run-assignments .run-col-target", ".run-col-target"));
    const cells = [
      px(valueAt(base, width, ".run-icon", "width")),
      px(get("width", ".run-assignments .run-col-tool", ".run-col-tool")),
      target,
      px(get("width", ".run-assignments .run-col-num", ".run-col-num")),
      // The spend cell has both classes: the rule for the spend is the later, so its width is the one that holds.
      px(get("width", ".run-assignments .run-col-spend", ".run-col-spend")),
      px(get("width", ".run-assignments .run-col-num", ".run-col-num")),
    ];
    // The name's cell is one more; the gaps lie between the cells that are there.
    const items = cells.filter((value) => value > 0).length + 1;
    const gap = columnGap(get("gap", ".run-assignments .run-row", ".run-row"));
    const padding = sides(get("padding", ".run-assignments .run-row", ".run-row"));
    const line = cells.reduce((sum, value) => sum + value, 0) + (items - 1) * gap + padding.left + padding.right;
    return { name: room(width) - line, line };
  }

  test("before: the cells left no room for the name at 1024px, which is why the headings overlapped", () => {
    expect(nameRoom(1024, false).name).toBeLessThan(0);
  });

  test("after: with the target folded under the name, the name has more than it needs at 1024px", () => {
    expect(folded(1024)).toBe(true);
    expect(nameRoom(1024, true).name).toBeGreaterThanOrEqual(NAME_WANTED);
  });

  test("keeps the cells on one line down to 901px, where the existing narrow rule drops tool and target", () => {
    const minimum = px(valueAt(compact, 901, ".run-assignments .run-grow", "min-width"));
    expect(minimum).toBeGreaterThan(0);
    expect(nameRoom(901, true).name).toBeGreaterThanOrEqual(minimum);
    // The narrow rule that hides the tool and the target starts at 900px, so a heading does not lose its column below this.
    expect(valueAt(base, 900, ".run-col-target", "display")).toBe("none");
    expect(valueAt(base, 901, ".run-col-target", "display")).toBeUndefined();
  });

  test("is left as it was in a window wide enough for the name to have its room anyway", () => {
    const breakpoint = compact.find((rule) => rule.selectors.includes(".run-assignments .run-col-target") && rule.maxWidth !== Infinity)!.maxWidth;
    for (const width of [breakpoint + 1, 1600]) {
      expect(folded(width), `${width}px`).toBe(false);
      expect(valueAt(compact, width, ".run-assignments .run-row", "flex-wrap"), `${width}px`).toBeUndefined();
      expect(nameRoom(width, false).name, `${width}px`).toBeGreaterThanOrEqual(NAME_WANTED);
    }
  });

  test("puts the target on a line of its own under the name, with no heading of its own and no line where there is no target", () => {
    expect(valueAt(compact, 1024, ".run-assignments .run-row", "flex-wrap")).toBe("wrap");
    expect(valueAt(compact, 1024, ".run-assignments .run-col-target", "flex")).toBe("1 1 100%");
    // After every cell of the first line, whatever order the markup lists them in.
    expect(Number(valueAt(compact, 1024, ".run-assignments .run-col-target", "order"))).toBeGreaterThan(0);
    expect(valueAt(compact, 1024, ".run-assignments .run-head .run-col-target", "display")).toBe("none");
    expect(valueAt(compact, 1024, ".run-assignments .run-col-target.is-empty", "display")).toBe("none");
  });

  test("lets a count of tokens break over two lines instead of running into the duration", () => {
    expect(valueAt(compact, 1024, ".run-assignments .run-col-spend", "white-space")).toBe("normal");
    expect(valueAt(compact, 1024, ".run-assignments .run-col-spend", "overflow-wrap")).toBe("anywhere");
  });

  test("the markup carries the classes the rules look for", () => {
    const page = read("pages/pentests/PentestRunPage.tsx");
    expect(page).toContain('className="run-table run-assignments"');
    expect(page).toContain('run-col-target truncate${assignment.target ? "" : " is-empty"}');
  });
});

describe("a run's Trace", () => {
  /** What the side of a step may take: a figure of tokens, a duration, an exit code. */
  const SIDE = 110;
  /** The least of a step's line its words should have. */
  const WORDS_WANTED = 200;

  /**
   * How a step lays out in a window `width` px wide, with the compact stylesheet or without it: the room a step's row has, what its
   * first line takes, and what is left for the words (the whole next line when the step wraps, else what the first line leaves).
   */
  function step(width: number, withCompact: boolean): { room: number; line: number; words: number; wraps: boolean } {
    const get = (property: string, heavier: string, lighter: string) => (withCompact ? valueAt(compact, width, heavier, property) : undefined) ?? valueAt(base, width, lighter, property);
    const list = px(get("width", ".run-trace-inbox .inbox-list", ".inbox-list"));
    const pane = sides(get("padding", ".run-trace-main", ".pentest-scroll"));
    const row = sides(get("padding", ".run-trace-row", ".run-trace-row"));
    const gap = px(get("gap", ".run-trace-row", ".run-trace-row")?.split(" ").at(-1));
    const wraps = withCompact && valueAt(compact, width, ".run-trace-row", "flex-wrap") === "wrap";
    // The list's right border and the steps' own border are 1px each; the pane scrolls, so it has a scrollbar.
    const room = pageWidth(width) - list - 1 - pane.left - pane.right - SCROLLBAR - row.left - row.right - 2;
    // Time, kind, worker and the side take the first line; the words join them when the step does not wrap. The worker's cell is counted: it is there in a run of several workers.
    const cells = px(get("width", ".run-trace-time", ".run-trace-time")) + px(get("width", ".run-trace-kind", ".run-trace-kind")) + px(valueAt(base, width, ".run-trace-worker", "width")) + SIDE;
    const line = cells + (wraps ? 3 : 4) * gap;
    return { room, line, words: wraps ? room : room - line, wraps };
  }

  test("before: the list took 340px, and at 1024px a step's words got less than nothing of its one line", () => {
    expect(px(valueAt(base, 1024, ".inbox-list", "width"))).toBe(340);
    expect(step(1024, false).words).toBeLessThan(WORDS_WANTED);
  });

  test("after: a step is two lines, and the words get a whole line of their own at 1024px", () => {
    const after = step(1024, true);
    expect(after.wraps).toBe(true);
    // The figures and the kind come first, the words on a line after them.
    expect(Number(valueAt(compact, 1024, ".run-trace-title", "order"))).toBeGreaterThan(Number(valueAt(compact, 1024, ".run-trace-side", "order")));
    expect(valueAt(compact, 1024, ".run-trace-title", "flex")).toBe("1 1 100%");
    expect(valueAt(compact, 1024, ".run-trace-side", "margin-left")).toBe("auto");
    // The first line holds the time, the kind, the worker and the figures; the second the words.
    expect(after.line).toBeLessThanOrEqual(after.room);
    expect(after.words).toBeGreaterThanOrEqual(WORDS_WANTED);
  });

  test("shows a long sentence over up to three lines and keeps a command on one", () => {
    const sentence = ".run-trace-title > span.truncate:not(.run-meta)";
    expect(valueAt(compact, 1024, sentence, "-webkit-line-clamp")).toBe("3");
    expect(valueAt(compact, 1024, sentence, "white-space")).toBe("normal");
    // A command is a `code` element: no rule here releases it from its single line.
    expect(compact.some((rule) => rule.selectors.some((selector) => /\bcode\b/.test(selector) && selector.includes("run-trace")))).toBe(false);
  });

  test("narrows the list of agents, but not where the findings stylesheet lays it over the whole width", () => {
    expect(px(valueAt(compact, 1024, ".run-trace-inbox .inbox-list", "width"))).toBeLessThan(340);
    const rule = compact.find((candidate) => candidate.selectors.includes(".run-trace-inbox .inbox-list") && "width" in candidate.declarations)!;
    expect(rule.minWidth).toBeGreaterThanOrEqual(761);
    expect(valueAt(compact, 760, ".run-trace-inbox .inbox-list", "width")).toBeUndefined();
    expect(valueAt(base, 760, ".inbox-list", "width")).toBe("100%");
  });

  test("is left as it was in a window wide enough for the words to have their line anyway", () => {
    const breakpoint = compact.find((rule) => rule.selectors.includes(".run-trace-row") && rule.maxWidth !== Infinity)!.maxWidth;
    const wide = step(breakpoint + 1, true);
    expect(wide.wraps).toBe(false);
    expect(wide.words).toBeGreaterThanOrEqual(WORDS_WANTED);
  });
});

/** The scope, findings and settings stylesheets, as the browser loads them with the files above. */
const scope = parseRules(read("pages/scope.css"));
const findings = parseRules(read("pages/findings.css"));
const pentests = parseRules(read("pages/pentests/pentests.css"));

/** A scrolling table card's room in a window `width` px wide: its card is the page less 32px each side (styles.css), and its scrollbar takes its share. */
function listRoom(width: number): number {
  const margin = /^calc\(100% - (\d+)px\)$/.exec(valueAt(all, width, ".table-scroll", "width") ?? "");
  expect(margin, "the table's width").not.toBeNull();
  return pageWidth(width) - Number(margin![1]) - 2 - SCROLLBAR;
}

describe("the pentests list", () => {
  const COLUMNS = [2, 3, 4, 5, 6];
  const columns = (width: number) => COLUMNS.map((index) => px(figure(width, "width", `.pentests-table th:nth-child(${index})`, `.pentests-table th:nth-child(${index})`)));
  /** The least an engagement's name and its client and host may have: about twenty characters of the 14px name. */
  const ENGAGEMENT_MINIMUM = 160;

  test("before: the table needed more than a 1024px window offers, so the list scrolled sideways and cut its Open findings column", () => {
    expect(px(valueAt(base, 1024, ".pentests-table", "min-width"))).toBeGreaterThan(listRoom(1024));
  });

  test("after: the table and its columns fit a 1024px window, with room left for the scrollbar of a long list", () => {
    const minimum = px(valueAt(all, 1024, ".pentests-table", "min-width"));
    expect(minimum).toBeLessThanOrEqual(listRoom(1024));
    expect(columns(1024).every((value) => value > 0)).toBe(true);
    expect(columns(1024).reduce((sum, value) => sum + value, 0) + ENGAGEMENT_MINIMUM).toBeLessThanOrEqual(minimum);
  });

  test("gives each column the least its content needs: the badge and its time, a duration, two severities, a price and the arrow", () => {
    // Last run: a badge ("Completed" is about 90px with its mark) and the padding. Duration: "47m 0s". Open findings: two severities ("C 1", "H 1") of about 50px each
    // and their gap, the other two folding under them. Estimated spend: "$12.34" under a two-line heading. The arrow: its icon and padding.
    const floors = [{ index: 2, floor: 130 }, { index: 3, floor: 76 }, { index: 4, floor: 120 }, { index: 5, floor: 76 }, { index: 6, floor: 40 }];
    for (const width of [721, 1024, 1320]) {
      for (const { index, floor } of floors) {
        const column = px(figure(width, "width", `.pentests-table th:nth-child(${index})`, `.pentests-table th:nth-child(${index})`));
        expect(column, `column ${index} at ${width}px`).toBeGreaterThanOrEqual(floor);
      }
    }
  });

  test("folds the severities two by two, and a name longer than its column is cut with an ellipsis instead of running into the next one", () => {
    expect(valueAt(compact, 1024, ".pentests-table .severity-counters", "flex-wrap")).toBe("wrap");
    // `.truncate` clips only a box that is not inline: the name's span is made a block.
    expect(valueAt(pentests, 1024, ".pentests-table .project-name .truncate", "display")).toBe("block");
    expect(valueAt(base, 1024, ".truncate", "text-overflow")).toBe("ellipsis");
  });

  test("still scrolls as a whole in a window too narrow for it, and leaves the phone layout and the wide windows as they were", () => {
    expect(px(valueAt(all, 800, ".pentests-table", "min-width"))).toBeGreaterThan(listRoom(800) - 0);
    for (const width of [375, 720]) {
      const applying = rulesAt(compact, width).flatMap((rule) => rule.selectors);
      expect(applying.filter((selector) => selector.includes("pentests-table")), `${width}px`).toEqual([]);
    }
    for (const width of [1321, 1440, 1920]) {
      expect(valueAt(compact, width, ".pentests-table", "min-width"), `${width}px`).toBeUndefined();
      expect(px(valueAt(base, width, ".pentests-table", "min-width")), `${width}px`).toBeLessThanOrEqual(listRoom(width));
    }
  });
});

describe("a run's tabs and key figures", () => {
  /** The tabs of a run, as the page lists them (web/src/pages/pentests/PentestsPage.tsx names them in one array). */
  const TABS_NEEDED = 1050;

  test("before: twelve tabs needed about 1050px and the page had 774px, so the strip ran past the page and the whole page scrolled sideways", () => {
    expect(TABS_NEEDED).toBeGreaterThan(pageWidth(1024));
    expect(valueAt(base, 1024, ".view-tabs", "flex-wrap")).toBeUndefined();
  });

  test("after: the strip wraps onto a second row, as tall as the strip so that the open tab's underline stays at the bottom of its row", () => {
    expect(valueAt(compact, 1024, ".view-tabs.settings-tabs", "flex-wrap")).toBe("wrap");
    expect(valueAt(compact, 1024, ".view-tabs.settings-tabs", "height")).toBe("auto");
    expect(px(valueAt(compact, 1024, ".view-tabs.settings-tabs a", "min-height"))).toBe(px(valueAt(base, 1024, ".view-tabs", "height")));
    expect(valueAt(compact, 1024, ".view-tabs.settings-tabs a", "white-space")).toBe("nowrap");
  });

  test("the strip wraps in every window where its 1050px and the page's margins do not fit, and is left alone from the first where they fit with room to spare", () => {
    const NEEDED = TABS_NEEDED + 64;
    // Still too long in a 1360px window, so the wrap applies there; in a 1381px window and above one row has room.
    expect(NEEDED).toBeGreaterThan(pageWidth(1360));
    expect(valueAt(compact, 1360, ".view-tabs.settings-tabs", "flex-wrap")).toBe("wrap");
    expect(NEEDED).toBeLessThanOrEqual(pageWidth(1381));
    expect(valueAt(compact, 1381, ".view-tabs.settings-tabs", "flex-wrap")).toBeUndefined();
  });

  test("leaves the phone layout (where the tabs scroll) and the wide windows as they were", () => {
    for (const width of [375, 720, 1381, 1440, 1920]) {
      expect(valueAt(compact, width, ".view-tabs.settings-tabs", "flex-wrap"), `${width}px`).toBeUndefined();
    }
  });

  test("the six figures of a run, 133px each with 24px between them, did not fit; three by two do", () => {
    const CELL = 133;
    const GAP = 24;
    const sidePadding = 32 + 32;
    expect(6 * CELL + 5 * GAP + sidePadding).toBeGreaterThan(pageWidth(1024));
    expect(valueAt(base, 1024, ".run-stats", "grid-template-columns")).toBe("repeat(6, minmax(0, 1fr))");
    expect(valueAt(compact, 1024, ".run-stats", "grid-template-columns")).toBe("repeat(3, minmax(0, 1fr))");
    expect(3 * CELL + 2 * GAP + sidePadding).toBeLessThanOrEqual(pageWidth(1024));
    // Where six fit (from the window the sum above allows), the page is left as it was; below 901px the run's own rule makes two by three.
    expect(6 * CELL + 5 * GAP + sidePadding).toBeLessThanOrEqual(pageWidth(1241));
    expect(valueAt(compact, 1241, ".run-stats", "grid-template-columns")).toBeUndefined();
    expect(valueAt(compact, 900, ".run-stats", "grid-template-columns")).toBeUndefined();
  });
});

describe("the finding's header and the Scope page", () => {
  test("below 1100px the header is a column, and the title's 320px flex-basis (a width in a row) no longer makes a box 320px tall", () => {
    expect(valueAt(findings, 1024, ".fd-header", "flex-direction")).toBe("column");
    expect(valueAt(findings, 1024, ".fd-header .fd-title", "flex")).toBe("0 0 auto");
    // In a row (above 1100px) the title keeps its basis: it shares the line with the buttons.
    expect(valueAt(findings, 1200, ".fd-header .fd-title", "flex")).toBe("1 1 320px");
    expect(valueAt(findings, 1200, ".fd-header", "flex-direction")).toBeUndefined();
  });

  test("the note and the clients' list sit in the same 32px margins as the title bar and the table, and 16px on a phone", () => {
    const sidesOf = (selector: string, width: number) => sides(valueAt(scope, width, selector, "padding"));
    expect(valueAt(scope, 1024, ".scope-note", "max-width")).toBe("1600px");
    expect(sidesOf(".scope-clients", 1024).left).toBe(32);
    expect(sidesOf(".scope-clients", 1024).right).toBe(32);
    // The note's text is held to 78 characters by its right padding: `max(32px, calc(100% - 78ch - 32px))`.
    expect(valueAt(scope, 1024, ".scope-note", "padding")).toBe("0 max(32px, calc(100% - 78ch - 32px)) 0 32px");
    for (const selector of [".scope-note", ".scope-clients"]) {
      expect(sidesOf(selector, 375).left, selector).toBe(16);
      expect(sidesOf(selector, 375).right, selector).toBe(16);
    }
    // The title bar and the toolbar use the same figures (styles.css), which is what this page now lines up with.
    expect(sides(valueAt(base, 1024, ".pagebar", "padding")).left).toBe(32);
    expect(sides(valueAt(base, 375, ".pagebar", "padding")).left).toBe(16);
  });
});
