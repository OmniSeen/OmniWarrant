import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { version } from "../../package.json";
import { readJsonLimited } from "../providers/bounded-json";
import { runCli, subscriptionEnvironment, type CliRequest, type CliRunner } from "../providers/cli-process";
import { claudeIsolation, probeSubscriptionLogin } from "../providers/subscription";
import type { Settings } from "../shared/contracts";
import { fill } from "../shared/i18n-mark";
import { isOutboundRefusal } from "../shared/outbound";
import { customKeyName, customRef, providerLabel, type CustomEndpoint, type ProviderRef } from "../shared/providers";
import { BILLING_URLS, quotaText, type ProviderQuota, type QuotaBalance, type QuotaWindow } from "../shared/quota";
import type { ApiCredentials } from "./credentials";
import type { Fetcher, Outbound } from "./outbound";

/**
 * The quota each connected provider itself reports. Nothing here runs on its own: the dashboard asks when the person presses
 * "Show my quota", and the Assistant when they ask about it. Every request and program run is on the outbound record as
 * "quota-check". A provider's answer is read for its numbers only: it is never kept, logged or passed on, and neither is an
 * error. No credential file or token of a command-line provider is ever read.
 */

export interface QuotaDeps {
  outbound: Outbound;
  settings: () => Promise<Settings>;
  /** The keys in effect (saved or from the environment). */
  credentials: () => Promise<ApiCredentials>;
  /** Runs the official command lines; tests give a fake. */
  runner?: CliRunner;
  /** What connects for real; tests give a fake. */
  send?: Fetcher;
  now?: () => Date;
}

type Reading = Partial<Pick<ProviderQuota, "plan" | "windows" | "balances" | "reason" | "billingUrl">>;
/** A failure whose message is one of OmniWarrant's own sentences. */
class QuotaError extends Error {}

const CLI_TIMEOUT_MS = 30_000, HTTP_TIMEOUT_MS = 15_000, MAX_ANSWER_BYTES = 256 * 1024;

const number = z.union([z.number(), z.string().trim().min(1).max(40).transform(Number)]).pipe(z.number().finite());
/** A short name a provider gave (a model, a plan), or nothing when it is not one. */
const shortName = (value: unknown): string | undefined =>
  typeof value === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ._+()-]{0,59}$/u.test(value.trim()) ? value.trim() : undefined;
/** A reset time, given as an ISO text or in seconds (or milliseconds) since 1970. */
function time(value: unknown): { resetsAt?: string } {
  const date = typeof value === "number" ? new Date(value < 1e12 ? value * 1000 : value) : typeof value === "string" ? new Date(value) : undefined;
  return date && Number.isFinite(date.getTime()) ? { resetsAt: date.toISOString() } : {};
}
const limitWindow = (label: string, usedPercent: number, resetsAt: unknown): QuotaWindow => ({ label, usedPercent: Math.max(0, usedPercent), ...time(resetsAt) });

/* ── Claude Code ────────────────────────────────────────────────────────── */

const claudeReport = z.object({ rate_limits: z.object({
  limits: z.array(z.object({ kind: z.string(), group: z.string().nullish(), percent: z.number().finite(), resets_at: z.string().nullish(), scope: z.unknown() })).max(30).nullish(),
  extra_usage: z.object({ is_enabled: z.boolean(), utilization: z.number().finite().nullish() }).nullish().catch(undefined),
}) });

/** The model a scoped limit is for, when it has a readable name. */
function scopeName(scope: unknown): string | undefined {
  if (!scope || typeof scope !== "object") return shortName(scope);
  const item = scope as Record<string, unknown>;
  return shortName(item.display_name) ?? shortName(item.name) ?? (item.model ? scopeName(item.model) : undefined);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "resets Dec 30, 3pm (Europe/Paris)" in this computer's time zone; nothing for any other wording or zone. */
function textReset(text: string, now: Date): string | undefined {
  const match = /resets ([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2})(?::(\d{2}))?(am|pm) \(([^)]+)\)/.exec(text);
  const month = match ? MONTHS.indexOf(match[1]!) : -1;
  if (!match || month < 0 || match[6] !== Intl.DateTimeFormat().resolvedOptions().timeZone) return undefined;
  const hour = Number(match[3]) % 12 + (match[5] === "pm" ? 12 : 0);
  const date = new Date(now.getFullYear(), month, Number(match[2]), hour, Number(match[4] ?? 0));
  // A reset is ahead: one that reads as long past belongs to next year.
  if (date.getTime() < now.getTime() - 86_400_000) date.setFullYear(date.getFullYear() + 1);
  return date.toISOString();
}

/** Claude Code's own sentences, read when its structured report carries no limits (seen with 2.1.356). */
function textWindows(text: string, now: Date): QuotaWindow[] {
  return text.split("\n").slice(0, 40).flatMap(line => {
    const match = /^Current (session|week)(?: \(([^)]{1,60})\))?: (\d{1,3}(?:\.\d+)?)% used\b(.*)$/.exec(line.trim());
    if (!match) return [];
    const [, kind, scope, percent, rest] = match;
    const model = scope && scope !== "all models" ? shortName(scope) : undefined;
    if (scope && scope !== "all models" && !model) return [];
    const label = model ? fill(kind === "session" ? quotaText.sessionModel : quotaText.weeklyModel, { model }) : kind === "session" ? quotaText.session : quotaText.weeklyAll;
    return [limitWindow(label, Number(percent), textReset(rest!, now))];
  });
}

/** The limits in `claude -p /usage`'s event stream, or undefined when this Claude Code reports none or answered with a model. */
export function claudeWindows(stdout: string, now = new Date()): QuotaWindow[] | undefined {
  let report: z.infer<typeof claudeReport> | undefined, text = "";
  for (const line of stdout.split("\n")) {
    let event: { type?: unknown; num_turns?: unknown; result?: unknown; usage_report?: unknown; message?: { usage_report?: unknown } };
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type === "result" && typeof event.num_turns === "number" && event.num_turns > 0) return undefined;
    // Only a text no model wrote is read.
    if (event?.type === "result" && event.num_turns === 0 && typeof event.result === "string") text = event.result;
    if (event?.type !== "assistant") continue;
    const parsed = claudeReport.safeParse(event.usage_report ?? event.message?.usage_report);
    if (parsed.success) report = parsed.data;
  }
  if (!report) return undefined;
  const { limits, extra_usage: extra } = report.rate_limits;
  const windows = !limits?.length ? textWindows(text, now) : limits.map(limit => {
    const model = scopeName(limit.scope);
    const session = limit.kind === "session" || limit.group === "session", weekly = limit.kind.startsWith("weekly") || limit.group === "weekly";
    const label = model ? fill(session ? quotaText.sessionModel : weekly ? quotaText.weeklyModel : quotaText.otherModel, { model })
      : limit.kind === "weekly_all" ? quotaText.weeklyAll : session ? quotaText.session : weekly ? quotaText.weekly : quotaText.other;
    return limitWindow(label, limit.percent, limit.resets_at);
  });
  if (extra?.is_enabled && typeof extra.utilization === "number") windows.push(limitWindow(quotaText.extra, extra.utilization, undefined));
  return windows.length ? windows : undefined;
}

/* ── Codex ──────────────────────────────────────────────────────────────── */

const codexWindow = z.object({ usedPercent: z.number().finite(), windowDurationMins: z.number().positive().nullish(), resetsAt: z.number().nullish() }).nullish();
const codexAnswer = z.object({ rateLimits: z.object({
  primary: codexWindow, secondary: codexWindow, planType: z.string().nullish(),
  credits: z.object({ hasCredits: z.boolean(), unlimited: z.boolean().nullish(), balance: number.nullish().catch(undefined) }).nullish(),
}) });

function durationLabel(minutes: number | null | undefined, fallback: string): string {
  if (!minutes) return fallback;
  if (minutes === 300) return quotaText.session;
  if (minutes === 10_080) return quotaText.weekly;
  if (minutes % 1440 === 0) return fill(quotaText.days, { days: minutes / 1440 });
  return minutes % 60 === 0 ? fill(quotaText.hours, { hours: minutes / 60 }) : fill(quotaText.minutes, { minutes });
}

export function codexReading(result: unknown): Reading | undefined {
  const parsed = codexAnswer.safeParse(result);
  if (!parsed.success) return undefined;
  const { primary, secondary, planType, credits } = parsed.data.rateLimits;
  const windows = [[primary, quotaText.main], [secondary, quotaText.second]] as const;
  const plan = shortName(planType);
  return {
    ...(plan ? { plan } : {}),
    windows: windows.flatMap(([item, fallback]) => item ? [limitWindow(durationLabel(item.windowDurationMins, fallback), item.usedPercent, item.resetsAt)] : []),
    balances: credits?.hasCredits && !credits.unlimited && typeof credits.balance === "number" ? [{ kind: "left", amount: credits.balance, currency: "credits" }] : [],
  };
}

/** Speaks to `codex app-server`: the handshake, one question, and the program is stopped on the answer. */
async function askCodex(run: CliRunner, request: Omit<CliRequest, "command" | "args">): Promise<unknown> {
  const line = (message: object) => `${JSON.stringify(message)}\n`;
  let answer: unknown;
  await run({
    ...request, command: "codex", args: ["app-server"],
    input: line({ id: 1, method: "initialize", params: { clientInfo: { name: "omniwarrant", title: "OmniWarrant", version } } }),
    converse(text) {
      let message: { id?: unknown; method?: unknown; result?: unknown; error?: unknown };
      try { message = JSON.parse(text); } catch { return undefined; }
      // A line with a method is the server's own notice or request, not an answer to ours.
      if (!message || message.method !== undefined) return undefined;
      if (message.id === 1) return message.error ? true : line({ method: "initialized" }) + line({ id: 2, method: "account/rateLimits/read" });
      if (message.id !== 2) return undefined;
      answer = message.result;
      return true;
    },
  });
  return answer;
}

/* ── Providers asked over https ─────────────────────────────────────────── */

const usd = (kind: QuotaBalance["kind"], amount: number, limit?: number): QuotaBalance => ({ kind, amount, currency: "USD", ...(limit === undefined ? {} : { limit }) });
interface Published { url: string; read(body: unknown): Reading }
const published = <T>(url: string, schema: z.ZodType<T>, read: (body: T) => Reading): Published => ({ url, read: body => read(schema.parse(body)) });

/** Who publishes a quota, by the exact host of a custom endpoint: a key is only ever sent to the address of its own host written here. */
const PUBLISHED: ReadonlyMap<string, Published> = new Map([
  ["openrouter.ai", published("https://openrouter.ai/api/v1/key",
    z.object({ data: z.object({ limit: number.nullish(), limit_remaining: number.nullish(), usage: number.nullish() }) }),
    ({ data }) => ({ balances: [
      ...(typeof data.limit_remaining === "number" ? [usd("left", data.limit_remaining, data.limit ?? undefined)] : []),
      ...(typeof data.usage === "number" ? [usd("spent", data.usage)] : []),
    ] }))],
  ["api.deepseek.com", published("https://api.deepseek.com/user/balance",
    z.object({ balance_infos: z.array(z.object({ currency: z.string().regex(/^[A-Z]{3}$/), total_balance: number })).max(10) }),
    ({ balance_infos }) => ({ balances: balance_infos.map(item => ({ kind: "left" as const, amount: item.total_balance, currency: item.currency })) }))],
  ["api.moonshot.ai", published("https://api.moonshot.ai/v1/users/me/balance",
    z.object({ data: z.object({ available_balance: number }) }), ({ data }) => ({ balances: [usd("left", data.available_balance)] }))],
  ["api.siliconflow.com", published("https://api.siliconflow.com/v1/user/info",
    z.object({ data: z.object({ totalBalance: number }) }), ({ data }) => ({ balances: [usd("left", data.totalBalance)] }))],
]);

const morph: Published = published("https://api.morphllm.com/api/v1/account/usage",
  z.object({ total: z.object({ spend: number }), ultraDailyAllowance: z.object({ limit: number, spent: number, resetsAt: z.union([z.string(), z.number()]).nullish() }).nullish() }),
  ({ total, ultraDailyAllowance: daily }) => ({
    balances: [usd("spent", total.spend)],
    windows: daily && daily.limit > 0 ? [limitWindow(quotaText.ultra, (daily.spent / daily.limit) * 100, daily.resetsAt)] : [],
  }));

/** The published quota address of a custom endpoint: https and the exact host, or none. */
function publishedFor(baseUrl: string): Published | undefined {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "https:" ? PUBLISHED.get(url.hostname) : undefined;
  } catch { return undefined; }
}

/* ── One entry for each connected provider ──────────────────────────────── */

interface Target {
  provider: ProviderRef;
  name: string;
  /** Where the question goes, for the record when strict offline mode refuses it. Absent when nothing would be asked. */
  asks?: { host: string; via: "app" | "cli" };
  read(): Promise<Reading>;
}

/** The connected providers, or the one that is asked about. Looking a command line's sign-in up runs it, so it is on the record too. */
async function targets(deps: QuotaDeps, settings: Settings, strict: boolean, only?: ProviderRef): Promise<Target[]> {
  const credentials = await deps.credentials();
  const found: Target[] = [];
  const endpoints: readonly CustomEndpoint[] = settings.customEndpoints ?? [];
  const wanted = (ref: ProviderRef) => !only || ref === only;
  const name = (ref: ProviderRef) => providerLabel(ref, endpoints);
  const say = (reading: Reading) => () => Promise.resolve(reading);

  async function ask(source: Published, key: string, label: string): Promise<Reading> {
    const send = deps.outbound.fetch("quota-check", deps.send);
    // A redirect is never followed: the key stays with the host written above.
    const response = await send(source.url, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new QuotaError(response.status === 401 || response.status === 403 ? fill(quotaText.refusedKey, { name: label }) : fill(quotaText.status, { name: label, status: response.status }));
    }
    return source.read(await readJsonLimited(response, MAX_ANSWER_BYTES));
  }
  const https = (provider: ProviderRef, source: Published, key: string): Target =>
    ({ provider, name: name(provider), asks: { host: new URL(source.url).host, via: "app" }, read: () => ask(source, key, name(provider)) });

  for (const ref of ["openai", "anthropic"] as const) {
    if (wanted(ref) && credentials[ref]) found.push({ provider: ref, name: name(ref), read: say({ reason: quotaText.apiKey, billingUrl: BILLING_URLS[ref] }) });
  }
  if (wanted("morph") && credentials.morph) found.push(https("morph", morph, credentials.morph));
  for (const endpoint of endpoints) {
    const ref = customRef(endpoint.id), key = credentials[customKeyName(endpoint.id)];
    if (!wanted(ref) || (endpoint.auth !== "none" && !key)) continue;
    const source = publishedFor(endpoint.baseUrl);
    if (!source) found.push({ provider: ref, name: name(ref), read: say({ reason: fill(quotaText.unpublished, { name: name(ref) }) }) });
    else if (!key || endpoint.auth === "none") found.push({ provider: ref, name: name(ref), read: say({ reason: fill(quotaText.noKey, { name: name(ref) }) }) });
    else found.push(https(ref, source, key));
  }

  const run = deps.outbound.cliRunner("quota-check", deps.runner ?? runCli);
  /** A fresh empty folder for each program, so it reads nothing of a project. */
  async function isolated<T>(work: (request: Pick<CliRequest, "cwd" | "env" | "signal" | "timeoutMs">) => Promise<T>): Promise<T> {
    const cwd = await mkdtemp(join(tmpdir(), "omniwarrant-quota-"));
    try { return await work({ cwd, env: subscriptionEnvironment(), signal: AbortSignal.timeout(CLI_TIMEOUT_MS), timeoutMs: CLI_TIMEOUT_MS }); }
    finally { await rm(cwd, { recursive: true, force: true }); }
  }
  const lines = await Promise.all((["claude-code", "codex"] as const).map(async (ref): Promise<Target | undefined> => {
    const program = ref === "codex" ? "codex" : "claude";
    // Strict offline mode runs nothing, so only the chosen or the named command line is listed, with the reason.
    if (!wanted(ref) || (strict && !only && settings.provider !== ref)) return undefined;
    const asks = { host: program, via: "cli" as const };
    if (!strict) {
      const login = await probeSubscriptionLogin(program, { runner: run }).catch(() => undefined);
      if (!login?.ready) return undefined;
    }
    return {
      provider: ref, name: name(ref), asks,
      read: ref === "codex"
        ? async () => {
            const reading = codexReading(await isolated(request => askCodex(run, request)).catch(() => undefined));
            if (!reading) throw new QuotaError(quotaText.codex);
            return reading;
          }
        : async () => {
            const result = await isolated(request => run({ ...request, command: "claude", args: [...claudeIsolation, "-p", "/usage", "--output-format", "stream-json", "--verbose", "--tools", "", "--strict-mcp-config", "--max-budget-usd", "0.05"] })).catch(() => undefined);
            const windows = result && claudeWindows(result.stdout);
            if (!windows) throw new QuotaError(quotaText.claude);
            return { windows };
          },
    };
  }));
  return [...found, ...lines.filter(item => item !== undefined)];
}

/** One entry for each connected provider, or for `only`. A provider that fails says why and hides no other. */
export async function readQuotas(deps: QuotaDeps, only?: ProviderRef): Promise<ProviderQuota[]> {
  const settings = await deps.settings();
  const strict = settings.strictOffline === true;
  const found = await targets(deps, settings, strict, only);
  const entry = (provider: ProviderRef, name: string, reading: Reading): ProviderQuota => {
    const windows = reading.windows ?? [], balances = reading.balances ?? [];
    const reason = reading.reason ?? (windows.length || balances.length ? undefined : quotaText.none);
    return {
      provider, name, windows, balances, checkedAt: (deps.now?.() ?? new Date()).toISOString(),
      ...(reading.plan ? { plan: reading.plan } : {}), ...(reason ? { reason } : {}), ...(reading.billingUrl ? { billingUrl: reading.billingUrl } : {}),
    };
  };
  if (only && !found.length) return [entry(only, providerLabel(only, settings.customEndpoints ?? []), { reason: quotaText.notConnected })];
  return Promise.all(found.map(async target => {
    if (strict && target.asks) {
      deps.outbound.record({ ...target.asks, reason: "quota-check", outcome: "refused" });
      return entry(target.provider, target.name, { reason: quotaText.strict });
    }
    try { return entry(target.provider, target.name, await target.read()); }
    catch (error) {
      const reason = error instanceof QuotaError || isOutboundRefusal(error) ? error.message : fill(quotaText.unreadable, { name: target.name });
      return entry(target.provider, target.name, { reason });
    }
  }));
}
