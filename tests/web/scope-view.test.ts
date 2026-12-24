import { describe, expect, test } from "bun:test";
import { scopeInputSchema, type Scope } from "../../src/shared/scope-library";
import {
  ENDING_SOON_DAYS, bodyFromDraft, clientDraftProblem, daysBetween, draftFromScope, emptyScopeDraft, hostsLine, scopeDraftProblem, validityText, type ScopeDraft,
} from "../../web/src/pages/scope-view";

/**
 * The Scope page's form and its words, apart from the screen. The page checks with the server's own schema, so what it lets a person
 * save is what the server accepts, and what it refuses is said in the server's sentences.
 */

const TODAY = "2026-12-23";
const filled = (patch: Partial<ScopeDraft> = {}): ScopeDraft => ({
  ...emptyScopeDraft(TODAY), name: "Acme production", authorizedBy: "Dana Reyes, CISO", reference: "SOW-2026-14", include: "app.acme.example\n*.api.acme.example, 203.0.113.0/24", ...patch,
});
const scope = (patch: Partial<Scope> = {}): Scope => ({
  id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Acme production", clientId: null, authorizedBy: "Dana", authorizedOn: "2026-03-02", validUntil: null, reference: "", proof: "",
  include: ["app.acme.example"], exclude: [], notes: "", createdAt: "", updatedAt: "", ...patch,
});

describe("the scope form", () => {
  test("a new scope is dated today, belongs to the client the page is filtered to, and names nobody as the authorizer", () => {
    expect(emptyScopeDraft(TODAY)).toEqual({ name: "", clientId: "", authorizedBy: "", authorizedOn: TODAY, validUntil: "", reference: "", proof: "", include: "", exclude: "", notes: "" });
    expect(emptyScopeDraft(TODAY, "11111111-1111-4111-8111-111111111111").clientId).toBe("11111111-1111-4111-8111-111111111111");
    // Nobody is named until a person types a name, so a scope cannot be saved by pressing Save on a form that was only opened.
    expect(scopeDraftProblem(emptyScopeDraft(TODAY))).not.toBeNull();
  });

  test("sends the hosts as a list, an empty end date as none and an empty client as none", () => {
    const body = bodyFromDraft(filled({ exclude: "pay.acme.example 10.0.0.0/8", validUntil: " 2026-12-31 ", clientId: "" }));
    expect(body).toMatchObject({ include: ["app.acme.example", "*.api.acme.example", "203.0.113.0/24"], exclude: ["pay.acme.example", "10.0.0.0/8"], validUntil: "2026-12-31", clientId: null });
    expect(bodyFromDraft(filled()).validUntil).toBeNull();
    expect(scopeInputSchema.safeParse(body).success).toBe(true);
  });

  test("a saved scope opens as it was saved, and sends the same thing back", () => {
    const saved = scope({ clientId: "11111111-1111-4111-8111-111111111111", validUntil: "2026-12-31", include: ["app.acme.example", "203.0.113.0/24"], exclude: ["pay.acme.example"], proof: "Legal drawer", notes: "n" });
    const draft = draftFromScope(saved);
    expect(draft).toMatchObject({ clientId: saved.clientId, validUntil: "2026-12-31", include: "app.acme.example\n203.0.113.0/24", exclude: "pay.acme.example", proof: "Legal drawer" });
    expect(bodyFromDraft(draft)).toMatchObject({ name: saved.name, clientId: saved.clientId, include: saved.include, exclude: saved.exclude, validUntil: "2026-12-31" });
  });

  test("says why it cannot be saved, in the server's sentences, one thing at a time", () => {
    expect(scopeDraftProblem(filled())).toBeNull();
    expect(scopeDraftProblem(filled({ name: "  " }))).toBe("Name the scope.");
    expect(scopeDraftProblem(filled({ authorizedBy: "" }))).toBe("Name who authorized this scope.");
    expect(scopeDraftProblem(filled({ authorizedOn: "2026-02-30" }))).toContain("YYYY-MM-DD");
    expect(scopeDraftProblem(filled({ authorizedOn: "" }))).toContain("YYYY-MM-DD");
    expect(scopeDraftProblem(filled({ validUntil: "2026-01-01" }))).toContain("before the day");
    expect(scopeDraftProblem(filled({ include: "" }))).toContain("at least one");
    expect(scopeDraftProblem(filled({ include: "*.co.uk" }))).toContain("can't be used");
    expect(scopeDraftProblem(filled({ include: "10.0.0.0/4" }))).toContain("too wide");
    expect(scopeDraftProblem(filled({ include: "app.acme.example/admin" }))).not.toBeNull();
    expect(scopeDraftProblem(filled({ exclude: "a b c d!" }))).not.toBeNull();
  });

  test("a client needs a name", () => {
    expect(clientDraftProblem({ name: "Acme", notes: "" })).toBeNull();
    expect(clientDraftProblem({ name: "   ", notes: "" })).toBe("Name the client.");
  });
});

describe("what a scope's dates say", () => {
  test("counts days between two calendar days, across months and years", () => {
    expect(daysBetween("2026-12-23", "2026-12-23")).toBe(0);
    expect(daysBetween("2026-12-23", "2026-12-31")).toBe(8);
    expect(daysBetween("2026-12-23", "2027-01-02")).toBe(10);
    expect(daysBetween("2026-12-23", "2026-12-20")).toBe(-3);
    expect(daysBetween("2024-02-28", "2024-03-01")).toBe(2);
  });

  test("no end date, a distant end, one that is coming, today, and one that has passed", () => {
    expect(validityText({ validUntil: null }, TODAY)).toBe("No end date");
    expect(validityText({ validUntil: "2027-06-30" }, TODAY)).toBe("Valid until 2027-06-30");
    expect(validityText({ validUntil: "2026-12-31" }, TODAY)).toBe("Valid until 2026-12-31 (8 days left)");
    expect(validityText({ validUntil: "2026-12-24" }, TODAY)).toBe("Valid until 2026-12-24 (1 day left)");
    expect(validityText({ validUntil: "2026-12-23" }, TODAY)).toContain("today");
    expect(validityText({ validUntil: "2026-12-22" }, TODAY)).toBe("Expired on 2026-12-22");
    expect(validityText({ validUntil: "2027-01-06" }, TODAY)).toContain("left");
    expect(validityText({ validUntil: "2027-01-07" }, TODAY)).not.toContain("left");
    expect(ENDING_SOON_DAYS).toBe(14);
  });

  test("a scope's hosts are listed on one line", () => {
    expect(hostsLine([])).toBe("No hosts");
    expect(hostsLine(["a.example", "b.example"])).toBe("a.example, b.example");
    expect(hostsLine(["a.example", "b.example", "c.example", "d.example", "e.example"])).toBe("a.example, b.example, c.example and 2 more");
  });
});
