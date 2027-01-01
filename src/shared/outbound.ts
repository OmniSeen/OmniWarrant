import { z } from "zod";
import { fill, formatNumber, msg, say } from "./i18n-mark";
import { isLoopbackHost, normalizeHost } from "./loopback";
import { MORPH_BASE_URL, customRefId, isCustomRef, providerLabel, type CustomEndpoint, type ProviderRef } from "./providers";

// They live in loopback.ts, which providers.ts can import without a cycle; the outbound policy and its callers still take them from here.
export { isLoopbackHost, normalizeHost };

/**
 * What OmniWarrant records about the connections it makes out of this machine, and the rule of "strict offline mode".
 * Pure data and functions, shared by the server, the dashboard and the tests (src/core/outbound.ts does the I/O).
 *
 * The record keeps the destination host, why OmniWarrant connected, when, who connected and how many bytes of body went
 * each way. It never keeps a path, a query string, a header, a key or any content.
 */

/** Why OmniWarrant connects somewhere. Every code is explained on the Privacy screen (src/shared/privacy.ts). */
export const outboundReasons = [
  "model", "model-list", "key-check", "connection-test", "update-check", "update-download", "pentest-model", "image-pull", "image-build", "target-lookup",
  "github-sign-in", "github-list", "github-download", "practice-check", "bench-download", "lab-download", "quota-check", "vuln-lookup", "web-search", "mcp", "mcp-access", "account-check", "mailbox", "callback", "tunnel", "tunnel-download", "account-login", "program-install",
] as const;
export type OutboundReason = typeof outboundReasons[number];

/** What each reason is called in the table of connections. */
export const reasonLabels: Record<OutboundReason, string> = {
  "model": msg("Model requests"),
  "model-list": msg("Model lists and prices"),
  "key-check": msg("API key check"),
  "connection-test": msg("Connection test"),
  "update-check": msg("Update check"),
  "update-download": msg("Update download"),
  "pentest-model": msg("Pentest model requests"),
  "image-pull": msg("Sandbox image download"),
  "image-build": msg("Sandbox image build"),
  "target-lookup": msg("Target address lookup"),
  "practice-check": msg("Practice site availability check"),
  "bench-download": msg("Benchmark challenges download"),
  "lab-download": msg("Practice lab download"),
  "quota-check": msg("Provider quota check"),
  "vuln-lookup": msg("Vulnerability lookup"),
  "web-search": msg("Web search by the model provider"),
  "mcp": msg("MCP server"),
  "mcp-access": msg("AI app connected to OmniWarrant"),
  "account-check": msg("Signed-in account check"),
  "account-login": msg("Sign-in to a subscription account"),
  "program-install": msg("Program installation"),
  "mailbox": msg("Mailbox read by a pentest"),
  "callback": msg("Callback receiver read by a pentest"),
  "tunnel": msg("Temporary callback address opened by cloudflared"),
  "tunnel-download": msg("Download of cloudflared"),
  "github-sign-in": msg("GitHub sign-in"),
  "github-list": msg("GitHub repository list"),
  "github-download": msg("GitHub repository download"),
};
/** A reason's name, in the page's language; a code this version does not know (a record written by a newer one) is shown as it is. */
export function reasonLabel(reason: string): string {
  const label = (reasonLabels as Record<string, string>)[reason];
  return label === undefined ? reason : say(label);
}

/**
 * Who makes the connection: OmniWarrant itself ("app"), a program it runs and that connects on its own (the Codex or
 * Claude Code command line, "cli"), the pentest engine inside its container ("engine"), or Docker ("docker").
 * OmniWarrant measures the first; for the others it only knows that it handed the work over.
 */
export const outboundVia = ["app", "cli", "engine", "docker"] as const;
export type OutboundVia = typeof outboundVia[number];
export const viaLabels: Record<OutboundVia, string> = { app: "OmniWarrant", cli: msg("Command line it runs"), engine: msg("Pentest engine"), docker: "Docker" };

/** How the connection ended: it got an answer, it failed, strict offline mode refused it, or it was handed to a program. */
export const outboundOutcomes = ["done", "failed", "refused", "started"] as const;
export type OutboundOutcome = typeof outboundOutcomes[number];

/** One line of the record. */
export const outboundEntrySchema = z.object({
  /** When the connection started (ISO 8601). */
  at: z.string().max(40),
  /** The destination host (and port when it is not the scheme's own), or the program's name when OmniWarrant cannot see the host. */
  host: z.string().min(1).max(260),
  /** A code from `outboundReasons`; any lower-case code is read, so a record from a newer version still opens. */
  reason: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  via: z.enum(outboundVia),
  outcome: z.enum(outboundOutcomes),
  /** The HTTP status, when an answer came. */
  status: z.number().int().min(100).max(599).optional(),
  /** Bytes of body sent and received; left out when they were not measured. */
  sent: z.number().int().nonnegative().optional(),
  received: z.number().int().nonnegative().optional(),
  /** The destination is this machine: nothing left it. */
  local: z.literal(true).optional(),
});
export type OutboundEntry = z.infer<typeof outboundEntrySchema>;
/** What a caller gives to record one: the time is the record's own. */
export type NewOutboundEntry = Omit<OutboundEntry, "at" | "reason"> & { reason: OutboundReason; at?: string };

/** The record, summed per destination, reason and who connected. */
export interface OutboundTotal {
  host: string;
  reason: string;
  via: OutboundVia;
  local: boolean;
  /** Connections that got an answer, failed, or were handed over. A refused one is not a connection. */
  calls: number;
  failed: number;
  refused: number;
  /** Sum of the measured sizes; absent when none was measured. */
  sent?: number;
  received?: number;
  /** When the newest one started. */
  last: string;
}

/** Sums the record per destination and reason. Sizes are summed only over the connections that measured them. Newest first. */
export function summarize(entries: readonly OutboundEntry[]): OutboundTotal[] {
  const rows = new Map<string, OutboundTotal>();
  for (const entry of entries) {
    const key = `${entry.host}\n${entry.reason}\n${entry.via}`;
    const row = rows.get(key) ?? { host: entry.host, reason: entry.reason, via: entry.via, local: entry.local === true, calls: 0, failed: 0, refused: 0, last: entry.at };
    if (entry.outcome === "refused") row.refused++;
    else { row.calls++; if (entry.outcome === "failed") row.failed++; }
    if (entry.sent !== undefined) row.sent = (row.sent ?? 0) + entry.sent;
    if (entry.received !== undefined) row.received = (row.received ?? 0) + entry.received;
    if (entry.at > row.last) row.last = entry.at;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.last.localeCompare(a.last) || a.host.localeCompare(b.host) || a.reason.localeCompare(b.reason));
}

/** A size as people read it: 0 B, 1.5 KB, 3.2 MB. */
export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return say("not measured");
  if (bytes < 1024) return say("{size} B", { size: bytes });
  const units = [(size: string) => say("{size} KB", { size }), (size: string) => say("{size} MB", { size }), (size: string) => say("{size} GB", { size })];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  const size = formatNumber(value >= 100 ? Math.round(value) : Math.round(value * 10) / 10, { maximumFractionDigits: 1, useGrouping: false });
  return units[unit]!(size);
}

/* ---------- hosts ---------- */

/** The host name of an http(s) URL, normalized; undefined when it is not an http(s) address. */
export function hostnameOf(url: string | URL): string | undefined {
  try {
    const parsed = typeof url === "string" ? new URL(url) : url;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return normalizeHost(parsed.hostname);
  } catch { return undefined; }
}

/** The host as the record writes it: lower case, with the port when it is not the scheme's own, never a path or a login. */
export function hostLabel(url: URL): string { return url.host.toLowerCase(); }

/**
 * The hosts of the API providers. Strict offline mode lets the provider that is chosen reach exactly these.
 * Every outside host written into the code is either here or in tests/outbound-inventory.test.ts, so a new one is noticed.
 */
export const API_HOSTS = {
  openai: ["api.openai.com"],
  anthropic: ["api.anthropic.com"],
  // The API, and Morph's public price list, which the app reads to apply the spend limit.
  morph: [hostnameOf(MORPH_BASE_URL)!, "morphllm.com"],
} as const;

export interface ProviderHosts {
  /** The provider's display name. */
  label: string;
  /** The hosts OmniWarrant itself connects to for this provider. */
  hosts: string[];
  /** The provider is a command line that connects on its own; OmniWarrant cannot see where. */
  cli?: "codex" | "claude-code";
}

/** The hosts behind a provider ref. A custom endpoint that is gone, or has no valid address, has none. */
export function providerHosts(provider: ProviderRef, endpoints: readonly Pick<CustomEndpoint, "id" | "name" | "baseUrl">[] = []): ProviderHosts {
  const label = providerLabel(provider, endpoints);
  if (provider === "codex" || provider === "claude-code") return { label, hosts: [], cli: provider };
  if (isCustomRef(provider)) {
    const endpoint = endpoints.find(item => item.id === customRefId(provider));
    const host = endpoint ? hostnameOf(endpoint.baseUrl) : undefined;
    return { label, hosts: host ? [host] : [] };
  }
  return { label, hosts: [...API_HOSTS[provider]] };
}

/**
 * The host the pentest engine will call for its model: the endpoint's own, or OpenAI's when the run has no endpoint. An address
 * that cannot be read gets a name no policy allows, so strict offline mode refuses it.
 */
export function engineModelHost(baseUrl: string | undefined): string {
  if (!baseUrl) return API_HOSTS.openai[0];
  return hostnameOf(baseUrl) ?? "(unreadable address)";
}

/* ---------- strict offline mode ---------- */

/** What decides whether a connection may be made. */
export interface OutboundPolicy {
  /** Strict offline mode is on. */
  strict: boolean;
  /** The chosen model provider: the default one in Settings. */
  provider: ProviderHosts;
}

/** Where a connection goes and who makes it. */
export interface Destination {
  /** A host name; for `via: "cli"` the program's name; for `via: "docker"` a label for what Docker reaches. */
  host: string;
  via: OutboundVia;
  /** For `via: "cli"`: which command line. */
  cli?: "codex" | "claude-code";
}

/**
 * Why a connection is refused, or undefined when it may be made. With strict offline mode off, everything is allowed. With it
 * on, only the chosen model provider is: its hosts, this machine, or the command line that is the chosen provider. Docker
 * (which downloads images and packages) is refused. The message says what to do; it never carries more than the host.
 */
export function refusal(policy: OutboundPolicy, destination: Destination): string | undefined {
  if (!policy.strict) return undefined;
  const { provider } = policy;
  const allowed = provider.hosts.length ? provider.hosts.join(", ") : msg("no model provider (none is set up)");
  // Each sentence is written whole, so that the dashboard can find it again in the one the server built (tServer).
  if (destination.via === "docker") {
    return provider.cli
      ? fill(msg("Strict offline mode is on, so OmniWarrant cannot have Docker download or build the sandbox images. It only connects to {provider}, which connects on its own. Turn the mode off in Settings, under Privacy, to allow this."), { provider: provider.label })
      : fill(msg("Strict offline mode is on, so OmniWarrant cannot have Docker download or build the sandbox images. It only connects to {allowed}. Turn the mode off in Settings, under Privacy, to allow this."), { allowed });
  }
  if (destination.via === "cli") {
    if (provider.cli && provider.cli === destination.cli) return undefined;
    return provider.cli
      ? fill(msg("Strict offline mode is on, so OmniWarrant cannot run {program}, which connects on its own. It only connects to {provider}, which connects on its own. Turn the mode off in Settings, under Privacy, to allow this."), { program: destination.host, provider: provider.label })
      : fill(msg("Strict offline mode is on, so OmniWarrant cannot run {program}, which connects on its own. It only connects to {allowed}. Turn the mode off in Settings, under Privacy, to allow this."), { program: destination.host, allowed });
  }
  if (isLoopbackHost(destination.host) || provider.hosts.includes(normalizeHost(destination.host))) return undefined;
  return provider.cli
    ? fill(msg("Strict offline mode is on, so OmniWarrant cannot contact {host}. It only connects to {provider}, which connects on its own. Turn the mode off in Settings, under Privacy, to allow this."), { host: destination.host, provider: provider.label })
    : fill(msg("Strict offline mode is on, so OmniWarrant cannot contact {host}. It only connects to {allowed}. Turn the mode off in Settings, under Privacy, to allow this."), { host: destination.host, allowed });
}

/** Thrown when strict offline mode refuses a connection. Its message is the refusal, and says nothing but the host. */
export class OutboundRefusedError extends Error {
  readonly host: string;
  constructor(message: string, host: string) {
    super(message);
    this.name = "OutboundRefusedError";
    this.host = host;
  }
}
/** Whether an error is a refusal, however many layers it crossed. Provider clients let it through instead of calling it a bad answer. */
export const isOutboundRefusal = (error: unknown): error is OutboundRefusedError => error instanceof Error && error.name === "OutboundRefusedError";
