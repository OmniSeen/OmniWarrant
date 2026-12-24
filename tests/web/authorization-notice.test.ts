import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { authorizationNotice, type NoticePlace } from "../../web/src/pages/pentests/authorization-notice";

/**
 * The red notice on the Targets step, and on a saved pentest's Target card, that a pentest is only for targets the person is
 * authorized to test. It is information: the suite does not render screens, so these tests check the words it says and that the
 * screens still place it where the first target is typed, without it taking any part in the confirmation.
 */

const ROOT = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");
const newPentest = read("web/src/pages/pentests/NewPentest.tsx");
const form = read("web/src/pages/pentests/PentestForm.tsx");
const component = read("web/src/pages/pentests/AuthorizationNotice.tsx");

/** The source of one top-level function: from its declaration to the closing brace at the start of a line. */
function functionSource(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`No function ${name}`);
  const end = source.indexOf("\n}\n", start);
  if (end < 0) throw new Error(`No end of function ${name}`);
  return source.slice(start, end + 2);
}

const places: NoticePlace[] = ["targets", "settings"];

describe("what the notice says", () => {
  for (const place of places) {
    test(`${place}: says that only authorized systems may be tested, and that testing others is illegal`, () => {
      const { title, body } = authorizationNotice(place);
      expect(title).toBe("Only test targets you are authorized to test");
      expect(body).toContain("real attack traffic");
      expect(body).toContain("own or have written permission to test");
      expect(body).toContain("illegal");
    });

    test(`${place}: says the confirmation is asked again each time a run starts or resumes`, () => {
      expect(authorizationNotice(place).body).toContain("each time a run starts or resumes");
    });

    test(`${place}: does not claim anything is confirmed, authorized or accepted`, () => {
      const { title, body } = authorizationNotice(place);
      for (const text of [title, body]) {
        expect(text).not.toMatch(/\b(you have confirmed|already confirmed|is confirmed|accepted|agreed|no need to confirm|skip)\b/i);
      }
    });
  }

  test("on the Targets step it points at the last step, where the name and the box are", () => {
    const { body } = authorizationNotice("targets");
    expect(body).toContain("name who authorized the test");
    expect(body).toContain("in the last step");
  });

  test("on a saved pentest it says that changing the target, scope or excluded hosts clears the confirmation", () => {
    const { body } = authorizationNotice("settings");
    expect(body).toContain("Changing the target, the scope or the excluded hosts clears the confirmation");
    // The form really does clear it: the three fields it names are the three it resets.
    const set = form.slice(form.indexOf("const set = "), form.indexOf("const setAccount"));
    expect(set).toContain('key === "targetUrl" || key === "scope" || key === "deny"');
    expect(set).toContain("next.confirmed = false");
  });
});

describe("where the notice is placed", () => {
  test("the Targets step shows it first, before the saved scopes and before the target field, whatever is typed", () => {
    const step = functionSource(newPentest, "TargetsStep");
    const notice = step.indexOf("<AuthorizationNotice");
    expect(notice).toBeGreaterThan(0);
    expect(notice).toBeLessThan(step.indexOf("<ScopePicker"));
    expect(notice).toBeLessThan(step.indexOf('id="pentest-target"'));
    // Alone on its line: not behind a condition such as `targets.length > 0 &&`.
    const line = step.split("\n").find((text) => text.includes("<AuthorizationNotice"))!.trim();
    expect(line).toBe('<AuthorizationNotice place="targets" />');
    expect(step.match(/<AuthorizationNotice/g)).toHaveLength(1);
  });

  test("the saved pentest's Target card shows it at the top, before the first field", () => {
    const start = form.indexOf('<Section title={t("Target")}');
    const notice = form.indexOf("<AuthorizationNotice", start);
    expect(start).toBeGreaterThan(0);
    expect(notice).toBeGreaterThan(start);
    expect(notice).toBeLessThan(form.indexOf("<Input", start));
    expect(form.slice(0, form.indexOf('<Section title={t("Test accounts")}'))).toContain('<AuthorizationNotice place="settings" />');
    const line = form.split("\n").find((text) => text.includes("<AuthorizationNotice"))!.trim();
    expect(line).toBe('<AuthorizationNotice place="settings" />');
  });

  test("the other steps do not repeat it, and the last step keeps its own words", () => {
    expect(newPentest.match(/<AuthorizationNotice/g)).toHaveLength(1);
    expect(functionSource(newPentest, "ReviewStep")).not.toContain("AuthorizationNotice");
  });
});

describe("the notice takes no part in the consent", () => {
  test("it has no box, field, button or state, and does not touch the consent code", () => {
    // Comments may talk about the confirmation; the code may not touch it.
    const code = component.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/Checkbox|<Input|<Button|<button|<input|onChange|onClick|useState|setAuthorization|confirmed/);
    expect(code).not.toMatch(/PentestConsent|run-consent|authorizationProblem|authorizerProblem/);
    // It cannot be closed or switched off: no prop but the place, and no stored choice.
    expect(code).toContain("{ place }: { place: NoticePlace }");
    expect(code).not.toMatch(/localStorage|sessionStorage|dismiss|display/i);
  });

  test("the last step still holds the name and the unticked box the notice points at, and the dialog still starts the run", () => {
    const review = functionSource(newPentest, "ReviewStep");
    expect(review).toContain("<Checkbox checked={authorization.confirmed}");
    expect(review).toContain("authorization.authorizedBy");
    expect(newPentest).toContain("useState<Authorization>({ authorizedBy: \"\", reference: \"\", confirmed: false })");
    // Launching is still asked for through the consent dialog, never from the button alone.
    expect(newPentest).toContain("onClick={() => (current === LAST ? setAsking(true) : advance())}");
    expect(newPentest).toContain("onConfirm={(answer) => { setAsking(false); void launch(answer); }}");
  });

  test("the notice's styles say it in red and do not make it look like a control", () => {
    const css = read("web/src/pages/pentests/authorization-notice.css");
    expect(css).toContain("color: var(--danger)");
    expect(css).toContain("border: 1px solid var(--danger)");
    expect(css).not.toMatch(/cursor:\s*pointer|display:\s*none|visibility:\s*hidden/);
  });
});
