/**
 * Which reasoning efforts each provider and model accepts. The one table: every picker shows these (after "Model default")
 * and every client is sent one of these or nothing. Imported by the dashboard too, so it imports only shared code.
 * Sources (checked 2026-12-26): platform.claude.com/docs/en/build-with-claude/effort, Claude Code's --effort,
 * developers.openai.com model pages and reasoning guide, and Codex's model catalog;
 * for Chat Completions services, each service's own documentation, with OpenCode and models.dev as a cross-check.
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
  if (name.includes("deep-research")) return ["medium"];
  if (/^gpt-5-chat/.test(name)) return [];
  if (/^gpt-5\.\d+.*-chat/.test(name)) return ["medium"];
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

/**
 * The OpenAI-compatible services OmniWarrant offers as presets, told apart by their address, and Morph. For each, the model
 * families that take an effort over Chat Completions and the fields that carry it, as that service's own documentation gives
 * them (checked 2026-12-26, with OpenCode's `variants` as a cross-check, see NOTICE.md), so that a request is never refused.
 * Any other model, service or address is sent none.
 */
type Fields = Record<string, unknown>;
/** A model family of one service: the efforts it takes and, where "none" is not said with `reasoning_effort`, what turns thinking off. */
type Rule = readonly [family: RegExp, efforts: readonly ReasoningEffort[], off?: Fields];

const THINKING_OFF = { thinking: { type: "disabled" } };
const ENABLE_OFF = { enable_thinking: false };
const TEMPLATE_OFF = { chat_template_kwargs: { enable_thinking: false } };
const TOP = ["low", "high", "max"] as const;
const SWITCH = ["none"] as const;

const ZAI: Rule[] = [
  [/^glm-5\.[34]/, TOP],
  [/^glm-5\.2/, ["none", "high", "max"]],
  [/^glm-(4\.6|4\.7|5(\.1)?)($|-|v)/, SWITCH, THINKING_OFF],
];
const MOONSHOT: Rule[] = [
  [/^kimi-k3(\.1-pro(-highspeed)?)?$/, TOP],
  [/^kimi-k2\.6$/, SWITCH, THINKING_OFF],
];
/** The models SiliconFlow documents `enable_thinking` for; its China site also serves them under `Pro/`. */
const SILICONFLOW: Rule = [/^(pro\/)?(qwen\/qwen3-((8|14|32)b|30b-a3b|235b-a22b)$|tencent\/hunyuan-a13b-instruct|zai-org\/glm-(5v-turbo|4\.[56]v)|deepseek-ai\/deepseek-v3\.[12](-terminus|-exp)?$)/, SWITCH, ENABLE_OFF];
const ALIBABA: Rule[] = [
  [/^qwen4-(max|35b-a3b)/, ["none", "low", "high", "xhigh"]],
  [/^qwen3\.8-2\.4t/, ["low", "medium", "xhigh"]],
  [/^qwen3\.(8-(max|flash|27b)|6-flash)/, ["none", "low", "medium", "xhigh"]],
  [/^glm-5\.[34]/, TOP],
  [/^glm-5(\.[12])?$/, ["none", "high", "max"], ENABLE_OFF],
  [/^deepseek-v4-pro$/, ["none", "high", "max"], ENABLE_OFF],
  [/^deepseek-v4(-flash-0731|-pro-0813|\.1-flash)/, ["none", ...TOP], ENABLE_OFF],
  [/^kimi-k3\.1-pro/, ["low", "medium", "high", "max"]],
  [/^kimi-k3$/, ["none", ...TOP], ENABLE_OFF],
  [/^minimax\/minimax-m3\.1-flash/, FULL],
  [/^qwen3\.(7-(max|plus|flash)(?!-preview|-2026-05-17)|6-plus|6-35b|5-)/, SWITCH, ENABLE_OFF],
];
const STEPFUN: Rule[] = [
  [/^step-5-preview/, BASIC],
  [/^step-5(-\d|$)/, FULL],
  [/^step-3\.7-flash/, BASIC],
  [/^step-3\.5-flash-2603/, ["low", "high"]],
  [/^deepseek-v4\.1-flash/, ["none", ...TOP]],
];

const RULES = {
  groq: [
    [/^openai\/gpt-oss/, BASIC],
    [/^qwen\/qwen3\.8-27b$/, ["none", ...BASIC]],
    [/^meta-models\/muse-spark-open/, XHIGH],
  ],
  mistral: [
    [/^mistral-(small-(2603|latest)|medium-(3[-.]5|2604|latest))$/, ["none", "high"]],
    [/^mistral-large-(4(-0)?|latest)$/, BASIC],
    [/^zai-glm-5-3/, TOP],
  ],
  xai: [
    [/^grok-4\.[67](-|$)/, XHIGH],
    [/^grok-4\.5(-|$)/, BASIC],
    [/^grok-4\.3(-|$)/, ["none", "low", "medium"]],
  ],
  cerebras: [
    [/^gpt-oss-120b/, BASIC],
    [/^qwen-3\.8-27b/, ["none", ...BASIC]],
    [/^inkling-2-small/, ["none", "minimal", ...FULL]],
    [/^kimi-k3\.1-pro/, ["low", "medium", "high", "max"]],
    [/^kimi-k3$|^(zai-)?glm-5\.3-flash/, TOP],
    [/^gemma-4-31b/, ["none", "high"]],
  ],
  moonshot: MOONSHOT,
  siliconflow: [SILICONFLOW],
  "siliconflow-cn": [
    [/^(pro\/deepseek-ai\/deepseek-v4|deepseek-ai\/deepseek-v4-flash|pro\/zai-org\/glm-5\.2)$/, ["none", "high", "max"], ENABLE_OFF],
    SILICONFLOW,
  ],
  zai: ZAI,
  minimax: [
    [/^minimax-(m4|m3\.1)/, FULL],
    [/^minimax-m3$/, SWITCH, THINKING_OFF],
    [/^deepseek-flash$/, ["none", ...TOP]],
  ],
  gemini: [
    [/image|tts|audio|live|embedding/, []],
    [/^gemini-helium/, ["minimal", ...XHIGH]],
    [/^gemini-4-(neon|hydrogen)/, XHIGH],
    [/^gemini-4-/, BASIC],
    [/^gemini-2\.5-flash/, ["none", ...BASIC]],
    [/^gemini-2\.5-pro/, BASIC],
    [/^gemini-(3(\.[56])?-flash|3\.1-flash-lite)/, ["minimal", ...BASIC]],
    [/^gemini-3(\.\d)?-(pro|flash)/, BASIC],
  ],
  cohere: [[/^(command-a-(reasoning|plus)|north-mini-code)/, ["none", "high"]]],
  huggingface: [[/^openai\/gpt-oss/, BASIC]],
  deepinfra: [
    [/gpt-oss/, BASIC],
    [/^(deepseek-ai\/deepseek-v4|zai-org\/glm-5\.[2-4]|moonshotai\/kimi-k3|inclusionai\/ling-3\.0)/, ["none", ...BASIC]],
  ],
  nebius: [[/gpt-oss|deepseek-v4|glm-5|kimi-k3/, BASIC]],
  nvidia: [[/^openai\/gpt-oss/, BASIC]],
  digitalocean: [[/^openai-gpt-oss/, BASIC]],
  alibaba: ALIBABA,
  volcengine: [
    [/^(doubao-seed-evolving|doubao-seed-2-2-turbo|coze-2-2-turbo)/, ["none", ...TOP]],
    [/^(doubao-seed-2-[01]-|doubao-seed-character)/, ["minimal", ...BASIC]],
    [/^glm-5-(4|3-flash)|^kimi-k3-1-pro/, TOP],
    [/^glm-5-2/, ["none", "high", "max"]],
    [/^deepseek-v4-(1-flash|pro-ga|flash-ga)/, ["none", ...TOP]],
  ],
  stepfun: STEPFUN,
  upstage: [[/^solar-(pro-4|mini-4-5)/, ["none", ...FULL]]],
  sarvam: [[/^sarvam-105b$/, ["none", "low", "medium", "high", "max"]]],
  coreweave: [[/^(deepseek-ai\/deepseek-v4|ibm-granite\/granite-4\.2|nvidia\/nvidia-nemotron-3\.5|qwen\/qwen(4-35b|3\.8-27b|3\.6-35b)|zai-org\/glm-5\.2)/, SWITCH, TEMPLATE_OFF]],
  baseten: [
    [/^deepseek-ai\/deepseek-v4/, ["none", ...TOP]],
    [/^zai-org\/glm-5\.2/, ["none", "high", "max"]],
    [/^zai-org\/glm-5\.[34]/, TOP],
    [/^moonshotai\/kimi-k3\.1-pro/, ["none", "low", "medium", "high", "max"]],
    [/^moonshotai\/kimi-k3$/, ["none", ...TOP]],
    [/^reflection\/beam/, ["minimal", ...FULL]],
    [/^meta-models\/muse-spark-open/, XHIGH],
    [/^nvidia\/nvidia-nemotron-3\.5-super-vl/, ["none", "high"]],
    [/^openai\/gpt-oss-120b/, FULL],
  ],
  friendli: [
    [/^zai-org\/glm-5\.2/, ["high", "max"]],
    [/^zai-org\/glm-5\.3/, TOP],
  ],
  // Ollama maps a name a model lacks to the model's default, so a family listed here cannot be refused.
  "ollama-cloud": [
    [/^gpt-oss/, BASIC],
    [/^(deepseek-v4|glm-5|kimi-k|qwen3|nemotron-3|minimax-m[34])/, ["none", ...BASIC]],
  ],
} satisfies Record<string, Rule[]>;

/** "gateway" is a service that routes to other makers' models: Requesty, Vercel, NanoGPT, LLM Gateway, ZenMux and Poe. */
type Service = keyof typeof RULES | "openrouter" | "together" | "fireworks" | "deepseek" | "morph" | "gateway";
const SERVICES: Record<string, Service> = {
  "openrouter.ai": "openrouter", "api.together.xyz": "together", "api.together.ai": "together",
  "api.fireworks.ai": "fireworks", "api.deepseek.com": "deepseek", "api.groq.com": "groq", "api.mistral.ai": "mistral",
  "api.x.ai": "xai", "api.cerebras.ai": "cerebras", "api.moonshot.ai": "moonshot", "api.moonshot.cn": "moonshot",
  "api.siliconflow.com": "siliconflow", "api.siliconflow.cn": "siliconflow-cn", "api.z.ai": "zai", "open.bigmodel.cn": "zai",
  "api.minimax.io": "minimax", "generativelanguage.googleapis.com": "gemini", "api.cohere.ai": "cohere",
  "router.huggingface.co": "huggingface", "api.deepinfra.com": "deepinfra", "api.tokenfactory.nebius.com": "nebius",
  "integrate.api.nvidia.com": "nvidia", "inference.do-ai.run": "digitalocean", "dashscope-intl.aliyuncs.com": "alibaba",
  "dashscope.aliyuncs.com": "alibaba", "ark.cn-beijing.volces.com": "volcengine", "api.stepfun.com": "stepfun",
  "api.stepfun.ai": "stepfun", "api.upstage.ai": "upstage", "api.sarvam.ai": "sarvam", "api.inference.wandb.ai": "coreweave",
  "inference.baseten.co": "baseten", "api.friendli.ai": "friendli", "ollama.com": "ollama-cloud",
  "router.requesty.ai": "gateway", "ai-gateway.vercel.sh": "gateway", "nano-gpt.com": "gateway", "api.llmgateway.io": "gateway",
  "zenmux.ai": "gateway", "api.poe.com": "gateway",
};

function service(provider: string, endpoints: readonly CustomEndpoint[]): Service | undefined {
  if (provider === "morph") return "morph";
  const endpoint = endpoints.find(item => `custom:${item.id}` === provider);
  if (endpoint?.api !== "chat_completions") return undefined;
  try {
    const url = new URL(endpoint.baseUrl);
    return url.protocol === "https:" ? SERVICES[url.hostname] : undefined;
  } catch { return undefined; }
}

function rule(name: Service, model: string): Rule | undefined {
  // Gemini's model list prefixes each ID with "models/".
  const id = model.toLowerCase().replace(/^models\//, "");
  return (RULES as Partial<Record<Service, Rule[]>>)[name]?.find(([family]) => family.test(id));
}

/** What a gateway takes for another maker's model, named with or without its prefix. */
function routed(id: string): readonly ReasoningEffort[] {
  const own = /^(?:openai\/)?(gpt-[56].*)$/.exec(id)?.[1];
  if (own) return openai(own).filter(effort => effort !== "max");
  return /(^|\/)gpt-oss|^(openai\/)?o[134](-|$)|^google\/gemini-(2\.5|3)|^anthropic\/claude-(opus|sonnet|haiku|fable)-[4-9]/.test(id) ? BASIC : [];
}

function preset(name: Service, model: string): readonly ReasoningEffort[] {
  const id = model.toLowerCase();
  if (name === "morph") {
    if (/^morph-dsv4/.test(id)) return ["low", "high"];
    return id === "morph-ergo" ? BASIC : [];
  }
  if (name === "deepseek") return /^deepseek-v4/.test(id) ? TOP : /^deepseek-flash/.test(id) ? ["low", "high"] : [];
  if (name === "gateway") return routed(id);
  if (name !== "openrouter" && name !== "together" && name !== "fireworks") return rule(name, model)?.[1] ?? [];
  if (/(^|\/)gpt-oss/.test(id)) return BASIC;
  if (name === "openrouter") {
    const known = routed(id);
    if (known.length) return known;
    if (/glm-5\.2/.test(id)) return ["high", "xhigh"];
    return /deepseek-v4/.test(id) ? BASIC : [];
  }
  if (/deepseek-v4/.test(id)) return TOP;
  if (/glm-5(\.|-|p)2/.test(id)) return name === "fireworks" ? ["high", "max"] : ["high"];
  return [];
}

/** The Chat Completions fields that carry an effort: OpenRouter nests it, most take `reasoning_effort`, a switch has its own. */
export function chatEffortFields(provider: string, model: string, effort: ReasoningEffort | undefined, endpoints: readonly CustomEndpoint[] = []): Record<string, unknown> {
  const accepted = acceptedEffort(provider, model, effort, endpoints);
  const name = service(provider, endpoints);
  if (!accepted || !name) return {};
  if (name === "openrouter") return { reasoning: { effort: accepted } };
  return (accepted === "none" ? rule(name, model)?.[2] : undefined) ?? { reasoning_effort: accepted };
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
  const name = service(provider, endpoints);
  if (name) return preset(name, model);
  if (isCustomRef(provider)) {
    // Any other endpoint's models are unknown: the Responses API is sent the effort as chosen, Chat Completions is sent none.
    const api = endpoints.find(endpoint => `custom:${endpoint.id}` === provider)?.api;
    return api === "responses" ? ["none", "minimal", ...XHIGH] : [];
  }
  return [];
}

/**
 * The effort to show and send: the saved one, else the nearest weaker one the model accepts, else none (model default).
 * "none" is never reached by lowering: on a model that only has an on/off switch, a saved "high" must not turn thinking off.
 */
export function acceptedEffort(provider: string, model: string, effort: ReasoningEffort | undefined, endpoints: readonly CustomEndpoint[] = []): ReasoningEffort | undefined {
  if (!effort) return undefined;
  const limit = reasoningEfforts.indexOf(effort);
  return effortsFor(provider, model, endpoints).filter(value => reasoningEfforts.indexOf(value) <= limit && (value !== "none" || effort === "none")).at(-1);
}
