import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ATTACK_FAMILIES, ATTACK_FAMILY_KEYS, KEEP_ONE_FAMILY } from "../src/shared/attack-plan";
import { AttackPlanPicker } from "../web/src/pages/pentests/AttackPlanPicker";
import { PentestAttackPlanSettings } from "../web/src/pages/pentests/PentestAttackPlanSettings";
import { savedPentest } from "./pentest-fixture";

/**
 * The attack plan as the person sees it: the list of families with their boxes, what leaving some out costs, and what the plan asks of the
 * limits. The pages are drawn to static markup, so no click is made; what a click does is the pure rules of tests/attack-plan-view.test.ts
 * and tests/shared/attack-plan.test.ts. The suite does not draw the whole new pentest assistant: its step list is read from the source.
 */

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");
const LIMITS = { minutes: 120, usd: 200, testers: 4 };
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const count = (html: string, part: string) => html.split(part).length - 1;
const picker = (props: Partial<Parameters<typeof AttackPlanPicker>[0]> = {}) =>
  renderToStaticMarkup(createElement(AttackPlanPicker, { skip: [], onChange: () => {}, limits: LIMITS, ...props }));
const KEYS = [...ATTACK_FAMILY_KEYS];

describe("the list of families", () => {
  test("every family is ticked in a new plan, named, ranked and given a place in the order they start", () => {
    const html = picker();
    expect(count(html, 'role="checkbox"')).toBe(7);
    expect(count(html, 'aria-checked="true"')).toBe(7);
    expect(html).not.toContain('aria-checked="false"');
    for (const family of ATTACK_FAMILIES) {
      expect(html).toContain(`aria-label="Test ${family.label.toLowerCase()}"`);
      expect(text(html)).toContain(family.summary);
      expect(text(html)).toContain(`Priority ${family.priority}`);
    }
    const words = text(html);
    expect(words).toContain("7 of 7 families will be tested");
    expect(count(words, "Starts at once")).toBe(4);
    expect(count(words, "Starts when a tester is free")).toBe(3);
    expect(words).not.toContain("Left out");
    // Nothing is left out, so there is nothing to warn of and nothing to put back.
    expect(html).not.toContain("ap-warning");
    expect(words).not.toContain("Test every family");
  });

  test("the families are listed in the order the engine hands them out, highest priority first", () => {
    const labels = [...picker().matchAll(/class="np-source-name">([^<]+)</g)].map(match => match[1]);
    expect(labels).toEqual(ATTACK_FAMILIES.map(family => family.label));
  });

  test("a family left out is unticked and says so, the others move up, and the cost is said", () => {
    const html = picker({ skip: ["injection", "business logic"] });
    const words = text(html);
    expect(count(html, 'aria-checked="false"')).toBe(2);
    expect(html).toContain('aria-checked="false" aria-label="Test injection"');
    expect(html).toContain('aria-checked="false" aria-label="Test business logic"');
    expect(count(words, "Left out")).toBe(2);
    expect(words).toContain("5 of 7 families will be tested");
    // Five families and four testers: four start together and the last one when a tester is free.
    expect(count(words, "Starts at once")).toBe(4);
    expect(count(words, "Starts when a tester is free")).toBe(1);
    expect(words).toContain("Leaving out injection and business logic lowers what this pentest covers");
    expect(words).toContain("does not mean there is no weakness");
    expect(words).toContain("this is not a filter on requests");
    expect(words).toContain("Test every family");
    expect(words).toContain("Each of the 5 assignments starts with about $27");
  });

  test("what the plan asks of the limits is said as a ceiling, never a promise", () => {
    const words = text(picker());
    expect(words).toContain("What this plan asks of the limits");
    expect(words).toContain("The run stops at 120 minutes whatever the plan.");
    expect(words).toContain("The run stops at $200 whatever the plan, and testing gets 70% of it.");
    expect(words).toContain("These are ceilings and shares, not a forecast");
    expect(words).toContain("Spend counts only for a model with a price.");
    // The figures follow the limits the pentest has.
    const small = text(picker({ limits: { minutes: 30, usd: 12.5, testers: 4 } }));
    expect(small).toContain("The run stops at 30 minutes whatever the plan.");
    expect(small).toContain("The run stops at $13 whatever the plan");
  });

  test("a plan that leaves every family out says to keep one, and shows no estimate of nothing", () => {
    const html = picker({ skip: KEYS });
    const words = text(html);
    expect(words).toContain(KEEP_ONE_FAMILY);
    expect(html).toContain('role="alert"');
    expect(count(html, 'aria-checked="false"')).toBe(7);
    expect(words).not.toContain("What this plan asks of the limits");
    expect(html).not.toContain("ap-warning");
  });

  test("a family the Context step asked for and the plan leaves out is said, and only then", () => {
    expect(text(picker({ skip: ["injection"], focus: ["Injection", "Authentication"] }))).toContain("The Context step asks the testers to focus on injection, and that family is left out here.");
    expect(text(picker({ skip: ["injection"], focus: ["Authentication"] }))).not.toContain("The Context step");
    expect(text(picker({ skip: [], focus: ["Injection"] }))).not.toContain("The Context step");
  });

  test("while a run works the boxes and the button wait", () => {
    const html = picker({ skip: ["injection"], disabled: true });
    expect(count(html, 'aria-disabled="true"')).toBe(7);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Test every family<\/button>/);
  });
});

describe("a saved pentest's card", () => {
  const card = (pentest = savedPentest(), running = false) => renderToStaticMarkup(createElement(PentestAttackPlanSettings, { pentest, running, onSaved: () => {} }));

  test("it shows the plan the pentest has saved and waits for a change before it can be saved", () => {
    const html = card(savedPentest({ attackPlan: { skip: ["client-side"] } }));
    const words = text(html);
    expect(words).toContain("Attack plan The families of weakness the testers are assigned.");
    expect(html).toContain('aria-checked="false" aria-label="Test client-side"');
    expect(words).toContain("6 of 7 families will be tested");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save attack plan<\/button>/);
    expect(words).toContain("It applies from the next run.");
    expect(words).toContain("does not change the target, the scope or the authorization");
    expect(words).toContain("a run that was stopped cannot be continued after it changes");
  });

  test("a pentest saved without a plan shows every family ticked", () => {
    const html = card();
    expect(count(html, 'aria-checked="true"')).toBe(7);
    expect(text(html)).toContain("7 of 7 families will be tested");
  });

  test("while a run works nothing can be changed, and the card says why", () => {
    const html = card(savedPentest({ attackPlan: { skip: ["client-side"] } }), true);
    expect(count(html, 'aria-disabled="true"')).toBe(7);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save attack plan<\/button>/);
    expect(text(html)).toContain("Stop the run to change the attack plan. A run that is working keeps the plan it started with.");
  });

  test("the estimate follows the pentest's own limits", () => {
    expect(text(card(savedPentest({ budget: { minutes: 45, usd: 30 } })))).toContain("The run stops at 45 minutes whatever the plan.");
  });
});

describe("where the plan is in the new pentest assistant", () => {
  const source = read("web/src/pages/pentests/NewPentest.tsx");
  const steps = source.slice(source.indexOf("const STEPS: Step[] = ["), source.indexOf("const LAST = STEPS.length - 1;"));
  const titles = [...steps.matchAll(/^ {4}title: msg\("([^"]+)"\),$/gm)].map(match => match[1]);

  test("the Attack plan step comes after Context and before Model, and is optional", () => {
    expect(titles).toEqual(["Name", "Targets", "Source code", "Import a scan", "Access", "Context", "Attack plan", "Model", "Review and launch"]);
    const step = steps.slice(steps.indexOf('title: msg("Attack plan")'), steps.indexOf('title: msg("Model")'));
    expect(step).toContain("optional: true");
    expect(step).toContain("planProblem(s.skipFamilies, s.workers) === null");
  });

  test("the review does not let a launch through with a plan that leaves nothing to test, and a launch still goes through the consent dialog", () => {
    const review = steps.slice(steps.indexOf('title: msg("Review and launch")'));
    expect(review).toContain("planProblem(s.skipFamilies, s.workers) === null");
    expect(source).toContain("<PentestConsentDialog");
    expect(source).toContain("onClick={() => (current === LAST ? setAsking(true) : advance())}");
  });

  test("the plan is a setting of a saved pentest too: its Settings has the card, and the form's own save never sends the plan", () => {
    expect(read("web/src/pages/pentests/PentestDetail.tsx")).toContain("attackPlanCard={<PentestAttackPlanSettings pentest={pentest} running={!!running}");
    expect(read("web/src/pages/pentests/pentest-draft.ts")).not.toContain("attackPlan");
  });
});
