import { z } from "zod";
import { msg } from "./i18n-mark";
import { isLoopbackHost } from "./loopback";

export const providerIds = ["openai", "anthropic", "morph", "codex", "claude-code"] as const;
export type ProviderId = typeof providerIds[number];
export const providerDefinitions: Record<ProviderId, {label: string; defaultModel: string; description: string; pentests: boolean}> = {
  openai: {label: "OpenAI API", defaultModel: "gpt-5-mini", description: msg("Uses your OpenAI API key. Billed to your OpenAI API account."), pentests: true},
  anthropic: {label: "Anthropic API", defaultModel: "claude-sonnet-4-6", description: msg("Uses your Anthropic API key. Billed to your Anthropic API account."), pentests: true},
  morph: {label: "Morph", defaultModel: "morph-glm53-744b", description: msg("Uses your Morph API key. Open models served by Morph, billed to your Morph account."), pentests: true},
  codex: {label: "Codex", defaultModel: "gpt-6-sol", description: msg("Uses your installed Codex CLI and its existing login. ChatGPT plan limits or API billing apply based on that login."), pentests: true},
  "claude-code": {label: "Claude Code", defaultModel: "claude-opus-4-8", description: msg("Uses your installed Claude Code CLI (the \"Claude Agent\" of other tools) and its Claude login. Your plan's usage limits apply."), pentests: true},
};

/** Morph's OpenAI-compatible API. */
export const MORPH_BASE_URL = "https://api.morphllm.com/v1";

/** OpenAI's API, which the pentest engine reaches by default. */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/** Anthropic's API, which the pentest engine reaches for Claude (its Messages API, through engine/src/ph4/anthropic_compat.py). */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

/**
 * The API a pentest speaks to a provider's model: the OpenAI Responses API, Chat Completions, Anthropic's Messages API, or "cli":
 * the person's own Claude Code or Codex program, which answers on this computer (src/harnesses/pentest/cli-bridge.ts).
 */
export type PentestApi = "responses" | "chat_completions" | "anthropic_messages" | "cli";

/** The providers that are a program of the person's computer, signed in with their own account. */
export type CliProgram = "codex" | "claude-code";
export const isCliProgram = (ref: string): ref is CliProgram => ref === "codex" || ref === "claude-code";

/** What a run stopped by a plan's usage limit says (harnesses/pentest/pentests.ts). */
export const USAGE_LIMIT_STOPPED = msg("{program} reached your plan's usage limit, so the pentest was stopped. Resume it once the limit resets.");
export const ALL_ACCOUNTS_LIMITED = msg("Every {program} account reached its usage limit, so the pentest was stopped. Resume it once one of them is available again.");
/** What the server answers about subscription accounts, kept here so that the dashboard finds them again (tServer). */
export const ACCOUNT_SENTENCES = {
  addedConnected: msg("Connected through an added account."),
  installed: msg("This program is already installed."),
  installing: msg("This program is being installed."),
  installFailed: msg("The installation did not finish. Check your connection and the free disk space, then try again."),
  allLimited: msg("Every {program} account reached its usage limit."),
  allLimitedUntil: msg("Every {program} account reached its usage limit. The first one comes back at {time} UTC."),
  limited: msg("{program} reached the plan's usage limit."),
  limitedUntil: msg("{program} reached the plan's usage limit. It is available again at {time} UTC."),
};

/** Whether a provider can run a pentest: every built-in provider and every custom endpoint. */
export function canRunPentests(ref: string): boolean {
  return ref.startsWith("custom:") || (providerDefinitions as Record<string, { pentests: boolean }>)[ref]?.pentests === true;
}

/** Whether an address carries a user name or a password: where a gateway's key is sometimes put. */
const hasLogin = (value: string): boolean => {
  try { const url = new URL(value); return url.username !== "" || url.password !== ""; } catch { return false; }
};
/** Whether a key sent to this address would cross the network unprotected: plain http to anywhere but this machine. */
const sendsKeyInTheClear = (value: string): boolean => {
  try { const url = new URL(value); return url.protocol === "http:" && !isLoopbackHost(url.hostname); } catch { return false; }
};

/**
 * A custom endpoint: where it is, which OpenAI API it speaks, and how it takes
 * its key. The key itself is a saved credential, never part of settings, so the
 * address holds no user name, password, query or fragment (every request adds its
 * own path to it, and they would end up in settings, backups and logs), and a key
 * is sent only over https or to this machine.
 */
export const customEndpointSchema = z.object({
  /** Stable id; the provider ref for this endpoint is `custom:<id>`. */
  id: z.string().regex(/^[a-f0-9-]{36}$/),
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().max(2048).url()
    .refine(value => /^https?:\/\//i.test(value), msg("Use an http or https URL."))
    .refine(value => !hasLogin(value), msg("The address cannot hold a user name or password. Enter the key in the key field."))
    .refine(value => !/[?#]/.test(value), msg("The address cannot hold a query or a fragment (what follows a ? or a #). Enter the key in the key field.")),
  /** "chat_completions" (POST /chat/completions) or "responses" (POST /responses). */
  api: z.enum(["chat_completions", "responses"]),
  /** "bearer": Authorization: Bearer <key>; "header": the key in `header`; "none": no key. */
  auth: z.enum(["bearer", "header", "none"]),
  header: z.string().trim().max(100).regex(/^[A-Za-z0-9-]*$/, msg("Header names use letters, digits and dashes.")).default(""),
}).strict()
  .refine(value => value.auth !== "header" || value.header.length > 0, { message: msg("Name the header that carries the key."), path: ["header"] })
  .refine(value => value.auth === "none" || !sendsKeyInTheClear(value.baseUrl), { message: msg("A key is sent only over https, or to this machine. Use an https address, or set Authentication to None."), path: ["baseUrl"] });
export type CustomEndpoint = z.infer<typeof customEndpointSchema>;

/** Up to this many custom endpoints may be saved. */
export const MAX_CUSTOM_ENDPOINTS = 20;
export const customEndpointsSchema = z.array(customEndpointSchema).max(MAX_CUSTOM_ENDPOINTS)
  .refine(list => new Set(list.map(e => e.id)).size === list.length, msg("Custom endpoint ids must be unique."));

/**
 * A provider reference: a base provider id, or `custom:<endpoint id>`. This is
 * what `settings.provider` and the per-provider model record are keyed by.
 */
export type ProviderRef = ProviderId | `custom:${string}`;
export const customRef = (id: string): ProviderRef => `custom:${id}`;
/**
 * An early build had one custom endpoint, saved as provider `custom` with its key in the `custom` slot.
 * It is read as an ordinary endpoint with this fixed id, so its settings and its key still find each other.
 */
export const LEGACY_CUSTOM_ID = "00000000-0000-4000-8000-00000000c057";
export const isCustomRef = (ref: string): ref is `custom:${string}` => ref.startsWith("custom:");
export const customRefId = (ref: string): string => ref.slice("custom:".length);
/** The credential slot for an endpoint's key: `custom:<id>`. */
export const customKeyName = (id: string): string => `custom:${id}`;

/**
 * Where a custom endpoint is, for anything that is shown or sent beyond the Settings form: its address without any user name, password,
 * query or fragment, which a gateway may use to carry a key. The form itself keeps the full address, since the endpoint is called with it.
 */
export function endpointAddress(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch { return "an address that is not valid"; }
}

/** A display label for a provider ref. Custom endpoints need the endpoint list to resolve their name. */
export function providerLabel(ref: string, customEndpoints: readonly { id: string; name: string }[] = []): string {
  if (isCustomRef(ref)) return customEndpoints.find(e => e.id === customRefId(ref))?.name ?? "Custom endpoint";
  return (providerDefinitions as Record<string, { label: string }>)[ref]?.label ?? ref;
}

export interface ProviderStatus {
  id: ProviderRef;
  ready: boolean;
  detail: string;
  credentialSource?: "environment" | "saved";
  savedKeyConfigured?: boolean;
}

/**
 * The account a connected Codex or Claude Code is signed in with, as its own program says it, for Settings only. It is never stored,
 * logged or sent anywhere, and it is kept out of the provider status, which the Assistant's model and the doctor's report read.
 */
export interface ProviderAccount { id: ProviderId; email?: string; plan?: string; /** The program signs in with an API key: there is no account to show. */ keySaved?: boolean }
export interface ProviderAccountsResponse { accounts: ProviderAccount[] }

/** The two programs that can have several accounts (src/providers/account-setup.ts). */
export type SubscriptionId = "codex" | "claude-code";
export interface SubscriptionAccountView {
  id: string;
  /** Added in Settings, in a folder OmniWarrant made; false for the computer's own login. */
  added: boolean;
  signedIn: boolean;
  email?: string;
  plan?: string;
  apiKey?: boolean;
  limited?: boolean;
  limitedUntil?: string;
}
export interface SubscriptionView {
  id: SubscriptionId;
  installed: boolean;
  /** What Install would download. */
  package: { name: string; version: string; sizeMb: number };
  /** In the order they are tried. */
  accounts: SubscriptionAccountView[];
}
export interface SubscriptionsResponse { programs: SubscriptionView[]; refused?: string }
export interface SubscriptionActionInput { action: "install" | "signin" | "add" | "remove" | "move"; account?: string; by?: -1 | 1 }
export interface SubscriptionActionResponse extends SubscriptionsResponse { login?: { opened: boolean; command: string } }

/** A model a provider offers; listed live from the API or the signed-in CLI. */
export interface ProviderModel {
  /** The exact model ID passed to the provider. */
  id: string;
  /** Display name ("Opus 5.5"); the ID when the provider gives none. */
  label: string;
  /** Claude Code and Codex say how much conversation each model takes by default, in tokens. */
  contextWindow?: number;
  /** The most the program allows for this model, in tokens. */
  maxContextWindow?: number;
}
export interface ProviderModelsResponse { models: ProviderModel[] }

/**
 * The sentences the local server writes about a provider (its status, its model list, its key, a scan it cannot start), listed here
 * so the dictionaries have them: the server answers in English and the dashboard finds each one again with `tServer`. A sentence that
 * changes where the server writes it must change here too.
 */
export const PROVIDER_SERVER_SENTENCES: readonly string[] = [
  // The status of a provider (src/providers/index.ts).
  msg("{variable} is configured in the environment."),
  msg("An API key is saved in this OmniWarrant workspace."),
  msg("Connect an API key in OmniWarrant setup or set the provider environment variable."),
  msg("Add the API key for {name}."),
  msg("Add the API key for {name} in Settings."),
  msg("Set up the custom endpoint in Settings."),
  msg("Connect a Morph API key in Settings or set MORPH_API_KEY."),
  msg("Connect an OpenAI API key in OmniWarrant setup or set {variable}."),
  msg("Connect an Anthropic API key in OmniWarrant setup or set {variable}."),
  msg("Connect a Morph API key in OmniWarrant setup or set {variable}."),
  // The sign-in of the Codex and Claude Code programs (src/providers/subscription.ts).
  msg("Connected through Codex with ChatGPT."),
  msg("Connected through Codex using its saved API key. API billing applies; this is not a ChatGPT subscription."),
  msg("Codex is reachable, but its authentication status was not recognized. Check codex login status."),
  msg("Codex is installed, but it is not signed in. Run codex login."),
  msg("Connected through Claude Code with Claude."),
  msg("Claude Code is installed, but no Claude subscription login was detected."),
  msg("Claude Code is installed, but it is not signed in."),
  msg("{provider} was not found or could not be reached on this machine."),
  // Listing a provider's models (src/providers/models.ts).
  msg("Connect an OpenAI API key to list its models."),
  msg("Connect an Anthropic API key to list its models."),
  msg("Connect a Morph API key to list its models."),
  msg("{provider} rejected the API key. Check it and try again."),
  msg("{name} rejected the API key."),
  msg("{provider} could not list models (HTTP {status})."),
  msg("{name} could not list models (HTTP {status}). Type the model ID instead."),
  msg("{name} could not be reached. Check the URL."),
  msg("{name} did not return a model list. Type the model ID instead."),
  msg("Set up the custom endpoint to list its models."),
  msg("Add the API key for {name} to list its models."),
  msg("Codex could not list its models. Check that Codex is installed and signed in."),
  msg("Codex could not list its models. Update Codex and check that it is signed in."),
  msg("Codex returned a model list OmniWarrant could not read."),
  msg("Claude Code could not be reached. Check that it is installed."),
  msg("The provider could not list its models."),
  // Saving and removing a key, and choosing a model (src/server, src/core).
  msg("Provide a nonempty API key of at most 8192 characters, without whitespace or control characters."),
  msg("Could not check the API key. Try again."),
  msg("Could not finish saving the API key. Check the OmniWarrant data directory and retry."),
  msg("Could not finish removing the saved API key. Check the OmniWarrant data directory and retry."),
  msg("{label} requires a model. Enter its model ID in Settings, under Providers."),
];
