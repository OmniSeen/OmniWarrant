import { describe, expect, test } from "bun:test";
import { pentestDetailLines } from "../src/cli/pentest-display";
import { ATTACK_FAMILY_KEYS, KEEP_ONE_FAMILY, attackFamily } from "../src/shared/attack-plan";
import { engagementInputSchema } from "../src/shared/pentest";
import { DEFAULT_PENTEST_WORKERS } from "../src/shared/pentest-workers";
import { AUTHORIZER_REQUIRED } from "../src/shared/pentest-consent";
import { FOCUS_AREAS, EMPTY_SETUP, authorizationProblem, engagementFrom, launchTargets, type Authorization, type Setup } from "../web/src/pages/pentests/NewPentest";
import { FOCUS_FAMILY, focusLeftOut, focusNote, planBody, planChanged, planLimits, planRow, stepNote } from "../web/src/pages/pentests/attack-plan";
import { savedPentest } from "./pentest-fixture";

/**
 * The Attack plan step of the new pentest assistant, the card in a pentest's Settings, and the words of the review: the rules the screens
 * apply, which the suite reaches without drawing them. The plan itself is tested in tests/shared/attack-plan.test.ts.
 */

const setup = (patch: Partial<Setup> = {}): Setup => ({
  ...EMPTY_SETUP,
  name: "Staging shop",
  targets: [{ address: "https://staging.example.com", subdomains: false }],
  ...patch,
});
const person: Authorization = { authorizedBy: "Ana Martin", reference: "", confirmed: true };
const KEYS = [...ATTACK_FAMILY_KEYS];

describe("what the new pentest assistant saves of the plan", () => {
  test("it starts with every family, and a pentest left whole is saved without any plan, as it always was", () => {
    expect(EMPTY_SETUP.skipFamilies).toEqual([]);
    const body = engagementFrom(setup(), person);
    expect(body).not.toHaveProperty("attackPlan");
    expect(engagementInputSchema.parse(body)).not.toHaveProperty("attackPlan");
  });

  test("the families left out are saved in the engine's order, and the server's own schema accepts them", () => {
    const body = engagementFrom(setup({ skipFamilies: ["business logic", "injection"] }), person);
    expect(body.attackPlan).toEqual({ skip: ["injection", "business logic"] });
    expect(engagementInputSchema.parse(body).attackPlan).toEqual({ skip: ["injection", "business logic"] });
  });

  test("a plan that leaves a family out needs 2 or more workers, and the person is told before a run is asked for", () => {
    expect(() => engagementFrom(setup({ skipFamilies: ["injection"], workers: 1, workersChosen: true }), person)).toThrow("needs 2 or more workers");
    expect(() => engagementFrom(setup({ skipFamilies: ["injection"], workers: 2, workersChosen: true }), person)).not.toThrow();
    // Every family with one worker is as it always was.
    expect(() => engagementFrom(setup({ workers: 1, workersChosen: true }), person)).not.toThrow();
    const body = engagementFrom(setup({ skipFamilies: ["injection"], workers: 6, workersChosen: true }), person);
    expect(body).toMatchObject({ workers: 6, attackPlan: { skip: ["injection"] } });
    expect(engagementInputSchema.parse(body).workers).toBe(6);
  });

  test("a plan that leaves every family out builds nothing, and says to keep one", () => {
    expect(() => engagementFrom(setup({ skipFamilies: KEYS }), person)).toThrow(KEEP_ONE_FAMILY);
    expect(() => engagementFrom(setup({ skipFamilies: KEYS.slice(1) }), person)).not.toThrow();
  });

  test("the plan is no way round the authorization: it is asked for and checked first, with a plan or without one", () => {
    expect(() => engagementFrom(setup({ skipFamilies: ["injection"] }), { ...person, authorizedBy: "" })).toThrow(AUTHORIZER_REQUIRED);
    expect(() => engagementFrom(setup({ skipFamilies: ["injection"] }), { ...person, confirmed: false })).toThrow("Confirm that you are authorized");
    expect(authorizationProblem({ authorizedBy: "", reference: "", confirmed: false })).toBe(AUTHORIZER_REQUIRED);
  });

  test("it changes nothing else that is saved: the targets, the scope, the exclusions, the authorization and the rules are the same", () => {
    const rest = { excluded: "pay.example.com", focus: ["Injection"], users: [{ role: "user", username: "ana", password: "secret" }] };
    const { attackPlan, ...planned } = engagementFrom(setup({ ...rest, skipFamilies: ["client-side", "information exposure"] }), person);
    expect(attackPlan).toEqual({ skip: ["client-side", "information exposure"] });
    expect(planned).toEqual(engagementFrom(setup(rest), person));
    expect(planned.authorization).toEqual({ authorizedBy: "Ana Martin", reference: "", confirmed: true });
    expect(planned.deny).toEqual(["pay.example.com"]);
    // The consent dialog lists the same hosts whatever the plan is.
    expect(launchTargets(setup({ ...rest, skipFamilies: ["client-side"] }))).toEqual(launchTargets(setup(rest)));
  });
});

describe("the focus areas of the Context step and the plan", () => {
  test("each focus area that names a family points at one of the engine's, and the step's own list has them all", () => {
    for (const [area, family] of Object.entries(FOCUS_FAMILY)) {
      expect(FOCUS_AREAS).toContain(area);
      expect(attackFamily(family)).toBeDefined();
    }
    // Rate limiting belongs to no single family, so it is never said to clash with one.
    expect(FOCUS_FAMILY).not.toHaveProperty("Rate limiting");
  });

  test("a focus area whose family is left out is found, in the order it was asked for", () => {
    expect(focusLeftOut(["Injection", "Authentication", "Data exposure"], ["authentication and sessions", "injection"])).toEqual(["Injection", "Authentication"]);
    expect(focusLeftOut(["Multi-tenancy", "Access control"], ["access control"])).toEqual(["Multi-tenancy", "Access control"]);
    expect(focusLeftOut(["Injection"], [])).toEqual([]);
    expect(focusLeftOut(["Rate limiting", "Something else"], KEYS.slice(1))).toEqual([]);
    expect(focusLeftOut([], KEYS.slice(1))).toEqual([]);
  });

  test("the step says so when the two disagree, and says nothing when they do not", () => {
    expect(focusNote(["Injection"], ["injection"])).toBe("The Context step asks the testers to focus on injection, and that family is left out here. The testers are told it is left out, so nothing is assigned to it.");
    expect(focusNote(["Multi-tenancy", "Access control"], ["access control"])).toContain("focus on multi-tenancy and access control, and that family is left out here");
    expect(focusNote(["Injection", "Business logic"], ["injection", "business logic"])).toContain("those families are left out here");
    expect(focusNote(["Injection"], ["client-side"])).toBeNull();
    expect(focusNote([], KEYS.slice(1))).toBeNull();
  });
});

describe("what the step and the review say", () => {
  test("the estimate is made from the limits a pentest has, or the ones a new pentest starts with", () => {
    expect(planLimits()).toEqual({ minutes: 120, usd: 200, testers: DEFAULT_PENTEST_WORKERS });
    expect(planLimits(null)).toEqual({ minutes: 120, usd: 200, testers: DEFAULT_PENTEST_WORKERS });
    expect(planLimits({})).toEqual({ minutes: 120, usd: 200, testers: DEFAULT_PENTEST_WORKERS });
    expect(planLimits({ minutes: 45 })).toEqual({ minutes: 45, usd: 200, testers: DEFAULT_PENTEST_WORKERS });
    expect(planLimits({ minutes: 60, usd: 12.5 })).toEqual({ minutes: 60, usd: 12.5, testers: DEFAULT_PENTEST_WORKERS });
    expect(planLimits(savedPentest({ budget: { minutes: 30, usd: 5, tokens: 1_000_000 } }).budget)).toEqual({ minutes: 30, usd: 5, testers: DEFAULT_PENTEST_WORKERS });
  });

  test("the testers the estimate counts are the pentest's workers", () => {
    expect(planLimits(null, 2)).toEqual({ minutes: 120, usd: 200, testers: 2 });
    expect(planLimits({ minutes: 60, usd: 12.5 }, 8)).toEqual({ minutes: 60, usd: 12.5, testers: 8 });
    const pentest = savedPentest({ workers: 3 });
    expect(planLimits(pentest.budget, pentest.workers).testers).toBe(3);
  });

  test("the review names the families and, when some are left out, what that costs", () => {
    expect(planRow([])).toEqual({ summary: "All 7 families", cost: null });
    const row = planRow(["injection", "business logic"]);
    expect(row.summary).toBe("5 of 7 families, leaving out injection and business logic");
    expect(row.cost).toBe("Lower coverage: a report with no finding in them does not mean there is no weakness.");
    expect(planRow(["injection"]).cost).toBe("Lower coverage: a report with no finding in it does not mean there is no weakness.");
  });

  test("the footer says the step is optional until a family is left out, then says what is left", () => {
    expect(stepNote([])).toBe("Optional. Every family is tested unless you leave some out.");
    expect(stepNote(["client-side"])).toBe("6 of 7 families, leaving out client-side.");
  });
});

describe("what the Settings card saves", () => {
  test("only the plan is sent, in the engine's order, and an empty list clears a saved plan", () => {
    expect(JSON.parse(planBody(["business logic", "injection"]))).toEqual({ attackPlan: { skip: ["injection", "business logic"] } });
    expect(JSON.parse(planBody([]))).toEqual({ attackPlan: { skip: [] } });
    // Nothing that authorizes, bounds or limits the test is in it.
    expect(Object.keys(JSON.parse(planBody(["injection"])))).toEqual(["attackPlan"]);
  });

  test("the card knows whether the choice differs from what the pentest has saved", () => {
    const planned = savedPentest({ attackPlan: { skip: ["injection", "client-side"] } });
    expect(planChanged(planned, ["client-side", "injection"])).toBe(false);
    expect(planChanged(planned, ["injection"])).toBe(true);
    expect(planChanged(planned, [])).toBe(true);
    expect(planChanged(savedPentest(), [])).toBe(false);
    expect(planChanged(savedPentest(), ["injection"])).toBe(true);
    expect(planChanged(undefined, [])).toBe(false);
  });
});

describe("the command line", () => {
  test("a pentest that leaves families out says so, and one that does not says nothing new", () => {
    const line = "Attack plan: families left out by the owner: injection, business logic";
    const lines = pentestDetailLines(savedPentest({ attackPlan: { skip: ["injection", "business logic"] } }), []);
    expect(lines).toContain(line);
    expect(lines.indexOf(line)).toBeLessThan(lines.findIndex(text => text.startsWith("Authorized by:")));
    expect(pentestDetailLines(savedPentest(), []).some(text => text.startsWith("Attack plan"))).toBe(false);
    // What was written in a saved file is shown as text: a terminal obeys control characters, so none gets through.
    const edited = pentestDetailLines(savedPentest({ attackPlan: { skip: ["injection\u001b[31m" as never] } }), []);
    expect(edited.find(text => text.startsWith("Attack plan"))).not.toMatch(/\u001b/);
    // A plan edited into something that has no list is no plan: the command goes on.
    expect(pentestDetailLines(savedPentest({ attackPlan: {} as never }), []).some(text => text.startsWith("Attack plan"))).toBe(false);
  });
});
