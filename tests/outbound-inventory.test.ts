import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { automaticChecksOn } from "../src/core/updates";
import { securityHeaders } from "../src/server/security";
import { API_HOSTS, hostnameOf } from "../src/shared/outbound";
import { MORPH_BASE_URL } from "../src/shared/providers";

/**
 * The list of every place OmniWarrant's code can reach the network, and every outside host written into it.
 *
 * The record of connections (src/core/outbound.ts) only sees what is sent through it. So this test reads the code: a file that
 * starts to use fetch, a socket or a web socket, or that names a new outside host, fails here until the person who added it
 * either sends it through the gate or says why it needs no record. That is what keeps "everything that leaves is on the record"
 * true as the code changes. The Python engine has the same list in its own tests (engine/tests/test_network_inventory.py).
 */

const root = resolve(import.meta.dir, "..");
/** Where code lives that ships or runs; tests are not looked at. web/public holds the scripts the dashboard's page loads as they are (the theme boot script). */
const SCANNED = ["src", "web/src", "web/public", "scripts", "bin", "desktop"];
const SKIPPED = new Set(["node_modules", "dist", ".git", "engine", "__pycache__"]);
const EXTENSIONS = /\.(?:ts|tsx|js|mjs|cjs)$/;

function sources(directory: string): string[] {
  const found: string[] = [];
  let entries;
  try { entries = readdirSync(join(root, directory), { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) found.push(...sources(path)); }
    else if (entry.isFile() && (EXTENSIONS.test(entry.name) || directory === "bin")) found.push(path);
  }
  return found;
}
const FILES = SCANNED.flatMap(sources).sort();

/** The code with its comments blanked: a word in a comment is not a connection. Line breaks stay. */
function code(file: string): string {
  const text = readFileSync(join(root, file), "utf8");
  return text
    .replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/[^\n]*/g, (_, before: string) => before);
}

/** What can open a connection from a program. `fetch` as a word, but not as the method of an object (`outbound.fetch(`). */
const PRIMITIVES = /(?<![\w.])fetch\b|globalThis\.fetch|Bun\.fetch|\bWebSocket\b|\bXMLHttpRequest\b|\bEventSource\b|\bsendBeacon\b|from "node:(?:http|https|http2|net|tls|dgram|dns(?:\/promises)?)"|from "(?:http|https|net|tls|dgram|dns(?:\/promises)?)"|Bun\.connect|Bun\.udpSocket|createConnection\(|Bun\.serve/;
const PRIMITIVES_ALL = new RegExp(PRIMITIVES.source, "g");

const RAW: Record<string, string> = {
  "src/harnesses/code-scanning/analysers/images.ts": "The text of the analysis images' build files: the download in it runs inside Docker while the person's build is under way, which analysers/index.ts records as image-build before it starts.",
  "src/harnesses/pentest/bench/grader.ts": "Asks the grader of a CVE-Bench challenge the bench itself started, on 127.0.0.1 only: nothing leaves this machine.",
  "src/harnesses/pentest/receiver.ts": "The callback receiver: it only listens, on 127.0.0.1, and connects to nothing. What reads it (the engine) is recorded as callback before the run starts (channels.ts).",
  "src/core/outbound.ts": "The gate itself: the one place a request to the outside is made, a name lookup included (Outbound.lookup).",
  "src/core/updates.ts": "The updater's fallback when it is built without the gate (a test). The dashboard and the command line always give it one; a test below pins that.",
  "src/harnesses/code-scanning/openai.ts": "A model client's fallback when it is built without the gate (a test). createClient always gives one; a test pins that for every provider.",
  "src/providers/anthropic.ts": "Same: the client's fallback when built without the gate.",
  "src/providers/chat-completions.ts": "Same: the client's fallback when built without the gate.",
  "src/providers/models.ts": "Same: the model list and the price list take the gate as a parameter, and fall back to fetch when called without one (tests).",
  "src/harnesses/code-scanning/scanner.ts": "Text only: advice shown to the reviewer, which names fetch calls; the scanner makes no request.",
  "src/harnesses/code-scanning/gates.ts": "Text only: a pattern that recognizes fetch calls in the source under review, to ask the reviewer who calls them; it makes no request.",
  "src/core/doctor-install.ts": "Names the updater's fetch option in a type only. The updater it builds never checks (it has no automatic check), so it makes no request; a test below pins that.",
  "src/cli/dashboard.ts": "Talks to this machine only: the dashboard's own health and shutdown routes on 127.0.0.1, three pentest routes that `omniwarrant pentest` lists, reads and stops with (pentestRoute asks no address but 127.0.0.1 and a port, and no other route), and a check of whether a port is open there.",
  "src/cli/mcp.ts": "`omniwarrant mcp` talks to the dashboard of this machine only, on 127.0.0.1: what the connected app reads is recorded there (mcp-access), before it is handed over.",
  "src/server/index.ts": "The dashboard's own server, which listens on 127.0.0.1 only.",
  "src/server/security.ts": "Names a request header (sec-fetch-site); it makes no request.",
  "web/src/api.ts": "The dashboard's page talking to its own local API.",
  "scripts/test-package.ts": "A packaging test talking to a dashboard it starts on this machine.",
  "scripts/test-standalone.ts": "A packaging test talking to a dashboard it starts on this machine.",
};

test("every place the code can reach the network is listed, with the reason it needs no record of its own", () => {
  const found = FILES.filter(file => PRIMITIVES.test(code(file)));
  const unlisted = found.filter(file => !(file in RAW));
  expect(unlisted, `${unlisted.join(", ")} can reach the network but is not in tests/outbound-inventory.test.ts. Send its requests through the gate (src/core/outbound.ts: Outbound.fetch, handOver) so they are recorded and strict offline mode can refuse them, or add the file to RAW with the reason it needs no record.`).toEqual([]);
  // The gate's own file must be the only one that calls the runtime's fetch for something that leaves this machine.
  expect(code("src/core/outbound.ts").match(PRIMITIVES_ALL)?.length ?? 0).toBeGreaterThan(0);
});

/** An outside host is allowed to be written into the code only for a reason. */
const HOSTS: Record<string, string> = {
  "arxiv.org": "A source link of a published benchmark score, which the person may follow (src/shared/published-results.ts): never fetched.",
  "xbow.com": "A source link of a published benchmark score, which the person may follow (src/shared/published-results.ts): never fetched.",
  "pentestbench.com": "A source link of a published benchmark score, which the person may follow (src/shared/published-results.ts): never fetched.",
  "cybench.github.io": "A source link of a published benchmark score, which the person may follow (src/shared/published-results.ts): never fetched.",
  "huggingface.co": "A git clone command for the TarantuBench labs, shown on the Benchmarks page for the person to copy and run: never contacted by OmniWarrant.",
  "registry.npmjs.org": "The npm registry: the official Claude Code or Codex package, only when the person presses Install on its card (src/providers/account-setup.ts), recorded as program-install.",
  "api.openai.com": "OpenAI's API: a model provider the person may choose (API_HOSTS).",
  "api.anthropic.com": "Anthropic's API: a model provider the person may choose (API_HOSTS).",
  "api.morphllm.com": "Morph's API: a model provider the person may choose (API_HOSTS).",
  "morphllm.com": "Morph's public price list, read to apply the spend limit when Morph is the chosen provider (API_HOSTS).",
  "api.github.com": "GitHub's API. For the person's own account, once they connect it on the GitHub page (src/core/github.ts: the account's name and the repositories their GitHub App may read). For updates, only when the owner has set a repository and a signing key in src/shared/identity.ts. And for its public advisory database, only while vulnerability lookups are on (off by default; src/core/intel.ts).",
  "github.com": "GitHub. Source links of published benchmark scores, never fetched. For the person's own account: the sign-in by code and the download of the repository they press Analyze on (src/core/github.ts), and links to create and install their GitHub App, which are never fetched. For updates, the release repository's downloads, under the same condition as above. Also links to practice labs' projects and to benchmark challenges, shown in commands the person copies and runs themselves.",
  "api.cerebras.ai": "A preset for a custom endpoint (web/src/provider-presets.ts): contacted only if the person picks it and adds a key.",
  "api.deepseek.com": "A preset for a custom endpoint: contacted only if the person picks it.",
  "api.fireworks.ai": "A preset for a custom endpoint: contacted only if the person picks it.",
  "api.groq.com": "A preset for a custom endpoint: contacted only if the person picks it.",
  "api.mistral.ai": "A preset for a custom endpoint: contacted only if the person picks it.",
  "api.together.xyz": "A preset for a custom endpoint: contacted only if the person picks it.",
  "api.x.ai": "A preset for a custom endpoint: contacted only if the person picks it.",
  "openrouter.ai": "A preset for a custom endpoint, and the one provider whose key check is asked directly: only if the person picks it.",
  "api.moonshot.ai": "A preset for a custom endpoint (Moonshot AI's API (Kimi)): contacted only if the person picks it and adds a key.",
  "api.z.ai": "A preset for a custom endpoint (Z.AI's API (GLM)): contacted only if the person picks it and adds a key.",
  "api.minimax.io": "A preset for a custom endpoint (MiniMax's API): contacted only if the person picks it and adds a key.",
  "generativelanguage.googleapis.com": "A preset for a custom endpoint (Google Gemini's OpenAI-compatible API): contacted only if the person picks it and adds a key.",
  "api.cohere.ai": "A preset for a custom endpoint (Cohere's compatibility API): contacted only if the person picks it and adds a key.",
  "router.huggingface.co": "A preset for a custom endpoint (Hugging Face's inference router): contacted only if the person picks it and adds a key.",
  "api.deepinfra.com": "A preset for a custom endpoint (DeepInfra's API): contacted only if the person picks it and adds a key.",
  "api.tokenfactory.nebius.com": "A preset for a custom endpoint (Nebius Token Factory's API): contacted only if the person picks it and adds a key.",
  "api.sambanova.ai": "A preset for a custom endpoint (SambaNova's API): contacted only if the person picks it and adds a key.",
  "api.venice.ai": "A preset for a custom endpoint (Venice's API): contacted only if the person picks it and adds a key.",
  "ai-gateway.vercel.sh": "A preset for a custom endpoint (Vercel AI Gateway): contacted only if the person picks it and adds a key.",
  "inference.baseten.co": "A preset for a custom endpoint (Baseten's Model APIs): contacted only if the person picks it and adds a key.",
  "api.novita.ai": "A preset for a custom endpoint (Novita AI's API): contacted only if the person picks it and adds a key.",
  "api.siliconflow.com": "A preset for a custom endpoint (SiliconFlow's API): contacted only if the person picks it and adds a key.",
  "api.poe.com": "A preset for a custom endpoint (Poe's API): contacted only if the person picks it and adds a key.",
  "ollama.com": "A preset for a custom endpoint (Ollama Cloud's API): contacted only if the person picks it and adds a key.",
  "router.requesty.ai": "A preset for a custom endpoint (Requesty's router): contacted only if the person picks it and adds a key.",
  "api.upstage.ai": "A preset for a custom endpoint (Upstage's API (Solar)): contacted only if the person picks it and adds a key.",
  "api.inference.wandb.ai": "A preset for a custom endpoint (CoreWeave Inference's API): contacted only if the person picks it and adds a key.",
  "dashscope-intl.aliyuncs.com": "A preset for a custom endpoint (Alibaba Cloud Model Studio (Qwen)'s API): contacted only if the person picks it and adds a key.",
  "dashscope.aliyuncs.com": "A preset for a custom endpoint (Alibaba Cloud Model Studio (China)'s API): contacted only if the person picks it and adds a key.",
  "ark.ap-southeast.bytepluses.com": "A preset for a custom endpoint (BytePlus ModelArk's API): contacted only if the person picks it and adds a key.",
  "ark.cn-beijing.volces.com": "A preset for a custom endpoint (Volcengine Ark (China)'s API): contacted only if the person picks it and adds a key.",
  "api.inference.crusoecloud.com": "A preset for a custom endpoint (Crusoe's API): contacted only if the person picks it and adds a key.",
  "api.intelligence.io.solutions": "A preset for a custom endpoint (IO.NET's API): contacted only if the person picks it and adds a key.",
  "api.llmgateway.io": "A preset for a custom endpoint (LLM Gateway's API): contacted only if the person picks it and adds a key.",
  "api.nova.amazon.com": "A preset for a custom endpoint (Amazon Nova's API): contacted only if the person picks it and adds a key.",
  "api.reflection.ai": "A preset for a custom endpoint (Reflection AI's API): contacted only if the person picks it and adds a key.",
  "api.sarvam.ai": "A preset for a custom endpoint (Sarvam AI's API): contacted only if the person picks it and adds a key.",
  "api.stepfun.com": "A preset for a custom endpoint (StepFun (China)'s API): contacted only if the person picks it and adds a key.",
  "api.stepfun.ai": "A preset for a custom endpoint (StepFun (Global)'s API): contacted only if the person picks it and adds a key.",
  "tokenhub.tencentmaas.com": "A preset for a custom endpoint (Tencent TokenHub's API): contacted only if the person picks it and adds a key.",
  "open.bigmodel.cn": "A preset for a custom endpoint (Zhipu AI (China)'s API): contacted only if the person picks it and adds a key.",
  "api.xiaomimimo.com": "A preset for a custom endpoint (Xiaomi MiMo's API): contacted only if the person picks it and adds a key.",
  "api.ant-ling.com": "A preset for a custom endpoint (Ant Group Bailing (Ling)'s API): contacted only if the person picks it and adds a key.",
  "api.302.ai": "A preset for a custom endpoint (302.AI's API): contacted only if the person picks it and adds a key.",
  "routellm.abacus.ai": "A preset for a custom endpoint (Abacus.AI RouteLLM's API): contacted only if the person picks it and adds a key.",
  "api.aimlapi.com": "A preset for a custom endpoint (AI/ML API's API): contacted only if the person picks it and adds a key.",
  "llm.chutes.ai": "A preset for a custom endpoint (Chutes's API): contacted only if the person picks it and adds a key.",
  "api-sherlock.cloudferro.com": "A preset for a custom endpoint (CloudFerro Sherlock's API): contacted only if the person picks it and adds a key.",
  "api.gmi-serving.com": "A preset for a custom endpoint (GMI Cloud's API): contacted only if the person picks it and adds a key.",
  "api.greenpt.ai": "A preset for a custom endpoint (GreenPT's API): contacted only if the person picks it and adds a key.",
  "router.hostinger.com": "A preset for a custom endpoint (Hostinger AI Router's API): contacted only if the person picks it and adds a key.",
  "api.node.humainaic.com": "A preset for a custom endpoint (HUMAIN's API): contacted only if the person picks it and adds a key.",
  "api.kilo.ai": "A preset for a custom endpoint (Kilo Gateway's API): contacted only if the person picks it and adds a key.",
  "api.meta.ai": "A preset for a custom endpoint (Meta Llama API's API): contacted only if the person picks it and adds a key.",
  "api.moonshot.cn": "A preset for a custom endpoint (Moonshot AI (China)'s API): contacted only if the person picks it and adds a key.",
  "nano-gpt.com": "A preset for a custom endpoint (NanoGPT's API): contacted only if the person picks it and adds a key.",
  "integrate.api.nvidia.com": "A preset for a custom endpoint (NVIDIA NIM's API): contacted only if the person picks it and adds a key.",
  "oai.endpoints.kepler.ai.cloud.ovh.net": "A preset for a custom endpoint (OVHcloud AI Endpoints's API): contacted only if the person picks it and adds a key.",
  "api.pinference.ai": "A preset for a custom endpoint (Prime Intellect's API): contacted only if the person picks it and adds a key.",
  "api.qnaigc.com": "A preset for a custom endpoint (Qiniu's API): contacted only if the person picks it and adds a key.",
  "api.sakana.ai": "A preset for a custom endpoint (Sakana AI's API): contacted only if the person picks it and adds a key.",
  "token.sensenova.cn": "A preset for a custom endpoint (SenseNova (China)'s API): contacted only if the person picks it and adds a key.",
  "api.openai-compat.model-serving.eu01.onstackit.cloud": "A preset for a custom endpoint (STACKIT's API): contacted only if the person picks it and adds a key.",
  "api.synthetic.new": "A preset for a custom endpoint (Synthetic's API): contacted only if the person picks it and adds a key.",
  "zenmux.ai": "A preset for a custom endpoint (ZenMux's API): contacted only if the person picks it and adds a key.",
  "api.berget.ai": "A preset for a custom endpoint (Berget.AI's API): contacted only if the person picks it and adds a key.",
  "api.cortecs.ai": "A preset for a custom endpoint (Cortecs's API): contacted only if the person picks it and adds a key.",
  "api.doubleword.ai": "A preset for a custom endpoint (Doubleword's API): contacted only if the person picks it and adds a key.",
  "api.edenai.run": "A preset for a custom endpoint (Eden AI's API): contacted only if the person picks it and adds a key.",
  "api.friendli.ai": "A preset for a custom endpoint (Friendli's API): contacted only if the person picks it and adds a key.",
  "ai-gateway.helicone.ai": "A preset for a custom endpoint (Helicone's API): contacted only if the person picks it and adds a key.",
  "api.hpc-ai.com": "A preset for a custom endpoint (HPC-AI's API): contacted only if the person picks it and adds a key.",
  "api.inference.net": "A preset for a custom endpoint (Inference.net's API): contacted only if the person picks it and adds a key.",
  "api-inference.modelscope.cn": "A preset for a custom endpoint (ModelScope's API): contacted only if the person picks it and adds a key.",
  "cloud-api.near.ai": "A preset for a custom endpoint (NEAR AI Cloud's API): contacted only if the person picks it and adds a key.",
  "api.opper.ai": "A preset for a custom endpoint (Opper's API): contacted only if the person picks it and adds a key.",
  "inference.poolside.ai": "A preset for a custom endpoint (Poolside's API): contacted only if the person picks it and adds a key.",
  "api.regolo.ai": "A preset for a custom endpoint (Regolo AI's API): contacted only if the person picks it and adds a key.",
  "api.scaleway.ai": "A preset for a custom endpoint (Scaleway's API): contacted only if the person picks it and adds a key.",
  "api.siliconflow.cn": "A preset for a custom endpoint (SiliconFlow (China)'s API): contacted only if the person picks it and adds a key.",
  "console.tenstorrent.com": "A preset for a custom endpoint (Tenstorrent's API): contacted only if the person picks it and adds a key.",
  "inference.tinfoil.sh": "A preset for a custom endpoint (Tinfoil's API): contacted only if the person picks it and adds a key.",
  "inference.verda.com": "A preset for a custom endpoint (Verda's API): contacted only if the person picks it and adds a key.",
  "api.arcee.ai": "A preset for a custom endpoint (Arcee's API): contacted only if the person picks it and adds a key.",
  "inference.do-ai.run": "A preset for a custom endpoint (DigitalOcean Gradient's API): contacted only if the person picks it and adds a key.",
  "models.think.evroc.com": "A preset for a custom endpoint (evroc's API): contacted only if the person picks it and adds a key.",
  "inference.hetzner.com": "A preset for a custom endpoint (Hetzner's API): contacted only if the person picks it and adds a key.",
  "api.modelarts-maas.com": "A preset for a custom endpoint (Huawei Cloud MaaS's API): contacted only if the person picks it and adds a key.",
  "api.modular.com": "A preset for a custom endpoint (Modular's API): contacted only if the person picks it and adds a key.",
  "inference.phala.com": "A preset for a custom endpoint (Phala's API): contacted only if the person picks it and adds a key.",
  "api.vultrinference.com": "A preset for a custom endpoint (Vultr Inference's API): contacted only if the person picks it and adds a key.",
  "api.tokenlab.amd.com": "A preset for a custom endpoint (AMD Token Lab's API): contacted only if the person picks it and adds a key.",
  "api.longcat.chat": "A preset for a custom endpoint (LongCat (Meituan)'s API): contacted only if the person picks it and adds a key.",
  "desktop.docker.com": "A link to Docker's installer, shown to the person. Never fetched.",
  "docs.docker.com": "A link to Docker's documentation, shown to the person. Never fetched.",
  "cwe.mitre.org": "A link to a CWE's page on MITRE's site, built from the CWE number and shown beside a finding (src/shared/knowledge.ts). Never fetched: the page opens only when the person clicks the link.",
  "ginandjuice.shop": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "pentest-ground.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "duck-store.escape.tech": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "public-firing-range.appspot.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "brokencrystals.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "ratchetstation.dev": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "php.testinvicti.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "aspnet.testinvicti.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "angular.testinvicti.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "vulnapi.testinvicti.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "python.testinvicti.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "graphql.testinvicti.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "rest.testinvicti.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "testphp.vulnweb.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "testasp.vulnweb.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "testaspnet.vulnweb.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "testhtml5.vulnweb.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "rest.vulnweb.com": "A practice target (src/shared/practice-targets.ts): contacted only if the person picks it as a target of their own pentest, or turns on the live availability check (on by default, switchable off).",
  "escape.tech": "A link to a practice target's published rules or documentation, shown to the person. Never fetched.",
  "brightsec.com": "A link to a practice target's published rules or documentation, shown to the person. Never fetched.",
  "docs.invicti.com": "A link to a practice target's published rules or documentation, shown to the person. Never fetched.",
  "pwning.owasp-juice.shop": "A link to a practice target's published rules or documentation, shown to the person. Never fetched.",
  "www.itsecgames.com": "A link to a practice lab's documentation (bWAPP), shown to the person. Never fetched.",
  "a.com": "A placeholder in a form.",
  "services.nvd.nist.gov": "The NVD CVE API, asked about an identifier or a product and version, only while vulnerability lookups are on (off by default; src/core/intel.ts).",
  "www.cisa.gov": "CISA's Known Exploited Vulnerabilities catalogue, downloaded only while vulnerability lookups are on (off by default; src/core/intel.ts).",
  "api.first.org": "FIRST's EPSS scores, asked by CVE identifier only while vulnerability lookups are on (off by default; src/core/intel.ts).",
  "pypi.org": "Text only: compared with the source a lockfile names, so that a private package is left out of a lookup (src/harnesses/code-scanning/components.ts). Never fetched.",
  "packagist.org": "Text only: compared with the source a lockfile names, so that a private package is left out of a lookup (src/harnesses/code-scanning/components.ts). Never fetched.",
  "api.osv.dev": "OSV, asked about a package and version or an identifier only while vulnerability lookups are on (off by default; src/core/intel.ts).",
  "platform.openai.com": "A link to OpenAI's billing page, shown where a balance cannot be read with an API key (src/shared/quota.ts): never fetched.",
  "platform.claude.com": "A link to Anthropic's billing page, shown where a balance cannot be read with an API key (src/shared/quota.ts): never fetched.",
};
/** Names that cannot reach anyone: this machine, and the names reserved for examples and tests. */
const HARMLESS = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|www\.w3\.org)$|(?:^|\.)example\.(?:com|net|org|test)\.?$|\.test$|\.invalid$/;

test("every outside host written into the code is one of the model providers, the release repository, a preset the person must pick, or a link", () => {
  const unknown: string[] = [];
  for (const file of FILES.filter(file => file.startsWith("src/") || file.startsWith("web/src/") || file.startsWith("web/public/"))) {
    for (const match of readFileSync(join(root, file), "utf8").matchAll(/https?:\/\/([A-Za-z0-9][A-Za-z0-9._-]*)/g)) {
      const host = match[1]!.toLowerCase();
      if (!(host in HOSTS) && !HARMLESS.test(host)) unknown.push(`${file}: ${host}`);
    }
  }
  expect(unknown, "These hosts are written into the code but not listed in tests/outbound-inventory.test.ts. An address that OmniWarrant connects to must be recorded on the Privacy screen; add it to HOSTS with the reason, and to API_HOSTS in src/shared/outbound.ts if it is a model provider.").toEqual([]);
  // Strict offline mode lets the chosen provider reach exactly its API_HOSTS, so each of them is named here too.
  for (const host of Object.values(API_HOSTS).flat()) expect(host in HOSTS, host).toBe(true);
  expect(hostnameOf(MORPH_BASE_URL)).toBe(API_HOSTS.morph[0]);
});

/** The text of a call, from its name to its closing bracket. */
function callsOf(text: string, name: string): string[] {
  const calls: string[] = [];
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
    // The name ends with the call's opening bracket, so one bracket is open already.
    let depth = name.endsWith("(") ? 1 : 0, end = at + name.length;
    for (; end < text.length; end++) {
      if (text[end] === "(") depth++;
      else if (text[end] === ")" && --depth === 0) break;
    }
    calls.push(text.slice(at, end + 1));
  }
  return calls;
}
const callsIn = (file: string, name: string) => callsOf(code(file), name);

test("what builds a client, a list or an updater gives it the gate, so its requests are recorded and can be refused", () => {
  // The dashboard and the update command build the updater with the workspace's gate.
  const updaters = FILES.flatMap(file => callsIn(file, "new Updater(").map(call => ({ file, call })));
  expect(updaters.filter(({ call }) => call.includes("outbound")).length).toBeGreaterThanOrEqual(2);
  for (const { file, call } of updaters) {
    // The installation check reads the answer the updater saved. It is given no automatic check, so it never connects.
    if (file === "src/core/doctor-install.ts") expect(call, call).not.toMatch(/automatic|check/);
    else expect(call, `${file}: ${call}`).toContain("outbound");
  }
  // The workspace builds every client, list and price request with it.
  const workspace = "src/core/workspace.ts";
  expect(callsIn(workspace, "createClient(")).toHaveLength(1);
  expect(callsIn(workspace, "createClient(")[0]).toContain("this.outbound");
  const catalogs = callsIn(workspace, "morphCatalog(");
  expect(catalogs.length).toBeGreaterThanOrEqual(1);
  for (const call of catalogs) expect(call, call).toContain("this.outbound.fetch(");
  const lists = callsIn(workspace, "this.modelLister(");
  expect(lists.length).toBeGreaterThanOrEqual(2);
  for (const call of lists) expect(call, call).toMatch(/request/);
  expect(callsIn(workspace, "this.checkEndpointKey(").every(call => call.includes("request"))).toBe(true);
  // A scan, a resumed scan and a chat refuse a provider strict offline mode does not allow, before anything is sent.
  expect(callsIn(workspace, "this.allowProvider(")).toHaveLength(3);
  // The pentest harness is given the gate for Docker's downloads and the engine's model requests.
  expect(callsIn(workspace, "new LocalPentests(")[0]).toContain("outbound: this.outbound");
  // The GitHub connection is given the gate too: its requests go through it, and git is handed over only after it allows it.
  expect(callsIn(workspace, "new GitHubConnection(")[0]).toContain("outbound: this.outbound");
  expect(callsIn("src/core/github.ts", ".outbound.fetch(")).toHaveLength(1);
  expect(callsIn("src/core/github.ts", ".handOver(")[0]).toContain('"github-download"');
  // A quota check sends and runs everything through the gate, under its own reason.
  expect(callsIn(workspace, "readQuotas(")[0]).toContain("outbound: this.outbound");
  expect(callsIn("src/core/quota.ts", ".outbound.fetch(").map(call => call.includes('"quota-check"'))).toEqual([true]);
  expect(callsIn("src/core/quota.ts", ".outbound.cliRunner(").map(call => call.includes('"quota-check"'))).toEqual([true]);
  expect(callsIn("src/harnesses/pentest/pentests.ts", "prepareImages(")[0]).toContain("outbound");
  expect(callsIn("src/harnesses/pentest/pentests.ts", ".handOver(")[0]).toContain('"pentest-model"');
  expect(callsIn("src/harnesses/pentest/images.ts", ".handOver(").map(call => call.match(/"image-(?:pull|build)"/)?.[0])).toEqual(['"image-pull"', '"image-build"']);
});

test("the dashboard page loads nothing from outside: no address in its page or styles, and a policy that allows only this machine", () => {
  const csp = securityHeaders["Content-Security-Policy"];
  for (const directive of ["default-src 'self'", "connect-src 'self'", "script-src 'self'", "font-src 'self'", "img-src 'self' data:", "frame-ancestors 'none'"]) expect(csp, directive).toContain(directive);
  expect(csp).not.toMatch(/https?:|\*/);
  const page = readFileSync(join(root, "web/index.html"), "utf8");
  expect(page).not.toMatch(/https?:\/\//);
  for (const file of readdirSync(join(root, "web/src"), { recursive: true }).map(String).filter(name => name.endsWith(".css"))) {
    expect(readFileSync(join(root, "web/src", file), "utf8"), file).not.toMatch(/url\(\s*["']?https?:|@import[^;]*https?:/);
  }
});

test("the pentest harness gives the engine no mailbox or sandbox of a service of its own", () => {
  const code = (file: string) => readFileSync(join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "");
  for (const file of ["src/harnesses/pentest/runner.ts", "src/harnesses/pentest/pentests.ts", "src/shared/pentest.ts", "src/harnesses/pentest/channels.ts"]) {
    expect(code(file), file).not.toMatch(/remote_sandbox|RemoteSandbox|control_url|service_url/i);
  }
  // A mailbox is the person's own, or a trap on this computer (the owner's decision of 2026-12-26): it comes only from what they
  // saved, through channels.ts, which names no address of its own.
  expect(code("src/shared/pentest.ts")).not.toMatch(/mailbox/i);
  expect(code("src/harnesses/pentest/pentests.ts")).not.toMatch(/mailbox\s*:/i);
  expect(code("src/harnesses/pentest/channels.ts")).toContain("readReceivers");
  expect(code("src/harnesses/pentest/channels.ts")).not.toMatch(/https?:\/\/(?!\$\{)/);
});


test("in a new workspace only the two searches the owner turned on can reach outside: no automatic update check, no other switch", async () => {
  const home = await mkdtemp(join(tmpdir(), "omniwarrant-defaults-"));
  try {
    const workspace = new LocalWorkspace({ home });
    const settings = await workspace.getConfiguration();
    expect(settings.updateCheck).not.toBe(true);
    expect(settings.practiceLiveCheck).not.toBe(true);
    // On by default since the owner asked for it (DECISIONS.md). Nothing is sent until a scan, a pentest or a question searches.
    expect(settings.vulnLookups).toBe(true);
    expect(settings.webSearch).toBe(true);
    expect(automaticChecksOn(settings.updateCheck, {})).toBe(false);
    // Strict offline mode is a choice that is made, never a default: it is off, and nothing is recorded until something connects.
    expect(settings.strictOffline).not.toBe(true);
    const view = await workspace.privacy();
    expect(view).toMatchObject({ strictOffline: false, totals: [], recent: [], trimmed: false });
    // The receiver for labs is on too (DECISIONS.md, 17): it listens on this computer only and reaches nothing.
    expect(view.channels.filter(channel => channel.state === "on").map(channel => channel.id)).toEqual(["vuln-lookups", "web-search", "callback"]);
    await workspace.shutdown();
  } finally { await rm(home, { recursive: true, force: true }); }
});
