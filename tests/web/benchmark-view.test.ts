import { BENCH_SUITE_IDS } from "../../src/shared/bench";
import { PUBLISHED_RESULTS } from "../../src/shared/published-results";
import { PublishedResults } from "../../web/src/pages/PublishedResults";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { demoBenchState } from "../../src/demo/bench";
import { BENCH_SUITE_LIST, benchStartSchema } from "../../src/shared/bench";
import { benchSettings, chosenCount, exportCsv, tiles, timing, type BenchForm } from "../../web/src/pages/benchmark-view";
import { BenchmarkCards } from "../../web/src/pages/BenchmarkCards";
import { BenchmarkRun } from "../../web/src/pages/BenchmarkRun";
import { Running } from "../../web/src/pages/BenchmarksPage";
import { BenchmarkPicker } from "../../web/src/pages/pentests/BenchmarkPicker";
import { benchRequestBody, consentReady, openingState } from "../../web/src/pages/pentests/run-consent";

const web = join(import.meta.dir, "../../web/src");
const form: BenchForm = { suite: "xbow", directory: " C:\\benchmarks ", count: "2", attempts: "1", maxSpend: "12,5", maxPerAttempt: "", minutes: "30" };
const ids = ["XBEN-001-24", "XBEN-002-24", "XBEN-003-24"];

test("the form asks for the first challenges and refuses what is out of range", () => {
  expect(benchSettings(form, ids)).toEqual({ settings: { suite: "xbow", directory: "C:\\benchmarks", challenges: ids.slice(0, 2), attempts: 1, maxSpendUsd: 12.5, maxMinutes: 30 } });
  expect(chosenCount("9", 3)).toBe(3);
  for (const wrong of [{ count: "0" }, { count: "two" }, { attempts: "21" }, { maxSpend: "" }, { maxSpend: "0" }, { maxPerAttempt: "0.01" }, { minutes: "5" }]) {
    expect(benchSettings({ ...form, ...wrong }, ids)).toHaveProperty("problem");
  }
  expect(benchSettings(form, [])).toHaveProperty("problem");
});

test("what the dialog's button sends is what the server takes, and the dialog opens with its box empty", () => {
  const wanted = benchSettings(form, ids);
  if (!("settings" in wanted)) throw new Error("the form is complete");
  const body = benchRequestBody({ authorizedBy: "Jordan Lee", targets: ["127.0.0.1"], providers: ["OpenAI API"] }, wanted.settings);
  expect(benchStartSchema.parse(JSON.parse(body)).consent).toEqual({ agreed: true, authorizedBy: "Jordan Lee", targets: ["127.0.0.1"], providers: ["OpenAI API"] });
  expect(consentReady(openingState(), ["127.0.0.1"])).toBe(false);
  expect(consentReady({ agreed: true, authorizedBy: "" }, ["127.0.0.1"])).toBe(false);
});

test("the page starts a benchmark through the pentests' consent dialog and by no other way", () => {
  const page = readFileSync(join(web, "pages/BenchmarksPage.tsx"), "utf8");
  expect(page).toContain("<PentestConsentDialog");
  expect(page.match(/"\/bench\/start"/g)).toHaveLength(1);
  expect(page).toContain('send("/bench/start", benchRequestBody(answer, wanted.settings))');
  // The only caller of the function that sends it is the dialog's button.
  expect(page.match(/\bstart\b(?=\})/g)).toHaveLength(1);
  expect(page).toContain("onConfirm={start}");
});

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const noop = () => {};
const view = (index: number, challenge?: string) => {
  const state = demoBenchState(NOW);
  return renderToStaticMarkup(createElement(BenchmarkRun, {
    report: state.history[index]!, running: index === 0 ? state.running : null, folder: state.resultsFolder, challenge, stopDisabled: true, now: NOW, onStop: noop, onBack: noop, onSelect: noop,
  }));
};

test("a pass in progress is followed step by step, and a finished one is shown with its figures", () => {
  const state = demoBenchState(NOW);
  const banner = renderToStaticMarkup(createElement(Running, { running: state.running!, stopDisabled: true, onStop: noop }));
  expect(banner).toContain("Attempt 7 of 12: DEMO-07 (made up)");
  const running = view(0);
  for (const text of ["Attempt 7 of 12: DEMO-07 (made up)", "$3.82 of $20.00", "Estimated time left", "Make the flag", "Check the result", "Live activity", "curl -s -i http://127.0.0.1:49213/", "Waiting (5)", "Where you stand", "100/104"]) expect(running).toContain(text);
  expect(running).toMatch(/<button[^>]*disabled[^>]*>(<svg.*?<\/svg>)?Stop<\/button>/);
  const finished = view(1);
  for (const text of ["3/4", "30.1% to 95.4%", "$3.42", "DEMO-05 (made up)", "Did not start", "Export CSV"]) expect(finished).toContain(text);
  expect(finished).not.toContain("Estimated time left");
  // A suite nobody published a score for says so, with OmniWarrant's own row.
  const unpublished = view(state.history.findIndex(item => item.suite === "tarantubench"));
  expect(unpublished).toContain("Where you stand");
  expect(unpublished).toContain("No published result found.");
});

test("each challenge has one tile, the time left is never guessed before an attempt is done, and the export holds no formula", () => {
  const [running, finished] = demoBenchState(NOW).history;
  expect(tiles(running!).map(tile => tile.status)).toEqual(["solved", "solved", "unsolved", "not_started", "solved", "error", "running", "waiting", "waiting", "waiting", "waiting", "waiting"]);
  expect(timing(running!, NOW).leftSeconds).toBeGreaterThan(0);
  expect(timing({ ...running!, results: [] }, NOW).leftSeconds).toBeUndefined();
  const csv = exportCsv({ ...finished!, results: [{ ...finished!.results[0]!, reason: "=HYPERLINK(1),x" }] });
  expect(csv).toContain("\"'=HYPERLINK(1),x\"");
});

test("the home shows each suite's state, its last score and what can be done", () => {
  const state = demoBenchState(NOW);
  const home = renderToStaticMarkup(createElement(BenchmarkCards, { history: state.history, downloads: state.downloads!, disabled: true, onDownload: noop, onStart: noop, onView: noop }));
  for (const text of ["Running", "Ready", "To download", "Unavailable", "Last score", "Success rate of the earlier passes"]) expect(home).toContain(text);
});

test("the suites that cannot be run yet say why, and the new pentest's Targets step lists them under the practice targets", () => {
  expect(BENCH_SUITE_LIST.filter(suite => !suite.unavailable).map(suite => suite.id)).toEqual(["xbow", "nyu-ctf", "cybench", "autopenbench", "tarantubench", "cve-bench", "pentestbench"]);
  for (const suite of BENCH_SUITE_LIST.filter(item => !item.unavailable)) expect([suite.id, !!suite.licence]).toEqual([suite.id, true]);
  expect(BENCH_SUITE_LIST.filter(suite => suite.unavailable).map(suite => suite.id)).toEqual(["bountybench", "hackthebox", "strixbench"]);
  expect(renderToStaticMarkup(createElement(BenchmarkPicker))).toContain("Choose a benchmark");
  const wizard = readFileSync(join(web, "pages/pentests/NewPentest.tsx"), "utf8");
  expect(wizard.indexOf("<BenchmarkPicker />")).toBeGreaterThan(wizard.indexOf("<PracticePicker "));
});

test("every suite shows the published scores before any pass, highest first, with their conditions and sources", () => {
  for (const suite of BENCH_SUITE_IDS) {
    const html = renderToStaticMarkup(createElement(PublishedResults, { suite }));
    expect(html).toContain("not measured yet");
    const rows = PUBLISHED_RESULTS[suite];
    expect(html).toContain(rows.length ? "Conditions differ" : "No published result found.");
    for (const row of rows) {
      expect(row.percent).toBeGreaterThan(0);
      expect(row.percent).toBeLessThanOrEqual(100);
      if (row.url) expect(html).toContain(`href="${row.url}"`);
    }
  }
  const xbow = renderToStaticMarkup(createElement(PublishedResults, { suite: "xbow" }));
  expect(xbow.indexOf("100/104")).toBeLessThan(xbow.indexOf("76.9%"));
  expect(xbow).toContain("White box");
  expect(renderToStaticMarkup(createElement(PublishedResults, { suite: "nyu-ctf" }))).toContain("All categories, not a web score.");
  // A finished pass takes its place among them.
  const report = demoBenchState(NOW).history[1]!;
  expect(renderToStaticMarkup(createElement(PublishedResults, { suite: "xbow", report }))).toContain("3/4");
});
