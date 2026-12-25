/**
 * Hosted OpenAI-compatible providers offered by name. Each one is saved as a
 * custom endpoint (Chat Completions, bearer key) at its base URL; first-run
 * setup and Settings · Provider list the same presets.
 */
export interface ProviderPreset { key: string; brand: string; label: string; baseUrl: string }

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { key: "openrouter", brand: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  { key: "together", brand: "together", label: "Together AI", baseUrl: "https://api.together.xyz/v1" },
  { key: "fireworks", brand: "fireworks", label: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1" },
  { key: "groq", brand: "groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { key: "deepseek", brand: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { key: "mistral", brand: "mistral", label: "Mistral AI", baseUrl: "https://api.mistral.ai/v1" },
  { key: "xai", brand: "xai", label: "xAI", baseUrl: "https://api.x.ai/v1" },
  { key: "cerebras", brand: "cerebras", label: "Cerebras", baseUrl: "https://api.cerebras.ai/v1" },
  // The other providers OpenCode lists (models.dev) that take a plain address and a bearer key, each address read from the provider's own
  // documentation on 2026-12-26. A key is checked the way every custom endpoint's is; a few of these (Cohere, Poe) leave some Chat
  // Completions parameters unsupported, which the model test of a connection reports.
  { key: "moonshot", brand: "moonshot", label: "Moonshot AI (Kimi)", baseUrl: "https://api.moonshot.ai/v1" },
  { key: "zai", brand: "zai", label: "Z.AI (GLM)", baseUrl: "https://api.z.ai/api/paas/v4" },
  { key: "minimax", brand: "minimax", label: "MiniMax", baseUrl: "https://api.minimax.io/v1" },
  { key: "gemini", brand: "google", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { key: "cohere", brand: "cohere", label: "Cohere", baseUrl: "https://api.cohere.ai/compatibility/v1" },
  { key: "huggingface", brand: "huggingface", label: "Hugging Face", baseUrl: "https://router.huggingface.co/v1" },
  { key: "deepinfra", brand: "deepinfra", label: "DeepInfra", baseUrl: "https://api.deepinfra.com/v1/openai" },
  { key: "nebius", brand: "nebius", label: "Nebius Token Factory", baseUrl: "https://api.tokenfactory.nebius.com/v1" },
  { key: "sambanova", brand: "sambanova", label: "SambaNova", baseUrl: "https://api.sambanova.ai/v1" },
  { key: "venice", brand: "venice", label: "Venice", baseUrl: "https://api.venice.ai/api/v1" },
  { key: "vercel", brand: "vercel", label: "Vercel AI Gateway", baseUrl: "https://ai-gateway.vercel.sh/v1" },
  { key: "baseten", brand: "baseten", label: "Baseten", baseUrl: "https://inference.baseten.co/v1" },
  { key: "novita", brand: "novita", label: "Novita AI", baseUrl: "https://api.novita.ai/openai/v1" },
  { key: "siliconflow", brand: "siliconflow", label: "SiliconFlow", baseUrl: "https://api.siliconflow.com/v1" },
  { key: "poe", brand: "poe", label: "Poe", baseUrl: "https://api.poe.com/v1" },
  { key: "ollama-cloud", brand: "ollama", label: "Ollama Cloud", baseUrl: "https://ollama.com/v1" },
  { key: "requesty", brand: "requesty", label: "Requesty", baseUrl: "https://router.requesty.ai/v1" },
  { key: "upstage", brand: "upstage", label: "Upstage (Solar)", baseUrl: "https://api.upstage.ai/v1" },
  { key: "coreweave", brand: "coreweave", label: "CoreWeave Inference", baseUrl: "https://api.inference.wandb.ai/v1" },
];

export const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

/** The preset a saved endpoint was made from, if its URL is a preset's. */
export function presetForUrl(baseUrl: string): ProviderPreset | undefined {
  const url = normalizeUrl(baseUrl);
  return PROVIDER_PRESETS.find((preset) => normalizeUrl(preset.baseUrl) === url);
}
