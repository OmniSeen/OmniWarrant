import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BudgetGauges } from "../web/src/components/BudgetGauges";
import { DEFAULT_TOKENS, readRunLimits } from "../src/shared/pentest-limits";
import { resumeRequestSchema, type PentestRunApproval } from "../src/shared/pentest-consent";
import { readMeter, runGauges, scanGauges, type GaugeInput, type RunAllowance } from "../src/shared/run-budget";
import { approvalRow } from "../web/src/pages/pentests/run-approvals";
import { consentAnswer, resumeRequestBody, runRequestBody } from "../web/src/pages/pentests/run-consent";
import {
  clock, extendNote, extendOffer, extendProblem, gaugeNotes, gaugeRows, limitValue, pauseLine, readNewLimit,
} from "../web/src/pages/pentests/run-gauges";

/**
 * What a run's gauges, their warnings and the box that raises a limit say (web/src/pages/pentests/run-gauges.ts), read without a screen:
 * the pages are not rendered by the suite, so what they say is a function of the numbers. The numbers themselves are tested in
 * tests/shared/run-budget.test.ts.
 */

const START = "2026-12-20T10:00:00.000Z";
const at = (minutes: number) => Date.parse(START) + minutes * 60_000;
const ALLOWANCE: RunAllowance = { minutes: 120, usd: 200, tokens: 50_000_000, turns: 400, partStartedAt: START };

const meter = (patch: Record<string, unknown> = {}) => {
  const read = readMeter({
    at: "2026-12-20T10:05:00Z", event: "meter", stage: "testing", elapsed_seconds: 300, minutes: 120,
    spend: { used: 10, cap: 200, cut: 140 },
    tokens: { used: 1_200_000, input: 1_000_000, cached: 600_000, output: 200_000, cap: 50_000_000, cut: 35_000_000, default: false },
    turns: { used: 12, cap: 400, cut: 280, default: false }, requests: 13, unreported: 0, ...patch,
  });
  if (!read) throw new Error("not a meter event");
  return read;
};
const live = (minutes: number, patch: Record<string, unknown> = {}, extra: Partial<GaugeInput> = {}) =>
  runGauges({ live: true, now: at(minutes), allowance: ALLOWANCE, meter: meter(patch), ...extra });
const row = (rows: ReturnType<typeof gaugeRows>, key: string) => rows.find(item => item.key === key)!;

describe("the numbers on the gauges", () => {
  test("time reads like a clock", () => {
    expect([0, 9, 59, 60, 61, 720, 3599, 3600, 3660, 5760, 7200].map(clock)).toEqual(["0s", "9s", "59s", "1m", "1m", "12m", "59m", "1h", "1h 1m", "1h 36m", "2h"]);
  });

  test("a run that works shows what it used against what it is held to, and what the tokens were made of", () => {
    const rows = gaugeRows(live(96));
    expect(rows.map(item => item.label)).toEqual(["Time", "Spend", "Tokens", "Turns"]);
    expect(row(rows, "time")).toMatchObject({ value: "1h 36m", limit: "of 2h", level: "warn" });
    expect(row(rows, "spend")).toMatchObject({ value: "$10.00", limit: "of $200.00", level: "ok", detail: "" });
    expect(row(rows, "tokens")).toMatchObject({ value: "1.2M", limit: "of 50M", detail: "In 1M · Cache 600K · Out 200K" });
    expect(row(rows, "turns")).toMatchObject({ value: "12", limit: "of 400" });
    // The bar is a share of the whole limit; a tick says where testing stops.
    expect(row(rows, "time").fill).toBe(80);
    expect(row(rows, "spend")).toMatchObject({ fill: 5, tick: 70 });
    expect(row(rows, "time").tick).toBeNull();
  });

  test("a count with no limit has a number and no bar, and a default limit says it is one", () => {
    const open = gaugeRows(live(5, {
      tokens: { used: 9_000, input: 9_000, cached: 0, output: 0, cap: null, cut: null, default: false },
      turns: { used: 7, cap: DEFAULT_TOKENS, cut: 1, default: true },
    }));
    expect(row(open, "tokens")).toMatchObject({ value: "9K", limit: "", fill: null });
    expect(row(open, "tokens").title).toBe("Tokens: 9K tokens. Cache is the part of In that the provider served from its cache.");
    expect(row(open, "turns").limit).toBe("of 2,000,000,000 (default)");
    expect(row(open, "turns").title).toContain("the engine holds this model to its own generous default");
  });

  test("an unmeasured spend says it is not measured, and is never a number", () => {
    const rows = gaugeRows(live(5, { spend: { used: null, cap: 200, cut: 140 } }));
    // The limit is still there to read; what was spent against it is what nobody can say, so there is no bar to fill.
    expect(row(rows, "spend")).toMatchObject({ value: "Unknown", limit: "of $200.00", detail: "No price for this model", level: "unmeasured", fill: null });
    expect(row(rows, "spend").title).toBe("Spend: not measured. No price is known for this model, so what it spent cannot be worked out.");
  });

  test("the tokens' split can be left out, and a page can name a gauge in its own word", () => {
    expect(row(gaugeRows(live(5), { split: false }), "tokens").detail).toBe("");
    expect(row(gaugeRows(live(5), { labels: { turns: "Requests" } }), "turns")).toMatchObject({ label: "Requests" });
    expect(row(gaugeRows(live(5), { labels: { turns: "Requests" } }), "turns").title).toStartWith("Requests: 12 of 400");
  });

  test("the title says where testing stops, since that is what the bar's tick means", () => {
    expect(row(gaugeRows(live(5)), "spend").title).toContain("Testing stops at $140.00, so that checking the findings keeps the rest.");
    expect(row(gaugeRows(live(5)), "time").title).not.toContain("Testing stops");
  });
});

describe("what the gauges say beside the numbers", () => {
  test("at eighty percent of where testing stops, a limit is warned about, in words that say what happens at the limit", () => {
    const notes = gaugeNotes(live(5, { spend: { used: 112, cap: 200, cut: 140 } }));
    expect(notes).toContainEqual({
      tone: "alert",
      text: "Spend is at 80% of the $140.00 where testing stops. At the limit the run pauses with its findings kept; Resume continues it, and the limit can be raised then.",
    });
    expect(gaugeNotes(live(5, { spend: { used: 111, cap: 200, cut: 140 } })).some(note => note.tone === "alert")).toBe(false);
    expect(gaugeNotes(live(96)).find(note => note.tone === "alert")?.text).toStartWith("Time is at 80% of its limit.");
  });

  test("a run that is not working is not warned about", () => {
    const done = runGauges({ live: false, now: at(900), allowance: ALLOWANCE, finishedAt: new Date(at(110)).toISOString(), meter: meter({ stage: "checking", elapsed_seconds: 6600 }) });
    expect(gaugeNotes(done).some(note => note.tone === "alert")).toBe(false);
  });

  test("a model with no price says only the time bar is reliable, and which limits to count on when the owner set some", () => {
    const unpriced = { spend: { used: null, cap: 200, cut: 140 } };
    const defaults = { tokens: { used: 5, input: 5, cached: 0, output: 0, cap: DEFAULT_TOKENS, cut: 1_400_000_000, default: true }, turns: { used: 1, cap: 20_000, cut: 14_000, default: true } };
    const text = (patch: Record<string, unknown>) => gaugeNotes(live(5, patch)).find(note => note.text.startsWith("Price unknown"))?.text;
    expect(text({ ...unpriced, ...defaults })).toBe(
      "Price unknown: only the time bar is reliable. The spend cannot be measured, and the token and turn limits are the engine's generous defaults, which will not stop a run in practice.",
    );
    expect(text(unpriced)).toBe("Price unknown: the spend cannot be measured. The time bar and the token and turn limits you set are the reliable ones.");
    expect(text({})).toBeUndefined();
  });

  test("tokens that are a floor, and where testing stops, are said once", () => {
    expect(gaugeNotes(live(5, { unreported: 2 }))).toContainEqual({ tone: "info", text: "Some answers reported no token counts, so the tokens shown are at least what was used." });
    expect(gaugeNotes(live(5))).toContainEqual({ tone: "info", text: "Testing stops at 70% of the spend, token and turn limits; checking the findings keeps the rest." });
    // Once testing is over the whole limits apply and there is nothing more to say about it.
    expect(gaugeNotes(live(5, { stage: "checking" })).some(note => note.text.startsWith("Testing stops"))).toBe(false);
  });

  test("a scan is warned about in its own words", () => {
    const scan = scanGauges({ live: true, usage: { input: 1, output: 1, requests: 2, costUsd: 21 }, budget: { spendUsd: 25, spentUsd: 21 } });
    expect(gaugeNotes(scan, "scan")).toEqual([{
      tone: "alert", text: "Spend is at 84% of its limit. At the limit the scan pauses with its work kept; Resume continues it with a fresh allowance.",
    }]);
    const unknown = scanGauges({ live: true, usage: { input: 1_000, output: 10, requests: 3 } });
    expect(gaugeNotes(unknown, "scan")).toEqual([{
      tone: "info", text: "Price unknown: the spend cannot be measured, so the spend limit cannot stop this scan. Enter the model's price in Settings, under Provider, to measure it.",
    }]);
  });
});

describe("the line that says which limit paused the run", () => {
  const paused = (pause: "time" | "spend" | "token" | "turn", patch: Record<string, unknown> = {}) =>
    runGauges({ live: false, now: at(900), allowance: ALLOWANCE, paused: pause, finishedAt: new Date(at(120)).toISOString(), meter: meter({ stage: "checking", elapsed_seconds: 7200, ...patch }) });

  test("each names the limit and what the run had used of it", () => {
    expect(pauseLine("time", paused("time"))).toBe("Paused at the time limit: 2h of 2h used.");
    expect(pauseLine("spend", paused("spend", { spend: { used: 140, cap: 200, cut: 140 } }))).toBe("Paused at the spend limit: $140.00 of $200.00 used.");
    expect(pauseLine("token", paused("token", { tokens: { used: 35_000_000, input: 30_000_000, cached: 0, output: 5_000_000, cap: 50_000_000, cut: 35_000_000, default: false } })))
      .toBe("Paused at the token limit: 35M of 50M tokens used.");
    expect(pauseLine("turn", paused("turn", { turns: { used: 280, cap: 400, cut: 280, default: false } }))).toBe("Paused at the model turn limit: 280 of 400 model turns used.");
  });

  test("the engine's default limit is not said to be the owner's, and a limit with no number is said plainly", () => {
    const defaults = paused("token", { tokens: { used: 1_400_000_000, input: 1_400_000_000, cached: 0, output: 0, cap: DEFAULT_TOKENS, cut: 1_400_000_000, default: true } });
    expect(pauseLine("token", defaults)).toBe("Paused at the token limit: 1.4B of 2B tokens used.");
    expect(pauseLine("spend", { gauges: [], priceUnknown: false, ownerCaps: false, unreported: false, testing: false })).toBe("Paused at the spend limit.");
    const unmeasured = runGauges({ live: false, now: at(900), allowance: ALLOWANCE, paused: "spend", costUnknown: true });
    expect(pauseLine("spend", unmeasured)).toBe("Paused at the spend limit.");
  });
});

describe("the box that raises a limit", () => {
  const budget = { minutes: 120, usd: 200, tokens: 50_000_000, turns: 400 };

  test("it offers the limit that paused the run, from where it stands, with half as much again to start from", () => {
    expect(extendOffer("spend", budget)).toMatchObject({
      limit: "spend", name: "spend limit", from: 200, fromText: "$200.00", suggested: 300, suggestedText: "300", ceilingText: "$1000.00",
      hint: "Up to $1000.00, the most the pentest form and Settings allow.",
    });
    expect(extendOffer("time", budget)).toMatchObject({ name: "time limit", fromText: "120 minutes", suggestedText: "180", ceilingText: "480 minutes" });
    expect(extendOffer("token", budget)).toMatchObject({ fromText: "50,000,000 tokens", suggestedText: "75000000" });
    expect(extendOffer("turn", budget)).toMatchObject({ fromText: "400 model turns", suggestedText: "600" });
  });

  test("a cap the engine chose is the one it starts from, and a limit at its ceiling offers nothing", () => {
    const limits = readRunLimits({ tokens: { cap: 3_000_000_000, used: 3_000_000_000, default: false }, turns: { cap: null, used: 4, default: false } });
    expect(extendOffer("token", { minutes: 120, usd: 200 }, limits)?.fromText).toBe("3,000,000,000 tokens");
    expect(extendOffer("token", { minutes: 120, usd: 200 })?.fromText).toBe("2,000,000,000 tokens");
    expect(extendOffer("time", { ...budget, minutes: 480 })).toBeUndefined();
    expect(extendOffer(undefined, budget)).toBeUndefined();
    expect(extendOffer("spend", undefined)).toBeUndefined();
  });

  test("what is typed is read as a number, with counts allowed to say 75m and dollars to start with a sign", () => {
    expect(readNewLimit("time", "180")).toBe(180);
    expect(readNewLimit("spend", "$300.50")).toBe(300.5);
    expect(readNewLimit("spend", " 1,000 ")).toBe(1000);
    expect(readNewLimit("token", "75m")).toBe(75_000_000);
    expect(readNewLimit("token", "75,000,000")).toBe(75_000_000);
    expect(readNewLimit("turn", "600")).toBe(600);
    expect(readNewLimit("spend", "")).toBeUndefined();
    expect(readNewLimit("spend", "   ")).toBeUndefined();
    for (const [limit, text] of [["spend", "three hundred"], ["spend", "-5"], ["spend", "1e3"], ["token", "7.5"], ["turn", "-1"], ["time", "1 2 3 x"]] as const) {
      expect(readNewLimit(limit, text)).toBe("invalid");
    }
  });

  test("the box says why a number cannot be used, in the server's own words", () => {
    const offer = extendOffer("spend", budget)!;
    expect(extendProblem(offer, "300", budget)).toBeNull();
    expect(extendProblem(offer, "", budget)).toBe("Give the new limit.");
    expect(extendProblem(offer, "lots", budget)).toBe("Write the new limit in dollars, like 300 or $300.50.");
    expect(extendProblem(offer, "200", budget)).toBe("An extension raises the limit: 200 is not above the current 200 dollars.");
    expect(extendProblem(offer, "1500", budget)).toBe("The most this pentest's limits and Settings allow is 1,000 dollars.");
    expect(extendProblem(offer, "300.005", budget)).toBe("The new spend limit is in dollars and cents.");
    const tokens = extendOffer("token", budget)!;
    expect(extendProblem(tokens, "7.5", budget)).toBe("Write the new limit as a whole number.");
    expect(extendProblem(tokens, "75m", budget)).toBeNull();
    expect(extendProblem(tokens, "40m", budget)).toContain("not above the current 50,000,000");
  });

  test("the consent dialog is told what is being raised, and that it is for this continuation only", () => {
    expect(extendNote("spend", 200, 300)).toBe("This also raises the spend limit from $200.00 to $300.00, for this continuation only. The pentest's own limits do not change.");
    expect(limitValue("time", 180)).toBe("180 minutes");
    expect(limitValue("token", 75_000_000)).toBe("75,000,000 tokens");
    expect(limitValue("turn", 600)).toBe("600 model turns");
  });
});

describe("the raise travels with the consent dialog's answer and never without it", () => {
  const answer = consentAnswer({ agreed: true, authorizedBy: " Ana Martin " }, ["staging.example.com"]);

  test("the body of a resume is the dialog's answer, with the raise beside it only when there is one", () => {
    expect(JSON.parse(resumeRequestBody(answer))).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] } });
    const raised = JSON.parse(resumeRequestBody(answer, { limit: "spend", to: 300 })) as unknown;
    expect(raised).toEqual({ consent: { agreed: true, authorizedBy: "Ana Martin", targets: ["staging.example.com"] }, extend: { limit: "spend", to: 300 } });
    expect(resumeRequestSchema.safeParse(raised).success).toBe(true);
    // The body of a start has no place for one.
    expect(JSON.parse(runRequestBody(answer))).not.toHaveProperty("extend");
  });

  test("the page's two boxes only collect and show: the run resumes from the consent dialog's own button", () => {
    const root = join(import.meta.dir, "..");
    const source = (file: string) => readFileSync(join(root, file), "utf8");
    const extend = source("web/src/pages/pentests/RunExtend.tsx");
    // The box that asks how much sends nothing and resumes nothing.
    expect(extend).not.toMatch(/\b(?:request|fetch|XMLHttpRequest|sendBeacon)\s*\(/);
    expect(extend).not.toMatch(/method:\s*["']/);
    expect(extend).not.toMatch(/\/resume|\/runs/);
    const gauges = source("web/src/pages/pentests/run-gauges.ts") + source("web/src/components/BudgetGauges.tsx");
    expect(gauges).not.toMatch(/\b(?:request|fetch|XMLHttpRequest|sendBeacon|localStorage|sessionStorage)\s*\(/);
    expect(gauges).not.toMatch(/method:\s*["']/);
    const page = source("web/src/pages/pentests/PentestRunPage.tsx");
    // The raise goes on to the consent dialog (the second ask) and is sent only by that dialog's confirm, with its answer.
    expect(page).toContain('onContinue={(to) => { if (offer) { setRaise({ limit: offer.limit, to }); setExtendOpen(false); setAsking("resume"); } }}');
    expect(page).toContain('onConfirm={(answer) => { if (asking) void act(asking, answer, asking === "resume" ? raise ?? undefined : undefined); }}');
    expect(page).toContain("resumeRequestBody(answer, extend)");
    expect((page.match(/\/resume`/g) ?? []).length).toBe(1);
    // A cancelled consent dialog drops the raise, so the next resume does not carry it.
    expect(page).toContain("onCancel={() => { setAsking(null); setRaise(null); }}");
  });
});

describe("a run's setup lists the raise beside the consent that allowed it", () => {
  const when = (iso: string) => `at ${iso}`;
  const resume: PentestRunApproval = {
    via: "dashboard", action: "resume", at: "2026-12-20T12:00:00.000Z", authorizedBy: "Ana Martin", reference: "SOW-12", targets: ["a.example.com"],
    extended: { limit: "spend", from: 200, to: 300 },
  };

  test("the sentence follows the consent's own", () => {
    expect(approvalRow(resume, when)[1]).toBe(
      "Resume confirmed at 2026-12-20T12:00:00.000Z for a.example.com, authorized by Ana Martin, SOW-12. Raised the spend limit from $200.00 to $300.00 for this continuation.",
    );
    const { extended: _raised, ...plain } = resume;
    expect(approvalRow(plain, when)[1]).toBe("Resume confirmed at 2026-12-20T12:00:00.000Z for a.example.com, authorized by Ana Martin, SOW-12.");
  });

  test("a raise that is not one is left out, never worded from numbers that are not there", () => {
    // The record is a file on this machine: edited, damaged or written by another version, its raise can be anything.
    const plain = "Resume confirmed at 2026-12-20T12:00:00.000Z for a.example.com, authorized by Ana Martin, SOW-12.";
    for (const extended of [{ limit: "spend", from: "200", to: null }, { limit: "money", from: 1, to: 2 }, { limit: "spend", from: 300, to: 200 }, "raised", 7]) {
      expect(approvalRow({ ...resume, extended } as unknown as PentestRunApproval, when)[1]).toBe(plain);
    }
  });
});

describe("the gauges as the page draws them", () => {
  const html = (rows: ReturnType<typeof gaugeRows>, notes: ReturnType<typeof gaugeNotes> = [], action?: string) =>
    renderToStaticMarkup(createElement(BudgetGauges, { rows, notes, action }));

  test("each gauge is a meter with its value, and an alert is a status line", () => {
    const result = live(96, { spend: { used: 112, cap: 200, cut: 140 } });
    const markup = html(gaugeRows(result), gaugeNotes(result));
    expect(markup).toContain('role="group"');
    expect(markup).toContain('role="meter"');
    expect(markup).toContain('aria-valuenow="80"');
    expect(markup).toContain('data-level="warn"');
    expect(markup).toContain("1h 36m");
    expect(markup).toContain("of 2h");
    expect(markup).toContain("budget-gauge-tick");
    expect(markup).toContain('role="status"');
    expect(markup).toContain("Spend is at 80% of the $140.00 where testing stops.");
    expect(markup).toContain("In 1M · Cache 600K · Out 200K");
  });

  test("a gauge that cannot be measured has no meter, and says so", () => {
    const markup = html(gaugeRows(live(5, { spend: { used: null, cap: 200, cut: 140 } })), gaugeNotes(live(5, { spend: { used: null, cap: 200, cut: 140 } })));
    expect(markup).toContain('data-level="unmeasured"');
    expect(markup).toContain("Unknown");
    expect(markup).toContain("Price unknown: ");
    // Time, tokens and turns still have a bar; the spend has a dashed line instead.
    expect((markup.match(/role="meter"/g) ?? []).length).toBe(3);
    expect(markup).toContain("budget-gauge-empty");
  });

  test("nothing is drawn for a run that has no number to show", () => {
    expect(html([])).toBe("");
  });

  test("the limit that paused the run is marked, and the page's own button is placed with the notes", () => {
    const paused = runGauges({ live: false, now: at(900), allowance: ALLOWANCE, paused: "spend", meter: meter({ stage: "checking", spend: { used: 140, cap: 200, cut: 140 } }), finishedAt: new Date(at(100)).toISOString() });
    const markup = html(gaugeRows(paused), [], "BUTTON");
    expect(markup).toContain('data-cause="true"');
    expect(markup).toContain('data-level="reached"');
    expect(markup).toContain("BUTTON");
  });
});

describe("a code scan's gauges", () => {
  test("its spend is held to its limit, and what nothing limits is a count", () => {
    const result = scanGauges({
      live: true, usage: { input: 900_000, output: 100_000, requests: 40, costUsd: 30 }, budget: { spendUsd: 25, spentUsd: 20 }, elapsedSeconds: 754, cachedTokens: 300_000,
    });
    const rows = gaugeRows(result, { labels: { turns: "Requests" } });
    expect(rows.map(item => item.label)).toEqual(["Time", "Spend", "Tokens", "Requests"]);
    // The limit counts this run only, so what the whole scan has cost (usage.costUsd) is not what the gauge shows.
    expect(row(rows, "spend")).toMatchObject({ value: "$20.00", limit: "of $25.00", level: "warn", fill: 80 });
    expect(row(rows, "time")).toMatchObject({ value: "12m", limit: "", fill: null });
    expect(row(rows, "tokens")).toMatchObject({ value: "1M", limit: "", detail: "In 900K · Cache 300K · Out 100K" });
    expect(row(rows, "turns")).toMatchObject({ value: "40", limit: "" });
  });

  test("a scan paused at its limit shows it as the cause", () => {
    const result = scanGauges({ live: false, usage: { input: 1, output: 1, requests: 1, costUsd: 26 }, budget: { spendUsd: 25, spentUsd: 26 }, paused: { limitUsd: 25 } });
    expect(result.gauges.find(item => item.key === "spend")).toMatchObject({ cause: true, level: "reached" });
    expect(pauseLine("spend", result)).toBe("Paused at the spend limit: $26.00 of $25.00 used.");
  });

  test("a model with no price has an unmeasured spend and no limit that could stop the scan; a scan saved before limits were kept shows only its cost", () => {
    const unknown = scanGauges({ live: false, usage: { input: 5_000, output: 100, requests: 3 } });
    expect(unknown.priceUnknown).toBe(true);
    expect(unknown.gauges.find(item => item.key === "spend")).toMatchObject({ used: null, cap: null, level: "unmeasured" });
    const older = scanGauges({ live: false, usage: { input: 5_000, output: 100, requests: 3, costUsd: 0.75 } });
    expect(older.priceUnknown).toBe(false);
    expect(older.gauges.find(item => item.key === "spend")).toMatchObject({ used: 0.75, cap: null, level: "ok" });
  });

  test("a scan that has asked for nothing yet shows no counts, and one that has just started shows zeros", () => {
    expect(scanGauges({ live: false, usage: { input: 0, output: 0, requests: 0 } }).gauges).toEqual([]);
    expect(scanGauges({ live: true, usage: { input: 0, output: 0, requests: 0 }, budget: { spendUsd: 25, spentUsd: 0 } }).gauges.map(item => item.key)).toEqual(["spend", "tokens", "turns"]);
  });
});
