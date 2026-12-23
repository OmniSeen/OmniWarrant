import { describe, expect, test } from "bun:test";
import {
  FALLBACK_MARK, SAME_PROVIDER, chainLine, consentProviders, consentProvidersNote, describeEndpoint, endpointStates, fallbackChoiceSchema, fallbackProblem,
  healthAfterRun, mergeModelEndpoints, namesFallback, readEndpoints, readProviderHealth, stateLabels, stateNotes, type EndpointRecord,
} from "../../src/shared/fallback";

const endpoint = (extra: Record<string, unknown> = {}) => ({
  role: "primary", label: "OpenAI API", model: "gpt-5-mini", state: "healthy", served: 10, failures: 0, trips: 0,
  tokens: { input: 100, cached_input: 40, output: 20 }, ...extra,
});

describe("reading what a report says of its endpoints", () => {
  test("reads the engine's own list, in the dashboard's names", () => {
    const [first, second] = readEndpoints([
      endpoint({ state: "tripped", served: 0, failures: 3, trips: 1, last_failure: "no credit left", window_tokens: 400_000, cost_usd: 1.25 }),
      endpoint({ role: "fallback", label: "Morph", model: "glm" }),
    ]);
    expect(first).toEqual({
      role: "primary", label: "OpenAI API", model: "gpt-5-mini", state: "tripped", served: 0, failures: 3, trips: 1, lastFailure: "no credit left",
      tokens: { input: 100, cachedInput: 40, output: 20 }, windowTokens: 400_000, costUsd: 1.25,
    });
    expect(second).toMatchObject({ role: "fallback", label: "Morph", state: "healthy", served: 10 });
    expect(second).not.toHaveProperty("lastFailure");
  });

  test("reads nothing from a report that has none, and only what can be read from one that is damaged", () => {
    for (const value of [undefined, null, "tripped", 5, {}, [], [null, 3, "x", []]]) expect(readEndpoints(value)).toEqual([]);
    const read = readEndpoints([
      endpoint({ state: "on fire" }), endpoint({ role: "third" }), endpoint({ role: "fallback", served: -4, failures: "many", trips: 1.9, tokens: "lots" }),
      endpoint({ label: "x\u0000\ny".repeat(100), last_failure: "a\nb" }),
    ]);
    expect(read).toHaveLength(2);
    expect(read[0]).toMatchObject({ role: "fallback", served: 0, failures: 0, trips: 1, tokens: { input: 0, cachedInput: 0, output: 0 } });
    expect(read[1]!.label.length).toBeLessThanOrEqual(80);
    expect(read[1]!.label).not.toMatch(/[\u0000-\u001f]/);
    expect(read[1]!.lastFailure).toBe("a b");
    expect(readEndpoints(Array.from({ length: 50 }, () => endpoint()))).toHaveLength(8);
  });

  test("names every state, so a badge never shows a word that is not one", () => {
    expect(endpointStates).toEqual(["healthy", "degraded", "tripped"]);
    expect(endpointStates.map(state => stateLabels[state])).toEqual(["Healthy", "Degraded", "Tripped"]);
    expect(endpointStates.every(state => stateNotes[state].length > 20)).toBe(true);
  });

  test("describes an endpoint in one line: how it ended, what it answered, how it failed", () => {
    const record = (extra: Partial<EndpointRecord>): EndpointRecord => ({ role: "primary", label: "OpenAI API", model: "m", state: "healthy", served: 0, failures: 0, trips: 0, tokens: { input: 0, cachedInput: 0, output: 0 }, ...extra });
    expect(describeEndpoint(record({ served: 1 }))).toBe("OpenAI API · Healthy · answered 1 request");
    expect(describeEndpoint(record({ state: "tripped", served: 1234, failures: 3, trips: 2, lastFailure: "no credit left" })))
      .toBe("OpenAI API · Tripped · answered 1,234 requests · failed 3 times · set aside 2 times · no credit left");
    expect(describeEndpoint(record({ failures: 1, trips: 1, lastFailure: "rate limited (429)" }))).toBe("OpenAI API · Healthy · answered 0 requests · failed once · set aside once");
  });
});

describe("the health kept on this machine", () => {
  test("reads what was saved, and leaves out what is not a provider's health", () => {
    const good = { state: "tripped" as const, at: "2026-12-23T10:00:00Z", runId: "run-1", served: 0, failures: 4, lastFailure: "no credit left" };
    const read = readProviderHealth({
      openai: good, "custom:0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b": { ...good, state: "degraded" as const },
      "../escape": good, "not a ref": good, morph: { ...good, state: "fine" }, codex: "tripped", "claude-code": null, anthropic: { ...good, at: 5 },
    });
    expect(Object.keys(read).sort()).toEqual(["custom:0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b", "openai"]);
    expect(read.openai).toEqual(good);
    for (const value of [undefined, null, [], "x", 3]) expect(readProviderHealth(value)).toEqual({});
  });

  test("a run changes the providers it used, and not one whose endpoint was never asked", () => {
    const record = (role: "primary" | "fallback", extra: Partial<EndpointRecord> = {}): EndpointRecord => ({
      role, label: role, model: "m", state: "healthy", served: 5, failures: 0, trips: 0, tokens: { input: 0, cachedInput: 0, output: 0 }, ...extra });
    const run = { id: "run-7", at: "2026-12-23T11:00:00Z" };
    expect(healthAfterRun([record("primary", { state: "tripped", served: 0, failures: 3, lastFailure: "no credit left" }), record("fallback", { served: 40 })], { primary: "openai", fallback: "morph" }, run)).toEqual({
      openai: { state: "tripped", at: run.at, runId: "run-7", served: 0, failures: 3, lastFailure: "no credit left" },
      morph: { state: "healthy", at: run.at, runId: "run-7", served: 40, failures: 0 },
    });
    expect(healthAfterRun([record("primary"), record("fallback", { served: 0, failures: 0 })], { primary: "openai", fallback: "morph" }, run)).toEqual({
      openai: { state: "healthy", at: run.at, runId: "run-7", served: 5, failures: 0 },
    });
    // An endpoint with no provider to name (a run whose model has no ref) is left out rather than guessed.
    expect(healthAfterRun([record("primary")], {}, run)).toEqual({});
  });
});

describe("what a consent names", () => {
  test("lists the model's own provider first, then the fallback with its mark", () => {
    expect(consentProviders("OpenAI API")).toEqual(["OpenAI API"]);
    expect(consentProviders("OpenAI API", null)).toEqual(["OpenAI API"]);
    expect(consentProviders(" OpenAI API ", " Morph ")).toEqual(["OpenAI API", `Morph${FALLBACK_MARK}`]);
    expect(FALLBACK_MARK).toBe(" (fallback)");
  });

  test("names a fallback that shares its display name with the model's provider, since two providers are not one", () => {
    // Custom endpoints may carry any name, so two of them can both be "Proxy", and one can be called "Morph" or "OpenAI API" like a built-in
    // provider. Each is a different host that receives the target's data, so the fallback is listed, with its mark, whatever it is called.
    for (const name of ["Proxy", "Morph", "OpenAI API"]) {
      const named = consentProviders(name, name);
      expect(named).toEqual([name, `${name}${FALLBACK_MARK}`]);
      expect(namesFallback(named)).toBe(true);
    }
    expect(consentProviders(" Proxy ", "Proxy ")).toEqual(["Proxy", `Proxy${FALLBACK_MARK}`]);
    // A fallback whose name came out blank is still a fallback: it is never dropped for want of a name.
    expect(consentProviders("Proxy", "  ")).toEqual(["Proxy", `Second provider${FALLBACK_MARK}`]);
    expect(namesFallback(consentProviders("Proxy", ""))).toBe(true);
  });

  test("tells a list that names a fallback from one that does not, and says what the fallback receives and when", () => {
    expect(namesFallback(["OpenAI API"])).toBe(false);
    expect(namesFallback(["OpenAI API", "Morph (fallback)"])).toBe(true);
    expect(namesFallback(undefined)).toBe(false);
    expect(consentProvidersNote(["OpenAI API"])).toContain("This provider receives");
    const note = consentProvidersNote(["OpenAI API", "Morph (fallback)"]);
    expect(note).toContain("only when the first provider cannot answer");
    expect(note).toContain("never after a refusal");
  });

  test("shows the chain a run will use", () => {
    expect(chainLine({ label: "OpenAI API", model: "gpt-5-mini" })).toBe("OpenAI API · gpt-5-mini");
    expect(chainLine({ label: "OpenAI API", model: "gpt-5-mini" }, { label: "Morph", model: "glm" })).toBe("OpenAI API · gpt-5-mini, then Morph · glm if it cannot answer");
  });

  test("a fallback on the model's own provider is refused, because the same key would fail the same way", () => {
    expect(fallbackProblem({ provider: "openai" }, { provider: "openai" })).toBe(SAME_PROVIDER);
    expect(fallbackProblem({ provider: "openai" }, { provider: "morph" })).toBeUndefined();
    expect(fallbackProblem(null, { provider: "openai" })).toBeUndefined();
    expect(fallbackProblem({ provider: "openai" }, null)).toBeUndefined();
  });

  test("a fallback choice is a provider and a model, and nothing else", () => {
    expect(fallbackChoiceSchema.safeParse({ provider: "morph", name: "glm" }).success).toBe(true);
    for (const bad of [{ provider: "morph" }, { provider: "", name: "x" }, { provider: "morph", name: "x", key: "k" }, null, "morph"]) expect(fallbackChoiceSchema.safeParse(bad).success).toBe(false);
  });
});

describe("the endpoints of a run that was resumed", () => {
  const part = (extra: Record<string, unknown> = {}, second: Record<string, unknown> = {}) => [
    endpoint({ served: 10, failures: 2, trips: 1, state: "tripped", last_failure: "no credit left", last_failure_kind: "credit", cost_usd: 1.5, ...extra }),
    endpoint({ role: "fallback", label: "Morph", served: 30, tokens: { input: 1000, cached_input: 100, output: 200 }, ...second }),
  ];

  test("adds what each endpoint did in both parts, and keeps the state and the failure of the part that ran last", () => {
    const merged = mergeModelEndpoints(part(), part({ served: 5, failures: 0, trips: 0, state: "healthy", last_failure: undefined, last_failure_kind: undefined, cost_usd: 0.5 }, { served: 20 }))!;
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ role: "primary", served: 15, failures: 2, trips: 1, state: "healthy", cost_usd: 2, tokens: { input: 200, cached_input: 80, output: 40 } });
    expect(merged[0]).not.toHaveProperty("last_failure");
    expect(merged[1]).toMatchObject({ role: "fallback", served: 50, tokens: { input: 2000, cached_input: 200, output: 400 } });
    // A part that ended with the endpoint failing says so.
    expect(mergeModelEndpoints(part({ state: "healthy", last_failure: undefined }), part())![0]).toMatchObject({ state: "tripped", last_failure: "no credit left", failures: 4, trips: 2 });
    // The merged list reads like any other.
    expect(readEndpoints(merged).map(item => item.served)).toEqual([15, 50]);
  });

  test("a part without a fallback leaves the other as it is, and neither having one leaves nothing", () => {
    expect(mergeModelEndpoints(undefined, part())).toEqual(part());
    expect(mergeModelEndpoints(part(), undefined)).toEqual(part());
    expect(mergeModelEndpoints(undefined, undefined)).toBeUndefined();
    expect(mergeModelEndpoints([], "x")).toBeUndefined();
    // Anything that is not an endpoint of the engine's is left out rather than carried into the report.
    expect(mergeModelEndpoints([null, 3, { role: "third", served: 4 }], part())).toEqual(part());
  });

  test("a price known for one part and not the other is not added up as if it were known", () => {
    const merged = mergeModelEndpoints(part(), part({ cost_usd: undefined }))!;
    expect(merged[0]).not.toHaveProperty("cost_usd");
  });
});
