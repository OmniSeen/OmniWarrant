import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalPentests } from "../src/harnesses/pentest/pentests";
import { HOSTED_PRACTICE_TARGETS, LOCAL_PRACTICE_LABS } from "../src/shared/practice-targets";
import { allowsDestructive, isPickedLocalLab, withSameChoice } from "../web/src/pages/pentests/destructive-choice";
import { EMPTY_SETUP, engagementFrom, type Setup } from "../web/src/pages/pentests/NewPentest";
import { withPracticeTarget } from "../web/src/pages/pentests/practice-use";
import { Docker } from "../src/harnesses/pentest/docker";

/** No container engine in tests: asking the real one is slow or hangs on some machines. */
const noDocker = () => new Docker(async () => ({ code: 0, stdout: "", stderr: "" }));

/**
 * "Allow destructive actions" (AGENTS.md, "Non-destructive default"): off, except in New pentest when the only target is a local
 * lab picked from the practice list; and the permission never follows a pentest to another target or scope.
 */

const lab = LOCAL_PRACTICE_LABS.find((entry) => entry.id === "juice-shop")!;
const other = LOCAL_PRACTICE_LABS.find((entry) => entry.id === "webgoat")!;
const setup = (patch: Partial<Setup> = {}): Setup => ({ ...EMPTY_SETUP, name: "Practice", ...patch });
const picked = (from: Setup = setup(), entry = lab): Setup => ({ ...from, ...withPracticeTarget(from, entry) });
const typed = (address: string) => ({ address, subdomains: false });
const person = { authorizedBy: "Ana Martin", reference: "", confirmed: true };
const saved = (value: Setup) => engagementFrom(value, person).rules!.destructive;

describe("the box in New pentest", () => {
  test("only a local lab picked from the list starts with destructive actions allowed", () => {
    expect(allowsDestructive(setup())).toBe(false);
    for (const entry of LOCAL_PRACTICE_LABS.filter((item) => item.localUrl)) {
      expect(allowsDestructive(picked(setup(), entry)), entry.id).toBe(true);
      expect(saved(picked(setup(), entry)), entry.id).toBe(true);
    }
    for (const entry of HOSTED_PRACTICE_TARGETS) {
      expect(allowsDestructive(picked(setup(), entry as never)), entry.id).toBe(false);
      expect(saved(picked(setup(), entry as never)), entry.id).toBeUndefined();
    }
    // The same addresses typed by hand tick nothing.
    for (const address of [lab.localUrl!, "http://localhost:3000", "http://127.0.0.1:8080", "https://staging.example.com"]) {
      expect(allowsDestructive(setup({ targets: [typed(address)] })), address).toBe(false);
      expect(saved(setup({ targets: [typed(address)] })), address).toBeUndefined();
    }
  });

  test("anything else than the picked lab turns it off again", () => {
    const base = picked();
    const [mine] = base.targets;
    const changed: Record<string, Setup> = {
      "a hosted site added": picked(base, HOSTED_PRACTICE_TARGETS[0] as never),
      "a second lab": picked(base, other),
      "a typed entry in the scope": { ...base, targets: [...base.targets, typed("https://staging.example.com")] },
      "another localhost port typed": { ...base, targets: [...base.targets, typed("http://localhost:9999")] },
      "the lab removed and typed again": { ...base, targets: [typed(mine!.address)] },
      "the address changed": { ...base, targets: [{ ...mine!, address: "http://localhost:3001" }] },
      "an address that is not local": { ...base, targets: [{ ...mine!, address: "https://shop.example.com" }] },
      "subdomains": { ...base, targets: [{ ...mine!, subdomains: true }] },
      "a note that puts more in scope": { ...base, scoped: true, inScope: "also api.example.com" },
      "a saved scope": { ...base, saved: { scopeId: "scope-1" } as Setup["saved"] },
      "no target": { ...base, targets: [] },
    };
    for (const [what, value] of Object.entries(changed)) {
      expect(isPickedLocalLab(value), what).toBe(false);
      expect(allowsDestructive(withSameChoice(base, value)), what).toBe(false);
    }
  });

  test("the person's choice holds for those targets and that scope only", () => {
    const off = { ...picked(), destructive: false };
    expect(allowsDestructive(off)).toBe(false);
    expect(saved(off)).toBeUndefined();
    const hosted = setup({ targets: [typed("https://staging.example.com")] });
    const on = { ...hosted, destructive: true };
    expect(saved(on)).toBe(true);
    expect(allowsDestructive(withSameChoice(on, { ...on, name: "Renamed", focus: ["Injection"] }))).toBe(true);
    for (const next of [
      { ...on, targets: [typed("https://shop.example.com")] },
      { ...on, targets: [...on.targets, typed("https://shop.example.com")] },
      { ...on, targets: [{ address: "https://staging.example.com", subdomains: true }] },
      { ...on, excluded: "pay.example.com" },
    ]) expect(allowsDestructive(withSameChoice(on, next))).toBe(false);
  });
});

describe("a saved pentest", () => {
  const homes: string[] = [];
  afterEach(async () => { await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))); });

  test("another target or scope never inherits the permission", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-destructive-"));
    homes.push(home);
    // Nothing is run here, so the model is never asked for.
    const pentests = new LocalPentests({ home, docker: noDocker(), model: async () => { throw new Error("No model in this test."); } });
    const authorization = { authorizedBy: "Ana Martin", reference: "", confirmed: true as const };
    const created = await pentests.create({ name: "Lab", targetUrl: "http://localhost:3000", authorization, rules: { destructive: true } as never });
    expect(created.rules.destructive).toBe(true);
    // A change that leaves the target and the scope keeps it.
    expect((await pentests.update(created.id, { name: "Lab again" })).rules.destructive).toBe(true);
    const moved = await pentests.update(created.id, { targetUrl: "https://staging.example.com", scope: ["staging.example.com"], authorization });
    expect(moved.rules.destructive).toBe(false);
    // Sent with the rules, it is the caller's own choice.
    const asked = await pentests.update(created.id, { scope: ["staging.example.com", "api.example.com"], authorization, rules: { ...moved.rules, destructive: true } });
    expect(asked.rules.destructive).toBe(true);
    const widened = await pentests.update(created.id, { scope: ["staging.example.com"], authorization });
    expect(widened.rules.destructive).toBe(false);
  });
});

describe("every consent dialog", () => {
  const web = join(import.meta.dir, "..", "web", "src");

  test("is told the rule, says it in red and empties its box when it changes", async () => {
    let dialogs = 0;
    for (const file of await readdir(web, { recursive: true })) {
      if (!String(file).endsWith(".tsx")) continue;
      for (const use of (await readFile(join(web, String(file)), "utf8")).split("<PentestConsentDialog").slice(1)) {
        dialogs++;
        expect(use.slice(0, use.indexOf("onConfirm")), String(file)).toMatch(/\sdestructive(=\{|\s)/);
      }
    }
    expect(dialogs).toBeGreaterThanOrEqual(7);
    const dialog = await readFile(join(web, "pages", "pentests", "PentestConsent.tsx"), "utf8");
    expect(dialog).toContain('className="pentest-consent-destructive"');
    expect(dialog).toContain("listedProviders, destructive]);");
    const css = await readFile(join(web, "pages", "pentests", "pentests.css"), "utf8");
    expect(css).toMatch(/\.pentest-consent-destructive \{[^}]*color: var\(--danger\)/);
  });
});
