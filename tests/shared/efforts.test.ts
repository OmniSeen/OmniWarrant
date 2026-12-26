import { expect, test } from "bun:test";
import { acceptedEffort, effortsFor } from "../../src/shared/efforts";
import { createClient } from "../../src/providers";

const FULL = ["low", "medium", "high", "xhigh", "max"] as const;

test("each provider and model lists only what it accepts", () => {
  const cases: [string, string, ReturnType<typeof effortsFor>][] = [
    ["claude-code", "claude-opus-4-8", FULL], ["claude-code", "sonnet", FULL], ["claude-code", "claude-haiku-4-5", []],
    ["anthropic", "claude-sonnet-5-6", FULL], ["anthropic", "claude-fable-5", FULL], ["anthropic", "claude-sonnet-4-6", ["low", "medium", "high", "max"]],
    ["anthropic", "claude-opus-4-5-20251101", ["low", "medium", "high"]], ["anthropic", "claude-sonnet-4-5", []], ["anthropic", "other", ["low", "medium", "high"]],
    ["codex", "gpt-6-sol", FULL], ["codex", "gpt-5.5", ["low", "medium", "high", "xhigh"]],
    ["openai", "gpt-6-sol", ["none", ...FULL]], ["openai", "gpt-6.2-sol", FULL], ["openai", "gpt-5.4-mini", ["none", "low", "medium", "high", "xhigh"]],
    ["openai", "gpt-5-mini", ["minimal", "low", "medium", "high"]], ["openai", "gpt-4.1", []], ["openai", "new-model", ["low", "medium", "high"]],
    ["morph", "morph-glm53-744b", []],
  ];
  for (const [provider, model, expected] of cases) expect([provider, model, effortsFor(provider, model)]).toEqual([provider, model, expected]);
});

test("a saved effort a model does not take is lowered, or left to the model", () => {
  expect(acceptedEffort("anthropic", "claude-sonnet-4-6", "xhigh")).toBe("high");
  expect(acceptedEffort("claude-code", "sonnet", "minimal")).toBeUndefined();
  expect(acceptedEffort("codex", "gpt-5.5", "max")).toBe("xhigh");
  const settings = { provider: "claude-code", model: "sonnet", workers: 1, steps: 1, context: "", port: 6969, reasoning: "none" } as const;
  expect(() => createClient(settings)).not.toThrow();
});
