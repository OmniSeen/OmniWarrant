import { describe, expect, test } from "bun:test";
import { customEndpointSchema } from "../../src/shared/providers";
import { PROVIDER_PRESETS, normalizeUrl, presetForUrl } from "../../web/src/provider-presets";

describe("the hosted providers offered by name", () => {
  test("each has its own key, its own label and its own address", () => {
    for (const field of ["key", "label"] as const) {
      const values = PROVIDER_PRESETS.map((preset) => preset[field].toLowerCase());
      expect(new Set(values).size, field).toBe(values.length);
    }
    const addresses = PROVIDER_PRESETS.map((preset) => normalizeUrl(preset.baseUrl));
    expect(new Set(addresses).size).toBe(addresses.length);
  });

  test("each address is one a custom endpoint accepts: https, no login, query or fragment, and a key may be sent to it", () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.baseUrl.startsWith("https://"), preset.label).toBe(true);
      const parsed = customEndpointSchema.safeParse({
        id: "00000000-0000-4000-8000-000000000001", name: preset.label, baseUrl: preset.baseUrl, api: "chat_completions", auth: "bearer", header: "",
      });
      expect(parsed.success, `${preset.label}: ${parsed.success ? "" : parsed.error.issues.map((issue) => issue.message).join(" ")}`).toBe(true);
    }
  });

  test("an endpoint saved from a preset is recognized as that preset, with or without a closing slash or capitals", () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(presetForUrl(preset.baseUrl)?.key).toBe(preset.key);
      expect(presetForUrl(`${preset.baseUrl.toUpperCase()}/`)?.key).toBe(preset.key);
    }
    expect(presetForUrl("https://example.invalid/v1")).toBeUndefined();
  });

  test("the providers OpenCode lists that take an address and a key are all offered", () => {
    const keys = new Set(PROVIDER_PRESETS.map((preset) => preset.key));
    for (const key of ["openrouter", "together", "fireworks", "groq", "deepseek", "mistral", "xai", "cerebras", "moonshot", "zai", "minimax", "gemini", "cohere", "huggingface", "deepinfra", "nebius", "sambanova", "venice", "vercel", "baseten", "novita", "siliconflow", "poe", "ollama-cloud", "requesty", "upstage", "coreweave"]) {
      expect(keys.has(key), key).toBe(true);
    }
  });

  test("the sixty-six more taken from models.dev (addresses not yet checked against each provider's own documentation) are all offered", () => {
    const keys = new Set(PROVIDER_PRESETS.map((preset) => preset.key));
    const more = [
      "alibaba", "alibaba-cn", "byteplus", "volcengine", "crusoe", "io-net", "llmgateway", "nova", "reflection", "sarvam", "stepfun",
      "stepfun-ai", "tencent-tokenhub", "zhipuai", "xiaomi", "bailing", "302ai", "abacus", "aimlapi", "chutes", "cloudferro", "gmicloud",
      "greenpt", "hostinger-router", "humain", "kilo", "meta", "moonshotai-cn", "nano-gpt", "nvidia", "ovhcloud", "prime", "qiniu-ai",
      "sakana", "sensenova", "stackit", "synthetic", "zenmux", "berget", "cortecs", "doubleword", "edenai", "friendli", "helicone",
      "hpc-ai", "inference-net", "modelscope", "nearai", "opper", "poolside", "regolo", "scaleway", "siliconflow-cn", "tenstorrent",
      "tinfoil", "verda", "arcee", "digitalocean", "evroc", "hetzner", "huawei-maas", "modular", "phala", "vultr", "amd-tokenlab",
      "longcat",
    ];
    expect(more).toHaveLength(66);
    expect(new Set(more).size).toBe(66);
    for (const key of more) expect(keys.has(key), key).toBe(true);
  });

  test("a preset's address is written without a closing slash, so what is saved is what is listed", () => {
    for (const preset of PROVIDER_PRESETS) expect(preset.baseUrl.endsWith("/"), preset.label).toBe(false);
  });
});
