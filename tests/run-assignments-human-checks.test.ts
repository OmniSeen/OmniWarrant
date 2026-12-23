import { expect, test } from "bun:test";
import type { PentestEvent, PentestRunActivity, PentestRunDetail } from "../src/shared/pentest";
import { assignmentsOf } from "../web/src/pages/pentests/PentestRunPage";

/**
 * The run page's Assignments tab with human checks (a CAPTCHA, a code prompt, a two-factor step). An assignment that
 * found nothing and met one was not tested there: it reads "Blocked: human check (hCaptcha)", never "no findings" and
 * never as a failure. The events have the shape the engine publishes for a work item's graph node.
 */

let tick = 0;
const at = () => new Date(Date.UTC(2026, 11, 20, 11, 0, tick++)).toISOString();
const intent = (key: string, label: string, closed: Record<string, unknown>): PentestEvent[] => [
  { at: at(), event: "graph", op: "node", id: `intent:${key}`, kind: "intent", label, data: { status: "open", priority: 5 } },
  { at: at(), event: "graph", op: "update", id: `intent:${key}`, data: { status: "claimed", worker: "w1" } },
  { at: at(), event: "graph", op: "update", id: `intent:${key}`, data: { lease_until: null, commands: 5, attempts: 1, ...closed } },
];

const login = { kind: "hCaptcha", host: "app.example.com", path: "/login" };
const verify = { kind: "Two-factor step (2FA)", host: "app.example.com", path: "/account/verify" };
const reason = "not tested: human check (hCaptcha at app.example.com/login). a person must decide.";

const detail = (events: PentestEvent[], state = "complete") => ({ state, events, report: undefined }) as unknown as PentestRunDetail;
const activity = { available: true, trace: [], assets: [], mappingRequests: 0, safeguards: undefined, report: true } as unknown as PentestRunActivity;
const only = (events: PentestEvent[], state = "complete") => assignmentsOf(detail(events, state), activity)[0]!;

test("an assignment that found nothing and met a check is blocked, says which check, and is not a failure", () => {
  const item = only(intent("authentication", "authentication", { status: "blocked", findings: 0, human_checks: [login], reason }));
  expect(item.status).toBe("blocked");
  expect(item.pill).toBe("Blocked: human check (hCaptcha)");
  expect(item.produced[0]).toBe("Blocked: human check (hCaptcha)");
  expect(item.summary).toBe("Not tested: hCaptcha at app.example.com/login. A person must decide; the platform never tries to solve, skip or evade a human check.");
  // The engine's own reason must not hide what a person has to decide.
  expect(item.summary).not.toContain("stalled");
});

test("an assignment that was stopped for another reason is still a failure, and shows no human check", () => {
  const item = only(intent("authentication", "authentication", { status: "blocked", findings: 0, reason: "spend limit reached" }));
  expect(item.status).toBe("failed");
  expect(item.pill).toBeUndefined();
  expect(item.produced[0]).toBe("Stopped before finishing");
});

test("a check and a stall are both said: the check first, because it is what a person must decide", () => {
  const item = only(intent("authentication", "authentication", {
    status: "blocked", findings: 0, human_checks: [login], stalled: "failure", stalled_after: 5, reason: "stalled: the same command failed the same way 5 times" }));
  expect(item.status).toBe("blocked");
  expect(item.produced.slice(0, 2)).toEqual(["Blocked: human check (hCaptcha)", "Blocked: same error 5 times"]);
});

test("an assignment that found something stays complete and says what it could not test", () => {
  const item = only(intent("access-control", "access control", { status: "found", findings: 2, human_checks: [verify] }));
  expect(item.status).toBe("completed");
  expect(item.pill).toBe("Not tested: human check (Two-factor step (2FA))");
  expect(item.produced[0]).toBe("2 candidate findings");
  expect(item.produced).toContain("Not tested: Two-factor step (2FA) at app.example.com/account/verify. A person must decide; the platform never tries to solve, skip or evade a human check.");
});

test("an assignment that met no check reads as it did before", () => {
  const clean = only(intent("injection", "injection", { status: "clean", findings: 0 }));
  expect(clean.status).toBe("completed");
  expect(clean.pill).toBeUndefined();
  expect(clean.produced[0]).toBe("No findings · scope not recorded");
  // A check named on a work item that is still running does not close it.
  const running = only(intent("injection", "injection", { status: "claimed", human_checks: [login] }), "running");
  expect(running.status).toBe("running");
});
