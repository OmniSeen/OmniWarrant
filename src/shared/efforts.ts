/**
 * Which reasoning efforts each provider and model accepts. The one table: every picker shows these (after "Model default")
 * and every client is sent one of these or nothing. Imported by the dashboard too, so it imports only shared code.
 * Sources (checked 2026-12-26): platform.claude.com/docs/en/build-with-claude/effort, Claude Code's --effort,
 * developers.openai.com model pages and reasoning guide, and Codex's model catalog.
 * Codex's "ultra" is left out on purpose: it delegates to other agents, which OmniWarrant does not allow.
 */
import { isCustomRef, type CustomEndpoint } from "./providers";

/** Every effort there is, weakest first. */
export const reasoningEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = typeof reasoningEfforts[number];

const BASIC = ["low", "medium", "high"] as const;
const XHIGH = [...BASIC, "xhigh"] as const;
const FULL = [...XHIGH, "max"] as const;

/** A Claude model ID on the Anthropic API or Claude Code. An unknown one gets low to high. */
function claude(model: string): readonly ReasoningEffort[] {
  const name = model.toLowerCase();
  if (/claude-(?:fable|mythos)-(?!preview)/.test(name)) return FULL;
  if (name.includes("claude-mythos-preview")) return [...BASIC, "max"];
  if (/claude-\d/.test(name)) return []; // Claude 3 and earlier take no effort.
  const found = /claude-(opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2})(?!\d))?/.exec(name);
  if (!found) return BASIC;
  const [, family, major, minor = "0"] = found;
  const version = Number(major) * 100 + Number(minor);
  if (family === "haiku") return version >= 505 ? FULL : [];
  if (version >= 407) return FULL;
  if (version === 406) return [...BASIC, "max"];
  return family === "opus" && version === 405 ? BASIC : [];
}

/** An OpenAI model ID on the Responses API. An unknown one gets low to high. */
function openai(model: string): readonly ReasoningEffort[] {
  const name = model.toLowerCase();
  if (/^gpt-6-(sol|luna)/.test(name)) return ["none", ...FULL];
  if (/^gpt-6/.test(name)) return FULL;
  if (/^gpt-5\.6/.test(name)) return ["none", ...FULL];
  if (/^gpt-5(\.\d)?-codex/.test(name)) return /^gpt-5\.[2-9]/.test(name) ? XHIGH : BASIC;
  if (/^gpt-5(\.\d)?-pro/.test(name)) return /^gpt-5\.[2-9]/.test(name) ? ["medium", "high", "xhigh"] : ["high"];
  if (/^gpt-5\.[2-5]/.test(name)) return ["none", ...XHIGH];
  if (/^gpt-5\.1/.test(name)) return ["none", ...BASIC];
  if (/^gpt-5(-|$)/.test(name)) return ["minimal", ...BASIC];
  if (/^gpt-[34]/.test(name)) return []; // Not reasoning models.
  return BASIC;
}

/** The efforts this provider and model accept, weakest first; empty when only the model's default can be used. */
export function effortsFor(provider: string, model: string, endpoints: readonly CustomEndpoint[] = []): readonly ReasoningEffort[] {
  if (provider === "anthropic") return claude(model);
  if (provider === "claude-code") {
    // Claude Code also takes aliases, which name the latest model of a family.
    return /^(opus|sonnet|haiku|fable|opusplan|best)(\[1m\])?$/.test(model) ? FULL : claude(model);
  }
  if (provider === "openai") return openai(model);
  if (provider === "codex") return /^gpt-(5\.6|6)/.test(model) ? FULL : XHIGH;
  if (isCustomRef(provider)) {
    // A custom endpoint's models are unknown: the Responses API is sent the effort as chosen, Chat Completions is sent none.
    const api = endpoints.find(endpoint => `custom:${endpoint.id}` === provider)?.api;
    return api === "responses" ? ["none", "minimal", ...XHIGH] : [];
  }
  return []; // Morph is sent no effort.
}

/** The effort to show and send: the saved one, else the nearest weaker one the model accepts, else none (model default). */
export function acceptedEffort(provider: string, model: string, effort: ReasoningEffort | undefined, endpoints: readonly CustomEndpoint[] = []): ReasoningEffort | undefined {
  if (!effort) return undefined;
  const limit = reasoningEfforts.indexOf(effort);
  return effortsFor(provider, model, endpoints).filter(value => reasoningEfforts.indexOf(value) <= limit).at(-1);
}
