import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { engagementInputSchema, scopeError } from "../src/shared/pentest";
import {
  HOSTED_PRACTICE_TARGETS, LOCAL_PRACTICE_LABS, PRACTICE_CATEGORIES, PRACTICE_TARGETS, practiceScopeEntry, type PracticeCategory, type PracticeTarget,
} from "../src/shared/practice-targets";
import { EMPTY_SETUP, engagementFrom, launchTargets, type Authorization, type Setup } from "../web/src/pages/pentests/NewPentest";
import {
  filterPractice, practiceAdded, practiceAddresses, practiceAuthorization, practiceNote, practiceRateProblem, withPracticeTarget,
} from "../web/src/pages/pentests/practice-use";
import { selectedRate, selectionFor } from "../web/src/pages/pentests/rate-profiles";
import { targetUrl } from "../web/src/pages/pentests/target-input";

/**
 * Practice targets (src/shared/practice-targets.ts) and what picking one does in the new pentest assistant. The screen is not
 * rendered by the suite; these are the rules it applies, and a reading of its source for where they are wired.
 */

const read = (path: string) => readFileSync(join(resolve(import.meta.dir, ".."), path), "utf8");
const named = (id: string): PracticeTarget => PRACTICE_TARGETS.find((entry) => entry.id === id)!;
const person = (patch: Partial<Authorization> = {}): Authorization => ({ authorizedBy: "", reference: "", confirmed: false, ...patch });
/** The setup after entries are picked, in order, from an empty assistant. */
const picked = (ids: string[], start: Partial<Setup> = {}): Setup => {
  const setup: Setup = { ...EMPTY_SETUP, name: "Practice", ...start };
  for (const id of ids) Object.assign(setup, withPracticeTarget(setup, named(id)));
  return setup;
};
const categoriesOk = (categories: readonly PracticeCategory[]) => {
  expect(categories.length).toBeGreaterThan(0);
  expect(new Set(categories).size).toBe(categories.length);
  for (const category of categories) expect(Object.hasOwn(PRACTICE_CATEGORIES, category), category).toBe(true);
  if (categories.includes("not-documented")) expect(categories).toEqual(["not-documented"]);
};

describe("the catalog", () => {
  test("every entry has its own id and known flaws, or says they are not documented", () => {
    expect(new Set(PRACTICE_TARGETS.map((entry) => entry.id)).size).toBe(PRACTICE_TARGETS.length);
    for (const entry of PRACTICE_TARGETS) categoriesOk(entry.categories);
    expect(HOSTED_PRACTICE_TARGETS.length).toBe(20);
    expect(LOCAL_PRACTICE_LABS.length).toBe(27);
  });

  for (const entry of HOSTED_PRACTICE_TARGETS) {
    test(`${entry.id}: every host is written out, the rules are linked, and the pace is low`, () => {
      expect(entry.name && entry.owner && entry.policy).toBeTruthy();
      expect(["http:", "https:"]).toContain(new URL(entry.policyUrl).protocol);
      expect(entry.urls.length).toBeGreaterThan(0);
      for (const address of entry.urls) {
        expect(address).not.toContain("*");
        const url = targetUrl(address)!;
        expect(url, address).toBeDefined();
        expect(url.hostname).toContain(".");
        const scope = practiceScopeEntry(url)!;
        expect(scope).toMatch(/^[a-z0-9.-]+:\d+$/);
        expect(scopeError(url.href, [scope])).toBeUndefined();
      }
      expect(entry.requestsPerSecond).toBe(entry.id === "ratchet-station" ? 8 : 2);
    });
  }

  test("no address is offered twice, and the sites that must not be offered are not there", () => {
    const addresses = HOSTED_PRACTICE_TARGETS.flatMap((entry) => entry.urls);
    expect(new Set(addresses).size).toBe(addresses.length);
    // Excluded on purpose: a joke-like policy, content discovery only, an expired certificate, no rules read, and an instance its owner forbids attacking.
    for (const host of ["vulnbank.org", "ffuf.me", "testfire.net", "webscantest.com", "zero.webappsecurity.com", "demo.owasp-juice.shop", "herokuapp.com", "scanme.nmap.org", "gruyere"]) {
      expect(addresses.filter((address) => address.includes(host)), host).toEqual([]);
    }
  });

  test("a site that could not be checked is marked not verified", () => {
    for (const entry of HOSTED_PRACTICE_TARGETS) {
      if (entry.urls.some((url) => url.startsWith("http://"))) expect(entry.verified, entry.id).toBe(false);
    }
  });

  for (const lab of LOCAL_PRACTICE_LABS) {
    test(`${lab.id}: an address on this machine, a command, and ports on 127.0.0.1 wherever the command names them`, () => {
      if (lab.localUrl !== undefined) expect(["localhost", "127.0.0.1"]).toContain(targetUrl(lab.localUrl)!.hostname);
      // bWAPP's page is the one link known only over plain HTTP.
      expect(new URL(lab.docsUrl).protocol).toBe(lab.id === "bwapp" ? "http:" : "https:");
      expect(lab.dockerCommand.trim()).not.toBe("");
      const published = [...lab.dockerCommand.matchAll(/\s-p\s+(\S+)/g)].map((match) => match[1]!);
      for (const port of published) expect(port, lab.id).toStartWith("127.0.0.1:");
      // The claim on screen that only this machine can reach the lab is made exactly when the command itself sets it.
      expect(lab.loopbackOnly).toBe(published.length > 0);
    });

    test(`${lab.id}: its commands can be pasted one by one into PowerShell, macOS or Linux`, () => {
      const lines = lab.dockerCommand.split("\n");
      for (const line of lines) {
        // No chaining, no Unix-only folder or tool, no script of the project's, and the Compose that every Docker install has.
        expect(line).toMatch(/^(git clone |cd |mkdir [a-z_]+$|docker |mvn )/);
        expect(line).not.toMatch(/&&|\|\||;|\\|\/tmp\b|\.sh\b|(^|\s)\.\/|docker-compose\s|mkdir -p/);
      }
      // Whatever builds or composes needs the project's files: its repository is cloned and entered first.
      const build = lines.findIndex((line) => /^mvn |^docker (compose|build)\b/.test(line));
      if (build >= 0) {
        const clone = lines.findIndex((line) => /^git clone -c core\.autocrlf=input https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.git$/.test(line));
        expect(clone).toBeGreaterThanOrEqual(0);
        expect(clone).toBeLessThan(build);
        const folder = lines[clone]!.split("/").at(-1)!.replace(/\.git$/, "");
        expect(lines[clone + 1]!.split("/")[0]).toBe(`cd ${folder}`);
      }
      // An image that is not the project's own names who published it.
      const image = /^docker run .*\s((?:raesene|santosomar|ianwijaya)\/\S+)$/.exec(lines.at(-1)!)?.[1];
      expect(lab.imagePublisher).toBe(image?.split("/")[0]);
    });
  }

  test("no entry says how a site was doing on a given day: that is only ever found live", () => {
    for (const entry of HOSTED_PRACTICE_TARGETS) expect(entry.warnings.join(" "), entry.id).not.toMatch(/did not answer|\d{4}-\d{2}-\d{2}/);
    expect(read("web/src/pages/pentests/PracticePicker.tsx")).toContain("entry.warnings.map(");
  });

  test("nothing is made up for a lab whose address is not documented", () => {
    const without = LOCAL_PRACTICE_LABS.filter((lab) => lab.localUrl === undefined).map((lab) => lab.id);
    expect(without).toEqual(["hypejab"]);
    for (const id of without) {
      expect(practiceAddresses(named(id)), id).toEqual([]);
      expect(practiceAdded([], named(id)), id).toBe(false);
      expect(picked([id]).targets, id).toEqual([]);
    }
    const picker = read("web/src/pages/pentests/PracticePicker.tsx");
    expect(picker).toContain("{practiceAddresses(entry).length > 0 && (");
  });

  test("the search reads names, owners, addresses and flaws, and the filter keeps one kind", () => {
    const ids = (query: string, kind: "all" | "hosted" | "local" = "all") => filterPractice(PRACTICE_TARGETS, { query, kind }).map((entry) => entry.id);
    expect(ids("")).toHaveLength(PRACTICE_TARGETS.length);
    expect(ids("portswigger")).toEqual(["ginandjuice"]);
    expect(ids("dvwa")).toEqual(["pentest-ground-dvwa", "dvwa"]);
    expect(ids("dvwa", "local")).toEqual(["dvwa"]);
    expect(ids("graphql", "hosted")).toContain("pentest-ground-dvga");
    expect(ids("", "local")).toHaveLength(LOCAL_PRACTICE_LABS.length);
    expect(ids("nothing-like-this")).toEqual([]);
  });
});

describe("picking a practice target is never consent", () => {
  test("a ticked box is taken back, and the pentest is not built until the person ticks it again", () => {
    for (const entry of PRACTICE_TARGETS) {
      const setup = picked([entry.id]);
      const after = practiceAuthorization(person({ authorizedBy: "Ana", confirmed: true }), [], entry, setup.targets);
      expect(after.confirmed, entry.id).toBe(false);
      expect(() => engagementFrom(setup, after), entry.id).toThrow("Confirm that you are authorized");
    }
  });

  test("the owner and their rules are suggested, never over what the person wrote", () => {
    const setup = picked(["ginandjuice"]);
    expect(practiceAuthorization(person(), [], named("ginandjuice"), setup.targets)).toEqual({ authorizedBy: "PortSwigger", reference: "https://ginandjuice.shop/", confirmed: false });
    expect(practiceAuthorization(person({ authorizedBy: "Ana", reference: "SOW-1" }), [], named("ginandjuice"), setup.targets)).toEqual({ authorizedBy: "Ana", reference: "SOW-1", confirmed: false });
  });

  test("a second owner is added to the suggestion, and it is dropped once another kind of target is in the list", () => {
    const one = picked(["ginandjuice"]);
    const first = practiceAuthorization(person(), [], named("ginandjuice"), one.targets);
    const two = picked(["ginandjuice", "duck-store"]);
    const second = practiceAuthorization(first, one.targets, named("duck-store"), two.targets);
    expect(second.authorizedBy).toBe("PortSwigger, Escape");
    expect(second.reference.length).toBeLessThanOrEqual(200);
    const mixed = [...two.targets, { address: "https://staging.example.com", subdomains: false }];
    expect(practiceAuthorization(second, two.targets, named("ginandjuice"), mixed)).toEqual({ authorizedBy: "", reference: "", confirmed: false });
  });

  test("for a lab nobody is named for the person: only the documentation is suggested as a reference", () => {
    const setup = picked(["juice-shop"]);
    const after = practiceAuthorization(person(), [], named("juice-shop"), setup.targets);
    expect(after).toEqual({ authorizedBy: "", reference: (named("juice-shop") as { docsUrl: string }).docsUrl, confirmed: false });
  });

  test("the consent dialog says the site is shared, and says which one is not verified", () => {
    expect(practiceNote(picked(["ginandjuice"]).targets)).toContain("Gin & Juice Shop");
    expect(practiceNote(picked(["ginandjuice"]).targets)).not.toContain("Not verified");
    expect(practiceNote(picked(["vulnweb-php"]).targets)).toContain("Not verified: Vulnweb: Acuart (PHP)");
    expect(practiceNote(picked(["juice-shop"]).targets)).toBeUndefined();
  });
});

describe("what a picked target makes of the pentest", () => {
  const confirmed = person({ authorizedBy: "PortSwigger", confirmed: true });

  test("adds each address once, without subdomains", () => {
    const setup = picked(["testinvicti-web", "testinvicti-web"]);
    expect(setup.targets).toHaveLength(3);
    expect(setup.targets.every((target) => !target.subdomains)).toBe(true);
    expect(practiceAdded(setup.targets, named("testinvicti-web"))).toBe(true);
    expect(practiceAdded(setup.targets, named("duck-store"))).toBe(false);
  });

  test("a lab goes first, so that the sandbox reads localhost as this machine", () => {
    const setup = picked(["juice-shop"], { targets: [{ address: "https://staging.example.com", subdomains: false }] });
    expect(setup.targets.map((target) => target.address)).toEqual(["http://localhost:3000", "https://staging.example.com"]);
  });

  test("every address of every entry builds a pentest the server accepts, scoped to named hosts", () => {
    for (const entry of PRACTICE_TARGETS.filter((candidate) => practiceAddresses(candidate).length > 0)) {
      const setup = picked([entry.id]);
      const body = engagementInputSchema.parse(engagementFrom(setup, confirmed));
      expect(body.scope, entry.id).toEqual(launchTargets(setup));
      expect(body.scope!.length).toBe(new Set(practiceAddresses(entry).map((address) => new URL(address).host)).size);
      for (const host of body.scope!) expect(host).not.toContain("*");
    }
  });

  test("a public site is kept to the port of its address, even typed by hand with subdomains asked for", () => {
    const setup: Setup = { ...EMPTY_SETUP, name: "typed", targets: [{ address: "https://GinAndJuice.shop", subdomains: true }, { address: "pentest-ground.com:4280", subdomains: true }] };
    expect(launchTargets(setup)).toEqual(["ginandjuice.shop:443", "pentest-ground.com:4280"]);
    // Anyone else's host is left as it was: port-free, with its subdomains when asked.
    expect(launchTargets({ ...setup, targets: [{ address: "https://app.example.com", subdomains: true }] })).toEqual(["app.example.com", "*.app.example.com"]);
  });

  test("the pace is only ever lowered", () => {
    expect(picked(["ginandjuice"]).rate).toEqual(selectionFor(2));
    expect(picked(["ginandjuice"]).rateChosen).toBe(true);
    expect(selectedRate(picked(["ratchet-station"]).rate)).toBe(8);
    expect(selectedRate(picked(["ginandjuice", "ratchet-station"]).rate)).toBe(2);
    expect(selectedRate(picked(["ginandjuice"], { rate: selectionFor(1), rateChosen: true }).rate)).toBe(1);
    // Settings asks for a slower pace than the site's: it is neither raised nor turned into a choice.
    const slow = picked(["ratchet-station"], { rate: selectionFor(2), rateChosen: false });
    expect([selectedRate(slow.rate), slow.rateChosen]).toEqual([2, false]);
    // A lab on this machine leaves the pace alone.
    expect(picked(["juice-shop"]).rate).toEqual(EMPTY_SETUP.rate);
    expect(engagementFrom(picked(["ginandjuice"]), confirmed).rules!.maxRequestsPerSecond).toBe(2);
  });

  test("a site that states a limit cannot be launched faster than it", () => {
    const fast: Setup = { ...picked(["ratchet-station"]), rate: selectionFor(20), rateChosen: true };
    expect(practiceRateProblem(fast)).toContain("Ratchet Station");
    expect(() => engagementFrom(fast, confirmed)).toThrow("at most 8");
    expect(practiceRateProblem(picked(["ratchet-station"]))).toBeNull();
    expect(practiceRateProblem({ ...fast, targets: [{ address: "https://app.example.com", subdomains: false }] })).toBeNull();
  });

  test("the engagement records the shared site's rules for the tester", () => {
    const notes = engagementFrom(picked(["ratchet-station"]), confirmed).rules!.notes!;
    expect(notes).toStartWith("Public practice site Ratchet Station (rules: https://ratchetstation.dev/)");
    expect(notes).toContain("port 443 only");
    expect(engagementFrom(picked(["juice-shop"]), confirmed).rules!.notes).not.toContain("Public practice site");
  });
});

describe("where it is in the new pentest assistant", () => {
  const wizard = read("web/src/pages/pentests/NewPentest.tsx");
  const step = wizard.slice(wizard.indexOf("function TargetsStep("), wizard.indexOf("function usePentestProviders("));

  test("the Targets step offers it after the notice and beside the saved scopes, above the field for one's own domain", () => {
    expect(step).toContain("<PracticePicker targets={targets} onApply={onApplyPractice} />");
    expect(step.indexOf("<PracticePicker")).toBeGreaterThan(step.indexOf("<ScopePicker"));
    expect(step.indexOf("<PracticePicker")).toBeLessThan(step.indexOf('id="pentest-target"'));
  });

  test("picking goes through the rules that take the confirmation back, and a run still starts only from the consent dialog", () => {
    const apply = wizard.slice(wizard.indexOf("function applyPractice("), wizard.indexOf("async function launch("));
    expect(apply).toContain("practiceAuthorization(current, setup.targets, entry, patch.targets)");
    expect(apply).not.toContain("confirmed");
    expect(wizard).toContain("onClick={() => (current === LAST ? setAsking(true) : advance())}");
    expect(wizard).toContain("practiceNote(setup.targets)]");
  });

  test("the picker only draws: it asks the server nothing, starts no lab and touches no consent", () => {
    const code = read("web/src/pages/pentests/PracticePicker.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/\brequest\b|\bfetch\b|setAuthorization|confirmed|PentestConsent|Checkbox/);
    // What it shows of the live check comes from practice-live.tsx, which asks the local server two things and no consent.
    const live = read("web/src/pages/pentests/practice-live.tsx");
    expect([...live.matchAll(/request(?:<[^(]*>)?\("([^"]+)"/g)].map((match) => match[1])).toEqual(["/settings", "/practice-status", "/settings"]);
    expect(live).not.toMatch(/\bfetch\b|setAuthorization|confirmed|PentestConsent/);
  });
});
