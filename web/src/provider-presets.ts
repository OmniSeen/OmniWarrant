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
  // The rest of the hosted providers OpenCode lists (models.dev) that take a plain address and a bearer key. Unlike the nineteen above,
  // these addresses come from the models.dev entries, read on 2026-12-26; they have NOT been checked one by one against each provider's own
  // documentation. A wrong or retired address fails when its key is checked (nothing is saved), so none of them can silently send a key
  // elsewhere than to the host written here. Plans sold as a "coding plan" or "token plan", providers with no fixed address, and obscure
  // ones are left out; anything not listed is still reachable through "Add custom endpoint". Most have no logo of their own yet and show
  // the generic plug mark (BrandMark in components/provider-icons.tsx).
  { key: "alibaba", brand: "alibaba", label: "Alibaba Cloud Model Studio (Qwen)", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
  { key: "alibaba-cn", brand: "alibaba-cn", label: "Alibaba Cloud Model Studio (China)", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { key: "byteplus", brand: "byteplus", label: "BytePlus ModelArk", baseUrl: "https://ark.ap-southeast.bytepluses.com/api/v3" },
  { key: "volcengine", brand: "volcengine", label: "Volcengine Ark (China)", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" },
  { key: "crusoe", brand: "crusoe", label: "Crusoe", baseUrl: "https://api.inference.crusoecloud.com/v1" },
  { key: "io-net", brand: "io-net", label: "IO.NET", baseUrl: "https://api.intelligence.io.solutions/api/v1" },
  { key: "llmgateway", brand: "llmgateway", label: "LLM Gateway", baseUrl: "https://api.llmgateway.io/v1" },
  { key: "nova", brand: "nova", label: "Amazon Nova", baseUrl: "https://api.nova.amazon.com/v1" },
  { key: "reflection", brand: "reflection", label: "Reflection AI", baseUrl: "https://api.reflection.ai/openai/v1" },
  { key: "sarvam", brand: "sarvam", label: "Sarvam AI", baseUrl: "https://api.sarvam.ai/v2" },
  { key: "stepfun", brand: "stepfun", label: "StepFun (China)", baseUrl: "https://api.stepfun.com/v1" },
  { key: "stepfun-ai", brand: "stepfun-ai", label: "StepFun (Global)", baseUrl: "https://api.stepfun.ai/v1" },
  { key: "tencent-tokenhub", brand: "tencent-tokenhub", label: "Tencent TokenHub", baseUrl: "https://tokenhub.tencentmaas.com/v1" },
  { key: "zhipuai", brand: "zhipuai", label: "Zhipu AI (China)", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
  { key: "xiaomi", brand: "xiaomi", label: "Xiaomi MiMo", baseUrl: "https://api.xiaomimimo.com/v1" },
  { key: "bailing", brand: "bailing", label: "Ant Group Bailing (Ling)", baseUrl: "https://api.ant-ling.com/v1" },
  { key: "302ai", brand: "302ai", label: "302.AI", baseUrl: "https://api.302.ai/v1" },
  { key: "abacus", brand: "abacus", label: "Abacus.AI RouteLLM", baseUrl: "https://routellm.abacus.ai/v1" },
  { key: "aimlapi", brand: "aimlapi", label: "AI/ML API", baseUrl: "https://api.aimlapi.com/v1" },
  { key: "chutes", brand: "chutes", label: "Chutes", baseUrl: "https://llm.chutes.ai/v1" },
  { key: "cloudferro", brand: "cloudferro", label: "CloudFerro Sherlock", baseUrl: "https://api-sherlock.cloudferro.com/openai/v1" },
  { key: "gmicloud", brand: "gmicloud", label: "GMI Cloud", baseUrl: "https://api.gmi-serving.com/v1" },
  { key: "greenpt", brand: "greenpt", label: "GreenPT", baseUrl: "https://api.greenpt.ai/v1" },
  { key: "hostinger-router", brand: "hostinger-router", label: "Hostinger AI Router", baseUrl: "https://router.hostinger.com/v1" },
  { key: "humain", brand: "humain", label: "HUMAIN", baseUrl: "https://api.node.humainaic.com/v1" },
  { key: "kilo", brand: "kilo", label: "Kilo Gateway", baseUrl: "https://api.kilo.ai/api/gateway" },
  { key: "meta", brand: "meta", label: "Meta Llama API", baseUrl: "https://api.meta.ai/v1" },
  { key: "moonshotai-cn", brand: "moonshotai-cn", label: "Moonshot AI (China)", baseUrl: "https://api.moonshot.cn/v1" },
  { key: "nano-gpt", brand: "nano-gpt", label: "NanoGPT", baseUrl: "https://nano-gpt.com/api/v1" },
  { key: "nvidia", brand: "nvidia", label: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1" },
  { key: "ovhcloud", brand: "ovhcloud", label: "OVHcloud AI Endpoints", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1" },
  { key: "prime", brand: "prime", label: "Prime Intellect", baseUrl: "https://api.pinference.ai/api/v1" },
  { key: "qiniu-ai", brand: "qiniu-ai", label: "Qiniu", baseUrl: "https://api.qnaigc.com/v1" },
  { key: "sakana", brand: "sakana", label: "Sakana AI", baseUrl: "https://api.sakana.ai/v1" },
  { key: "sensenova", brand: "sensenova", label: "SenseNova (China)", baseUrl: "https://token.sensenova.cn/v1" },
  { key: "stackit", brand: "stackit", label: "STACKIT", baseUrl: "https://api.openai-compat.model-serving.eu01.onstackit.cloud/v1" },
  { key: "synthetic", brand: "synthetic", label: "Synthetic", baseUrl: "https://api.synthetic.new/openai/v1" },
  { key: "zenmux", brand: "zenmux", label: "ZenMux", baseUrl: "https://zenmux.ai/api/v1" },
  { key: "berget", brand: "berget", label: "Berget.AI", baseUrl: "https://api.berget.ai/v1" },
  { key: "cortecs", brand: "cortecs", label: "Cortecs", baseUrl: "https://api.cortecs.ai/v1" },
  { key: "doubleword", brand: "doubleword", label: "Doubleword", baseUrl: "https://api.doubleword.ai/v1" },
  { key: "edenai", brand: "edenai", label: "Eden AI", baseUrl: "https://api.edenai.run/v3" },
  { key: "friendli", brand: "friendli", label: "Friendli", baseUrl: "https://api.friendli.ai/serverless/v1" },
  { key: "helicone", brand: "helicone", label: "Helicone", baseUrl: "https://ai-gateway.helicone.ai/v1" },
  { key: "hpc-ai", brand: "hpc-ai", label: "HPC-AI", baseUrl: "https://api.hpc-ai.com/inference/v1" },
  { key: "inference-net", brand: "inference-net", label: "Inference.net", baseUrl: "https://api.inference.net/v1" },
  { key: "modelscope", brand: "modelscope", label: "ModelScope", baseUrl: "https://api-inference.modelscope.cn/v1" },
  { key: "nearai", brand: "nearai", label: "NEAR AI Cloud", baseUrl: "https://cloud-api.near.ai/v1" },
  { key: "opper", brand: "opper", label: "Opper", baseUrl: "https://api.opper.ai/v3/compat" },
  { key: "poolside", brand: "poolside", label: "Poolside", baseUrl: "https://inference.poolside.ai/v1" },
  { key: "regolo", brand: "regolo", label: "Regolo AI", baseUrl: "https://api.regolo.ai/v1" },
  { key: "scaleway", brand: "scaleway", label: "Scaleway", baseUrl: "https://api.scaleway.ai/v1" },
  { key: "siliconflow-cn", brand: "siliconflow-cn", label: "SiliconFlow (China)", baseUrl: "https://api.siliconflow.cn/v1" },
  { key: "tenstorrent", brand: "tenstorrent", label: "Tenstorrent", baseUrl: "https://console.tenstorrent.com/v1" },
  { key: "tinfoil", brand: "tinfoil", label: "Tinfoil", baseUrl: "https://inference.tinfoil.sh/v1" },
  { key: "verda", brand: "verda", label: "Verda", baseUrl: "https://inference.verda.com/v1" },
  { key: "arcee", brand: "arcee", label: "Arcee", baseUrl: "https://api.arcee.ai/api/v1" },
  { key: "digitalocean", brand: "digitalocean", label: "DigitalOcean Gradient", baseUrl: "https://inference.do-ai.run/v1" },
  { key: "evroc", brand: "evroc", label: "evroc", baseUrl: "https://models.think.evroc.com/v1" },
  { key: "hetzner", brand: "hetzner", label: "Hetzner", baseUrl: "https://inference.hetzner.com/v1" },
  { key: "huawei-maas", brand: "huawei-maas", label: "Huawei Cloud MaaS", baseUrl: "https://api.modelarts-maas.com/openai/v1" },
  { key: "modular", brand: "modular", label: "Modular", baseUrl: "https://api.modular.com/v1" },
  { key: "phala", brand: "phala", label: "Phala", baseUrl: "https://inference.phala.com/v1" },
  { key: "vultr", brand: "vultr", label: "Vultr Inference", baseUrl: "https://api.vultrinference.com/v1" },
  { key: "amd-tokenlab", brand: "amd-tokenlab", label: "AMD Token Lab", baseUrl: "https://api.tokenlab.amd.com/v1" },
  { key: "longcat", brand: "longcat", label: "LongCat (Meituan)", baseUrl: "https://api.longcat.chat/openai" },
];

export const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "").toLowerCase();

/** The preset a saved endpoint was made from, if its URL is a preset's. */
export function presetForUrl(baseUrl: string): ProviderPreset | undefined {
  const url = normalizeUrl(baseUrl);
  return PROVIDER_PRESETS.find((preset) => normalizeUrl(preset.baseUrl) === url);
}
