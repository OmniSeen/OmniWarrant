import { describe, expect, test } from "bun:test";
import type { SettingsView } from "../src/shared/contracts";
import type { EndpointRecord, ProviderHealth } from "../src/shared/fallback";
import { customRef } from "../src/shared/providers";
import { FALLBACK_NONE, chooseFallback, fallbackInput, fallbackOptions, setupChain, setupProviders, startingFallback, type ProviderChoice } from "../web/src/pages/pentests/fallback-choice";
import { pentestFallbackBody, pentestFallbackChoice, pentestFallbackOptions } from "../web/src/pages/pentests/pentest-fallback";
import { endpointRows } from "../web/src/pages/pentests/run-endpoints";
import { NO_FALLBACK, fallbackMenu, fallbackPatch, fallbackValue, healthBadge, healthLine, healthOf } from "../web/src/provider-fallback";

/**
 * What the screens do with a fallback, apart from the screens: the Model step's menu, Settings' menu and badges, a saved pentest's own
 * menu, and the run page's table. A fallback starts as none everywhere, and a provider is never offered as the fallback of itself.
 */

const ID = "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b";
const choices: ProviderChoice[] = [
  { ref: "openai", label: "OpenAI API", models: [{ id: "gpt-5-mini", label: "GPT-5 mini" }, { id: "gpt-5", label: "GPT-5" }], saved: "gpt-5-mini" },
  { ref: "morph", label: "Morph", models: [{ id: "glm", label: "GLM" }] },
  { ref: customRef(ID), label: "Gateway", models: [], saved: "model-x" },
  { ref: "custom:1c9a4d2f-6e3b-4a7c-8b4f-8d2e3f5a6b7c", label: "Silent", models: [] },
];

describe("the Model step's fallback menu", () => {
  test("offers every other connected provider that has a model to run, with the model it would run", () => {
    expect(fallbackOptions(choices, "openai")).toEqual([
      { ref: "morph", label: "Morph", name: "glm", modelLabel: "GLM" },
      { ref: customRef(ID), label: "Gateway", name: "model-x", modelLabel: "model-x" },
    ]);
    expect(fallbackOptions(choices, "morph").map((option) => option.ref)).toEqual(["openai", customRef(ID)]);
    // Its saved model wins over the first one the provider lists.
    expect(fallbackOptions(choices, "morph")[0]).toMatchObject({ name: "gpt-5-mini", modelLabel: "GPT-5 mini" });
    expect(fallbackOptions(undefined, "openai")).toEqual([]);
    expect(fallbackOptions([], undefined)).toEqual([]);
  });

  test("choosing none, or a provider that is not offered, gives no fallback, and choosing one gives the setup's shape", () => {
    const options = fallbackOptions(choices, "openai");
    expect(chooseFallback(options, FALLBACK_NONE)).toBeNull();
    expect(chooseFallback(options, "anthropic")).toBeNull();
    expect(chooseFallback(options, "openai")).toBeNull();
    expect(chooseFallback(options, "morph")).toEqual({ provider: "morph", name: "glm", providerLabel: "Morph", modelLabel: "GLM" });
  });

  test("starts as none, and takes Settings' provider only when it is on offer beside the model", () => {
    const options = fallbackOptions(choices, "openai");
    expect(startingFallback(undefined, options)).toBeNull();
    expect(startingFallback("morph", options)).toMatchObject({ provider: "morph", name: "glm" });
    expect(startingFallback("openai", options)).toBeNull();      // the model's own provider
    expect(startingFallback("anthropic", options)).toBeNull();   // not connected, or cannot run a pentest
  });

  test("what the engagement keeps is the provider and the model, and what the consent names is the model's provider then the fallback's", () => {
    const fallback = chooseFallback(fallbackOptions(choices, "openai"), "morph");
    expect(fallbackInput(fallback)).toEqual({ provider: "morph", name: "glm" });
    expect(fallbackInput(null)).toBeNull();
    const model = { providerLabel: "OpenAI API", modelLabel: "GPT-5 mini" };
    expect(setupProviders(model, fallback)).toEqual(["OpenAI API", "Morph (fallback)"]);
    expect(setupProviders(model, null)).toEqual(["OpenAI API"]);
    expect(setupProviders(null, fallback)).toEqual([]);
    // Two providers with the same display name are two hosts: the fallback is named with its mark all the same.
    const twin = { providerLabel: "OpenAI API", modelLabel: "GPT-5" };
    expect(setupProviders(model, twin)).toEqual(["OpenAI API", "OpenAI API (fallback)"]);
    expect(setupChain(model, fallback)).toBe("OpenAI API · GPT-5 mini, then Morph · GLM if it cannot answer");
    expect(setupChain(model, null)).toBe("OpenAI API · GPT-5 mini");
    expect(setupChain(null, null)).toBe("");
  });
});

const view = (patch: Partial<SettingsView> = {}): SettingsView => ({
  provider: "openai", model: "gpt-5-mini", workers: 4, steps: 20, context: "", port: 6969, home: "/h", apiKeyConfigured: true,
  customEndpoints: [{ id: ID, name: "Gateway", baseUrl: "https://llm.example.com/v1", api: "chat_completions", auth: "bearer", header: "" }],
  providers: [{ id: "openai", ready: true, detail: "" }, { id: "morph", ready: true, detail: "" }, { id: "anthropic", ready: true, detail: "" }, { id: "codex", ready: true, detail: "" }, { id: customRef(ID), ready: true, detail: "" }],
  ...patch,
});

describe("Settings' fallback menu", () => {
  test("lists none, then the connected providers that can run pentests, except the default one", () => {
    expect(fallbackMenu(view())).toEqual([{ value: "", label: "None" }, { value: "morph", label: "Morph" }, { value: customRef(ID), label: "Gateway" }]);
    expect(fallbackMenu(view({ provider: "morph" })).map((option) => option.value)).toEqual(["", "openai", customRef(ID)]);
    // A provider that is not connected is not offered; a provider that cannot run a pentest never is.
    const offline = view({ providers: view().providers.map((item) => (item.id === "morph" ? { ...item, ready: false } : item)) });
    expect(fallbackMenu(offline).map((option) => option.value)).toEqual(["", customRef(ID)]);
  });

  test("shows none until one is chosen, shows a choice that is on offer, and shows none for one that no longer is", () => {
    expect(fallbackValue(view())).toBe(NO_FALLBACK);
    expect(fallbackValue(view({ pentestFallback: null }))).toBe(NO_FALLBACK);
    expect(fallbackValue(view({ pentestFallback: { provider: "morph" } }))).toBe("morph");
    expect(fallbackValue(view({ pentestFallback: { provider: "openai" } }))).toBe(NO_FALLBACK);       // it is the default now
    expect(fallbackValue(view({ pentestFallback: { provider: "codex" } }))).toBe(NO_FALLBACK);
  });

  test("a choice saves as a provider, and none saves as null so that it clears", () => {
    expect(fallbackPatch("morph")).toEqual({ pentestFallback: { provider: "morph" } });
    expect(fallbackPatch(NO_FALLBACK)).toEqual({ pentestFallback: null });
    expect(JSON.stringify(fallbackPatch(NO_FALLBACK))).toBe('{"pentestFallback":null}');
  });
});

describe("the health badge of a provider", () => {
  const health = (patch: Partial<ProviderHealth> = {}): ProviderHealth => ({ state: "healthy", at: "2026-12-23T10:00:00.000Z", runId: "run-1", served: 40, failures: 0, ...patch });

  test("says the state in the words the engine's breaker uses, in a colour that goes with it", () => {
    expect(healthBadge(health())).toMatchObject({ label: "Healthy", tone: "good" });
    expect(healthBadge(health({ state: "degraded" }))).toMatchObject({ label: "Degraded", tone: "warn" });
    expect(healthBadge(health({ state: "tripped" }))).toMatchObject({ label: "Tripped", tone: "bad" });
    expect(healthBadge(health({ state: "tripped" })).title).toContain("As the last pentest run that used it ended.");
  });

  test("says when it was seen so and what the provider did then, in the engine's own phrase", () => {
    const format = () => "Dec 23";
    expect(healthLine(health(), format)).toBe("Healthy on Dec 23, in the last pentest run that used it: answered 40 requests.");
    expect(healthLine(health({ state: "tripped", served: 0, failures: 3, lastFailure: "no credit left" }), format))
      .toBe("Tripped on Dec 23, in the last pentest run that used it: answered 0 requests, failed 3 times (no credit left).");
    expect(healthLine(health({ served: 1, failures: 1, at: "not a date" }), format)).toBe("Healthy, in the last pentest run that used it: answered 1 request, failed once.");
  });

  test("only a provider that can run a pentest has any, and only after a run left some", () => {
    // Anthropic's API runs pentests since Claude is spoken natively; the command lines (Codex, Claude Code) run none.
    const map = { openai: health(), anthropic: health({ state: "tripped" }), codex: health({ state: "tripped" }) };
    expect(healthOf(map, "openai")?.state).toBe("healthy");
    expect(healthOf(map, "anthropic")?.state).toBe("tripped");
    expect(healthOf(map, "codex")).toBeUndefined();
    expect(healthOf(map, "morph")).toBeUndefined();
    expect(healthOf(undefined, "openai")).toBeUndefined();
  });
});

describe("a saved pentest's own fallback menu", () => {
  const settings = view({ models: { openai: "gpt-5-mini", morph: "glm", [customRef(ID)]: "model-x" } as never });

  test("offers none and every connected provider with a saved model, except the one the pentest's model is on", () => {
    expect(pentestFallbackOptions(settings, "openai", null).map((option) => option.value)).toEqual(["", "morph", customRef(ID)]);
    expect(pentestFallbackOptions(settings, "morph", null).map((option) => option.value)).toEqual(["", "openai", customRef(ID)]);
    // A provider with no saved model has nothing to run, so it is not offered.
    expect(pentestFallbackOptions(view({ models: { openai: "gpt-5-mini" } as never }), "openai", null).map((option) => option.value)).toEqual([""]);
  });

  test("keeps a fallback whose provider was disconnected on the menu, saying so, so that it can be taken off", () => {
    const gone = { provider: customRef("1c9a4d2f-6e3b-4a7c-8b4f-8d2e3f5a6b7c"), name: "old-model" };
    const options = pentestFallbackOptions(settings, "openai", gone);
    expect(options.at(-1)).toMatchObject({ value: gone.provider, label: "Custom endpoint (not connected)", detail: "old-model" });
    expect(pentestFallbackChoice(options, FALLBACK_NONE)).toBeNull();
  });

  test("a pick becomes the provider and the model the menu showed, and is the only thing saved", () => {
    const options = pentestFallbackOptions(settings, "openai", null);
    expect(pentestFallbackChoice(options, "morph")).toEqual({ provider: "morph", name: "glm" });
    expect(pentestFallbackChoice(options, "openai")).toBeNull();
    expect(pentestFallbackChoice(options, "nowhere")).toBeNull();
    expect(pentestFallbackBody({ provider: "morph", name: "glm" })).toBe('{"fallback":{"provider":"morph","name":"glm"}}');
    expect(pentestFallbackBody(null)).toBe('{"fallback":null}');
  });
});

describe("the run page's model endpoints", () => {
  const record = (patch: Partial<EndpointRecord>): EndpointRecord => ({
    role: "primary", label: "OpenAI API", model: "gpt-5-mini", state: "healthy", served: 0, failures: 0, trips: 0, tokens: { input: 0, cachedInput: 0, output: 0 }, ...patch,
  });

  test("has one row for each endpoint, with the state its breaker left it in and what it did", () => {
    const rows = endpointRows([
      record({ state: "tripped", failures: 2, trips: 1, lastFailure: "no credit left" }),
      record({ role: "fallback", label: "Morph", model: "glm", served: 412 }),
    ]);
    expect(rows).toEqual([
      { key: "primary", name: "OpenAI API", role: "model", model: "gpt-5-mini", state: "Tripped", tone: "bad", title: expect.stringContaining("Set aside after repeated failures"), facts: "answered 0 requests · failed 2 times · set aside once · no credit left" },
      { key: "fallback", name: "Morph", role: "fallback", model: "glm", state: "Healthy", tone: "good", title: expect.any(String), facts: "answered 412 requests" },
    ]);
    expect(endpointRows([record({ state: "degraded" })])[0]).toMatchObject({ state: "Degraded", tone: "warn" });
  });

  test("has none for a run that had no fallback", () => {
    expect(endpointRows(undefined)).toEqual([]);
    expect(endpointRows([])).toEqual([]);
  });
});
