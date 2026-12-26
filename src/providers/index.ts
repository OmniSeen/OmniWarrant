import { acceptedEffort, chatEffortFields } from "../shared/efforts";
import { credentialVariables, effectiveCredentials, type ApiCredentials } from "../core/credentials";
import type { Outbound } from "../core/outbound";
import { OpenAIClient, type AgentClient } from "../harnesses/code-scanning/openai";
import type { Settings } from "../shared/contracts";
import { ACCOUNT_SENTENCES, MORPH_BASE_URL, customKeyName, customRef, endpointAddress, isCustomRef, customRefId, providerDefinitions, type CustomEndpoint, type ProviderAccount, type ProviderId, type ProviderRef, type ProviderStatus } from "../shared/providers";
import { AnthropicClient } from "./anthropic";
import { ChatCompletionsClient, endpointRequest } from "./chat-completions";
import type { Accounts, AccountProgram } from "./accounts";
import { codexIdentity } from "./account-setup";
import { runCli, subscriptionEnvironment, type CliRunner } from "./cli-process";
import { ClaudeCodeClient, CodexClient, probeSubscriptionLogin, type SubscriptionReadiness } from "./subscription";

export function defaultModel(provider: ProviderId): string {
  if (provider === "openai") return process.env.OPENAI_MODEL || providerDefinitions.openai.defaultModel;
  if (provider === "anthropic") return process.env.ANTHROPIC_MODEL || providerDefinitions.anthropic.defaultModel;
  if (provider === "morph") return process.env.MORPH_MODEL || providerDefinitions.morph.defaultModel;
  return providerDefinitions[provider].defaultModel;
}

/**
 * The client a scan or the Assistant talks to its provider with. With `outbound`, every request it makes is recorded and checked
 * against strict offline mode; the Codex and Claude Code command lines are recorded as handed over, since they connect by themselves.
 */
export function createClient(settings: Settings, saved: ApiCredentials = {}, outbound?: Outbound, accounts?: Accounts): AgentClient {
  const credentials = effectiveCredentials(saved);
  const request = outbound?.fetch("model");
  const cli = { ...(outbound ? { runner: outbound.cliRunner("model", runCli) } : {}), ...(accounts ? { accounts } : {}) };
  // A saved effort the model does not accept is lowered to one it does, or left to the model.
  const reasoning = acceptedEffort(settings.provider, settings.model, settings.reasoning, settings.customEndpoints);
  const chatEffort = chatEffortFields(settings.provider, settings.model, settings.reasoning, settings.customEndpoints);
  switch (settings.provider) {
    case "openai": return new OpenAIClient(credentials.openai ?? "", settings.model, undefined, request, reasoning);
    case "anthropic": return new AnthropicClient(credentials.anthropic ?? "", settings.model, request, reasoning);
    case "morph": {
      if (!credentials.morph) throw new Error("Connect a Morph API key in Settings or set MORPH_API_KEY.");
      return new ChatCompletionsClient(credentials.morph, settings.model, MORPH_BASE_URL, "Morph", request, chatEffort);
    }
    case "codex": return new CodexClient(settings.model, reasoning, cli);
    case "claude-code": return new ClaudeCodeClient(settings.model, reasoning, cli);
    default: {
      if (!isCustomRef(settings.provider)) throw new Error("Unknown provider.");
      const endpoint = (settings.customEndpoints ?? []).find(e => e.id === customRefId(settings.provider));
      if (!endpoint) throw new Error("Set up the custom endpoint in Settings.");
      const key = endpoint.auth === "none" ? "unused" : credentials[customKeyName(endpoint.id)] ?? "";
      if (!key) throw new Error(`Add the API key for ${endpoint.name} in Settings.`);
      const send = endpointRequest(endpoint, request);
      return endpoint.api === "responses"
        ? new OpenAIClient(key, settings.model, endpoint.baseUrl.replace(/\/$/, ""), send, reasoning, endpoint.name)
        : new ChatCompletionsClient(key, settings.model, endpoint.baseUrl, endpoint.name, send, chatEffort);
    }
  }
}

/** One status row per saved custom endpoint. The row names the endpoint's address without a user name, password or query: it reaches the Assistant's model and the doctor's report. */
export function customStatuses(endpoints: CustomEndpoint[], saved: ApiCredentials): ProviderStatus[] {
  return endpoints.map(endpoint => {
    const slot = customKeyName(endpoint.id);
    const ready = endpoint.auth === "none" || !!saved[slot];
    return {
      id: customRef(endpoint.id), ready, savedKeyConfigured: !!saved[slot], ...(saved[slot] ? { credentialSource: "saved" as const } : {}),
      detail: ready ? `${endpoint.name} at ${endpointAddress(endpoint.baseUrl)}` : `Add the API key for ${endpoint.name}.`,
    };
  });
}

const SUBSCRIPTIONS = ["codex", "claude-code"] as const;
type Login = SubscriptionReadiness & { id: typeof SUBSCRIPTIONS[number] };
const probeLogins = (runner?: CliRunner): Promise<Login[]> => Promise.all(SUBSCRIPTIONS.map(async id =>
  ({ ...await probeSubscriptionLogin(id === "codex" ? "codex" : "claude", runner ? { runner } : {}), id })));

let loginCache: {expires: number; pending: Promise<Login[]>} | undefined;
function subscriptionLogins(refresh: boolean): Promise<Login[]> {
  if (refresh || !loginCache || loginCache.expires < Date.now()) {
    const pending = probeLogins();
    loginCache = {expires: Date.now() + 15_000, pending};
    pending.catch(() => { if (loginCache?.pending === pending) loginCache = undefined; });
  }
  return loginCache.pending;
}
/** An added account that was seen signed in makes the provider usable when the computer's own login is not. */
const hasAddedAccount = async (program: AccountProgram, accounts?: Accounts): Promise<boolean> =>
  !!accounts && (await accounts.usable(program).catch(() => [])).some(entry => entry.id !== "current");
/** Only these three fields: a login also knows the account, which a status never carries. */
const subscriptionStatuses = async (refresh: boolean, accounts?: Accounts): Promise<ProviderStatus[]> =>
  Promise.all((await subscriptionLogins(refresh)).map(async login => {
    const added = !login.ready && login.installed && await hasAddedAccount(login.id === "codex" ? "codex" : "claude", accounts);
    return { id: login.id, ready: login.ready || added, detail: added ? ACCOUNT_SENTENCES.addedConnected : login.message };
  }));

/**
 * Who each connected subscription is signed in as, asked of the official programs: Claude Code says it with its login status, Codex
 * through `codex app-server` (account/read, without refreshing its token). What cannot be read is left out. The answer is for
 * Settings and is kept nowhere.
 */
export async function subscriptionAccounts(options: { codex: CliRunner; status?: CliRunner }): Promise<ProviderAccount[]> {
  const logins = await (options.status ? probeLogins(options.status) : subscriptionLogins(false));
  const found = await Promise.all(logins.filter(login => login.ready).map(async (login): Promise<ProviderAccount | undefined> => {
    if (login.authentication === "api-key") return { id: login.id, keySaved: true };
    if (login.id === "claude-code") return login.account && { id: login.id, ...login.account };
    try { return { id: login.id, ...await codexIdentity(options.codex, subscriptionEnvironment()) }; }
    catch { return undefined; }
  }));
  return found.filter(account => account !== undefined);
}

export async function providerStatuses(refresh = false, saved: ApiCredentials = {}, customEndpoints: CustomEndpoint[] = [], accounts?: Accounts): Promise<ProviderStatus[]> {
  const credentials = effectiveCredentials(saved);
  const apiStatus = (id: "openai" | "anthropic" | "morph"): ProviderStatus => {
    const variable = credentialVariables[id]!;
    const credentialSource = process.env[variable]?.trim() ? "environment" : saved[id] ? "saved" : undefined;
    const detail = credentialSource === "environment" ? `${variable} is configured in the environment.`
      : credentials[id] ? "An API key is saved in this OmniWarrant workspace." : "Connect an API key in OmniWarrant setup or set the provider environment variable.";
    return { id, ready: !!credentials[id], detail, savedKeyConfigured: !!saved[id], ...(credentialSource ? { credentialSource } : {}) };
  };
  return [
    apiStatus("openai"),
    apiStatus("anthropic"),
    apiStatus("morph"),
    ...customStatuses(customEndpoints, credentials),
    ...await subscriptionStatuses(refresh, accounts),
  ];
}

const API_NAMES: Record<"openai" | "anthropic" | "morph", string> = { openai: "an OpenAI", anthropic: "an Anthropic", morph: "a Morph" };

export async function requireProvider(provider: ProviderRef, saved: ApiCredentials = {}, customEndpoints: CustomEndpoint[] = [], accounts?: Accounts): Promise<void> {
  if (provider === "openai" || provider === "anthropic" || provider === "morph") {
    if (!effectiveCredentials(saved)[provider]) throw new Error(`Connect ${API_NAMES[provider]} API key in OmniWarrant setup or set ${credentialVariables[provider]}.`);
    return;
  }
  if (isCustomRef(provider)) {
    const endpoint = customEndpoints.find(e => e.id === customRefId(provider));
    if (!endpoint) throw new Error("Set up the custom endpoint in Settings.");
    if (endpoint.auth !== "none" && !effectiveCredentials(saved)[customKeyName(endpoint.id)]) throw new Error(`Add the API key for ${endpoint.name} in Settings.`);
    return;
  }
  const program = provider === "codex" ? "codex" : "claude";
  const status = await probeSubscriptionLogin(program);
  if (!status.ready && !(status.installed && await hasAddedAccount(program, accounts))) throw new Error(status.message);
}
