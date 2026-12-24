import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PentestAssetHost, PentestEvent, PentestRunActivity, PentestRunDetail } from "../src/shared/pentest";
import type { PentestCoverage } from "../src/shared/pentest-coverage";
import {
  NO_FINDINGS_WARNING, QUIET_AFTER_MS, agoText, lastActivity, listed, readIncomplete, requestFigures, runHealth, tallyAssignments,
  type HealthOptions, type RunHealthView,
} from "../web/src/pages/pentests/run-health";
import { readIntents } from "../src/shared/assignment-control";

/**
 * The Run health card on a run's Overview. The page only reads. These tests hold the card to its promise: it lists what the run's own
 * record says was not tested, it never reads a missing record as "all good", it says that no findings is not a sound target, and it
 * never claims more than the record holds.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");

const T0 = Date.UTC(2026, 11, 23, 10, 0, 0);
const iso = (offsetSeconds: number) => new Date(T0 + offsetSeconds * 1000).toISOString();
const ended: HealthOptions = { live: false, now: T0 + 3_600_000 };
const live = (secondsAfter = 30): HealthOptions => ({ live: true, now: T0 + secondsAfter * 1000 });

type Report = NonNullable<PentestRunDetail["report"]>;
const report = (extra: Partial<Report> = {}): Report => ({ findings: [], unproven: [], rejected: [], ...extra });
const finding = { id: "F001", title: "Reflected XSS" } as unknown as Report["findings"][number];
const coverage = (extra: Partial<PentestCoverage> = {}): PentestCoverage => ({
  percent: 100, pairs: 10, pairsAttacked: 10, routes: 5, routesAttacked: 5, routesNotAttacked: 0, routesNeverAsSecondUser: 0, classesNotExamined: [], familiesNotExamined: [],
  pairsHandedOutStillEmpty: 0, readings: 5, readingsFailed: 0, next: [], final: true, ...extra,
});
const run = (extra: Partial<PentestRunDetail> = {}): PentestRunDetail => ({
  id: "r1", engagementId: "e1", state: "complete", startedAt: iso(0), finishedAt: iso(600), model: "m", phase: "Complete", findings: 0,
  events: [{ at: iso(1), event: "phase", text: "mapping https://app.example.com" }, { at: iso(600), event: "done" }],
  report: report({ coverage: coverage() }), ...extra,
});
const health = (detail: PentestRunDetail, options: HealthOptions = ended, activity?: PentestRunActivity): RunHealthView => {
  const view = runHealth(detail, activity, options);
  if (!view) throw new Error("expected a card");
  return view;
};
const ids = (view: RunHealthView) => view.gaps.map(gap => gap.id);
const text = (view: RunHealthView) => [view.title, view.warning, view.summary, ...view.gaps.map(gap => gap.text), ...view.figures.flatMap(figure => [figure.label, figure.value, figure.note])].join("\n");

let tick = 0;
const node = (key: string, label: string, data: Record<string, unknown> = {}): PentestEvent => ({ at: iso(2 + tick++), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label, data: { status: "open", priority: 5, ...data } });
const update = (key: string, data: Record<string, unknown>): PentestEvent => ({ at: iso(2 + tick++), event: "graph", op: "update", id: `intent:${key}`, data });
const assets = (...hosts: Partial<PentestAssetHost>[]): PentestRunActivity => ({
  available: true, trace: [], mappingRequests: 0, safeguards: { refusals: [], blocked: 0 } as unknown as PentestRunActivity["safeguards"], report: false,
  assets: hosts.map(host => ({ host: "app.example.com", inScope: true, requests: 0, blocked: 0, findings: 0, endpoints: [], ...host })),
});

describe("a run with no findings", () => {
  test("says that no findings does not mean the target is sound, even when nothing is recorded as untested", () => {
    const view = health(run());
    expect(view.warning).toBe(NO_FINDINGS_WARNING);
    expect(view.warning).toBe("No findings does not mean the target is sound.");
    expect(view.tone).toBe("none");
    expect(view.title).toBe("No gaps recorded");
    expect(view.gaps).toEqual([]);
    // It says what the record holds and what it does not: never that the target is fine.
    expect(view.summary).toContain("only covers what its testers tried");
    expect(text(view)).not.toMatch(/\b(secure|safe|healthy|clean|all good|no issues)\b/i);
  });

  test("lists what was not tested, with the sentence above it", () => {
    const view = health(run({
      report: report({
        coverage: coverage({ routesNotAttacked: 2, routesNeverAsSecondUser: 4, classesNotExamined: ["injection", "race_condition"], familiesSkipped: ["client-side"] }),
        incomplete: { assignments_not_covered: ["access control on /api/users", "injection on /search"], model_errors: 7 },
      }),
    }));
    expect(view.tone).toBe("gaps");
    expect(view.title).toBe("Coverage is incomplete");
    expect(view.warning).toBe(NO_FINDINGS_WARNING);
    expect(view.summary).toBe("This is what was not tested, as far as the run's record shows:");
    expect(ids(view)).toEqual(["not-covered", "routes-not-attacked", "routes-no-second-user", "classes-not-examined", "families-left-out"]);
    const byId = Object.fromEntries(view.gaps.map(gap => [gap.id, gap.text]));
    expect(byId["not-covered"]).toBe("2 assignments could not be covered because the model kept failing (access control on /api/users and injection on /search), after 7 model errors.");
    expect(byId["routes-not-attacked"]).toBe("2 routes of 5 had no attack seen on them, in the commands the testers ran.");
    expect(byId["routes-no-second-user"]).toBe("4 routes of 5 were never requested as a second user: no such request was seen on them, in the commands the testers ran.");
    expect(byId["classes-not-examined"]).toBe("2 attack classes were not examined: no command sent them to any route (Injection and Race condition).");
    expect(byId["families-left-out"]).toContain("client-side");
  });

  test("a run that kept no coverage record says so instead of reading as fully covered", () => {
    const view = health(run({ report: report() }));
    expect(ids(view)).toEqual(["no-coverage"]);
    expect(view.gaps[0]!.text).toBe("This run kept no coverage record, so which routes were attacked is not known.");
    expect(view.tone).toBe("gaps");
  });

  test("the journal's latest coverage stands in for a report that has none", () => {
    const event: PentestEvent = { at: iso(100), event: "coverage", pairs: 10, pairs_attacked: 5, routes: 6, routes_attacked: 3, routes_not_attacked: 3, final: true };
    const view = health(run({ report: undefined, events: [event] }));
    expect(view.gaps.find(gap => gap.id === "routes-not-attacked")!.text).toContain("3 routes of 6");
    expect(ids(view)).not.toContain("no-coverage");
  });
});

describe("a run with findings", () => {
  test("has no warning sentence, but still lists what was not tested", () => {
    const view = health(run({ report: report({ findings: [finding], coverage: coverage({ routesNotAttacked: 1 }) }) }));
    expect(view.warning).toBe("");
    expect(view.tone).toBe("gaps");
    expect(view.summary).toBe("The findings are what was found in what was tested. As far as the run's record shows, this was not tested:");
    expect(ids(view)).toEqual(["routes-not-attacked"]);
    expect(view.gaps[0]!.text).toBe("1 route of 5 had no attack seen on it, in the commands the testers ran.");
  });

  test("with nothing recorded as untested it still does not say the target is sound", () => {
    const view = health(run({ report: report({ findings: [finding], coverage: coverage() }) }));
    expect(view.warning).toBe("");
    expect(view.title).toBe("No gaps recorded");
    expect(text(view)).not.toMatch(/\b(secure|safe|healthy|clean|all good|no issues)\b/i);
  });
});

describe("why the run stopped", () => {
  test("a run paused at a limit says the limit and what it means for coverage", () => {
    const view = health(run({ paused: "spend", stopCause: "spend_cap" }));
    expect(view.gaps[0]).toEqual({ id: "stopped", tab: "overview", text: "The pentest's spend limit was reached, so testing stopped there and the coverage may be partial." });
  });

  test("the cause is read from the report when the run does not carry it, and a pause beats a report that says completed", () => {
    expect(health(run({ report: report({ coverage: coverage(), stop_cause: "deadline" }) })).gaps[0]!.id).toBe("stopped");
    const paused = health(run({ paused: "time", report: report({ coverage: coverage(), stop_cause: "completed" }) }));
    expect(paused.gaps[0]!.text).toContain("time limit was reached");
  });

  test("a run that finished on its own says nothing about stopping", () => {
    expect(ids(health(run({ stopCause: "completed" })))).toEqual([]);
  });

  test("a cancelled run and a failed run with no cause both say it was not finished", () => {
    expect(health(run({ state: "cancelled", stopCause: "cancelled" })).gaps[0]!.text).toContain("stopped before it finished");
    // A run stopped by hand before the cause was recorded says the same.
    expect(health(run({ state: "cancelled", report: report({ coverage: coverage() }) })).gaps[0]!.text).toContain("stopped before it finished");
    const failed = health(run({ state: "failed", report: undefined, events: [] }));
    expect(failed.gaps[0]!.text).toBe("The run failed before it finished, so the testing it had left was not done.");
    expect(failed.warning).toBe(NO_FINDINGS_WARNING);
  });

  test("testing that stopped on an error is said once, without the engine's raw text", () => {
    const raw = "RuntimeError: the provider refused the request (marker-8f3a) at https://models.example.com";
    const view = health(run({ report: report({ coverage: coverage(), incomplete: { testing_error: raw } }) }));
    expect(ids(view)).toEqual(["testing-error"]);
    expect(text(view)).not.toContain("marker-8f3a");
    expect(text(view)).not.toContain("RuntimeError");
    // When the run's own cause already says it stopped on an error, it is not said twice.
    expect(ids(health(run({ stopCause: "error", report: report({ coverage: coverage(), incomplete: { testing_error: raw } }) })))).toEqual(["stopped"]);
  });
});

describe("assignments", () => {
  const events = (): PentestEvent[] => [
    node("a", "access control on /api/users", { status: "open" }), update("a", { status: "found", findings: 1, worker: "w1" }),
    node("b", "injection on /search"), update("b", { status: "clean", worker: "w1" }),
    node("c", "xss on /comment"), update("c", { status: "blocked", reason: "same error 5 times" }),
    node("d", "login flow"), update("d", { status: "blocked", human_checks: [{ kind: "hCaptcha", host: "app.example.com", path: "/login" }] }),
    node("e", "reports export"), update("e", { status: "blocked", not_started: true }),
    node("f", "admin panel"), update("f", { status: "cancelled", reason: "out of focus" }),
    node("g", "file upload"),
    node("h", "ssrf on /fetch"), update("h", { status: "claimed", worker: "w2" }),
  ];

  test("counts the finished ones and says how the others ended", () => {
    const tally = tallyAssignments(readIntents(events()));
    expect({ total: tally.total, finished: tally.finished, blocked: tally.blocked.length, atCheck: tally.blockedAtCheck, notStarted: tally.notStarted, cancelled: tally.cancelled.length, waiting: tally.waiting.length, working: tally.working.length })
      .toEqual({ total: 8, finished: 2, blocked: 3, atCheck: 1, notStarted: 1, cancelled: 1, waiting: 1, working: 1 });
    const view = health(run({ events: events() }));
    const figure = view.figures.find(item => item.id === "assignments")!;
    expect(figure.value).toBe("2 of 8");
    expect(figure.note).toBe("3 blocked · 1 cancelled · 2 unfinished");
    expect(figure.attention).toBe(true);
  });

  test("an ended run names the blocked, unstarted, cancelled and unfinished assignments, each in its own line", () => {
    const view = health(run({ events: events() }));
    const byId = Object.fromEntries(view.gaps.map(gap => [gap.id, gap.text]));
    expect(byId.unfinished).toBe("2 assignments had not finished when the run ended (1 never started): ssrf on /fetch and file upload.");
    expect(byId.blocked).toBe("1 assignment ended blocked before it finished, so what it had not reached was not tested: xss on /comment.");
    expect(byId["not-started"]).toBe("1 assignment was never started because the run could not pay for it.");
    expect(byId.cancelled).toBe("1 assignment was cancelled by you, so what it had not reached was not tested.");
    expect(byId["human-checks"]).toBeUndefined();
  });

  test("a human check is its own line and is not counted a second time as a blocked assignment", () => {
    const view = health(run({ events: [node("d", "login flow"), update("d", { status: "blocked", human_checks: [{ kind: "hCaptcha", host: "app.example.com", path: "/login" }] })],
      report: report({ coverage: coverage(), human_checks: { probe: "installed", items: [{ kind: "hCaptcha", category: "captcha", host: "app.example.com", path: "/login", via: "frame", count: 2, intents: ["login flow"] }] } }) }));
    expect(ids(view)).toEqual(["human-checks"]);
    expect(view.gaps[0]!.text).toBe("1 step stood behind a human check (a CAPTCHA, a code prompt or a two-factor step) and was not tested: a person must decide.");
  });

  test("a run with no probe for human checks says that one could have gone unnoticed", () => {
    const view = health(run({ report: report({ coverage: coverage(), human_checks: { probe: "unavailable", items: [] } }) }));
    expect(ids(view)).toEqual(["human-probe"]);
    expect(view.gaps[0]!.text).toContain("would not have been noticed");
  });

  test("a run with no assignment record has no figure to show, not a zero", () => {
    const figure = health(run()).figures.find(item => item.id === "assignments")!;
    expect(figure).toMatchObject({ value: "—", note: "No assignment record", attention: false });
  });

  test("every assignment finished leaves nothing to list", () => {
    const view = health(run({ events: [node("a", "one"), update("a", { status: "found" }), node("b", "two"), update("b", { status: "clean" })] }));
    expect(view.figures.find(item => item.id === "assignments")).toMatchObject({ value: "2 of 2", note: "0 blocked", attention: false });
    expect(view.gaps).toEqual([]);
  });

  test("labels the engine wrote are cut and stripped of control characters", () => {
    const label = `x\u0000${"y".repeat(200)}`;
    const view = health(run({ events: [node("a", label), update("a", { status: "blocked" })] }));
    const line = view.gaps.find(gap => gap.id === "blocked")!.text;
    expect(line).not.toContain("\u0000");
    expect(line.length).toBeLessThan(200);
  });
});

describe("mapping", () => {
  const quality = (verdict: string, statuses: string[]) => ({
    verdict, final: true, note: "n", facts: {}, toldCount: 0, told: [], skipped: "",
    checks: statuses.map((status, index) => ({ id: `c${index}`, label: `Check ${index}`, status, measured: 1, needed: 2, detail: "d", owner: "platform" })),
  }) as unknown as NonNullable<Report["mapping_quality"]>;

  test("a thin mapping is named with the checks that came up short", () => {
    const view = health(run({ report: report({ coverage: coverage(), mapping_quality: quality("thin", ["met", "missing", "missing", "not_applicable"]) }) }));
    expect(view.gaps[0]).toMatchObject({ id: "thin-mapping" });
    expect(view.gaps[0]!.text).toBe("Mapping came up short on 2 of 3 checks (Check 1 and Check 2), so routes it missed may not have been tested.");
  });

  test("a mapping that could not be measured is never called sufficient", () => {
    const view = health(run({ report: report({ coverage: coverage(), mapping_quality: quality("not_measured", ["met", "unknown"]) }) }));
    expect(ids(view)).toEqual(["mapping-unmeasured"]);
  });

  test("a sufficient mapping adds no line", () => {
    expect(ids(health(run({ report: report({ coverage: coverage(), mapping_quality: quality("sufficient", ["met", "met"]) }) })))).toEqual([]);
  });
});

describe("a run that still works", () => {
  test("is in progress, says that no findings yet is not a sound target, and lists no coverage gaps before the end", () => {
    const view = health(run({ state: "running", report: undefined, events: [{ at: iso(1), event: "phase", text: "mapping" }, { at: iso(20), event: "coverage", pairs: 10, routes: 6, routes_not_attacked: 6 }] }), live());
    expect(view.tone).toBe("pending");
    expect(view.title).toBe("Run in progress");
    expect(view.warning).toBe("No findings yet does not mean the target is sound.");
    expect(ids(view)).toEqual([]);
    expect(view.summary).toContain("still working");
  });

  test("lists the assignments still to do and what is already blocked or cancelled", () => {
    const events = [node("a", "one"), update("a", { status: "clean" }), node("b", "two"), update("b", { status: "claimed", worker: "w1" }), node("c", "three"), node("d", "four"), update("d", { status: "cancelled" })];
    const view = health(run({ state: "running", report: undefined, events }), live());
    expect(ids(view)).toEqual(["pending", "cancelled"]);
    expect(view.gaps[0]!.text).toBe("2 assignments have not finished yet.");
    expect(view.figures.find(item => item.id === "assignments")).toMatchObject({ value: "1 of 4", note: "0 blocked · 1 cancelled · 2 to do" });
  });

  test("a finding streamed so far removes the sentence about no findings", () => {
    const streamed: PentestEvent = { at: iso(40), event: "finding", disposition: "findings", finding: { id: "F001" } };
    expect(health(run({ state: "running", report: undefined, events: [streamed] }), live()).warning).toBe("");
    // A candidate that is not yet verified is not a finding.
    const candidate: PentestEvent = { at: iso(40), event: "candidate", title: "maybe" };
    expect(health(run({ state: "running", report: undefined, events: [candidate] }), live()).warning).toContain("No findings yet");
  });

  test("goes quiet after ten minutes without an event, unless the owner holds an assignment", () => {
    const events = [{ at: iso(5), event: "phase", text: "testing" }];
    const quiet = health(run({ state: "running", report: undefined, events }), live(5 + QUIET_AFTER_MS / 1000 + 1));
    const figure = quiet.figures.find(item => item.id === "activity")!;
    expect(figure.attention).toBe(true);
    expect(figure.note).toContain("Quiet since");
    expect(figure.value).toBe("10 min ago");
    const calm = health(run({ state: "running", report: undefined, events }), live(60)).figures.find(item => item.id === "activity")!;
    expect(calm.attention).toBe(false);
    // The assignment is written at the same old time as the last event, so that only the hold can keep the card calm. Without the hold, the
    // same journal is quiet: the control below fails if the node's time were recent, which would hide whether the hold guard still works.
    const worked = (data: Record<string, unknown>): PentestEvent => ({ ...node("a", "one", { status: "claimed", ...data }), at: iso(5) });
    const afterQuiet = live(5 + QUIET_AFTER_MS / 1000 + 1);
    const running = health(run({ state: "running", report: undefined, events: [...events, worked({})] }), afterQuiet).figures.find(item => item.id === "activity")!;
    expect(running.attention).toBe(true);
    expect(running.note).toContain("Quiet since");
    for (const hold of ["pausing", "paused", "cancelling"]) {
      const held = health(run({ state: "running", report: undefined, events: [...events, worked({ hold })] }), afterQuiet).figures.find(item => item.id === "activity")!;
      expect(held.attention).toBe(false);
      expect(held.note).not.toContain("Quiet since");
    }
  });

  test("an ended run is never called quiet", () => {
    expect(health(run()).figures.find(item => item.id === "activity")!.attention).toBe(false);
  });
});

describe("last activity", () => {
  test("is the latest event that has a readable time", () => {
    const events = [{ at: iso(30) }, { at: iso(90) }, { at: "not a time" }, { at: 5 }, {}, { at: iso(60) }];
    expect(lastActivity(events)).toEqual({ at: iso(90), ms: T0 + 90_000 });
    expect(lastActivity([])).toBeUndefined();
    expect(lastActivity([{ at: "never" }])).toBeUndefined();
  });

  test("shows how long ago and the time as the dashboard formats it", () => {
    const view = health(run({ events: [{ at: iso(600), event: "done" }] }), { ...ended, formatTime: stamp => `at ${stamp.slice(11, 19)}` });
    const figure = view.figures.find(item => item.id === "activity")!;
    expect(figure).toMatchObject({ label: "Last activity", value: "50 min ago", note: "at 10:10:00" });
    expect(view.lastActivityAt).toBe(iso(600));
  });

  test("with no event says so", () => {
    const figure = health(run({ events: [], report: undefined }), live()).figures.find(item => item.id === "activity")!;
    expect(figure).toMatchObject({ value: "—", note: "Nothing recorded yet" });
    expect(health(run({ events: [] })).figures.find(item => item.id === "activity")!.note).toBe("No event recorded");
  });

  test("words the time that went by", () => {
    expect([-5000, 0, 9_999, 10_000, 59_999, 60_000, 3_599_000, 3_600_000, 47 * 3_600_000, 48 * 3_600_000, 5 * 86_400_000].map(agoText))
      .toEqual(["just now", "just now", "just now", "10 s ago", "59 s ago", "1 min ago", "59 min ago", "1 h ago", "47 h ago", "2 days ago", "5 days ago"]);
  });
});

describe("requests", () => {
  test("come from the report's account of the proxy once the run ended", () => {
    const view = health(run({ report: report({ coverage: coverage(), traffic: { requests_allowed: 1204, requests_blocked_out_of_scope: 12 } }) }));
    expect(view.figures.find(item => item.id === "requests")).toMatchObject({ label: "Requests", value: "1,204", note: "12 blocked by the proxy" });
    const none = health(run({ report: report({ coverage: coverage(), traffic: { requests_allowed: 40, requests_blocked_out_of_scope: 0 } }) }));
    expect(none.figures.find(item => item.id === "requests")!.note).toBe("None blocked");
  });

  test("come from the proxy log while the run works, and are not invented without one", () => {
    const sent = health(run({ state: "running", report: undefined, events: [] }), live(), assets({ requests: 30, blocked: 1 }, { host: "cdn.example.net", inScope: false, requests: 0, blocked: 2 }));
    expect(sent.figures.find(item => item.id === "requests")).toMatchObject({ label: "Requests so far", value: "30", note: "3 blocked by the proxy" });
    const unknown = health(run({ state: "running", report: undefined, events: [] }), live());
    expect(unknown.figures.find(item => item.id === "requests")).toMatchObject({ value: "—", note: "" });
    expect(health(run({ report: report({ coverage: coverage() }) })).figures.find(item => item.id === "requests")).toMatchObject({ value: "—", note: "Not recorded" });
  });

  test("a damaged traffic record is not read as zero requests", () => {
    expect(requestFigures({ report: { ...report(), traffic: { requests_allowed: "many" as unknown as number } } }, undefined)).toBeUndefined();
    expect(requestFigures({ report: { ...report(), traffic: { requests_allowed: -3 } } }, undefined)).toBeUndefined();
    expect(requestFigures({ report: { ...report(), traffic: { requests_allowed: 0 } } }, undefined)).toEqual({ allowed: 0, blocked: undefined });
  });
});

describe("the report's incomplete field", () => {
  test("is read defensively: only strings and counts are kept", () => {
    expect(readIncomplete({ assignments_not_covered: ["a", "", 3, null, " b\n"], model_errors: 4 })).toEqual({ lost: ["a", "b"], modelErrors: 4, stoppedOnError: false });
    expect(readIncomplete({ testing_error: "boom" })).toEqual({ lost: [], modelErrors: 0, stoppedOnError: true });
    expect(readIncomplete({ model_errors: 9 })).toBeUndefined();
    for (const bad of [undefined, null, "incomplete", 4, [], {}, { assignments_not_covered: "a" }, { testing_error: "  " }, { assignments_not_covered: [] }]) {
      expect(readIncomplete(bad)).toBeUndefined();
    }
  });

  test("a damaged field adds no line and does not break the card", () => {
    const view = health(run({ report: report({ coverage: coverage(), incomplete: "oops" as unknown as Report["incomplete"] }) }));
    expect(view.gaps).toEqual([]);
  });
});

describe("what the card never does", () => {
  test("a retest has no card: it replays one proof and tests nothing else", () => {
    expect(runHealth(run({ retest: { issue: "i1", title: "XSS" } }), undefined, ended)).toBeUndefined();
  });

  test("has no state that reads as a pass", () => {
    const tones = new Set<string>();
    for (const detail of [run(), run({ report: report({ findings: [finding], coverage: coverage() }) }), run({ report: report() }), run({ state: "failed", report: undefined })]) tones.add(health(detail).tone);
    tones.add(health(run({ state: "running", report: undefined }), live()).tone);
    expect([...tones].sort()).toEqual(["gaps", "none", "pending"]);
    const style = source("web/src/pages/pentests/run-health.css");
    expect(style).not.toContain("var(--success)");
  });

  test("the lists of words are plain", () => {
    expect(listed([])).toBe("");
    expect(listed(["a"])).toBe("a");
    expect(listed(["a", "b"])).toBe("a and b");
    expect(listed(["a", "b", "c"])).toBe("a, b and c");
    expect(listed(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more");
    expect(listed(["a", "", "b"])).toBe("a and b");
  });

  test("the card only reads: it sends nothing and starts nothing", () => {
    for (const path of ["web/src/pages/pentests/run-health.ts", "web/src/pages/pentests/RunHealth.tsx"]) {
      const code = source(path);
      expect(code).not.toMatch(/\bfetch\(|\brequest\(|\bXMLHttpRequest\b|\bsendBeacon\b|\bWebSocket\b|\bEventSource\b/);
      expect(code).not.toMatch(/Consent|onClick|<Button|method:\s*"POST"/);
    }
  });

  test("the Overview shows it, once, right after the figures and the cost note", () => {
    const page = source("web/src/pages/pentests/PentestRunPage.tsx");
    expect(page.match(/<RunHealth /g)).toHaveLength(1);
    expect(page.indexOf("<RunCostNote run={run} />")).toBeLessThan(page.indexOf("<RunHealth "));
    expect(page.indexOf("<RunHealth ")).toBeLessThan(page.indexOf("<MappingQuality "));
  });
});
