import { expect, test } from "bun:test";
import {
  HUMAN_CHECK_REASON, humanCheckLabel, humanCheckWhere, mergeChecks, mergeHumanChecks, parseHumanCheck, parseHumanChecks,
} from "../../src/shared/human-checks";
import type { PentestHumanCheck } from "../../src/shared/pentest";

/**
 * Human checks (a CAPTCHA, a one-time-code prompt, a two-factor step) as a run's files carry them. The files are read
 * from disk, so these tests hold the reader to what it promises: nothing is trusted, and a value that is wrong is
 * repaired toward showing more "not tested" lines, never fewer.
 */

const check = (extra: Partial<PentestHumanCheck> = {}): PentestHumanCheck => ({
  kind: "hCaptcha", category: "captcha", host: "app.example.com", path: "/login", via: "frame", count: 1, intents: [], ...extra,
});
const item = (extra: Record<string, unknown> = {}) => ({
  kind: "hCaptcha", category: "captcha", host: "app.example.com", path: "/login", via: "frame", count: 2, first_seen: "2026-12-20T10:00:00+00:00",
  intents: ["authentication and sessions"], status: "not_tested", reason: "a person must decide", ...extra,
});

test("a report's human check is read as the engine wrote it", () => {
  expect(parseHumanCheck(item())).toEqual(check({ count: 2, firstSeen: "2026-12-20T10:00:00+00:00", intents: ["authentication and sessions"] }));
  expect(humanCheckLabel(check())).toBe("hCaptcha at app.example.com/login");
  expect(humanCheckWhere(check({ host: "", path: "" }))).toBe("a route the command did not name");
  expect(HUMAN_CHECK_REASON).toBe("a person must decide");
});

test("what is not a human check is not read as one, and what is wrong in one is repaired, not trusted", () => {
  for (const bad of [undefined, null, "hCaptcha", 7, [], [item()], {}, item({ kind: "" }), item({ kind: 5 }), item({ category: "solved" }), item({ category: undefined })]) {
    expect(parseHumanCheck(bad)).toBeUndefined();
  }
  const repaired = parseHumanCheck(item({
    kind: `  hCaptcha\u0000${"x".repeat(200)}`, host: "h".repeat(500), path: "/a\nb", via: "telepathy", count: -3,
    intents: ["ok", 5, "", "y".repeat(300), ...Array.from({ length: 40 }, (_, index) => `i${index}`)],
  }))!;
  expect(repaired.kind.length).toBe(80);
  expect(repaired.kind).not.toContain("\u0000");
  expect(repaired.host.length).toBe(100);
  expect(repaired.path).toBe("/a b");
  expect(repaired.via).toBe("response"); // the line is kept: dropping it would hide a step that was not tested
  expect(repaired.count).toBe(1);
  expect(repaired.intents.length).toBe(20);
  expect(repaired.intents[0]).toBe("ok");
  expect(parseHumanCheck(item({ count: 2.5 }))!.count).toBe(1);
  expect(parseHumanCheck(item({ count: 10 ** 12 }))!.count).toBe(1_000_000);
});

test("a report that says nothing about human checks says nothing; one that does is read with its probe", () => {
  expect(parseHumanChecks(undefined)).toBeUndefined();
  expect(parseHumanChecks("none")).toBeUndefined();
  expect(parseHumanChecks({ probe: "installed", count: 1, items: [item()] })).toEqual({
    probe: "installed", items: [check({ count: 2, firstSeen: "2026-12-20T10:00:00+00:00", intents: ["authentication and sessions"] })],
  });
  // A run is never shown as watched on a guess: anything but "installed" counts as no probe.
  expect(parseHumanChecks({ probe: "yes", items: [] })).toEqual({ probe: "unavailable", items: [] });
  expect(parseHumanChecks({ items: "x" })).toEqual({ probe: "unavailable", items: [] });
  expect(parseHumanChecks({ probe: "installed", items: [item(), null, 4, item({ kind: "reCAPTCHA", path: "/signup" })] })!.items.map(entry => entry.kind)).toEqual(["hCaptcha", "reCAPTCHA"]);
  expect(parseHumanChecks({ probe: "installed", items: Array.from({ length: 500 }, (_, index) => item({ path: `/p${index}` })) })!.items).toHaveLength(200);
});

test("the same place seen twice is one check, with the counts added and the earliest sighting kept", () => {
  const merged = mergeChecks(
    [check({ count: 2, firstSeen: "2026-12-20T10:05:00+00:00", intents: ["access control"] }), check({ kind: "reCAPTCHA", path: "/signup" })],
    [check({ count: 3, firstSeen: "2026-12-20T10:00:00+00:00", intents: ["injection", "access control"] }), check({ host: "api.example.com" })],
  );
  expect(merged).toHaveLength(3);
  expect(merged[0]).toEqual(check({ count: 5, firstSeen: "2026-12-20T10:00:00+00:00", intents: ["access control", "injection"] }));
  const first = check({ intents: ["a"] });
  mergeChecks([first], [check({ intents: ["b"] })]);
  expect(first.intents).toEqual(["a"]); // what was given is not changed
});

test("a continued run keeps the human checks of both parts, once each, and says the probe was there only if it was in both", () => {
  const earlier = { probe: "installed", count: 1, items: [item({ count: 2 })] };
  const later = { probe: "installed", count: 2, items: [item({ count: 1, first_seen: "2026-12-20T09:00:00+00:00" }), item({ kind: "Two-factor step (2FA)", category: "2fa", path: "/account/verify", via: "field", count: 1, intents: [] })] };
  const merged = mergeHumanChecks(earlier, later)!;
  expect(merged.probe).toBe("installed");
  expect(merged.count).toBe(2);
  expect(merged.items).toEqual([
    { kind: "hCaptcha", category: "captcha", host: "app.example.com", path: "/login", via: "frame", count: 3, first_seen: "2026-12-20T09:00:00+00:00",
      intents: ["authentication and sessions"], status: "not_tested", reason: "a person must decide" },
    { kind: "Two-factor step (2FA)", category: "2fa", host: "app.example.com", path: "/account/verify", via: "field", count: 1, first_seen: "2026-12-20T10:00:00+00:00",
      intents: [], status: "not_tested", reason: "a person must decide" },
  ].map((entry, index) => index === 1 ? { ...entry, first_seen: "2026-12-20T10:00:00+00:00" } : entry));
  expect(mergeHumanChecks(earlier, { ...later, probe: "unavailable" })!.probe).toBe("unavailable");
  expect(mergeHumanChecks({ ...earlier, probe: "unavailable" }, later)!.probe).toBe("unavailable");
  expect(mergeHumanChecks(undefined, later)!.count).toBe(2);
  expect(mergeHumanChecks(earlier, undefined)!.count).toBe(1);
  expect(mergeHumanChecks(undefined, undefined)).toBeUndefined();
  expect(mergeHumanChecks("x", 3)).toBeUndefined();
  expect(mergeHumanChecks({ probe: "installed", items: [] }, { probe: "installed", items: [] })).toEqual({ probe: "installed", count: 0, items: [], note: "" });
});
