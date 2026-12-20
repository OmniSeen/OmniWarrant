import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { engagementInputSchema, engagementPatchSchema, type PentestEngagement } from "../src/shared/pentest";
import { EMPTY_SETUP, engagementFrom, type Setup } from "../web/src/pages/pentests/NewPentest";
import { PentestForm } from "../web/src/pages/pentests/PentestForm";
import { RatePicker } from "../web/src/pages/pentests/RatePicker";
import { engagementFromDraft, initialDraft, type Draft } from "../web/src/pages/pentests/pentest-draft";
import { savedAtRate, savedPentest } from "./pentest-fixture";
import {
  CUSTOM_HINT,
  MAX_REQUESTS_PER_SECOND,
  MIN_REQUESTS_PER_SECOND,
  RATE_PROFILES,
  STANDARD_REQUESTS_PER_SECOND,
  chooseRate,
  describeProfile,
  describeSelection,
  parseRate,
  profileForRate,
  rateProblem,
  rateRules,
  rateText,
  selectedRate,
  selectionFor,
  typeRate,
  withDefaultRate,
  type RateChoice,
} from "../web/src/pages/pentests/rate-profiles";

/** A pentest as the dashboard would save it, with the given rules. */
const engagement = (rules?: Record<string, unknown>) => ({
  name: "Staging shop",
  targetUrl: "https://staging.example.com",
  scope: [],
  authorization: { authorizedBy: "Ana Martin", reference: "", confirmed: true },
  ...(rules ? { rules } : {}),
});
const accepted = (rate: number) => engagementInputSchema.safeParse(engagement({ maxRequestsPerSecond: rate })).success;

describe("named request rates", () => {
  test("the three paces are Quiet 2, Balanced 5 and Standard 20 requests a second", () => {
    expect(RATE_PROFILES.map(({ id, label, requestsPerSecond }) => [id, label, requestsPerSecond])).toEqual([
      ["quiet", "Quiet", 2],
      ["balanced", "Balanced", 5],
      ["standard", "Standard", 20],
    ]);
  });

  test("Standard is exactly the rate a pentest has when none is chosen", () => {
    const fallback = engagementInputSchema.parse(engagement()).rules.maxRequestsPerSecond;
    expect(fallback).toBe(20);
    expect(profileForRate(fallback)?.id).toBe("standard");
    expect(STANDARD_REQUESTS_PER_SECOND).toBe(fallback);
  });

  test("every pace is a real limit: accepted by the engagement, never faster than Standard, never off", () => {
    for (const profile of RATE_PROFILES) {
      expect(Number.isFinite(profile.requestsPerSecond)).toBe(true);
      expect(profile.requestsPerSecond).toBeGreaterThanOrEqual(MIN_REQUESTS_PER_SECOND);
      expect(profile.requestsPerSecond).toBeLessThanOrEqual(STANDARD_REQUESTS_PER_SECOND);
      expect(accepted(profile.requestsPerSecond)).toBe(true);
      expect(`${profile.id} ${profile.label} ${profile.fit}`).not.toMatch(/\b(off|unlimited|aggressive|no limit|without a limit)\b/i);
    }
    expect(new Set(RATE_PROFILES.map((profile) => profile.requestsPerSecond)).size).toBe(RATE_PROFILES.length);
  });

  test("each card quotes what its rate comes to over a minute", () => {
    const [quiet, balanced, standard] = RATE_PROFILES.map(describeProfile);
    expect(quiet).toStartWith("About 120 requests a minute.");
    expect(balanced).toStartWith("About 300 requests a minute.");
    expect(standard).toStartWith("About 1,200 requests a minute.");
  });

  test("rates read as plain words", () => {
    expect(rateText(2)).toBe("2 requests/s");
    expect(rateText(1)).toBe("1 request/s");
    expect(rateText(0.5)).toBe("0.5 requests/s");
  });
});

describe("the floor and the ceiling stay where the engagement puts them", () => {
  test("Custom accepts exactly the rates the engagement schema accepts", () => {
    const candidates = [-1, 0, 0.05, 0.09, MIN_REQUESTS_PER_SECOND, 0.5, 1, 2, 19.99, 20, 20.5, 50, 99.99, MAX_REQUESTS_PER_SECOND, 100.01, 101, 1000, 1e6];
    for (const rate of candidates) {
      const usable = rateProblem(typeRate(String(rate))) === null;
      expect({ rate, usable }).toEqual({ rate, usable: accepted(rate) });
    }
    expect(MAX_REQUESTS_PER_SECOND).toBe(100);
    expect(accepted(100)).toBe(true);
    expect(accepted(100.01)).toBe(false);
  });

  test("there is no way to type a rate without a limit", () => {
    for (const text of ["", " ", "0", "0.0", "-5", "Infinity", "-Infinity", "NaN", "1e999", "1e1", "0x10", "5 req", "five", "∞", "100.5", "1000"]) {
      expect({ text, problem: rateProblem(typeRate(text)) }).toEqual({ text, problem: "Requests per second must be between 0.1 and 100." });
    }
  });

  test("plain decimals are read as written", () => {
    expect(parseRate("5")).toBe(5);
    expect(parseRate(" 12.5 ")).toBe(12.5);
    expect(parseRate(".5")).toBe(0.5);
    expect(parseRate("5.")).toBe(5);
    expect(parseRate("0.1")).toBe(0.1);
    expect(parseRate("100")).toBe(100);
    for (const text of ["", "abc", "1e1", "0x10", "-1", "+1", "1,5", "Infinity"]) expect(parseRate(text)).toBeNaN();
  });

  test("the hint under Custom names the same bounds and warns above Standard", () => {
    expect(CUSTOM_HINT).toContain("from 0.1 to 100 requests per second");
    expect(CUSTOM_HINT).toContain("Above 20 is faster than Standard");
  });
});

describe("what the picker shows and sends", () => {
  test("a saved rate shows as its pace, or as Custom when it has no pace", () => {
    expect(selectionFor(2)).toEqual({ choice: "quiet", custom: "2" });
    expect(selectionFor(5)).toEqual({ choice: "balanced", custom: "5" });
    expect(selectionFor(20)).toEqual({ choice: "standard", custom: "20" });
    expect(selectionFor(3)).toEqual({ choice: "custom", custom: "3" });
    expect(selectionFor(0.1)).toEqual({ choice: "custom", custom: "0.1" });
    expect(selectionFor(100)).toEqual({ choice: "custom", custom: "100" });
  });

  test("a pace sends its own number", () => {
    for (const profile of RATE_PROFILES) {
      const picked = chooseRate(selectionFor(3), profile.id);
      expect(picked.choice).toBe(profile.id);
      expect(selectedRate(picked)).toBe(profile.requestsPerSecond);
      expect(rateProblem(picked)).toBeNull();
    }
  });

  test("Custom starts from the rate in force and keeps what is typed", () => {
    const fromQuiet = chooseRate(selectionFor(2), "custom");
    expect(fromQuiet).toEqual({ choice: "custom", custom: "2" });
    const typed = typeRate("12");
    expect(selectedRate(typed)).toBe(12);
    expect(chooseRate(typed, "custom")).toEqual(typed);
    // Back to a card, the typed number is gone: Custom starts again from that card's rate.
    expect(chooseRate(chooseRate(typed, "balanced"), "custom")).toEqual({ choice: "custom", custom: "5" });
  });

  test("typing the number of a pace stays in Custom, so the field does not vanish while typing", () => {
    const typed = typeRate("2");
    expect(typed.choice).toBe("custom");
    expect(selectedRate(typed)).toBe(2);
    // Saved and opened again, it is the pace with that number.
    expect(selectionFor(selectedRate(typed)).choice).toBe("quiet");
  });

  test("the review names the pace and its number", () => {
    expect(describeSelection(selectionFor(2))).toBe("Quiet · 2 requests/s");
    expect(describeSelection(selectionFor(20))).toBe("Standard · 20 requests/s");
    expect(describeSelection(typeRate("12"))).toBe("Custom · 12 requests/s");
    expect(describeSelection(typeRate("abc"))).toBe("Custom · not a valid rate");
  });

  test("an untouched pace sends nothing, a chosen one sends its number", () => {
    expect(rateRules(selectionFor(20), false)).toEqual({});
    expect(rateRules(chooseRate(selectionFor(20), "quiet"), true)).toEqual({ maxRequestsPerSecond: 2 });
    expect(rateRules(typeRate("12"), true)).toEqual({ maxRequestsPerSecond: 12 });
  });

  test("the default from Settings fills in the rate shown until the person picks one", () => {
    const fresh = { rate: selectionFor(20), rateChosen: false };
    expect(withDefaultRate(fresh, 5)).toEqual({ rate: { choice: "balanced", custom: "5" }, rateChosen: false });
    expect(withDefaultRate(fresh, 7).rate).toEqual({ choice: "custom", custom: "7" });
    const picked = { rate: chooseRate(selectionFor(20), "quiet"), rateChosen: true };
    expect(withDefaultRate(picked, 5)).toBe(picked);
  });
});

describe("the new pentest assistant sends the rate it shows", () => {
  const person = { authorizedBy: "Ana Martin", reference: "", confirmed: true };
  const setup = (patch: Partial<Setup> = {}): Setup => ({
    ...EMPTY_SETUP,
    name: "Staging shop",
    targets: [{ address: "https://staging.example.com", subdomains: false }],
    ...patch,
  });
  const sent = (patch?: Partial<Setup>) => engagementFrom(setup(patch), person);

  test("with no pace picked, no rate is sent and the pentest keeps the default (20 without a Settings default)", () => {
    const payload = sent();
    expect(Object.keys(payload.rules ?? {})).not.toContain("maxRequestsPerSecond");
    expect(engagementInputSchema.parse(payload).rules.maxRequestsPerSecond).toBe(20);
  });

  test("a picked pace is sent as its number, on top of the notes", () => {
    for (const profile of RATE_PROFILES) {
      const payload = sent({ rate: chooseRate(selectionFor(20), profile.id), rateChosen: true, focus: ["Injection"] });
      const saved = engagementInputSchema.parse(payload);
      expect(saved.rules.maxRequestsPerSecond).toBe(profile.requestsPerSecond);
      expect(saved.rules.notes).toContain("Focus areas: Injection");
    }
  });

  test("a Custom number is sent up to 100; above that the engagement refuses it", () => {
    expect(engagementInputSchema.parse(sent({ rate: typeRate("100"), rateChosen: true })).rules.maxRequestsPerSecond).toBe(100);
    expect(engagementInputSchema.parse(sent({ rate: typeRate("0.1"), rateChosen: true })).rules.maxRequestsPerSecond).toBe(0.1);
    for (const text of ["101", "0", "abc"]) expect(engagementInputSchema.safeParse(sent({ rate: typeRate(text), rateChosen: true })).success).toBe(false);
  });

  test("the pace never touches the safeguards the engagement carries", () => {
    const saved = engagementInputSchema.parse(sent({ rate: chooseRate(selectionFor(20), "quiet"), rateChosen: true }));
    expect(saved.rules).toMatchObject({ destructive: false, scanners: true, acceptInvalidTls: false });
    expect(saved.authorization).toMatchObject({ authorizedBy: "Ana Martin", confirmed: true });
  });
});

describe("the pentest settings form saves the rate it shows", () => {
  /** What saving the form sends. A draft that cannot be saved fails the test with the reason. */
  const sent = (draft: Draft) => {
    const outcome = engagementFromDraft(draft);
    if (!("body" in outcome)) throw new Error(`Cannot be saved: ${outcome.problem}`);
    return outcome.body;
  };
  const rateSent = (draft: Draft) => sent(draft).rules?.maxRequestsPerSecond;
  /** A pentest saved at `from`, opened in the form, with a pace picked on the cards. */
  const picked = (from: number, choice: RateChoice): Draft => {
    const draft = initialDraft(savedAtRate(from));
    return { ...draft, rate: chooseRate(draft.rate, choice) };
  };

  test("Quiet saves 2, not the 20 the pentest had", () => {
    expect(initialDraft(savedAtRate(20)).rate.choice).toBe("standard");
    expect(rateSent(picked(20, "quiet"))).toBe(2);
    // The patch the server validates keeps it.
    expect(engagementPatchSchema.parse(sent(picked(20, "quiet"))).rules?.maxRequestsPerSecond).toBe(2);
  });

  test("each pace saves its own number, whatever the pentest had before", () => {
    for (const from of [0.1, 2, 3, 5, 20, 100]) {
      for (const profile of RATE_PROFILES) expect({ from, pace: profile.id, sent: rateSent(picked(from, profile.id)) }).toEqual({ from, pace: profile.id, sent: profile.requestsPerSecond });
    }
  });

  test("Custom saves the number typed, and typing the number of a pace saves that number too", () => {
    const draft = initialDraft(savedAtRate(20));
    expect(rateSent({ ...draft, rate: typeRate("12") })).toBe(12);
    expect(rateSent({ ...draft, rate: typeRate(" 7.5 ") })).toBe(7.5);
    expect(rateSent({ ...draft, rate: typeRate("2") })).toBe(2);
    expect(rateSent({ ...draft, rate: typeRate("0.1") })).toBe(0.1);
    expect(rateSent({ ...draft, rate: typeRate("100") })).toBe(100);
  });

  test("a pentest saved at 3 opens as Custom 3 and is saved at 3 again", () => {
    const draft = initialDraft(savedAtRate(3));
    expect(draft.rate).toEqual({ choice: "custom", custom: "3" });
    expect(rateSent(draft)).toBe(3);
  });

  test("whatever rate a pentest was saved at, it opens on its pace or on Custom and is saved as it was", () => {
    for (const rate of [0.1, 0.5, 0.7, 1, 2, 2.675, 3, 5, 7.5, 12.5, 19.999, 20, 33.3, 99.99, 100]) {
      const draft = initialDraft(savedAtRate(rate));
      expect({ rate, choice: draft.rate.choice }).toEqual({ rate, choice: profileForRate(rate)?.id ?? "custom" });
      expect({ rate, sent: rateSent(draft) }).toEqual({ rate, sent: rate });
    }
  });

  test("a new pentest starts on Standard and saves 20 until another pace is picked", () => {
    const fresh = initialDraft();
    expect(fresh.rate).toEqual({ choice: "standard", custom: "20" });
    const filledIn: Draft = { ...fresh, name: "Staging shop", targetUrl: "https://staging.example.com", authorizedBy: "Ana Martin", confirmed: true };
    expect(rateSent(filledIn)).toBe(20);
    expect(rateSent({ ...filledIn, rate: chooseRate(filledIn.rate, "balanced") })).toBe(5);
  });

  test("a rate outside 0.1 to 100 is not saved: the form says why and nothing is built", () => {
    const draft = initialDraft(savedAtRate(20));
    for (const text of ["101", "100.01", "0", "0.09", "-1", "", "abc", "1e1", "Infinity"]) {
      expect({ text, outcome: engagementFromDraft({ ...draft, rate: typeRate(text) }) }).toEqual({ text, outcome: { problem: "Requests per second must be between 0.1 and 100." } });
    }
  });

  test("a pace changes the rate and nothing else that is saved", () => {
    const pentest = savedPentest({
      name: "Staging shop",
      description: "The shop",
      scope: ["staging.example.com", "*.shop.example.com"],
      rules: { destructive: true, scanners: false, acceptInvalidTls: true, maxRequestsPerSecond: 20, notes: "Skip /admin" },
      authorization: { authorizedBy: "Ana Martin", reference: "TICKET-7", confirmed: true },
      budget: { minutes: 60, usd: 12.5 },
      poc: "attach",
    });
    const opened = initialDraft(pentest);
    const bodies = RATE_PROFILES.map((profile) => structuredClone(sent({ ...opened, rate: chooseRate(opened.rate, profile.id) })));
    for (const body of bodies) {
      expect(body.rules).toMatchObject({ destructive: true, scanners: false, acceptInvalidTls: true, notes: "Skip /admin" });
      delete (body.rules as { maxRequestsPerSecond?: number }).maxRequestsPerSecond;
    }
    expect(bodies[1]).toEqual(bodies[0]!);
    expect(bodies[2]).toEqual(bodies[0]!);
    expect(bodies[0]).toMatchObject({
      name: "Staging shop",
      description: "The shop",
      targetUrl: "https://staging.example.com",
      scope: ["staging.example.com", "*.shop.example.com"],
      authorization: { authorizedBy: "Ana Martin", reference: "TICKET-7", confirmed: true },
      budget: { minutes: 60, usd: 12.5 },
      poc: "attach",
    });
  });

  test("what is saved is accepted by the engagement, for a new pentest and for a change", () => {
    for (const profile of RATE_PROFILES) {
      const body = sent(picked(3, profile.id));
      expect(engagementPatchSchema.parse(body).rules?.maxRequestsPerSecond).toBe(profile.requestsPerSecond);
      expect(engagementInputSchema.parse(body).rules.maxRequestsPerSecond).toBe(profile.requestsPerSecond);
    }
  });
});

describe("the pentest settings form as people see it when it opens", () => {
  const opened = (pentest?: PentestEngagement) => renderToStaticMarkup(createElement(PentestForm, { pentest, onSaved: () => {} }));
  /** The card marked as the pace in force, as the form's markup shows it: its name and, under Custom, the number in the field. */
  const inForce = (html: string) => {
    const cards = [...html.matchAll(/<label class="rate-card[^"]*" data-selected="true">(.*?)<\/label>/gs)].map((match) => match[1]!);
    return cards.map((card) => ({
      name: /class="rate-card-name">([^<]*)</.exec(card)?.[1],
      field: /aria-label="Requests per second"[^>]*\svalue="([^"]*)"/.exec(card)?.[1],
    }));
  };

  test("shows the pace the pentest was saved at", () => {
    expect(inForce(opened(savedAtRate(2)))).toEqual([{ name: "Quiet", field: undefined }]);
    expect(inForce(opened(savedAtRate(5)))).toEqual([{ name: "Balanced", field: undefined }]);
    expect(inForce(opened(savedAtRate(20)))).toEqual([{ name: "Standard", field: undefined }]);
  });

  test("shows a rate that has no pace as Custom, with its number in the field", () => {
    expect(inForce(opened(savedAtRate(3)))).toEqual([{ name: "Custom", field: "3" }]);
    expect(inForce(opened(savedAtRate(0.1)))).toEqual([{ name: "Custom", field: "0.1" }]);
    expect(inForce(opened(savedAtRate(100)))).toEqual([{ name: "Custom", field: "100" }]);
  });

  test("starts a new pentest on Standard", () => {
    expect(inForce(opened())).toEqual([{ name: "Standard", field: undefined }]);
  });
});

describe("the picker as people see it", () => {
  const markup = (value = selectionFor(20)) => renderToStaticMarkup(createElement(RatePicker, { value, onChange: () => {} }));
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  test("shows the three paces with their numbers, then Custom, and no pace without a limit", () => {
    const shown = text(markup());
    for (const expected of ["Quiet", "2 requests/s", "About 120 requests a minute", "Balanced", "5 requests/s", "About 300 requests a minute", "Standard", "20 requests/s", "About 1,200 requests a minute", "Custom"]) {
      expect(shown).toContain(expected);
    }
    expect(shown).not.toMatch(/\b(off|unlimited|aggressive)\b/i);
  });

  test("marks the pace in force, and shows the number field only under Custom", () => {
    const standard = markup(selectionFor(20));
    expect(standard.match(/aria-checked="true"/g)?.length).toBe(1);
    expect(standard).not.toContain('aria-label="Requests per second"');
    const custom = markup(selectionFor(12));
    expect(custom.match(/aria-checked="true"/g)?.length).toBe(1);
    expect(custom).toContain('aria-label="Requests per second"');
    expect(custom).toContain('value="12"');
  });

  test("says what is wrong with a Custom number", () => {
    expect(text(markup(typeRate("500")))).toContain("Requests per second must be between 0.1 and 100.");
    expect(text(markup(typeRate("5")))).not.toContain("must be between");
  });
});
