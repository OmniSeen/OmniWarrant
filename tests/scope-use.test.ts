import { describe, expect, test } from "bun:test";
import { engagementInputSchema } from "../src/shared/pentest";
import type { Scope } from "../src/shared/scope-library";
import {
  EMPTY_SETUP, authorizationProblem, engagementFrom, launchTargets, savedProblem, type Authorization, type Setup,
} from "../web/src/pages/pentests/NewPentest";
import { authorizationFrom, savedScopeNote, savedScopeProblem, scopeTargets, withSavedScope } from "../web/src/pages/pentests/scope-use";

/**
 * Using a saved scope in the new pentest assistant. The assistant fills in targets and excluded hosts, suggests the authorizer and the
 * reference where they are empty, and holds the pentest inside the scope. The cases that matter most are the refusals: nothing here ever
 * ticks a box, and a saved scope never lets a pentest reach further than it covers.
 */

const scope = (patch: Partial<Scope> = {}): Scope => ({
  id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Acme production", clientId: "11111111-1111-4111-8111-111111111111", authorizedBy: "Dana Reyes, CISO",
  authorizedOn: "2026-03-02", validUntil: null, reference: "SOW-2026-14", proof: "", include: ["app.acme.example", "*.api.acme.example", "203.0.113.0/24"],
  exclude: ["pay.acme.example"], notes: "", createdAt: "2026-03-02T09:00:00.000Z", updatedAt: "2026-03-02T09:00:00.000Z", ...patch,
});
const setup = (patch: Partial<Setup> = {}): Setup => ({ ...EMPTY_SETUP, name: "Acme staging", ...patch });
const nobody: Authorization = { authorizedBy: "", reference: "", confirmed: false };
const TODAY = "2026-12-23";

/** What the assistant holds after the person pressed Use on a scope. */
function used(on: Setup, chosen: Scope, clientName: string | null = "Acme Corp"): Setup {
  const { added: _added, ...patch } = withSavedScope(on, chosen, clientName);
  return { ...on, ...patch };
}

describe("what a saved scope makes of its hosts", () => {
  test("a name is a target, a suffix is a domain with its subdomains, and a range is a boundary", () => {
    expect(scopeTargets(["app.acme.example", "*.api.acme.example", "203.0.113.0/24"])).toEqual({
      targets: [{ address: "https://app.acme.example", subdomains: false }, { address: "https://api.acme.example", subdomains: true }],
      boundaries: ["203.0.113.0/24"],
    });
  });

  test("a port is kept, an address is a target, this machine is http, and the same host is one target", () => {
    expect(scopeTargets(["app.acme.example:8443", "203.0.113.5", "localhost", "APP.acme.example:8443"]).targets).toEqual([
      { address: "https://app.acme.example:8443", subdomains: false },
      { address: "https://203.0.113.5", subdomains: false },
      { address: "http://localhost", subdomains: false },
    ]);
  });

  test("subdomains of one port cannot be asked for here: the domain on that port is the target and the rest stays a boundary", () => {
    expect(scopeTargets(["*.acme.example:8443"])).toEqual({ targets: [{ address: "https://acme.example:8443", subdomains: false }], boundaries: ["*.acme.example:8443"] });
  });

  test("what cannot be a web address here is a boundary and never a target", () => {
    expect(scopeTargets(["[2001:db8::1]", "2001:db8::/32"])).toEqual({ targets: [], boundaries: ["[2001:db8::1]", "2001:db8::/32"] });
    expect(scopeTargets(["not a host", ""]).targets).toEqual([]);
  });

  test("every target a saved scope makes is inside it, so using one never starts from a refusal", () => {
    const hosts = ["app.acme.example", "*.api.acme.example", "app.acme.example:8443", "203.0.113.5", "localhost", "*.acme.example:8443"];
    const made = used(setup(), scope({ include: hosts }));
    expect(savedProblem(made)).toBeNull();
    expect(launchTargets(made).length).toBeGreaterThan(0);
  });
});

describe("using a saved scope", () => {
  test("adds its targets and its excluded hosts, keeps what was typed, and notes which scope it was", () => {
    const typed = setup({ targets: [{ address: "https://app.acme.example", subdomains: false }, { address: "https://staging.acme.example", subdomains: false }], excluded: "10.0.0.0/8" });
    const { added, ...patch } = withSavedScope(typed, scope({ include: ["app.acme.example", "*.api.acme.example"] }), "Acme Corp");
    expect(added).toBe(1);
    expect(patch.targets.map(target => target.address)).toEqual(["https://app.acme.example", "https://staging.acme.example", "https://api.acme.example"]);
    expect(patch.excluded).toBe("10.0.0.0/8\npay.acme.example");
    expect(patch.saved).toMatchObject({ scopeId: scope().id, scopeName: "Acme production", clientId: scope().clientId, clientName: "Acme Corp", authorizedBy: "Dana Reyes, CISO", authorizedOn: "2026-03-02" });
    // A target typed beforehand is left exactly as it was, subdomains setting included.
    expect(patch.targets[0]).toEqual({ address: "https://app.acme.example", subdomains: false });
  });

  test("every exclusion of the scope is added once, whatever the capitals, and none is dropped", () => {
    const typed = setup({ excluded: "PAY.acme.example, 10.0.0.0/8" });
    expect(withSavedScope(typed, scope({ exclude: ["pay.acme.example", "billing.acme.example"] }), null).excluded).toBe("PAY.acme.example\n10.0.0.0/8\nbilling.acme.example");
    expect(withSavedScope(setup(), scope({ exclude: [] }), null).excluded).toBe("");
  });

  test("using the same scope twice adds nothing the second time", () => {
    const once = used(setup(), scope());
    const twice = withSavedScope(once, scope(), "Acme Corp");
    expect(twice.added).toBe(0);
    expect(twice.targets).toEqual(once.targets);
    expect(twice.excluded).toBe(once.excluded);
  });

  test("suggests the authorizer and the reference where they are empty, and never over what a person wrote", () => {
    expect(authorizationFrom(nobody, scope())).toEqual({ authorizedBy: "Dana Reyes, CISO", reference: "SOW-2026-14", confirmed: false });
    expect(authorizationFrom({ authorizedBy: "  ", reference: "", confirmed: false }, scope()).authorizedBy).toBe("Dana Reyes, CISO");
    expect(authorizationFrom({ authorizedBy: "Lee Park", reference: "T-9", confirmed: false }, scope())).toEqual({ authorizedBy: "Lee Park", reference: "T-9", confirmed: false });
    expect(authorizationFrom({ authorizedBy: "Lee Park", reference: "", confirmed: false }, scope({ reference: "" }))).toEqual({ authorizedBy: "Lee Park", reference: "", confirmed: false });
  });
});

describe("a saved scope is never consent", () => {
  test("it never ticks the confirmation, and it takes back one that was ticked", () => {
    for (const confirmed of [false, true]) {
      const result = authorizationFrom({ authorizedBy: "Lee Park", reference: "", confirmed }, scope());
      expect(result.confirmed, String(confirmed)).toBe(false);
    }
    // With nothing typed, a name from the scope is not a confirmation either: the assistant still refuses to launch.
    expect(authorizationProblem(authorizationFrom(nobody, scope()))).toBe("Confirm that you are authorized to test these targets.");
  });

  test("a pentest cannot be built from a saved scope without the person's own confirmation and name", () => {
    const made = used(setup(), scope());
    expect(() => engagementFrom(made, authorizationFrom(nobody, scope()))).toThrow("Confirm that you are authorized");
    expect(() => engagementFrom(made, { authorizedBy: "", reference: "", confirmed: true })).toThrow("Name who authorized");
    const body = engagementFrom(made, { ...authorizationFrom(nobody, scope()), confirmed: true });
    expect(body.authorization).toEqual({ authorizedBy: "Dana Reyes, CISO", reference: "SOW-2026-14", confirmed: true });
  });

  test("what is sent names the scope by its id and nothing else about it, and the server's own schema accepts it", () => {
    const made = used(setup(), scope());
    const body = engagementFrom(made, { authorizedBy: "Dana Reyes, CISO", reference: "SOW-2026-14", confirmed: true });
    expect(body.scopeId).toBe(scope().id);
    expect(Object.keys(body)).not.toContain("clientId");
    expect(engagementInputSchema.parse(body).scopeId).toBe(scope().id);
    // A pentest set up without one sends no id at all.
    expect(Object.keys(engagementFrom(setup({ targets: [{ address: "https://app.acme.example", subdomains: false }] }), { authorizedBy: "Dana", reference: "", confirmed: true }))).not.toContain("scopeId");
  });

  test("the saved scope's exclusions reach the pentest's own list of excluded hosts, where the sandbox refuses them", () => {
    const body = engagementFrom(used(setup(), scope()), { authorizedBy: "Dana", reference: "", confirmed: true });
    expect(body.deny).toEqual(["pay.acme.example"]);
  });

  test("the dialog that launches says where the names came from, and that this is not consent", () => {
    const note = savedScopeNote(used(setup(), scope()).saved);
    expect(note).toContain('"Acme production"');
    expect(note).toContain("Acme Corp");
    expect(note).toContain("Dana Reyes, CISO");
    expect(note).toContain("not consent");
    expect(savedScopeNote(null)).toBeUndefined();
  });
});

describe("holding a pentest inside its saved scope", () => {
  test("a target typed outside the scope stops the assistant, by name, until it is removed or the scope is let go", () => {
    const made = used(setup(), scope());
    expect(savedProblem(made)).toBeNull();
    const outside = { ...made, targets: [...made.targets, { address: "https://other.example", subdomains: false }] };
    expect(savedProblem(outside)).toContain('"other.example" is outside the saved scope "Acme production"');
    // Letting the scope go lifts the check, and with it the claim that the targets came from the scope.
    expect(savedProblem({ ...outside, saved: null })).toBeNull();
    // Taking the target off does too.
    expect(savedProblem({ ...outside, targets: made.targets })).toBeNull();
  });

  test("subdomains ticked on a host the scope names alone are outside it", () => {
    const made = used(setup(), scope({ include: ["app.acme.example"] }));
    expect(savedProblem({ ...made, targets: [{ address: "https://app.acme.example", subdomains: true }] })).toContain('"*.app.acme.example" is outside');
  });

  test("a scope that expires while the assistant is open stops it", () => {
    const made = used(setup(), scope({ validUntil: "2026-12-30" }));
    expect(savedScopeProblem(made.saved, launchTargets(made), "2026-12-30")).toBeNull();
    expect(savedScopeProblem(made.saved, launchTargets(made), "2026-12-31")).toContain("expired on 2026-12-30");
    expect(savedScopeProblem(null, ["anything.example"], TODAY)).toBeNull();
  });

  test("without a saved scope nothing is checked, as before", () => {
    expect(savedProblem(setup({ targets: [{ address: "https://anything.example", subdomains: true }] }))).toBeNull();
  });
});
