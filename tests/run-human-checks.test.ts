import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PentestEvent, PentestHumanCheck, PentestRunDetail } from "../src/shared/pentest";
import { assignmentHumanChecks, checkDetail, checkPill, humanChecksNote, runHumanChecks } from "../web/src/pages/pentests/run-human-checks";

/**
 * What the run page says about human checks: the pill beside an assignment that met one, and the list of what was
 * not tested. The page only reads. These tests hold the words to the promise: a check is "not tested: a person must
 * decide", an assignment that found nothing and met one is blocked and never reads as clean, and nothing is invented.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");

const check = (extra: Partial<PentestHumanCheck> = {}): PentestHumanCheck => ({
  kind: "hCaptcha", category: "captcha", host: "app.example.com", path: "/login", via: "frame", count: 1, intents: [], ...extra,
});
const event = (extra: Record<string, unknown>): PentestEvent => ({ at: "2026-12-20T10:00:00.000Z", event: "human_check", kind: "hCaptcha", category: "captcha", host: "app.example.com", path: "/login", via: "frame", intent: "", ...extra });
const run = (events: PentestEvent[], report?: PentestRunDetail["report"]): Pick<PentestRunDetail, "events" | "report"> => ({ events, report });
const report = (human_checks: NonNullable<PentestRunDetail["report"]>["human_checks"]): PentestRunDetail["report"] => ({ findings: [], unproven: [], rejected: [], human_checks });

test("an assignment that found nothing and met a check is blocked, and says which check and where", () => {
  const found = assignmentHumanChecks({ status: "blocked", human_checks: [{ kind: "hCaptcha", host: "app.example.com", path: "/login" }], reason: "not tested" })!;
  expect(found.blocked).toBe(true);
  expect(found.pill).toBe("Blocked: human check (hCaptcha)");
  expect(found.summary).toBe("Not tested: hCaptcha at app.example.com/login. A person must decide; the platform never tries to solve, skip or evade a human check.");
});

test("an assignment that found something stays what it was and says what it could not test", () => {
  const partly = assignmentHumanChecks({ status: "found", findings: 2, human_checks: [{ kind: "Two-factor step (2FA)", host: "app.example.com", path: "/account/verify" }] })!;
  expect(partly.blocked).toBe(false);
  expect(partly.pill).toBe("Not tested: human check (Two-factor step (2FA))");
  expect(assignmentHumanChecks({ status: "claimed", human_checks: [{ kind: "hCaptcha", host: "", path: "" }] })!.blocked).toBe(false);
});

test("the pill names each kind once and keeps long lists short", () => {
  const many = ["hCaptcha", "reCAPTCHA", "hCaptcha", "Cloudflare Turnstile", "GeeTest"].map(kind => ({ kind, host: "app.example.com", path: "/x" }));
  expect(assignmentHumanChecks({ status: "blocked", human_checks: many.slice(0, 3) })!.pill).toBe("Blocked: human check (hCaptcha, reCAPTCHA)");
  expect(assignmentHumanChecks({ status: "blocked", human_checks: many })!.pill).toBe("Blocked: human check (hCaptcha, reCAPTCHA and 2 more)");
  expect(assignmentHumanChecks({ status: "blocked", human_checks: many })!.summary).toContain("and 2 more.");
});

test("an assignment with no check, or with data that is not one, shows nothing", () => {
  for (const data of [{}, { status: "blocked" }, { status: "blocked", human_checks: [] }, { human_checks: "hCaptcha" }, { human_checks: [null, 4, "x", {}, { kind: "" }, { kind: 3 }] }, { status: "blocked", reason: "spend limit reached" }]) {
    expect(assignmentHumanChecks(data)).toBeUndefined();
  }
  const cut = assignmentHumanChecks({ status: "blocked", human_checks: [{ kind: `h\u0000${"x".repeat(200)}`, host: 5, path: "/a\nb" }] })!;
  expect(cut.checks[0]).toEqual({ kind: `h ${"x".repeat(78)}`, host: "", path: "/a b" });
});

test("a finished run's report is the record of its human checks; a live run reads them from its events", () => {
  const finished = runHumanChecks(run([event({})], report({ probe: "installed", items: [check({ path: "/signup", count: 4 })] })));
  expect(finished).toEqual({ checks: [check({ path: "/signup", count: 4 })], probe: "installed" });
  const live = runHumanChecks(run([
    event({ at: "2026-12-20T10:00:30.000Z", kind: "reCAPTCHA", path: "/signup", intent: "access control" }),
    event({ at: "2026-12-20T10:00:10.000Z" }), event({ at: "2026-12-20T10:00:50.000Z" }),
    { at: "2026-12-20T10:00:55.000Z", event: "progress", text: "human check detected: nothing here counts" },
    event({ kind: "" }), event({ category: "solved" }),
  ]));
  expect(live.probe).toBeUndefined();
  expect(live.checks.map(item => [item.kind, item.path, item.count, item.firstSeen])).toEqual([
    ["hCaptcha", "/login", 2, "2026-12-20T10:00:10.000Z"], ["reCAPTCHA", "/signup", 1, "2026-12-20T10:00:30.000Z"],
  ]);
  expect(live.checks[1]!.intents).toEqual(["access control"]);
  // An older run has no human checks on record and its events have none: nothing is shown.
  expect(runHumanChecks(run([{ at: "2026-12-20T10:00:00.000Z", event: "phase", text: "testing" }], report(undefined)))).toEqual({ checks: [] });
});

test("the list says what a check was seen by, and the note never promises more than the platform does", () => {
  expect(checkPill(check())).toBe("Blocked: human check (hCaptcha)");
  expect(checkDetail(check({ count: 3, via: "frame", intents: ["access control", "injection"] }))).toBe("Seen 3 times while testing access control, injection. Recognised by a frame from the provider.");
  expect(checkDetail(check({ via: "field" }))).toBe("Seen once. Recognised by an input for the code.");
  const note = humanChecksNote({ checks: [check()], probe: "installed" });
  expect(note).toContain("never tries to solve, skip or evade");
  expect(note).toContain("nothing behind them was tested");
  expect(humanChecksNote({ checks: [], probe: "installed" })).toBe("");
  expect(humanChecksNote({ checks: [] })).toBe("");
  expect(humanChecksNote({ checks: [], probe: "unavailable" })).toContain("could not be set up");
  expect(humanChecksNote({ checks: [], probe: "unavailable" })).toContain("would not have been noticed");
});

test("the run page only reads: nothing in it can pass, retry or override a human check", () => {
  for (const path of ["web/src/pages/pentests/run-human-checks.ts", "web/src/pages/pentests/run-human-checks.css", "src/shared/human-checks.ts"]) {
    const code = source(path);
    expect(code).not.toMatch(/\b(?:fetch|request)\(|\bonClick\b|method:\s*"(?:POST|PUT|PATCH|DELETE)"/);
  }
  const page = source("web/src/pages/pentests/PentestRunPage.tsx");
  const block = page.slice(page.indexOf("function NotTested"), page.indexOf("function Traffic"));
  expect(block).not.toMatch(/onClick|<Button|<button|request\(/);
});
