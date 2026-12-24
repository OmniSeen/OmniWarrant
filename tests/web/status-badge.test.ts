import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { runStates } from "../../src/shared/pentest";
import { RETEST_VERDICT_HINT, RETEST_VERDICT_LABEL } from "../../src/shared/retests";
import { severityLevels } from "../../src/shared/severity";
import { STATUS_LABEL, triageStatuses } from "../../src/shared/triage";
import { retestVerdicts } from "../../src/shared/verification";
import { StatusBadge } from "../../web/src/components/StatusBadge";
import { Severity, Status } from "../../web/src/components/ui";
import { RunStatus } from "../../web/src/pages/pentests/parts";
import { TONES, isTone, retestBadge, runBadge, scanBadge, severityBadge, statusBadge, triageBadge, validationBadge, type BadgeView, type Tone } from "../../web/src/status-badge";
import { composite, contrastRatio, themeTokens, tokenColor, withoutComments, type Rgb } from "./contrast";

const webSource = join(import.meta.dir, "../../web/src");
const badgeCss = withoutComments(readFileSync(join(webSource, "components/status-badge.css"), "utf8"));
const themes = themeTokens(readFileSync(join(webSource, "styles.css"), "utf8"));

/** The scan states the dashboard stores, and the ones a validation can have: the names the table is keyed by. */
const SCAN_STATES = ["running", "complete", "cancelled", "failed", "partial"] as const;
const VALIDATIONS = ["validated", "uncertain", "rejected", "pending"] as const;

describe("severity badges", () => {
  test("every severity has the tone of its own name, its name as the words and a square marker", () => {
    expect(severityLevels.map(level => severityBadge(level))).toEqual([
      { tone: "critical", label: "Critical", square: true },
      { tone: "high", label: "High", square: true },
      { tone: "medium", label: "Medium", square: true },
      { tone: "low", label: "Low", square: true },
    ]);
  });

  test("a severity this build does not know is shown as it is, with no tone that would judge it", () => {
    expect(severityBadge("info")).toEqual({ tone: "neutral", label: "Info", square: true });
    expect(severityBadge("")).toEqual({ tone: "neutral", label: "Unknown", square: true });
  });
});

describe("triage badges", () => {
  test("every status has the words the menus use", () => {
    for (const status of triageStatuses) expect(triageBadge(status).label).toBe(STATUS_LABEL[status]);
  });

  test("a fix is good, a risk accepted wants a second look, and a false positive or a duplicate is set aside", () => {
    expect(triageBadge("open").tone).toBe("neutral");
    expect(triageBadge("fixed").tone).toBe("success");
    expect(triageBadge("risk_accepted").tone).toBe("warn");
    expect(triageBadge("false_positive").tone).toBe("muted");
    expect(triageBadge("duplicate").tone).toBe("muted");
  });

  test("the older names look like the ones that replaced them, so that a finding filed before is not set apart", () => {
    expect(triageBadge("resolved").tone).toBe(triageBadge("fixed").tone);
    expect(triageBadge("dismissed").tone).toBe(triageBadge("false_positive").tone);
  });

  test("a status from a newer build is shown as it was written, in no tone", () => {
    expect(triageBadge("needs_info")).toEqual({ tone: "neutral", label: "needs_info" });
  });

  test("a status never takes a severity's tone or square, so a risk accepted is not read as a High finding", () => {
    for (const status of triageStatuses) {
      const badge = triageBadge(status);
      expect((severityLevels as readonly string[]).includes(badge.tone)).toBe(false);
      expect(badge.square).toBeUndefined();
    }
  });
});

describe("validation and retest badges", () => {
  test("a validated finding is good, an uncertain one wants a look and a rejected one is set aside", () => {
    expect(validationBadge("validated")).toEqual({ tone: "success", label: "Validated" });
    expect(validationBadge("uncertain")).toEqual({ tone: "warn", label: "Uncertain" });
    expect(validationBadge("rejected")).toEqual({ tone: "muted", label: "Rejected" });
    expect(validationBadge("pending")).toEqual({ tone: "neutral", label: "Pending" });
    expect(validationBadge("odd")).toEqual({ tone: "neutral", label: "Odd" });
  });

  test("a retest uses the verdict's own words and hint", () => {
    for (const verdict of retestVerdicts) {
      const badge = retestBadge(verdict);
      expect(badge.label).toBe(RETEST_VERDICT_LABEL[verdict]);
      expect(badge.title).toBe(RETEST_VERDICT_HINT[verdict]);
    }
  });

  test("a retest that reproduced the flaw wants a look, and no retest is ever praised, since not reproduced is no proof of a fix", () => {
    expect(retestBadge("reproduced").tone).toBe("warn");
    expect(retestBadge("not_reproduced").tone).toBe("muted");
    expect(retestBadge("inconclusive").tone).toBe("muted");
    for (const verdict of retestVerdicts) expect(retestBadge(verdict).tone).not.toBe("success");
    expect(retestBadge("mystery")).toEqual({ tone: "neutral", label: "Mystery" });
  });
});

describe("scan and run badges", () => {
  test("a scan's state, and a finding's status, come from the same table", () => {
    expect(statusBadge("running")).toEqual({ tone: "active", label: "Scanning" });
    expect(statusBadge("complete")).toEqual({ tone: "success", label: "Completed" });
    expect(statusBadge("failed")).toEqual({ tone: "danger", label: "Failed" });
    expect(statusBadge("cancelled")).toEqual({ tone: "muted", label: "Cancelled" });
    expect(statusBadge("partial").tone).toBe("warn");
    expect(statusBadge("paused")).toEqual({ tone: "warn", label: "Paused" });
    for (const state of SCAN_STATES) expect(statusBadge(state).label).not.toBe(state);
    for (const status of triageStatuses) expect(statusBadge(status)).toEqual(triageBadge(status));
    expect(statusBadge("somewhere")).toEqual({ tone: "neutral", label: "somewhere" });
  });

  test("a scan stopped at a limit is paused, whatever else its state says", () => {
    expect(scanBadge({ state: "complete", paused: true })).toEqual(statusBadge("paused"));
    expect(scanBadge({ state: "complete" })).toEqual(statusBadge("complete"));
    expect(scanBadge({ state: "failed", paused: false })).toEqual(statusBadge("failed"));
  });

  test("every run state has its words, and a failed run is not dressed as a critical finding", () => {
    expect(runStates.map(state => runBadge(state).label)).toEqual(["Queued", "Running", "Completed", "Failed", "Stopped"]);
    expect(runBadge("running").tone).toBe("active");
    expect(runBadge("failed").tone).toBe("danger");
    expect(runBadge("cancelled").tone).toBe("muted");
    expect(runBadge("failed").tone).not.toBe(severityBadge("critical").tone);
  });

  test("a run that ended at a limit reads Limit reached and says which, and only a run that ended is", () => {
    expect(runBadge("complete", "spend")).toEqual({ tone: "warn", label: "Spend limit reached", title: "Stopped at the spend limit with work left. Resume continues this run." });
    expect(runBadge("complete", "time").label).toBe("Time limit reached");
    expect(runBadge("complete", "token").label).toBe("Token limit reached");
    expect(runBadge("complete", "turn")).toMatchObject({ label: "Model-turn limit reached", title: "Stopped at the model-turn limit with work left. Resume continues this run." });
    expect(runBadge("running", "time")).toEqual(runBadge("running"));
    expect(runBadge("failed", "token")).toEqual(runBadge("failed"));
  });

  test("a limit from a newer build is still a limit, in its general words", () => {
    expect(runBadge("complete", "disk" as never)).toMatchObject({ tone: "warn", label: "Limit reached" });
  });

  test("the five states a person looks for are five different badges: Running, Paused, Stopped, Completed and Limit reached", () => {
    const five = [runBadge("running"), runBadge("running", undefined, { held: true }), runBadge("cancelled"), runBadge("complete"), runBadge("complete", "spend")];
    expect(five.map(badge => badge.label)).toEqual(["Running", "Paused", "Stopped", "Completed", "Spend limit reached"]);
    expect(five.map(badge => badge.tone)).toEqual(["active", "warn", "muted", "success", "warn"]);
    expect(new Set(five.map(badge => badge.label)).size).toBe(5);
  });

  test("Paused is the owner's hold and shows only on a running run: a limit is never called a pause, and a pause never ends a run", () => {
    expect(runBadge("running", undefined, { held: true })).toMatchObject({ tone: "warn", label: "Paused" });
    expect(runBadge("running", undefined, { held: false })).toEqual(runBadge("running"));
    expect(runBadge("running", undefined, {})).toEqual(runBadge("running"));
    for (const state of runStates.filter(state => state !== "running")) expect(runBadge(state, undefined, { held: true })).toEqual(runBadge(state));
    for (const pause of ["spend", "time", "token", "turn"] as const) expect(runBadge("complete", pause, { held: true }).label).not.toContain("Paused");
  });

  test("a stopped run says it was stopped by hand or because OmniWarrant was closed", () => {
    expect(runBadge("cancelled").title).toBe("Stopped before it finished, by hand or because OmniWarrant was closed.");
  });
});

describe("the tones of the table", () => {
  const everything: BadgeView[] = [
    ...severityLevels.map(severityBadge), ...triageStatuses.map(triageBadge), ...VALIDATIONS.map(validationBadge), ...retestVerdicts.map(retestBadge),
    ...SCAN_STATES.map(statusBadge), statusBadge("paused"), ...runStates.map(state => runBadge(state)), runBadge("complete", "spend"), runBadge("running", undefined, { held: true }),
  ];

  test("every badge has a tone and words", () => {
    expect(everything.length).toBeGreaterThanOrEqual(30);
    for (const badge of everything) {
      expect(isTone(badge.tone)).toBe(true);
      expect(badge.label.trim()).not.toBe("");
    }
    expect(isTone("purple")).toBe(false);
  });

  test("every tone is used by a badge, so none of the table is dead", () => {
    const used = new Set(everything.map(badge => badge.tone));
    expect([...TONES].filter(tone => !used.has(tone))).toEqual([]);
  });

  test("a screen cannot pick a colour of its own: no component writes the old status or severity class names", () => {
    const sources = readdirSync(webSource, { recursive: true }).map(String).filter(name => name.endsWith(".tsx"));
    expect(sources.length).toBeGreaterThan(20);
    const found: string[] = [];
    for (const file of sources) {
      const text = readFileSync(join(webSource, file), "utf8");
      if (/["'`]status status-|["'`]severity severity-|className=\{`status |className=\{`severity /.test(text)) found.push(file);
    }
    expect(found).toEqual([]);
  });
});

/** What the stylesheet gives each tone: the three custom properties its rule sets, as the theme tokens they point at. */
function toneRules(): Map<Tone, { fg: string; bg: string; mark: string }> {
  const rules = new Map<Tone, { fg: string; bg: string; mark: string }>();
  for (const [, selectors, body] of badgeCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const read = (name: string) => new RegExp(`--sb-${name}\\s*:\\s*var\\((--[\\w-]+)\\)`).exec(body!)?.[1];
    const [fg, bg, mark] = [read("fg"), read("bg"), read("mark")];
    if (!fg || !bg || !mark) continue;
    for (const selector of selectors!.split(",")) {
      const tone = /^\.sb-([a-z]+)$/.exec(selector.trim())?.[1];
      if (tone && isTone(tone)) rules.set(tone, { fg, bg, mark });
    }
  }
  return rules;
}

describe("the badge stylesheet", () => {
  const rules = toneRules();

  test("gives every tone its colours, and nothing that is not a tone", () => {
    expect([...rules.keys()].sort()).toEqual([...TONES].sort());
    const selectors = [...badgeCss.matchAll(/\.sb-([a-z]+)\b(?![\w-]*\s+\.)/g)].map(match => match[1]!);
    for (const name of selectors) expect(isTone(name) || ["mark", "label", "square"].includes(name), name).toBe(true);
  });

  test("points every colour at a token that both themes define", () => {
    for (const [tone, { fg, bg, mark }] of rules) {
      for (const name of [fg, bg, mark]) {
        expect(themes.light[name], `light ${name} of ${tone}`).toBeDefined();
        expect(themes.dark[name], `dark ${name} of ${tone}`).toBeDefined();
      }
    }
    expect(badgeCss).toContain("prefers-reduced-motion");
  });

  const white: Rgb = { r: 255, g: 255, b: 255 };
  const round = (value: number) => Math.round(value * 100) / 100;

  for (const theme of ["light", "dark"] as const) {
    test(`the words of every tone reach 4.5:1 on its fill, over every surface, in the ${theme} theme`, () => {
      const tokens = themes[theme];
      const page = composite(tokenColor(tokens, "--bg"), white);
      const plain = ["--bg", "--panel", "--raised", "--raised-2", "--menu"].map(name => composite(tokenColor(tokens, name), page));
      // A badge sits on a hovered row or a chip as well as on the page.
      const surfaces = [...plain, ...["--hover", "--menu-hover", "--chip"].flatMap(tint => plain.map(surface => composite(tokenColor(tokens, tint), surface)))];
      const faint: string[] = [];
      let checked = 0;
      for (const [tone, { fg, bg }] of rules) {
        for (const surface of surfaces) {
          const fill = composite(tokenColor(tokens, bg), surface);
          const words = composite(tokenColor(tokens, fg), fill);
          const ratio = contrastRatio(words, fill);
          checked++;
          if (ratio < 4.5) faint.push(`${tone} (${fg} on ${bg}) over ${JSON.stringify(surface)}: ${round(ratio)}:1`);
        }
      }
      expect(checked).toBe(TONES.length * surfaces.length);
      expect(faint).toEqual([]);
    });
  }
});

describe("the badge as it is drawn", () => {
  const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

  test("shows the words and a marker that a screen reader skips", () => {
    const markup = html(createElement(StatusBadge, { tone: "success", label: "Fixed", title: "A hint" }));
    expect(markup).toContain('class="sb sb-success"');
    expect(markup).toContain('title="A hint"');
    expect(markup).toContain('<i class="sb-mark" aria-hidden="true"></i>');
    expect(markup).toContain('<span class="sb-label">Fixed</span>');
  });

  test("draws a severity with its square marker, and escapes whatever a status says", () => {
    expect(html(createElement(Severity, { value: "high" }))).toContain('class="sb sb-high sb-square"');
    const markup = html(createElement(Status, { value: "<script>alert(1)</script>" }));
    expect(markup).not.toContain("<script>");
    expect(markup).toContain("&lt;script&gt;");
  });

  test("draws a scan, a finding and a run through the same badge", () => {
    expect(html(createElement(Status, { value: "false_positive" }))).toContain('class="sb sb-muted status"');
    expect(html(createElement(Status, { value: "risk_accepted" }))).toContain("Risk accepted");
    expect(html(createElement(Status, { value: "running" }))).toContain("sb-active");
    expect(html(createElement(RunStatus, { state: "failed" }))).toContain("sb-danger");
    const paused = html(createElement(RunStatus, { state: "complete", paused: "spend" }));
    expect(paused).toContain("Spend limit reached");
    expect(paused).toContain("sb-warn");
  });

  test("adds a class a screen asks for, and none otherwise", () => {
    expect(html(createElement(StatusBadge, { tone: "muted", label: "x", className: "extra" }))).toContain('class="sb sb-muted extra"');
    expect(html(createElement(StatusBadge, { tone: "muted", label: "x" }))).not.toContain("undefined");
  });
});
