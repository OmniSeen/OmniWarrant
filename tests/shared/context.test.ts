import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLEARING_RATIO, COMPACTION_RATIO, ENGINE_WINDOW_TOKENS, MAX_CONTEXT_WINDOW_K, MIN_CONTEXT_WINDOW_K, canCompact, canSetContext, compactionMethod, compactionNote,
  contextDefaults, contextSummary, contextWarning, parseWindowK, providerApi, providerContextsSchema, pruneProviderContexts, runContext,
  windowEdit, windowLabel, withProviderContext,
} from "../../src/shared/context";
import { customRef, type CustomEndpoint } from "../../src/shared/providers";

/**
 * What a person sets for a provider's context window and compaction: what is accepted, what each provider starts with, and what a
 * run on it will ask the engine for. The settings page, the workspace and the pentest launcher all read these functions.
 */

const ENGINE = join(import.meta.dir, "../../src/harnesses/pentest/engine/src/ph4");
const python = (file: string) => readFileSync(join(ENGINE, file), "utf8");

const ID = "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b";
const OTHER = "1c9a4d2f-6e3b-4a7c-8b4f-8d2e3f5a6b7c";
const local = customRef(ID);
const endpoint = (id: string, api: CustomEndpoint["api"]): CustomEndpoint => ({ id, name: "Local model", baseUrl: "http://127.0.0.1:11434/v1", api, auth: "none", header: "" });

describe("Claude Code and Codex take their model's own window", () => {
  test("it is the default, inside what a person may enter, and a choice still wins", () => {
    expect(contextDefaults("codex", 272_000)).toEqual({ windowK: 272, compaction: "auto" });
    expect(contextDefaults("claude-code", 1_000_000).windowK).toBe(MAX_CONTEXT_WINDOW_K);
    expect(contextDefaults("claude-code").windowK).toBe(200);
    expect(runContext("codex", { codex: { windowK: 150 } }, 272_000).windowTokens).toBe(150_000);
    // Another provider's defaults do not follow a model's window.
    expect(contextDefaults("morph", 1_000_000)).toEqual({ compaction: "off" });
  });
  test("a window above what the model takes is warned about", () => {
    expect(contextWarning("codex", { codex: { windowK: 900 } }, 872_000)).toContain("872K");
    expect(contextWarning("codex", { codex: { windowK: 872 } }, 872_000)).toBeUndefined();
  });
});

describe("the numbers agree with the engine's", () => {
  test("the engine's own window and compaction share are the ones named here", () => {
    expect(python("loop.py")).toContain(`context_window_tokens: int = ${ENGINE_WINDOW_TOKENS.toLocaleString("en-US").replaceAll(",", "_")}`);
    expect(python("loop.py")).toContain(`compaction_ratio: float = ${COMPACTION_RATIO}`);
    expect(python("context.py")).toContain(`DEFAULT_WINDOW_TOKENS = ${ENGINE_WINDOW_TOKENS.toLocaleString("en-US").replaceAll(",", "_")}`);
    // Where the engine's own compaction starts clearing old command outputs, on an endpoint with none of its own.
    expect(python("context.py")).toContain(`CLEAR_RATIO = ${CLEARING_RATIO.toFixed(2)}`);
    expect(CLEARING_RATIO).toBeLessThan(COMPACTION_RATIO);
  });

  test("the engine takes every window the settings allow, and nothing the settings refuse below it", () => {
    expect(python("context.py")).toContain(`MIN_WINDOW_TOKENS = ${(MIN_CONTEXT_WINDOW_K * 1000).toLocaleString("en-US").replaceAll(",", "_")}`);
    expect(MAX_CONTEXT_WINDOW_K * 1000).toBeLessThanOrEqual(ENGINE_WINDOW_TOKENS);
  });
});

describe("what is saved", () => {
  test("a window is a whole number of thousands from 32 to 1000, a compaction is automatic or off", () => {
    for (const windowK of [32, 128, 400, 1000]) expect(providerContextsSchema.safeParse({ openai: { windowK } }).success).toBe(true);
    for (const windowK of [0, 31, 1001, 128.5, -128, "128", null, Number.NaN]) expect(providerContextsSchema.safeParse({ openai: { windowK } }).success).toBe(false);
    for (const compaction of ["auto", "off"]) expect(providerContextsSchema.safeParse({ openai: { compaction } }).success).toBe(true);
    for (const compaction of ["on", "automatic", "", true, null]) expect(providerContextsSchema.safeParse({ openai: { compaction } }).success).toBe(false);
  });

  test("a choice is kept for a provider that exists, and nothing else is accepted in its place", () => {
    expect(providerContextsSchema.safeParse({ openai: { windowK: 128 }, morph: { compaction: "off" }, [local]: { windowK: 64, compaction: "auto" } }).success).toBe(true);
    expect(providerContextsSchema.safeParse({}).success).toBe(true);
    expect(providerContextsSchema.safeParse({ nobody: { windowK: 128 } }).success).toBe(false);
    expect(providerContextsSchema.safeParse({ openai: { windowK: 128, apiKey: "x" } }).success).toBe(false);
    expect(providerContextsSchema.safeParse({ openai: "128" }).success).toBe(false);
    const crowd = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`custom:fixture-${index}`, { windowK: 64 }]));
    expect(providerContextsSchema.safeParse(crowd).success).toBe(false);
  });
});

describe("what each provider starts with", () => {
  test("OpenAI compacts at 85% of 400K, because its own API shortens the conversation; a plan is shortened from 200K, and every other provider starts as it always did", () => {
    expect(runContext("openai", undefined)).toEqual({ windowTokens: 400_000, compaction: true });
    for (const ref of ["morph", local, "anthropic"] as const) expect(runContext(ref, undefined)).toEqual({ compaction: false });
    for (const ref of ["codex", "claude-code"] as const) expect(runContext(ref, undefined)).toEqual({ windowTokens: 200_000, compaction: true });
    expect(contextDefaults("openai")).toEqual({ windowK: 400, compaction: "auto" });
    expect(contextDefaults("morph")).toEqual({ compaction: "off" });
  });

  test("a choice replaces only what it names: the window and the compaction are separate, and each falls back on its own default", () => {
    expect(runContext("openai", { openai: { windowK: 128 } })).toEqual({ windowTokens: 128_000, compaction: true });
    expect(runContext("openai", { openai: { compaction: "off" } })).toEqual({ windowTokens: 400_000, compaction: false });
    expect(runContext(local, { [local]: { windowK: 128, compaction: "auto" } })).toEqual({ windowTokens: 128_000, compaction: true });
    expect(runContext(local, { [local]: { windowK: 128 } })).toEqual({ windowTokens: 128_000, compaction: false });
    expect(runContext(local, { [local]: { compaction: "auto" } })).toEqual({ compaction: true });
    // A choice made for another provider is not this one's.
    expect(runContext(local, { openai: { windowK: 128, compaction: "off" } })).toEqual({ compaction: false });
    expect(runContext("openai", { [local]: { windowK: 128 } })).toEqual({ windowTokens: 400_000, compaction: true });
  });
});

describe("the window field", () => {
  test("empty means the provider's default, and 128, 128K and 128 k all mean 128", () => {
    expect(parseWindowK("")).toEqual({});
    expect(parseWindowK("   ")).toEqual({});
    for (const typed of ["128", " 128 ", "128K", "128k", "128 K", "0128"]) expect(parseWindowK(typed)).toEqual({ windowK: 128 });
    expect(parseWindowK("32")).toEqual({ windowK: 32 });
    expect(parseWindowK("1000")).toEqual({ windowK: 1000 });
  });

  test("anything else is refused with the reason, and is never turned into a number", () => {
    for (const typed of ["31", "1001", "0", "1000000"]) expect(parseWindowK(typed).error).toContain("32K to 1000K");
    for (const typed of ["abc", "128.5", "-128", "1,000", "1e3", "k", "K", "12 8", "128KB", "1M", "128000000000"]) {
      const parsed = parseWindowK(typed);
      expect(parsed.windowK).toBeUndefined();
      expect(parsed.error).toContain("whole number of thousands");
    }
  });

  test("a window is written the way a person reads it", () => {
    expect(windowLabel(128_000)).toBe("128K");
    expect(windowLabel(400_000)).toBe("400K");
    expect(windowLabel(1_050_000)).toBe("1,050K");
  });
});

describe("leaving the window field", () => {
  test("a new value is saved, an emptied field goes back to the default, and a field that says what is saved changes nothing", () => {
    expect(windowEdit("128", undefined)).toEqual({ save: 128 });
    expect(windowEdit("96K", 128)).toEqual({ save: 96 });
    expect(windowEdit("", 128)).toEqual({ save: null });
    expect(windowEdit("   ", 128)).toEqual({ save: null });
    expect(windowEdit("128", 128)).toBeUndefined();
    expect(windowEdit("128 k", 128)).toBeUndefined();
    expect(windowEdit("", undefined)).toBeUndefined();
  });

  test("a value that cannot be used is refused with its reason, and nothing is saved whatever was saved before", () => {
    for (const saved of [undefined, 128]) {
      expect(windowEdit("31", saved)).toEqual({ error: "The context window is from 32K to 1000K." });
      expect(windowEdit("1001", saved)).toEqual({ error: "The context window is from 32K to 1000K." });
      expect(windowEdit("lots", saved)).toEqual({ error: "Enter a whole number of thousands of tokens, from 32 to 1000, or leave it empty for the default." });
    }
  });
});

describe("saving one provider's choice", () => {
  test("a change keeps every other provider's choices and the provider's other field", () => {
    const first = withProviderContext(undefined, local, { windowK: 128 });
    expect(first).toEqual({ [local]: { windowK: 128 } });
    const both = withProviderContext(first, local, { compaction: "auto" });
    expect(both).toEqual({ [local]: { windowK: 128, compaction: "auto" } });
    const elsewhere = withProviderContext(both, "openai", { compaction: "off" });
    expect(elsewhere).toEqual({ [local]: { windowK: 128, compaction: "auto" }, openai: { compaction: "off" } });
    // The record that came in is not changed.
    expect(both).toEqual({ [local]: { windowK: 128, compaction: "auto" } });
  });

  test("going back to the default removes the choice, and an entry with nothing left is removed with it", () => {
    const start = { [local]: { windowK: 128, compaction: "auto" as const }, openai: { windowK: 200 } };
    expect(withProviderContext(start, local, { windowK: null })).toEqual({ [local]: { compaction: "auto" }, openai: { windowK: 200 } });
    expect(withProviderContext(withProviderContext(start, local, { windowK: null }), local, { compaction: null })).toEqual({ openai: { windowK: 200 } });
    expect(withProviderContext({ openai: { windowK: 200 } }, "openai", { windowK: null })).toEqual({});
    expect(withProviderContext(undefined, "openai", { windowK: null })).toEqual({});
    // What is written is something the settings accept.
    expect(providerContextsSchema.safeParse(withProviderContext(start, local, { windowK: 1000 })).success).toBe(true);
  });

  test("the default is never written down as if it were a choice", () => {
    // Choosing nothing for a provider leaves it without an entry, so a later change of the built-in default reaches it.
    expect(withProviderContext({}, "openai", {})).toEqual({});
    expect(withProviderContext(undefined, "openai", { compaction: null })).toEqual({});
    // A change that names nothing leaves the choice that was there.
    expect(withProviderContext({ openai: { windowK: 200 } }, "openai", {})).toEqual({ openai: { windowK: 200 } });
  });

  test("a removed custom endpoint leaves no choice behind, and the built-in providers' choices stay", () => {
    const contexts = { openai: { windowK: 200 }, morph: { compaction: "off" as const }, [local]: { windowK: 128 }, [customRef(OTHER)]: { windowK: 64 } };
    expect(pruneProviderContexts(contexts, [OTHER])).toEqual({ openai: { windowK: 200 }, morph: { compaction: "off" }, [customRef(OTHER)]: { windowK: 64 } });
    expect(pruneProviderContexts(contexts, [ID, OTHER])).toBe(contexts);
    expect(pruneProviderContexts(contexts, [])).toEqual({ openai: { windowK: 200 }, morph: { compaction: "off" } });
    expect(pruneProviderContexts(undefined, [ID])).toBeUndefined();
  });
});

describe("what the card says", () => {
  test("only a provider that can run a pentest, or a custom endpoint, has these settings", () => {
    expect(["openai", "anthropic", "morph", local].map(ref => canSetContext(ref as never))).toEqual([true, true, true, true]);
    expect(["codex", "claude-code"].map(ref => canSetContext(ref as never))).toEqual([true, true]);
  });

  test("Anthropic's API has a window to set and nothing to compact: Claude's signed thinking is only valid in a conversation left as it was", () => {
    expect(providerApi("anthropic", [])).toBe("anthropic_messages");
    expect(compactionMethod("anthropic_messages")).toBe("none");
    expect(canCompact("anthropic")).toBe(false);
    for (const ref of ["openai", "morph", local, "codex", "claude-code"] as const) expect(canCompact(ref), ref).toBe(true);
    // Whatever was saved, a run on it never asks the engine to compact, and a window still reaches the engine.
    expect(runContext("anthropic", { anthropic: { windowK: 200, compaction: "auto" } })).toEqual({ windowTokens: 200_000, compaction: false });
    expect(runContext("anthropic", { anthropic: { compaction: "auto" } })).toEqual({ compaction: false });
    expect(contextSummary("anthropic", { anthropic: { compaction: "auto" } })).toBe("Context window 1,050K (the engine's default), compaction off.");
    expect(compactionNote("anthropic", [], { anthropic: { compaction: "auto" } })).toContain("Compaction is not available on Anthropic's API");
    expect(contextWarning("anthropic", { anthropic: { compaction: "auto" } })).toBeUndefined();
    // The engine says the same: nobody shortens the conversation there (engine/src/ph4/context.py, compaction_method).
    expect(python("context.py")).toContain('api == "anthropic_messages"');
  });

  test("who shortens the conversation follows the API an endpoint speaks", () => {
    const endpoints = [endpoint(ID, "chat_completions"), endpoint(OTHER, "responses")];
    expect(providerApi("openai", endpoints)).toBe("responses");
    expect(providerApi("morph", endpoints)).toBe("chat_completions");
    expect(providerApi(local, endpoints)).toBe("chat_completions");
    expect(providerApi(customRef(OTHER), endpoints)).toBe("responses");
    expect(providerApi(customRef("2d0b5e3a-7f4c-4b8d-9c5a-9e3f4a6b7c8d"), endpoints)).toBeUndefined();
    expect(providerApi("claude-code", endpoints)).toBe("cli");
    expect(compactionMethod("cli")).toBe("local");
    expect(compactionMethod("responses")).toBe("provider");
    expect(compactionMethod("chat_completions")).toBe("local");
  });

  test("the summary names the window and the compaction, and says which of them are defaults", () => {
    expect(contextSummary("openai", undefined)).toBe("Context window 400K (default), compaction automatic (default).");
    expect(contextSummary("openai", { openai: { windowK: 128 } })).toBe("Context window 128K, compaction automatic (default).");
    expect(contextSummary(local, undefined)).toBe("Context window 1,050K (the engine's default), compaction off (default).");
    expect(contextSummary(local, { [local]: { windowK: 128, compaction: "auto" } })).toBe("Context window 128K, compaction automatic.");
    expect(contextSummary(local, { [local]: { compaction: "off" } })).toBe("Context window 1,050K (the engine's default), compaction off.");
  });

  test("the compaction note says who does it, and that a run that is refused goes on without it", () => {
    const endpoints = [endpoint(ID, "chat_completions")];
    expect(compactionNote("openai", endpoints, undefined)).toContain("The provider shortens the conversation itself once it reaches 85% of the window");
    expect(compactionNote("openai", endpoints, undefined)).toContain("goes on without compaction and says so");
    expect(compactionNote(local, endpoints, { [local]: { compaction: "auto" } })).toContain("OmniWarrant clears the oldest command outputs");
    expect(compactionNote(local, endpoints, { [local]: { compaction: "auto" } })).toContain("keeps them in full");
    // Past the clearing line the engine also summarizes the earlier part, and says what a summary never holds.
    const note = compactionNote(local, endpoints, { [local]: { compaction: "auto" } });
    expect(note).toContain("reaches 60% of the window");
    expect(note).toContain("from 85% it also replaces the earlier part of the conversation with a summary");
    expect(note).toContain("The scope, the rules and the test accounts are written again from the engagement before every request, so a summary never holds them");
    expect(note).toContain("A request the endpoint refuses as too long is shortened and sent once more");
    expect(compactionNote(local, endpoints, undefined)).toContain("Compaction is off");
    expect(compactionNote(local, endpoints, undefined)).toContain("a long pentest can outgrow the model's window");
  });

  test("compaction with no window set is flagged, because it would start almost at the engine's own 1,050K", () => {
    expect(contextWarning(local, { [local]: { compaction: "auto" } })).toBe("No window is set, so compaction would start only at 892,500 tokens. Enter your model's own window so it starts in time.");
    // A window, or no compaction, or OpenAI's own defaults: nothing to say.
    expect(contextWarning(local, { [local]: { compaction: "auto", windowK: 128 } })).toBeUndefined();
    expect(contextWarning(local, undefined)).toBeUndefined();
    expect(contextWarning(local, { [local]: { windowK: 128 } })).toBeUndefined();
    expect(contextWarning("openai", undefined)).toBeUndefined();
    expect(contextWarning("openai", { openai: { compaction: "off" } })).toBeUndefined();
  });
});
