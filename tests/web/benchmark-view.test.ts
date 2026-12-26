import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { demoBenchState } from "../../src/demo/bench";
import { BENCH_SUITE_LIST, benchStartSchema } from "../../src/shared/bench";
import { benchSettings, chosenCount, type BenchForm } from "../../web/src/pages/benchmark-view";
import { Report, Running } from "../../web/src/pages/BenchmarksPage";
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

test("a benchmark in progress and a finished one are shown with their figures", () => {
  const state = demoBenchState();
  const running = renderToStaticMarkup(createElement(Running, { running: state.running!, stopDisabled: true, onStop: () => {} }));
  expect(running).toContain("Attempt 3 of 4: DEMO-003 (made up)");
  expect(running).toContain("Spent so far: $1.90 of $10.00");
  expect(running).toMatch(/<button[^>]*disabled[^>]*>Stop<\/button>/);
  const finished = renderToStaticMarkup(createElement(Report, { report: state.history[1]!, folder: state.resultsFolder }));
  for (const text of ["3 of 4 solved (75%)", "30.1% to 95.4%", "$3.42", "DEMO-005 (made up)", "Did not start"]) expect(finished).toContain(text);
});

test("the suites that cannot be run yet say why, and the new pentest's Targets step lists them under the practice targets", () => {
  expect(BENCH_SUITE_LIST.filter(suite => !suite.unavailable).map(suite => suite.id)).toEqual(["xbow", "nyu-ctf", "cybench", "autopenbench", "tarantubench", "cve-bench", "pentestbench"]);
  // PentestBench alone has no command: its address is one the repository may not carry.
  for (const suite of BENCH_SUITE_LIST.filter(item => !item.unavailable)) {
    expect([suite.id, suite.id === "pentestbench" ? suite.clone === undefined : /^git clone (-c \S+ )?https:\/\//.test(suite.clone ?? ""), !!suite.licence]).toEqual([suite.id, true, true]);
  }
  expect(BENCH_SUITE_LIST.filter(suite => suite.unavailable).map(suite => suite.id)).toEqual(["bountybench", "hackthebox", "strixbench"]);
  expect(renderToStaticMarkup(createElement(BenchmarkPicker))).toContain("Choose a benchmark");
  const wizard = readFileSync(join(web, "pages/pentests/NewPentest.tsx"), "utf8");
  expect(wizard.indexOf("<BenchmarkPicker />")).toBeGreaterThan(wizard.indexOf("<PracticePicker "));
});
