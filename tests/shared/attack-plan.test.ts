import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ATTACK_FAMILIES,
  ATTACK_FAMILY_KEYS,
  DEFAULT_PLAN_LIMITS,
  KEEP_ONE_FAMILY,
  PLAN_NOT_A_FILTER,
  RESERVE_SHARE_OF_TESTING,
  TESTING_SHARE_OF_SPEND,
  attackFamily,
  attackPlanSchema,
  estimateLines,
  estimatePlan,
  normalizeSkip,
  planProblem,
  planSummary,
  planToSave,
  planWarning,
  readRecordedPlan,
  recordedPlanText,
  setFamilyKept,
  skippedFamilies,
  storedPlanProblem,
  wordList,
  workersPlanProblem,
} from "../../src/shared/attack-plan";
import { engagementInputSchema, engagementPatchSchema } from "../../src/shared/pentest";
import { DEFAULT_PENTEST_WORKERS } from "../../src/shared/pentest-workers";
import { coverageStat, readCoverage } from "../../src/shared/pentest-coverage";

/**
 * The attack plan: the families of weakness a pentest's testers are assigned, and the ones its owner left out. The list is the engine's,
 * read here from its own source, and the plan can only take assignments away: what it saves is the families left out, never the families kept.
 */

const ENGINE = resolve(import.meta.dir, "../../src/harnesses/pentest/engine/src/ph4");
const engineSource = (name: string) => readFileSync(join(ENGINE, name), "utf8").replace(/\r\n?/g, "\n");

const KEYS = [...ATTACK_FAMILY_KEYS];
const LIMITS = { minutes: 120, usd: 200, testers: 4 };

describe("the list of families is the engine's", () => {
  /** The engine's FAMILIES (swarm.py): each family's name and priority, in the order it hands them out. */
  function engineFamilies(): { key: string; priority: number }[] {
    const block = /^FAMILIES: tuple\[tuple\[str, int, str\], \.\.\.\] = \(\n([\s\S]*?)\n\)\n/m.exec(engineSource("swarm.py"));
    if (!block) throw new Error("swarm.py no longer lists its families the way this test reads them.");
    return [...block[1]!.matchAll(/^ {4}\("([^"]+)", (\d+),$/gm)].map(([, key, priority]) => ({ key: key!, priority: Number(priority) }));
  }

  test("the names, the priorities and the order are the ones swarm.py hands out", () => {
    expect(engineFamilies()).toEqual(ATTACK_FAMILIES.map(({ key, priority }) => ({ key, priority })));
    expect(ATTACK_FAMILIES.map(family => family.key)).toEqual(KEYS);
  });

  test("the families are handed out highest priority first, which is what 'starts at once' relies on", () => {
    const priorities = ATTACK_FAMILIES.map(family => family.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => b - a));
    expect(new Set(KEYS).size).toBe(KEYS.length);
  });

  test("each family has a name, a sentence about what it tries, and is found by its key", () => {
    for (const family of ATTACK_FAMILIES) {
      expect(family.label.length).toBeGreaterThan(0);
      expect(family.summary.endsWith(".")).toBe(true);
      expect(attackFamily(family.key)).toBe(family);
    }
    expect(attackFamily("injectio")).toBeUndefined();
  });

  test("the estimate's shares are the engine's: testing keeps 70% of the spend, less a 5% reserve", () => {
    expect(engineSource("pentest.py")).toContain("share = 0.7 if engagement.validate else 1.0");
    expect(TESTING_SHARE_OF_SPEND).toBe(0.7);
    expect(engineSource("spend_plan.py")).toContain("RESERVE_PERCENT = 5.0");
    expect(RESERVE_SHARE_OF_TESTING).toBe(0.05);
  });

  test("the limits a new pentest starts with are the engagement's own defaults, and the testers are the ones a run works with", () => {
    const budget = engagementInputSchema.parse({ name: "x", targetUrl: "https://app.example.com", authorization: { confirmed: true } }).budget;
    expect({ minutes: budget.minutes, usd: budget.usd }).toEqual({ ...DEFAULT_PLAN_LIMITS });
    expect(DEFAULT_PENTEST_WORKERS).toBe(4);
    expect(engagementInputSchema.parse({ name: "x", targetUrl: "https://app.example.com", authorization: { confirmed: true } }).workers).toBe(DEFAULT_PENTEST_WORKERS);
  });
});

describe("what a pentest saves of its plan", () => {
  test("no plan, an empty plan and a plan with an empty list are every family", () => {
    expect(attackPlanSchema.parse({})).toEqual({ skip: [] });
    expect(attackPlanSchema.parse({ skip: [] })).toEqual({ skip: [] });
    expect(planToSave([])).toBeUndefined();
    expect(planToSave(undefined)).toBeUndefined();
    expect(planToSave(null)).toBeUndefined();
    expect(skippedFamilies(undefined)).toEqual([]);
    expect(skippedFamilies({})).toEqual([]);
    expect(skippedFamilies({ attackPlan: {} })).toEqual([]);
  });

  test("the families left out are kept once each, in the engine's order, and nothing else is saved", () => {
    expect(planToSave(["business logic", "injection", "business logic"])).toEqual({ skip: ["injection", "business logic"] });
    expect(skippedFamilies({ attackPlan: { skip: ["information exposure", "access control"] } })).toEqual(["access control", "information exposure"]);
    // A name that is not one of the engine's is not a family: it is dropped from a list that is read, and refused from one that is saved.
    expect(normalizeSkip(["injection", "nonsense", "INJECTION"])).toEqual(["injection"]);
  });

  test("a family the engine does not have is refused by name, never guessed at", () => {
    const refused = attackPlanSchema.safeParse({ skip: ["injection", "injectio"] });
    expect(refused.success).toBe(false);
    const message = refused.error?.issues.map(issue => issue.message).join(" ");
    expect(message).toContain('"injectio"');
    expect(message).toContain("access control");
    expect(attackPlanSchema.safeParse({ skip: ["x".repeat(500)] }).error?.issues[0]?.message.length).toBeLessThan(400);
    for (const bad of [{ skip: "injection" }, { skip: [1] }, { skip: [null] }, { keep: ["injection"] }, { skip: [], extra: true }, "injection", null, []]) {
      expect(attackPlanSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("a plan that leaves every family out is refused, and one that keeps a single family is not", () => {
    expect(attackPlanSchema.safeParse({ skip: KEYS }).error?.issues[0]?.message).toBe(KEEP_ONE_FAMILY);
    expect(attackPlanSchema.safeParse({ skip: KEYS.slice(1) }).success).toBe(true);
    expect(attackPlanSchema.safeParse({ skip: [...KEYS, ...KEYS] }).success).toBe(false);
    expect(planProblem(KEYS)).toBe(KEEP_ONE_FAMILY);
    expect(planProblem(KEYS.slice(1))).toBeNull();
    expect(planProblem([])).toBeNull();
  });

  test("leaving a family out needs 2 or more workers: with one tester there are no assignments to leave it out of", () => {
    const problem = workersPlanProblem(["injection"], 1);
    expect(problem).toContain("needs 2 or more workers");
    expect(planProblem(["injection"], 1)).toBe(problem!);
    // Nothing left out is fine with one worker, and a plan is fine from two workers up to the most there are.
    expect(workersPlanProblem([], 1)).toBeNull();
    expect(workersPlanProblem(undefined, 1)).toBeNull();
    expect(workersPlanProblem(["injection"], 2)).toBeNull();
    expect(workersPlanProblem(KEYS.slice(1), 8)).toBeNull();
    expect(planProblem(["injection"], 4)).toBeNull();
    // Without a number of workers only the plan itself is judged; keeping nothing is refused whatever the workers.
    expect(planProblem(["injection"])).toBeNull();
    expect(planProblem(KEYS, 4)).toBe(KEEP_ONE_FAMILY);
    expect(planProblem(KEYS, 1)).toBe(KEEP_ONE_FAMILY);
    // A name the engine does not know is dropped before it is counted: it is no family left out.
    expect(workersPlanProblem(["nonsense"], 1)).toBeNull();
  });

  test("the engagement takes a plan, a patch takes one, and an engagement without one is what it always was", () => {
    const base = { name: "Staging shop", targetUrl: "https://app.example.com", authorization: { authorizedBy: "Jordan Lee", confirmed: true as const } };
    expect(engagementInputSchema.parse(base)).not.toHaveProperty("attackPlan");
    expect(engagementInputSchema.parse({ ...base, attackPlan: { skip: ["injection"] } }).attackPlan).toEqual({ skip: ["injection"] });
    expect(engagementInputSchema.safeParse({ ...base, attackPlan: { skip: KEYS } }).success).toBe(false);
    expect(engagementInputSchema.safeParse({ ...base, attackPlan: { skip: ["nope"] } }).success).toBe(false);
    // (A patch is read with the engagement's defaults filled in: the store looks at what the caller sent, so only the plan is compared.)
    expect(engagementPatchSchema.parse({ attackPlan: { skip: [] } }).attackPlan).toEqual({ skip: [] });
    expect(engagementPatchSchema.parse({ name: "Renamed" }).attackPlan).toBeUndefined();
    expect(engagementPatchSchema.safeParse({ attackPlan: { skip: KEYS } }).success).toBe(false);
    // The plan is not a way to say anything else: the engagement stays strict.
    expect(engagementInputSchema.safeParse({ ...base, attackPlan: { skip: [], workers: 9 } }).success).toBe(false);
    expect(engagementInputSchema.safeParse({ ...base, skipFamilies: ["injection"] }).success).toBe(false);
  });
});

describe("ticking and unticking", () => {
  test("unticking leaves a family out and ticking it again puts it back, whatever the order they were clicked in", () => {
    const one = setFamilyKept([], "business logic", false);
    expect(one).toEqual(["business logic"]);
    const two = setFamilyKept(one, "injection", false);
    expect(two).toEqual(["injection", "business logic"]);
    expect(setFamilyKept(two, "injection", true)).toEqual(["business logic"]);
    expect(setFamilyKept(two, "injection", false)).toEqual(two);
    expect(setFamilyKept(["business logic"], "business logic", true)).toEqual([]);
    expect(setFamilyKept([], "business logic", true)).toEqual([]);
  });

  test("a screen that unticks every family gets a plan that says to keep one", () => {
    const all = KEYS.reduce<string[]>((skip, key) => setFamilyKept(skip, key, false), []);
    expect(all).toEqual(KEYS);
    expect(planProblem(all)).toBe(KEEP_ONE_FAMILY);
  });
});

describe("a plan read back from a saved pentest", () => {
  test("nothing, and a plan that can be used, are fine", () => {
    expect(storedPlanProblem(undefined)).toBeNull();
    expect(storedPlanProblem({})).toBeNull();
    expect(storedPlanProblem({ skip: [] })).toBeNull();
    expect(storedPlanProblem({ skip: ["injection", "client-side"] })).toBeNull();
    expect(storedPlanProblem({ skip: KEYS.slice(1) })).toBeNull();
  });

  test("a file edited by hand is read as untrusted: whatever cannot be used is said, and the unknown name by name", () => {
    expect(storedPlanProblem(null)).toContain("cannot be read");
    expect(storedPlanProblem("injection")).toContain("cannot be read");
    expect(storedPlanProblem(["injection"])).toContain("cannot be read");
    expect(storedPlanProblem({ skip: "injection" })).toContain("must list the families");
    expect(storedPlanProblem({ skip: { injection: true } })).toContain("must list the families");
    expect(storedPlanProblem({ skip: ["injection", "injectio"] })).toContain('"injectio"');
    expect(storedPlanProblem({ skip: [7] })).toContain("not an attack family");
    expect(storedPlanProblem({ skip: ["injection"], workers: 1 })).toContain('"workers"');
    expect(storedPlanProblem({ skip: KEYS })).toBe(KEEP_ONE_FAMILY);
    // A name typed to be long is cut, and quoted: it is text from a file, not words of ours.
    expect(storedPlanProblem({ skip: ["y".repeat(5000)] })!.length).toBeLessThan(400);
  });
});

describe("the words", () => {
  test("a list of names reads as words, with commas where a name has an 'and' of its own", () => {
    expect(wordList([])).toBe("");
    expect(wordList(["injection"])).toBe("injection");
    expect(wordList(["injection", "business logic"])).toBe("injection and business logic");
    expect(wordList(["access control", "injection", "client-side"])).toBe("access control, injection and client-side");
    expect(wordList(["injection", "authentication and sessions"])).toBe("injection, authentication and sessions");
  });

  test("the summary says how many families are tested and which are left out", () => {
    expect(planSummary([])).toBe("All 7 families");
    expect(planSummary(["injection"])).toBe("6 of 7 families, leaving out injection");
    expect(planSummary(["business logic", "injection"])).toBe("5 of 7 families, leaving out injection and business logic");
    expect(planSummary(KEYS.slice(0, 6))).toBe("1 of 7 families, leaving out access control, injection, authentication and sessions, server-side requests and files, client-side, business logic");
  });

  test("leaving families out is warned about, and never called safe", () => {
    expect(planWarning([])).toBeNull();
    const one = planWarning(["injection"])!;
    expect(one).toContain("lowers what this pentest covers");
    expect(one).toContain("nothing is assigned to it");
    expect(one).toContain("does not mean there is no weakness");
    expect(planWarning(["injection", "client-side"])).toContain("nothing is assigned to them");
    for (const text of [one, planWarning(KEYS.slice(1))!]) expect(text).not.toMatch(/\bsafe\b|\bsecure\b/i);
    // It is said under the warning that a family left out is not a filter on what a tester may send.
    expect(PLAN_NOT_A_FILTER).toContain("not a filter on requests");
    expect(PLAN_NOT_A_FILTER).toContain("scope");
    expect(PLAN_NOT_A_FILTER).toContain("safeguards");
  });
});

describe("what a plan asks of the limits", () => {
  test("every family: the first four start together, the other three when a tester is free, in two rounds", () => {
    const estimate = estimatePlan([], LIMITS);
    expect(estimate.checked.map(family => family.key)).toEqual(KEYS);
    expect(estimate.left).toEqual([]);
    expect(estimate.startNow.map(family => family.key)).toEqual(KEYS.slice(0, 4));
    expect(estimate.startLater.map(family => family.key)).toEqual(KEYS.slice(4));
    expect(estimate.rounds).toBe(2);
    // $200 is the whole run's limit: testing gets 70% of it, less the engine's 5% reserve, over the families.
    expect(estimate.usdEach).toBe(19);
  });

  test("leaving families out gives their share to the others and takes the plan down to fewer rounds", () => {
    const four = estimatePlan(["client-side", "business logic", "information exposure"], LIMITS);
    expect(four.checked.map(family => family.key)).toEqual(KEYS.slice(0, 4));
    expect(four.left.map(family => family.key)).toEqual(KEYS.slice(4));
    expect(four.startLater).toEqual([]);
    expect(four.rounds).toBe(1);
    expect(four.usdEach).toBe(33.25);
    expect(estimatePlan(["injection"], LIMITS).usdEach).toBe(22.17);
    const one = estimatePlan(KEYS.slice(1), LIMITS);
    expect(one.checked.map(family => family.key)).toEqual(["access control"]);
    expect(one.usdEach).toBe(133);
  });

  test("the estimate follows the testers and the limit it is given, and a plan that keeps nothing is not divided by zero", () => {
    expect(estimatePlan([], { ...LIMITS, testers: 7 }).rounds).toBe(1);
    expect(estimatePlan([], { ...LIMITS, testers: 1 }).rounds).toBe(7);
    expect(estimatePlan([], { ...LIMITS, testers: 0 }).startNow).toHaveLength(1);
    expect(estimatePlan([], { ...LIMITS, usd: 10 }).usdEach).toBe(0.95);
    const none = estimatePlan(KEYS, LIMITS);
    expect(none.checked).toEqual([]);
    expect(none.usdEach).toBe(0);
    expect(estimateLines(none, LIMITS).time).toContain("No family is kept");
  });

  test("the sentences say what each figure is a ceiling or a share of", () => {
    const lines = estimateLines(estimatePlan([], LIMITS), LIMITS);
    expect(lines.time).toBe("The run stops at 120 minutes whatever the plan. The first 4 start together; the other 3 start when a tester is free (2 rounds). A shorter plan usually finishes sooner, and none takes longer than the limit.");
    expect(lines.spend).toBe("The run stops at $200 whatever the plan, and testing gets 70% of it. Each of the 7 assignments starts with about $19. Leaving a family out gives its share to the others and does not lower the limit.");
    const few = estimateLines(estimatePlan(["client-side", "business logic", "information exposure"], LIMITS), LIMITS);
    expect(few.time).toContain("All 4 assignments start together.");
    expect(few.spend).toContain("Each of the 4 assignments starts with about $33.");
    expect(estimateLines(estimatePlan(KEYS.slice(1), LIMITS), LIMITS).time).toContain("The one assignment starts at once.");
    // With five families and four testers the fifth is the last one to start.
    expect(estimateLines(estimatePlan(["client-side", "business logic"], LIMITS), LIMITS).time).toContain("The first 4 start together; the last one starts when a tester is free (2 rounds).");
    expect(estimateLines(estimatePlan([], { minutes: 10, usd: 0.1, testers: 4 }), { minutes: 10, usd: 0.1, testers: 4 }).spend).toContain("$0.10 whatever the plan");
    expect(estimateLines(estimatePlan([], { minutes: 480, usd: 1000, testers: 4 }), { minutes: 480, usd: 1000, testers: 4 }).spend).toContain("$1,000 whatever the plan");
    // Nothing here is a promise of a duration or a bill.
    for (const text of [lines.time, lines.spend]) expect(text).not.toMatch(/will take|will cost|you will pay/i);
  });
});

describe("what a run's own record says of its plan", () => {
  test("the engine's record is read, and a run that left families out says which", () => {
    expect(readRecordedPlan({ families: KEYS.slice(0, 5), skipped: KEYS.slice(5) })).toEqual({ families: KEYS.slice(0, 5), skipped: KEYS.slice(5) });
    expect(recordedPlanText({ families: KEYS, skipped: [] })).toBe("All 7 families");
    expect(recordedPlanText({ families: KEYS.slice(0, 5), skipped: ["client-side", "business logic"] })).toBe("5 of 7 families; left out by the owner: client-side and business logic");
  });

  test("a run from before the plan was recorded, or a record that is not one, says nothing: it is never said to have tested every family", () => {
    for (const value of [undefined, null, "all", 7, [], {}, { families: KEYS }, { skipped: [] }, { families: "x", skipped: [] }]) {
      expect(readRecordedPlan(value)).toBeUndefined();
      expect(recordedPlanText(value)).toBeUndefined();
    }
    // Names that are not text are dropped, and a long list is cut to the engine's seven.
    expect(readRecordedPlan({ families: ["injection", 4, "", null], skipped: Array.from({ length: 30 }, () => "x") })).toEqual({ families: ["injection"], skipped: Array.from({ length: 7 }, () => "x") });
  });
});

describe("the run's coverage says what the owner left out", () => {
  const summary = { percent: 61, pairs: 40, pairs_attacked: 25, routes: 8, routes_attacked: 7, routes_not_attacked: 1 };

  test("a summary names the families left out, and the share's note says how many, beside the others", () => {
    const coverage = readCoverage({ ...summary, families_skipped: ["injection", "business logic"], classes_not_examined: ["ssrf"] })!;
    expect(coverage.familiesSkipped).toEqual(["injection", "business logic"]);
    expect(coverageStat(coverage, { live: false })).toEqual({ label: "Coverage", value: "61%", note: "7 of 8 routes attacked · 1 attack class not examined · 2 families left out by the owner" });
    expect(coverageStat(readCoverage({ ...summary, families_skipped: ["injection"] }), { live: true }).note).toContain("1 family left out by the owner");
  });

  test("a summary with none left out is what it was: no field, no words", () => {
    for (const value of [summary, { ...summary, families_skipped: [] }, { ...summary, families_skipped: "injection" }]) {
      const coverage = readCoverage(value)!;
      expect(coverage).not.toHaveProperty("familiesSkipped");
      expect(coverageStat(coverage, { live: false }).note).not.toContain("left out");
    }
  });
});
