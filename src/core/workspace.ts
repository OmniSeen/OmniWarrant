import { CodeTools } from "../harnesses/code-scanning/analysers";
import type { Project } from "../harnesses/code-scanning/project";
import type { CodeTool, CodeToolsResponse } from "../shared/code-tools";
import { meterPrice, UsageMeter } from "./chat-usage";
import { acceptedEffort, chatEffortFields } from "../shared/efforts";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { readQuotas, type QuotaDeps } from "./quota";
import type { ProviderQuota } from "../shared/quota";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { reasoningEfforts, type AgentClient } from "../harnesses/code-scanning/openai";
import { createClient, defaultModel, providerStatuses, requireProvider, subscriptionAccounts } from "../providers";
import { Accounts } from "../providers/accounts";
import { SubscriptionService, useInstalledPrograms } from "../providers/account-setup";
import type { SubscriptionActionInput, SubscriptionId } from "../shared/providers";
import { endpointRequest } from "../providers/chat-completions";
import { testConnection } from "../providers/connection-test";
import { runCli, type CliRunner } from "../providers/cli-process";
import { webSearcher, type WebSearcher } from "../providers/web-search";
import { searchesWeb } from "../shared/web-search";
import { searchWords } from "./web-search";
import { KeyRejectedError, checkEndpointKey, listProviderModels, morphCatalog, morphPrices, type MorphModelInfo } from "../providers/models";
import { ANTHROPIC_BASE_URL, LEGACY_CUSTOM_ID, MORPH_BASE_URL, OPENAI_BASE_URL, canRunPentests, customEndpointSchema, customKeyName, providerLabel, customRef, customRefId, isCliProgram, isCustomRef } from "../shared/providers";
import type { CustomEndpoint, ProviderModel, ProviderRef } from "../shared/providers";
import { findEnteredPrice, priceNumbers, pruneOrphanPrices, resolvePrice, stampPrices, type PriceView } from "../shared/prices";
import { NOT_TESTABLE, ProviderTestSetupError, canTestProvider, type ProviderTestResult } from "../shared/provider-test";
import { initializeExecution, newReport, scan, ScanControl, type ScanLimits } from "../harnesses/code-scanning/scanner";

/** A scan's spend limit when Settings has none. */
const DEFAULT_SCAN_USD = 50;
import { Store, projectStores } from "../harnesses/code-scanning/store";
import { liveOf, readLiveChecks } from "../harnesses/code-scanning/live-checks";
import { triageState, type Report, type TriageMap } from "../harnesses/code-scanning/types";
import { SETTINGS_FILE_MAX_BYTES, settingsSchema, settingsPatchSchema, startScanSchema, triagePatchSchema, type FindingRecord, type Settings, type SettingsView, type StartScanInput, type TriagePatch } from "../shared/contracts";
import { bulkTriagePatchSchema, isPentestKey, type BulkTriagePatch } from "../shared/triage";
import type { PentestFindingRecord } from "../shared/pentest";
import { readCredentials, effectiveCredentials, saveCredential, removeCredential as deleteSavedCredential, readToolSecret, saveToolSecret, removeToolSecret, type ApiCredentials, type CredentialProvider } from "./credentials";
import { IntelService } from "./intel";
import type { PackageVersion } from "../shared/intel";
import { McpRegistry } from "./mcp/registry";
import type { ToolsView } from "../shared/tools";
import { cweInfo } from "./knowledge";
import { ExternalAccess, type ExternalCall } from "./external-access";
import { LocalChats } from "./chats";
import type { ChatActions } from "./chat-tools";
import { ScopeLibrary } from "./scope-library";
import { DataBackups, type BackupOptions } from "./backup";
import { GitHubConnection, GitHubError, type GitHubOptions } from "./github";
import { GITHUB_MESSAGES, publicAuditSchema } from "../shared/github";
import { Outbound, type Fetcher, type NameLookup } from "./outbound";
import { practiceChecker } from "./practice-status";
import type { PracticeStatusView } from "../shared/practice-status";
import { automaticChecksOn, updatesConfigured } from "./updates";
import { isOutboundRefusal, providerHosts, type OutboundPolicy } from "../shared/outbound";
import { privacyChannels, type PrivacyView } from "../shared/privacy";
import type { ReceiverPatch, ReceiversView, TunnelProgramResponse } from "../shared/receivers";
import { draftMailbox, enableTunnel, receiversView, saveReceiver, tunnelProgram } from "./receivers";
import { pruneProviderContexts, CLI_WINDOW_K, runContext } from "../shared/context";
import type { ProviderHealthMap } from "../shared/fallback";
import { readProviderHealthFile } from "./provider-health";
import { LocalPentests, type PentestModel, type PentestsOptions } from "../harnesses/pentest/pentests";
import { BenchService, type BenchServiceOptions } from "../harnesses/pentest/bench/service";
import { Docker } from "../harnesses/pentest/docker";
import { LabService } from "./labs";
import { BENCH_BUSY } from "../shared/bench";
import { version } from "../../package.json";
import type { DoctorReport } from "../shared/doctor";
import { buildExport } from "./findings-export";
import { openFindingSource } from "../server/editors";
import { exportSource, scanReportFile } from "../server/exports";

/** Only a settings file that is not readable JSON stops OmniWarrant; the message says which file and both ways out. */
const oversizedSettings = (home: string) => `Saved OmniWarrant settings are too large to be read (the most is ${SETTINGS_FILE_MAX_BYTES / 1024} KiB). Shorten ${join(home, "settings.json")}, or delete it to start again with the default settings.`;
const invalidSettings = (home: string) => `Saved OmniWarrant settings are invalid. Fix ${join(home, "settings.json")}, or delete it to start again with the default settings.`;
import type { ChatAsk } from "../shared/chat";
import { atomicText, dataHome, isMissing, isOverLimit, privateDirectory, readRegular, regularDirectory, whileLocked } from "./files";
import { controlPorts, servingPorts } from "./dashboard-ports";
import { RETIRED_SETTINGS, dataVersionView, migrateData, stamp, type MigrationReport } from "./migrations";
import { secretsView } from "./secrets";
import { enableSecrets, type SecretsChange } from "./secrets-files";

export interface WorkspaceOptions {
  home?: string;
  clientFactory?: (settings: Settings, credentials: ApiCredentials) => AgentClient;
  /** Lists a provider's models; tests pass a fake so they never reach a provider. */
  listModels?: typeof listProviderModels;
  /** Which providers are connected, for the choice of a pentest's model: a fake in tests, so that no login of this machine decides them. */
  providerStatuses?: typeof providerStatuses;
  /** How the subscription cards reach the programs; tests pass fakes. */
  subscriptions?: Partial<import("../providers/account-setup").SubscriptionServiceOptions>;
  /** Checks an endpoint key directly where its model list is public (OpenRouter). Off when listModels is faked. */
  checkEndpointKey?: typeof checkEndpointKey;
  /** Overrides for the pentest harness (tests use a fake harness). The check against a backup or a restore is not one of them. */
  pentests?: Partial<Omit<PentestsOptions, "home" | "refuseStart">>;
  /** The benchmark's platform, clock and waits; only tests set them. */
  bench?: Partial<Pick<BenchServiceOptions, "platform" | "env" | "now" | "sleep" | "pollMs" | "ask" | "judge">>;
  /** What a test changes in the backups: the hook a restore calls before each move of its swap. */
  backups?: Pick<BackupOptions, "beforeSwap">;
  /** Looks a name up for the consent dialog's address table; this computer's resolver when absent. Tests give it a fake. */
  lookup?: NameLookup;
  /** The GitHub connection's way out and its git; tests give it a fake GitHub and a fake git. */
  github?: Partial<Omit<GitHubOptions, "home" | "outbound">>;
  /** What the live check of the practice sites connects with, for tests; the runtime's own fetch when absent. */
  practiceFetch?: Fetcher;
  /** What vulnerability lookups connect with, for tests; the runtime's own fetch when absent. Still through the gate. */
  intelFetch?: Fetcher;
  /** What web MCP servers are reached with, for tests. */
  mcpFetch?: Fetcher;
  /** What web search connects with and runs, for tests. Still through the gate. */
  searchFetch?: Fetcher;
  searchRunner?: CliRunner;
  /** How provider quotas are read (src/core/quota.ts): tests give it a fake runner and a fake fetch. */
  quota?: Pick<QuotaDeps, "runner" | "send" | "now">;
}
interface ActiveScan { report: Report; abort: AbortController; control: ScanControl; done: Promise<Report> }

/** Shared local scanner service. Reports persist independently of the dashboard process. */
export class LocalWorkspace {
  readonly home: string;
  private active = new Map<string, ActiveScan>();
  private readonly clientFactory: (settings: Settings, credentials: ApiCredentials) => AgentClient;
  private readonly checkProvider: boolean;
  private readonly modelLister: typeof listProviderModels;
  private readonly connected: typeof providerStatuses;
  private readonly checkEndpointKey?: typeof checkEndpointKey;
  private operations: Promise<unknown> = Promise.resolve();
  private closing = false;
  /** Every connection OmniWarrant itself makes goes through this: recorded, and refused in strict offline mode. */
  readonly outbound: Outbound;
  private readonly practiceSites: ReturnType<typeof practiceChecker>;
  private readonly quotaOptions: WorkspaceOptions["quota"];
  private readonly searchOptions: Pick<WorkspaceOptions, "searchFetch" | "searchRunner">;

  get activeScanCount(): number { return this.active.size + (this.pentests?.activeCount ?? 0) + (this.bench?.active ? 1 : 0); }
  /** Scans being set up: past the question about a backup or a restore, not yet running. A backup or a restore that asks meanwhile counts them as running. */
  private starting = 0;

  private dataReady?: Promise<MigrationReport>;
  /**
   * Brings the data folder to the layout this build reads (src/core/migrations.ts), once per process, before anything
   * else reads it. It keeps a .bak copy of every file it rewrites, and refuses, with DataTooNewError, a folder that a
   * newer OmniWarrant wrote. The command line and the dashboard call it before they start.
   */
  prepareData(): Promise<MigrationReport> {
    this.dataReady ??= migrateData(this.home).then(report => {
      // Only names of files are printed, never what is in them.
      if (report.skipped.length) console.error(`OmniWarrant left ${report.skipped.length} data ${report.skipped.length === 1 ? "file" : "files"} as ${report.skipped.length === 1 ? "it was" : "they were"} while updating the data folder: ${report.skipped.slice(0, 5).map(item => `${item.path} (${item.reason})`).join(", ")}${report.skipped.length > 5 ? ", …" : ""}.`);
      return report;
    });
    return this.dataReady;
  }

  private readonly chats: LocalChats;
  private readonly external: ExternalAccess;
  /** Backing up and restoring this data folder (src/core/backup.ts). Refused while this process runs a scan or a pentest. */
  readonly backups: DataBackups;
  /** Pentests run the Python pentest harness; they use the OpenAI API key and OpenAI model from settings. */
  readonly pentests: LocalPentests;
  /** The benchmark bench, over its own folder of pentests (src/harnesses/pentest/bench). */
  readonly bench: BenchService;
  /** The local practice labs, started and stopped from the dashboard. */
  readonly labs: LabService;
  /** Saved clients and scopes, kept on this machine (src/core/scope-library.ts). Nothing in it is consent. */
  readonly scopes: ScopeLibrary;
  /** The person's GitHub account, when they connect one (src/core/github.ts). */
  readonly github: GitHubConnection;
  /** Vulnerability lookups (src/core/intel.ts). Off until the person turns them on in Settings. */
  private readonly codeTools: CodeTools;
  readonly intel: IntelService;
  /** What pentests remember, as Settings shows and edits it (harnesses/pentest/memory.ts). */
  get pentestMemory() { return this.pentests.memory; }
  /** The dashboard's installation check, which knows the port it listens on; set by what starts the dashboard. */
  installCheck?: () => Promise<DoctorReport>;
  /** The MCP servers the person added (src/core/mcp). Each is off until switched on. */
  readonly mcp: McpRegistry;

  /** The person's Claude Code and Codex accounts, and what the Settings cards do with them. */
  readonly accounts: Accounts;
  private readonly subscriptions: SubscriptionService;

  constructor(options: WorkspaceOptions = {}) {
    this.home = dataHome(options.home);
    this.accounts = new Accounts(this.home);
    // A program installed from Settings is found by every part of this process.
    useInstalledPrograms(this.home);
    this.outbound = new Outbound({ home: this.home, policy: () => this.outboundPolicy(), ...(options.lookup ? { lookup: options.lookup } : {}) });
    this.subscriptions = new SubscriptionService({ accounts: this.accounts, outbound: this.outbound, codex: this.outbound.cliRunner("account-check", runCli), ...options.subscriptions });
    this.practiceSites = practiceChecker(this.outbound.fetch("practice-check", options.practiceFetch));
    this.quotaOptions = options.quota;
    this.clientFactory = options.clientFactory ?? ((settings, credentials) => createClient(settings, credentials, this.outbound, this.accounts));
    this.checkProvider = !options.clientFactory;
    this.modelLister = options.listModels ?? listProviderModels;
    this.connected = options.providerStatuses ?? providerStatuses;
    this.checkEndpointKey = options.checkEndpointKey ?? (options.listModels ? undefined : checkEndpointKey);
    this.github = new GitHubConnection({ home: this.home, outbound: this.outbound, ...options.github });
    this.codeTools = new CodeTools({ outbound: this.outbound });
    this.intel = new IntelService({
      home: this.home,
      send: this.outbound.fetch("vuln-lookup", options.intelFetch),
      // Asked at each lookup, so turning the switch off stops the next one.
      enabled: async () => (await this.getConfiguration()).vulnLookups === true,
      apiKey: () => readToolSecret(this.home, "nvd"),
    });
    this.searchOptions = options;
    this.mcp = new McpRegistry({ home: this.home, outbound: this.outbound, version, send: options.mcpFetch, strict: async () => (await this.getConfiguration()).strictOffline === true });
    // Written only while no backup or restore works on the data folder, like everything else that writes to it.
    this.scopes = new ScopeLibrary({ home: this.home, beforeWrite: () => this.backups.refuseNewWork() });
    this.pentests = new LocalPentests({
      home: this.home,
      library: this.scopes,
      model: choice => this.pentestModel(choice),
      defaults: async () => (await this.getConfiguration()).pentestDefaults,
      // Read each time a run starts or resumes, so the switch in Settings applies to the next one without a restart.
      contextSizes: async () => (await this.getConfiguration()).contextSizes,
      // The same for the memory between pentests, on unless the owner turned it off in Settings.
      memory: async () => (await this.getConfiguration()).pentestMemory !== false,
      // The same for the skills turned off in Settings > Skills.
      skillsOff: async () => (await this.getConfiguration()).skillsOff,
      // The same for vulnerability lookups: made here, on this computer, only while the owner has switched them on.
      lookups: async () => (await this.getConfiguration()).vulnLookups === true ? (request, keep) => this.intel.lookup(request, keep) : undefined,
      // Web search: asked when a consent is prepared and when a run starts; each search checks the switch again.
      search: async model => {
        const search = model.ref ? await this.webSearcher({ provider: model.ref, model: model.model }) : undefined;
        return search && (async (words, keep) => search(searchWords(words, keep), AbortSignal.timeout(200_000)));
      },
      outbound: this.outbound,
      // The MCP servers: a run reaches only those ticked at its consent.
      mcp: this.mcp,
      accounts: this.accounts,
      // Asked each time a run starts or resumes: the dashboards' own ports, which the sandbox never reaches (the egress proxy refuses them).
      controlPorts: async () => controlPorts({ home: this.home, saved: (await this.getConfiguration()).port, running: servingPorts() }),
      ...options.pentests,
      // Last, so that nothing handed in leaves it out: no run starts or resumes while a backup or a restore works on the data folder.
      refuseStart: () => this.backups.refuseNewWork(),
    });
    this.bench = new BenchService({
      home: this.home,
      pentests: this.pentests,
      docker: options.pentests?.docker ?? new Docker(),
      outbound: this.outbound,
      version,
      defaultMinutes: async () => (await this.getConfiguration()).pentestDefaults?.minutes,
      refuseStart: () => this.backups.refuseNewWork(),
      judge: {
        maxUsd: model => this.judgeCeiling(model),
        ask: request => this.judgeAsk(request),
      },
      ...options.bench,
    });
    this.labs = new LabService({ home: this.home, docker: options.pentests?.docker ?? new Docker(), outbound: this.outbound });
    // What the Assistant may do, and an AI app connected by MCP through the same tools.
    const actions: ChatActions = {
      listScans: () => this.listScans(),
      getScan: id => this.getScan(id),
      startScan: input => this.startScan(input),
      resumeScan: id => this.resumeScan(id),
      cancelScan: id => this.cancelScan(id),
      listFindings: () => this.listFindings(),
      getFinding: (scanId, findingId) => this.getFinding(scanId, findingId),
      updateFinding: (scanId, findingId, patch) => this.updateFinding(scanId, findingId, patch),
      getSettings: () => this.getSettings(),
      updateSettings: patch => this.updateSettings(patch),
      refreshProviders: () => this.refreshProviders(),
      listModels: provider => this.listModels(provider),
      quota: provider => this.quota(provider),
      pentests: this.pentests,
      github: this.github,
      analyzeRepository: repository => this.analyzeRepository(repository),
      auditRepository: link => this.auditPublicRepository({ link }),
      labs: { list: () => this.labs.list(), start: id => this.labs.start(id), stop: id => this.labs.stop(id) },
      scopes: this.scopes,
      bench: this.bench,
      createBackup: () => this.backups.create(),
      receivers: {
        view: () => this.receiversView(), save: (kind, patch) => this.saveReceiver(kind, patch), draft: draft => draftMailbox(this.home, draft),
        tunnelProgram: async () => (await this.tunnelProgram()).program, enableTunnel: file => this.enableTunnel(file),
      },
      backups: {
        list: () => this.backups.list(),
        inspect: async name => this.backups.inspect(await this.backups.named(name)),
        restore: async name => this.backups.restore(await this.backups.named(name)),
      },
      intel: this.intel,
      mcp: this.mcp,
      reach: {
        doctor: async () => {
          if (!this.installCheck) throw new Error("The installation check runs from the dashboard or with omniwarrant doctor.");
          return this.installCheck();
        },
        privacy: () => this.privacy(),
        providerHealth: () => this.providerHealth(),
        subscriptions: async () => this.subscriptionView(),
        subscriptionAction: (id, input) => this.subscriptionAction(id, input),
        usage: days => this.pentests.usageOverview(days),
        toolsView: () => this.toolsView(),
        analysers: () => this.analysers(),
        buildAnalyser: tool => this.buildAnalyser(tool),
        modelPrice: (provider, model) => this.modelPrice(provider, model),
        testProvider: (provider, model) => this.testProvider(provider, model ? { model } : {}),
        mcp: this.mcp,
        memory: this.pentests.memory,
        updateFindings: patch => this.updateFindings(patch),
        openSource: async (scanId, findingId) => openFindingSource(await this.getFinding(scanId, findingId)),
        scanReport: id => scanReportFile(this, id, new Date(), version),
        exportFindings: request => buildExport(exportSource(this), request, { now: new Date(), version }),
        writeExport: (name, body) => this.writeExport(name, body),
      },
    };
    this.chats = new LocalChats({
      home: this.home,
      client: (provider, model) => this.chatClient(provider, model, true),
      price: settings => this.chatPrice(settings),
      searcher: settings => this.webSearcher({ provider: settings.provider, model: settings.model }),
      actions,
      // The Assistant does not start an answer while a backup or a restore works on the data folder.
      refuseStart: () => this.backups.refuseNewWork(),
    });
    this.external = new ExternalAccess({
      actions, chats: this.chats, settings: () => this.getConfiguration(),
      record: app => this.outbound.handOver("mcp-access", { host: app, via: "cli" }),
    });
    this.backups = new DataBackups({ home: this.home, busy: operation => this.workInProgress(operation), ...options.backups });
  }
  /**
   * What this process is doing that a backup or a restore must wait for. A scan or a pentest run that is being set up counts as running:
   * it has asked whether it may start, and is about to write. A restore also waits for the Assistant, which saves its chat as it answers.
   */
  private workInProgress(operation: "backup" | "restore"): string | undefined {
    if (this.active.size || this.starting) return "A scan is running.";
    if (this.pentests.activeCount || this.pentests.startingCount) return "A pentest is running.";
    if (this.bench.active) return BENCH_BUSY;
    if (operation === "restore" && this.chats.activeCount) return "The Assistant is answering.";
    return undefined;
  }
  /**
   * Sets a scan up, once no backup or restore is working on this data folder (in this process or another: what starts then would be
   * written to the data a restore is replacing, or change the files a backup is reading). The scan counts as starting from before that
   * question until it runs, so that a backup or a restore that begins meanwhile finds it.
   */
  private async startingWork<T>(setUp: () => Promise<T>): Promise<T> {
    this.starting++;
    try { await this.backups.refuseNewWork(); return await setUp(); }
    finally { this.starting--; }
  }
  /** Scan settings with the chosen provider and model (else that provider's saved model). */
  /**
   * A custom endpoint that cannot list its models has none until the person types one. Says so by
   * name, instead of the settings check below refusing an empty model as invalid request data.
   */
  private requireModel(provider: ProviderRef, model: string | undefined, settings: Pick<Settings, "customEndpoints">): void {
    if (model?.trim()) return;
    throw new Error(`${providerLabel(provider, settings.customEndpoints ?? [])} requires a model. Enter its model ID in Settings, under Providers.`);
  }
  private async chatClient(providerRaw: ChatAsk["provider"], model?: string, anyProvider = false) {
    const provider = providerRaw as ProviderRef;
    if (this.closing) throw new Error("The scanner is shutting down.");
    const current = await this.getConfiguration();
    const switched = provider !== current.provider;
    const chosen = model ?? (switched ? await this.modelFor(provider, current) : current.model);
    // The Assistant shows the chosen effort whichever provider it asks, so it goes there too (the client lowers it to what the
    // model takes). Any other caller keeps it for the configured provider only.
    const keepReasoning = anyProvider || !switched;
    this.requireModel(provider, chosen, current);
    const settings = settingsSchema.parse({...current, provider, model: chosen, ...(keepReasoning ? {} : {reasoning: undefined})});
    await this.allowProvider(settings);
    const credentials = await readCredentials(this.home);
    if (this.checkProvider) await requireProvider(settings.provider, credentials, settings.customEndpoints ?? [], this.accounts);
    return {client: this.clientFactory(settings, effectiveCredentials(credentials)), settings};
  }
  /** The benchmark's judge (bench/judge.ts): one request with no tools to the model that ran the test, through the same gate. */
  private async judgeAsk<T>(request: { model: { provider: string; name: string }; system: string; prompt: string; schema: z.ZodType<T>; signal: AbortSignal }) {
    const { client, settings } = await this.chatClient(request.model.provider as ChatAsk["provider"], request.model.name);
    const meter = new UsageMeter(meterPrice(await this.priceViewFor(settings, settings.provider, settings.model)));
    const answer = await client.run({
      name: "benchmark_judge", system: request.system, prompt: request.prompt, schema: request.schema, signal: request.signal, steps: 1, allowTools: false,
      onTool: () => ({ error: "No tools are available." }), onUsage: (input, output, cached) => meter.add(input, output, cached), onEvent: () => {},
    });
    const costUsd = meter.snapshot()?.costUsd;
    return { answer, ...(costUsd === undefined ? {} : { costUsd }) };
  }
  /** What one comparison should cost at most: 60,000 tokens in and 8,000 out at the model's prices. */
  private async judgeCeiling(model: { provider: string; name: string }): Promise<number> {
    const settings = await this.getConfiguration();
    const prices = (await this.priceViewFor(settings, model.provider as ProviderRef, model.name)).prices;
    return prices ? (60_000 * prices.input + 8_000 * prices.output) / 1_000_000 : 1;
  }
  /** The endpoint a custom provider ref points to, from the current settings. */
  private endpointForRef(ref: ProviderRef, settings: Settings): CustomEndpoint | undefined {
    return isCustomRef(ref) ? settings.customEndpoints?.find(e => e.id === customRefId(ref)) : undefined;
  }
  /** The saved key slot for a provider ref: the ref itself for the API providers, custom:<id> for endpoints. */
  private keyForRef(ref: ProviderRef, credentials: ApiCredentials): string | undefined {
    if (ref === "openai" || ref === "anthropic" || ref === "morph") return credentials[ref];
    if (isCustomRef(ref)) return credentials[customKeyName(customRefId(ref))];
    return undefined;
  }
  /** A provider's saved model, else the first model it lists (live), else the built-in default. */
  private async modelFor(provider: ProviderRef, current: Settings): Promise<string> {
    return current.models?.[provider] ?? await this.defaultModelFor(provider, current);
  }
  private async defaultModelFor(provider: ProviderRef, settings?: Settings): Promise<string> {
    if (!this.checkProvider) return isCustomRef(provider) ? "" : defaultModel(provider);
    const listed = await this.listModels(provider, false, settings).catch(() => []);
    return listed[0]?.id ?? (isCustomRef(provider) ? "" : defaultModel(provider));
  }
  private modelCache = new Map<ProviderRef, {expires: number; pending: Promise<ProviderModel[]>}>();
  private priceCache?: {expires: number; pending: Promise<MorphModelInfo[]>};
  /**
   * Morph's public price list. It is read each time the pentest page checks its setup and each time a scan starts, so it is asked
   * for at most once in ten minutes: every request out of this machine is on the record, and prices do not change by the minute.
   */
  private morphPriceList(): Promise<MorphModelInfo[]> {
    if (!this.priceCache || this.priceCache.expires < Date.now()) {
      const pending = morphCatalog(this.outbound.fetch("model-list"));
      this.priceCache = {expires: Date.now() + 10 * 60_000, pending};
      pending.catch(() => { if (this.priceCache?.pending === pending) this.priceCache = undefined; });
    }
    return this.priceCache.pending;
  }
  /** Live model list for a provider (API, or the signed-in CLI), cached for five minutes. */
  async listModels(provider: ProviderRef, refresh = false, settings?: Settings): Promise<ProviderModel[]> {
    const cached = this.modelCache.get(provider);
    if (!refresh && cached && cached.expires > Date.now()) return cached.pending;
    const credentials = effectiveCredentials(await readCredentials(this.home));
    const key = this.keyForRef(provider, credentials);
    const endpoint = this.endpointForRef(provider, settings ?? await this.getConfiguration());
    const pending = this.modelLister(provider, {key, endpoint, request: this.outbound.fetch("model-list"), runner: this.outbound.cliRunner("model-list", runCli)});
    this.modelCache.set(provider, {expires: Date.now() + 5 * 60_000, pending});
    pending.catch(() => { if (this.modelCache.get(provider)?.pending === pending) this.modelCache.delete(provider); });
    return pending;
  }
  /**
   * Tests a provider the way a pentest would use it: a short real request with a stand-in bash tool, then the final report asked
   * for as JSON (src/providers/connection-test.ts). Only providers that can run pentests can be tested. It sends made-up text only,
   * through the outbound gate as "connection-test": it is on the record, and strict offline mode refuses it for any provider but the
   * chosen one. Nothing is kept; the result is for the screen. A provider that is not set up throws a ProviderTestSetupError.
   */
  async testProvider(provider: ProviderRef, input: { model?: string; signal?: AbortSignal } = {}): Promise<ProviderTestResult> {
    if (this.closing) throw new Error("The scanner is shutting down.");
    if (!canTestProvider(provider)) throw new ProviderTestSetupError(NOT_TESTABLE);
    const settings = await this.getConfiguration();
    const label = providerLabel(provider, settings.customEndpoints ?? []);
    const endpoint = this.endpointForRef(provider, settings);
    if (isCustomRef(provider) && !endpoint) throw new ProviderTestSetupError("Set up the custom endpoint in Settings.");
    const key = this.keyForRef(provider, effectiveCredentials(await readCredentials(this.home))) ?? "";
    if (!key && endpoint?.auth !== "none") throw new ProviderTestSetupError(`Add the API key for ${label} in Settings.`);
    const model = input.model ?? await this.modelFor(provider, settings);
    this.requireModel(provider, model, settings);
    const gate = this.outbound.fetch("connection-test");
    const endpoints = settings.customEndpoints ?? [];
    const chosen = provider === settings.provider ? settings.reasoning : undefined;
    const effort = acceptedEffort(provider, model, chosen, endpoints);
    // The engine speaks the Responses API to OpenAI and Chat Completions to Morph; a custom endpoint says which it takes.
    const target = endpoint ? {provider, label, api: endpoint.api, baseUrl: endpoint.baseUrl, model, key, listsWindow: true}
      : provider === "morph" ? {provider, label, api: "chat_completions" as const, baseUrl: MORPH_BASE_URL, model, key, listsWindow: true}
      : {provider, label, api: "responses" as const, baseUrl: OPENAI_BASE_URL, model, key};
    return testConnection({...target, ...(effort ? {reasoningEffort: effort, chatEffort: chatEffortFields(provider, model, chosen, endpoints)} : {})}, {send: endpoint ? endpointRequest(endpoint, gate) : gate, ...(input.signal ? {signal: input.signal} : {})});
  }
  /**
   * The model pentests run on: the default provider when it can run them (OpenAI,
   * Morph or a custom endpoint), else the first of those that is connected.
   */
  private async pentestModel(choice?: {provider: string; name: string}): Promise<PentestModel> {
    const settings = await this.getConfiguration();
    const saved = await readCredentials(this.home);
    const credentials = effectiveCredentials(saved);
    const endpoints = settings.customEndpoints ?? [];
    const statuses = await this.connected(false, saved, endpoints);
    const ready = (ref: ProviderRef) => !!statuses.find(status => status.id === ref)?.ready;
    // Providers that can run pentests. Keys first: a signed-in program is taken only when it is the default or nothing else is connected.
    const canPentest = (ref: ProviderRef) => canRunPentests(ref);
    const candidates: ProviderRef[] = ["openai", "anthropic", "morph", ...endpoints.map(e => customRef(e.id)), "claude-code", "codex"];
    let provider: ProviderRef | undefined;
    let model: string | undefined;
    if (choice) {
      // A pentest's own model: used as chosen, never swapped for another behind the user's back.
      const ref = choice.provider as ProviderRef;
      const name = isCustomRef(ref) ? endpoints.find(e => e.id === customRefId(ref))?.name : ref === "openai" ? "OpenAI" : ref === "anthropic" ? "Anthropic" : ref === "morph" ? "Morph" : isCliProgram(ref) ? providerLabel(ref) : choice.provider;
      if (!canPentest(ref) || !candidates.includes(ref)) return {ok: false, detail: `This pentest runs on ${name ?? "a provider"}, which is no longer set up. Set it up again in Settings, or start a new pentest with another model.`};
      if (!ready(ref)) return {ok: false, detail: `This pentest runs on ${name}, which is not connected. Connect it in Settings.`};
      provider = ref;
      model = choice.name;
    } else {
      provider = canPentest(settings.provider) && ready(settings.provider) ? settings.provider : candidates.find(ready);
      if (!provider) return {ok: false, detail: "Pentests run on OpenAI, Anthropic, Morph, Claude Code, Codex or a custom OpenAI-compatible endpoint. Connect one in Settings."};
      model = settings.models?.[provider] ?? (provider === settings.provider ? settings.model : undefined) ?? await this.defaultModelFor(provider, settings);
    }
    if (!model) return {ok: false, detail: "Choose a model for the endpoint in Settings."};
    // The provider's own context window and compaction (Settings, Provider), or what it starts with when none was chosen:
    // Claude Code and Codex say what each of their models takes. A list that cannot be read never stops the run.
    const modelWindow = isCliProgram(provider) ? (await this.listModels(provider, false, settings).catch(() => [])).find(item => item.id === model)?.contextWindow : undefined;
    const context = runContext(provider, settings.providerContext, modelWindow);
    // A price the person entered, or one the provider publishes, goes to the engine with the run; the built-in list the engine reads itself.
    const price = await this.priceViewFor(settings, provider, model);
    const priced = (price.source === "entered" || price.source === "published") && price.prices
      ? {prices: price.prices, priceSource: price.source, ...(price.asOf ? {priceAsOf: price.asOf} : {})} : {};
    // The effort chosen in Settings goes with the provider it was chosen for, to the engine and so to every sub-agent.
    const effort = provider === settings.provider ? acceptedEffort(provider, model, settings.reasoning, endpoints) : undefined;
    const chosenEffort = effort ? {reasoningEffort: effort} : {};
    // Chat Completions services differ in the fields that carry it: the engine is handed them, from the one table.
    const chosenChatEffort = effort ? {...chosenEffort, chatEffort: chatEffortFields(provider, model, settings.reasoning, endpoints)} : {};
    if (isCliProgram(provider)) {
      // The person's own program answers on this computer (src/harnesses/pentest/cli-bridge.ts): no address and no key.
      // Codex keeps to its model's usual window unless told otherwise: a larger one chosen here is passed on to it.
      const wider = provider === "codex" && (context.windowTokens ?? 0) > (modelWindow ?? CLI_WINDOW_K * 1000) ? {programWindow: context.windowTokens} : {};
      return {ok: true, label: providerLabel(provider), ref: provider, model, api: "cli", program: provider, key: "", noAuth: true, reasoningEffort: effort ?? "high", context, ...wider};
    }
    if (provider === "openai") {
      // Opt-in for organizations approved for OpenAI's Daybreak program (e.g. daybreak_blue): an explicit
      // program fails for organizations without it, so it is never sent unless this is set.
      const program = process.env.OMNIWARRANT_OPENAI_CYBER_PROGRAM?.trim();
      const accessProgram = program && /^[a-z_]{1,40}$/.test(program) ? program : undefined;
      return {ok: true, label: "the OpenAI API", ref: provider, model, api: "responses", key: credentials.openai!, reasoningEffort: effort ?? "high", context, ...(accessProgram ? {accessProgram} : {}), ...priced};
    }
    if (provider === "anthropic") {
      // Claude on Anthropic's own API, spoken natively by the engine (engine/src/ph4/anthropic_compat.py): its thinking, its prompt cache and its
      // refusals come through. The target's data goes to Anthropic: the hand-over is recorded against api.anthropic.com, and strict offline
      // mode allows it only while Anthropic is the chosen provider.
      return {ok: true, label: providerLabel("anthropic"), ref: provider, model, api: "anthropic_messages", baseUrl: ANTHROPIC_BASE_URL, key: credentials.anthropic!, reasoningEffort: effort ?? "high", context, ...priced};
    }
    if (provider === "morph") {
      // Morph publishes its prices, so the spend limit applies to every Morph model.
      return {ok: true, label: "Morph", ref: provider, model, api: "chat_completions", baseUrl: MORPH_BASE_URL, key: credentials.morph!, context, ...chosenChatEffort, ...priced};
    }
    const endpoint = endpoints.find(e => e.id === customRefId(provider))!;
    return {
      ok: true, label: endpoint.name, ref: provider, model, api: endpoint.api, baseUrl: endpoint.baseUrl, key: credentials[customKeyName(endpoint.id)] ?? "", context,
      ...(endpoint.auth === "header" ? {authHeader: endpoint.header} : {}), ...(endpoint.auth === "none" ? {noAuth: true} : {}), ...(endpoint.api === "chat_completions" ? chosenChatEffort : chosenEffort), ...priced,
    };
  }
  /**
   * What a model costs and where the figure comes from: the price the person entered in Settings, else the one its provider
   * publishes (Morph), else OmniWarrant's built-in list by model name, else nothing. The signed-in command-line tools run on a
   * plan, so they have no price per token.
   */
  private async priceViewFor(settings: Pick<Settings, "modelPrices">, provider: ProviderRef, model: string, askProvider = true): Promise<PriceView> {
    if (provider === "codex" || provider === "claude-code") return {source: "unknown", warnings: []};
    const entered = findEnteredPrice(settings.modelPrices, provider, model);
    // Morph's list is read through the recorded gate (and cached), even when a price was entered: an entered price replaces it,
    // but the screen then says what it replaces. When the list cannot be read, the entered price still stands.
    const published = provider === "morph" && askProvider ? await this.morphPriceList().then(catalog => morphPrices(catalog, model)).catch(() => undefined) : undefined;
    const builtin = await this.pentests.builtinPrice(model);
    return resolvePrice({entered, published: published && priceNumbers(published), builtin});
  }
  /** The price of a model for the dashboard: its figures, whether they were entered, published or built in, and the date. */
  async modelPrice(provider: ProviderRef, model: string): Promise<PriceView> {
    return this.priceViewFor(await this.getConfiguration(), provider, model);
  }
  /**
   * The price behind the cost line of an Assistant answer: the one the person entered, else OmniWarrant's built-in list. It never
   * asks a provider for its price list, so a chat adds no connection of its own; a model with neither has an unknown cost.
   */
  private chatPrice(settings: Settings): Promise<PriceView> {
    return this.priceViewFor(settings, settings.provider, settings.model, false);
  }
  /**
   * The web search of a model's provider, or undefined: switched off, strict offline mode, or a provider with no search.
   * The switch is read again at each search, so turning it off stops the next one (src/providers/web-search.ts).
   */
  async webSearcher(model: { provider: string; model: string }): Promise<WebSearcher | undefined> {
    const on = async () => { const settings = await this.getConfiguration(); return settings.webSearch === true && settings.strictOffline !== true; };
    if (!searchesWeb(model.provider) || !(await on())) return undefined;
    const key = model.provider === "claude-code" ? undefined : effectiveCredentials(await readCredentials(this.home))[model.provider as "openai" | "anthropic"];
    const search = webSearcher({ provider: model.provider, model: model.model, ...(key ? { key } : {}),
      send: this.outbound.fetch("web-search", this.searchOptions.searchFetch), runner: this.outbound.cliRunner("web-search", this.searchOptions.searchRunner ?? runCli), accounts: this.accounts });
    return search && (async (words, signal) => {
      if (!(await on())) throw new Error("Web search is switched off.");
      return search(words, signal);
    });
  }
  /** Whether the hosted practice sites answer. Off unless the person turned the check on: nothing is then sent to them. */
  async practiceStatus(): Promise<PracticeStatusView> {
    const settings = await this.getConfiguration();
    if (settings.practiceLiveCheck !== true) return { enabled: false, sites: [] };
    if (settings.strictOffline === true) return { enabled: true, blocked: true, sites: [] };
    return { enabled: true, sites: await this.practiceSites() };
  }

  /** What strict offline mode allows right now: read from Settings at each connection, so a change applies at once, in any process. */
  private async outboundPolicy(): Promise<OutboundPolicy> {
    const settings = await this.getConfiguration();
    return { strict: settings.strictOffline === true, provider: providerHosts(settings.provider, settings.customEndpoints ?? []) };
  }
  /**
   * With strict offline mode on, a scan or a chat may only use the provider chosen in Settings. Refused here, with the reason,
   * before anything is sent; a refusal is recorded. With the mode off this does nothing.
   */
  private async allowProvider(settings: Pick<Settings, "provider" | "customEndpoints">): Promise<void> {
    const target = providerHosts(settings.provider, settings.customEndpoints ?? []);
    await this.outbound.require("model", target.cli
      ? { host: target.cli === "codex" ? "codex" : "claude", via: "cli", cli: target.cli }
      : { host: target.hosts[0] ?? target.label, via: "app" });
  }
  /** The record of connections and the choices around it, as the Privacy screen shows them. */
  async privacy(): Promise<PrivacyView> {
    const settings = await this.getConfiguration();
    const provider = providerHosts(settings.provider, settings.customEndpoints ?? []);
    const github = await this.github.status().then(status => status.connected, () => false);
    const receivers = await receiversView(this.home).catch(() => undefined);
    return {
      strictOffline: settings.strictOffline === true, provider, logPath: this.outbound.path,
      channels: privacyChannels({ provider, updateCheck: automaticChecksOn(settings.updateCheck), updatesConfigured: updatesConfigured(), fallback: !!settings.pentestFallback, github, practiceLiveCheck: settings.practiceLiveCheck === true, vulnLookups: settings.vulnLookups === true, webSearch: settings.webSearch === true,
        mailbox: !!(receivers?.mailbox.imap || receivers?.mailbox.trapUrl), callback: !!(receivers?.callback.lab || receivers?.callback.own), tunnel: !!receivers?.callback.tunnel,
        // A servers file that cannot be read says so where the servers are listed; here it only means none is used.
        mcp: (await this.mcp.enabled().catch(() => [])).length > 0, mcpAccess: settings.mcpAccess === true }),
      ...await this.outbound.log(),
    };
  }
  /** What each connected provider says is left of the account (src/core/quota.ts). Only asked when the person asks. */
  async quota(provider?: ProviderRef): Promise<ProviderQuota[]> {
    if (this.closing) throw new Error("The scanner is shutting down.");
    return readQuotas({
      outbound: this.outbound, settings: () => this.getConfiguration(),
      credentials: async () => effectiveCredentials(await readCredentials(this.home)), ...this.quotaOptions,
    }, provider);
  }
  listChats() { return this.chats.list(); }
  getChat(id: string) { return this.chats.get(id); }
  createChat(input: ChatAsk) { return this.chats.create(input); }
  sendChatMessage(id: string, input: ChatAsk) { return this.chats.send(id, input); }
  decideChatAction(id: string, actionId: string, input: unknown) { return this.chats.decide(id, actionId, input); }
  /** What an AI app connected by MCP is offered, and one call of it (src/core/external-access.ts). */
  externalTools() { return this.external.tools(); }
  externalCall(input: ExternalCall, signal?: AbortSignal) { return this.external.call(input, signal); }
  stopChat(id: string) { return this.chats.stop(id); }
  deleteChat(id: string) { return this.chats.remove(id); }
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operations.then(operation, operation);
    this.operations = next.catch(() => {});
    return next;
  }
  async getConfiguration(): Promise<Settings> {
    let persisted: unknown = {};
    try {
      await regularDirectory(this.home);
      const text = await readRegular(join(this.home, "settings.json"), SETTINGS_FILE_MAX_BYTES);
      try { persisted = JSON.parse(text); }
      catch { throw new Error(invalidSettings(this.home)); }
    }
    catch (error) {
      if (isOverLimit(error)) throw new Error(oversizedSettings(this.home));
      if (!isMissing(error)) throw error;
    }
    const reasoning = reasoningEfforts.find(value => value === process.env.OPENAI_REASONING_EFFORT);
    if (!persisted || typeof persisted !== "object" || Array.isArray(persisted)) throw new Error(invalidSettings(this.home));
    const raw: Record<string, unknown> = {...persisted};
    // The file's own data version is not a setting: it is read by the data migrations (src/core/migrations.ts).
    delete raw.schemaVersion;
    // An early build had one custom endpoint: a `custom` block, provider `custom`, and its model under `custom`.
    const legacyCustom = raw.custom as { name?: string; baseUrl?: string; api?: string; auth?: string; header?: string } | undefined;
    delete raw.custom;
    const legacyRef = `custom:${LEGACY_CUSTOM_ID}`;
    // Checked once: an early endpoint that no longer parses is left out instead of failing every attempt below.
    const legacyEndpoint = customEndpointSchema.safeParse({ id: LEGACY_CUSTOM_ID, name: legacyCustom?.name, baseUrl: legacyCustom?.baseUrl, api: legacyCustom?.api === "responses" ? "responses" : "chat_completions", auth: ["bearer", "header", "none"].includes(legacyCustom?.auth ?? "") ? legacyCustom?.auth : "bearer", header: legacyCustom?.header ?? "" }).data;
    // Without a usable endpoint the old provider cannot be carried over; it is then left out like any other it does not know.
    if (raw.provider === "custom" && legacyEndpoint) raw.provider = legacyRef;
    if (raw.models && typeof raw.models === "object" && !Array.isArray(raw.models) && "custom" in raw.models) {
      const { custom, ...rest } = raw.models as Record<string, unknown>;
      raw.models = {[legacyRef]: custom, ...rest};
    }
    // One saved endpoint that does not fit (its address holds a login, a key or a query, or would send a key over plain http) is left out
    // on its own: the endpoints beside it are kept. The file is rewritten without it the next time settings are saved.
    if (Array.isArray(raw.customEndpoints)) {
      const usable = raw.customEndpoints.filter(entry => customEndpointSchema.safeParse(entry).success);
      if (usable.length !== raw.customEndpoints.length) {
        this.warnLeftOutEndpoints(raw.customEndpoints.length - usable.length);
        raw.customEndpoints = usable;
      }
    }
    // A settings file from another version can hold a setting this one does not know, or a value outside
    // today's limits. Each setting is read on its own: one that does not fit is left out and its default
    // used, so an old file never stops OmniWarrant from starting.
    const saved: z.infer<typeof settingsPatchSchema> = {};
    const ignored: string[] = [];
    const fields = settingsPatchSchema.shape as Record<string, z.ZodType>;
    for (const [key, value] of Object.entries(raw)) {
      if (RETIRED_SETTINGS.has(key)) continue;
      const parsed = fields[key]?.safeParse(value);
      if (parsed?.success) (saved as Record<string, unknown>)[key] = parsed.data;
      else ignored.push(key);
    }
    if (ignored.length) this.warnIgnoredSettings(ignored);
    // A model was saved for its provider. When that provider cannot be loaded, the model goes with it
    // instead of being handed to the default provider.
    if (ignored.includes("provider")) delete saved.model;
    // Settings saved before the scan limits existed carry the old default of 4 agents, written by
    // OmniWarrant rather than chosen: they move to the new ceiling.
    if (saved.maxScanUsd === undefined && saved.workers === 4) saved.workers = 32;
    const build = (from: z.infer<typeof settingsPatchSchema>) => {
      const provider: ProviderRef = from.provider ?? "openai";
      const defaults: Settings = {vulnLookups: true, webSearch: true, provider, model: isCustomRef(provider) ? "" : defaultModel(provider), workers: 32, maxScanUsd: DEFAULT_SCAN_USD, steps: 20, context: "", port: 6969, reasoning: provider === "openai" ? reasoning : undefined};
      const merged = {...defaults, ...from};
      // Older settings had one model; it belongs to the saved provider.
      const models = {[merged.provider]: merged.model, ...merged.models};
      // The early single `custom` endpoint becomes the first saved endpoint.
      const customEndpoints = merged.customEndpoints ?? (legacyEndpoint ? [legacyEndpoint] : undefined);
      return settingsSchema.safeParse({...merged, models, model: models[merged.provider] ?? merged.model, reasoning: merged.reasoning ?? undefined, customEndpoints});
    };
    const settings = build(saved);
    if (settings.success) return settings.data;
    // What was saved does not fit together (a custom provider with no model, an endpoint that no longer
    // parses): keep the plain settings and return to the default provider.
    const { provider: _provider, model: _model, models: _models, customEndpoints: _endpoints, ...plain } = saved;
    this.warnIgnoredSettings(["provider"]);
    const fallback = build(plain);
    if (fallback.success) return fallback.data;
    // Nothing saved could be used; the defaults always can.
    return settingsSchema.parse({provider: "openai", model: defaultModel("openai"), models: {openai: defaultModel("openai")}, workers: 32, maxScanUsd: DEFAULT_SCAN_USD, steps: 20, context: "", port: 6969});
  }
  /** Says once how many saved custom endpoints were left out. Only the count is printed: an address or a name may hold what must not be shown. */
  private warnLeftOutEndpoints(count: number): void {
    const key = `endpoints:${count}`;
    if (this.warnedSettings.has(key)) return;
    this.warnedSettings.add(key);
    console.error(`OmniWarrant left out ${count} saved custom endpoint${count === 1 ? "" : "s"} it cannot use as saved (for example an address that holds a user name, a key or a query, or a key that would go over plain http). Add ${count === 1 ? "it" : "them"} again in Settings.`);
  }
  private warnedSettings = new Set<string>();
  /** Says once which saved settings were left out; the file itself is not changed until settings are next saved. */
  private warnIgnoredSettings(keys: string[]): void {
    const fresh = keys.filter(key => !this.warnedSettings.has(key));
    if (!fresh.length) return;
    for (const key of fresh) this.warnedSettings.add(key);
    // Only OmniWarrant's own setting names are printed. A name it does not know is the file's content, so it is counted, not shown.
    const known = fresh.filter(key => key in settingsPatchSchema.shape);
    const unknown = fresh.length - known.length;
    const parts = [...(known.length ? [`could not use the saved ${known.join(", ")} and used the default`] : []), ...(unknown ? [`left out ${unknown} saved setting${unknown === 1 ? "" : "s"} this version does not have`] : [])];
    console.error(`OmniWarrant ${parts.join(", and ")}. Check Settings.`);
  }
  async getSettings(): Promise<SettingsView> { return this.settingsView(await this.getConfiguration()); }
  async updateSettings(patch: z.infer<typeof settingsPatchSchema>): Promise<SettingsView> {
    const valid = settingsPatchSchema.parse(patch);
    await privateDirectory(this.home);
    // Two saves that arrive together (two tabs) take turns: each reads what is saved inside the lock, so both changes land.
    return whileLocked(join(this.home, "settings.lock"), async () => {
      const current = await this.getConfiguration();
      const switched = valid.provider !== undefined && valid.provider !== current.provider;
      const provider = valid.provider ?? current.provider;
      const models = {...current.models, ...valid.models};
      // The default provider's model is `model`; each provider keeps its own in `models`.
      const customEndpoints = valid.customEndpoints ?? current.customEndpoints ?? [];
      const model = valid.model ?? models[provider] ?? (switched ? await this.defaultModelFor(provider, {...current, customEndpoints}) : current.model);
      this.requireModel(provider, model, {customEndpoints});
      models[provider] = model;
      // OmniWarrant dates each entered price that changed (never the caller), and a removed endpoint takes its prices with it.
      const stamped = valid.modelPrices !== undefined ? stampPrices(current.modelPrices, valid.modelPrices, new Date().toISOString()) : current.modelPrices;
      const modelPrices = stamped && pruneOrphanPrices(stamped, customEndpoints);
      // A custom endpoint that was removed takes its context choices with it, so nothing is left for an id that is gone.
      const providerContext = pruneProviderContexts(valid.providerContext ?? current.providerContext, customEndpoints.map(endpoint => endpoint.id));
      const merged = {...current, ...(switched ? {reasoning: undefined} : {}), ...valid, provider, model, models, customEndpoints, ...(modelPrices ? {modelPrices} : {}), ...(providerContext ? {providerContext} : {})};
      // A fallback on a custom endpoint that was removed goes with it, so that no pentest starts with a provider that is gone.
      const fallbackRef = merged.pentestFallback?.provider;
      if (fallbackRef && isCustomRef(fallbackRef) && !customEndpoints.some(endpoint => customRef(endpoint.id) === fallbackRef)) merged.pentestFallback = null;
      // A changed set of endpoints re-lists their models.
      if (valid.customEndpoints !== undefined) for (const [key] of this.modelCache) if (isCustomRef(key)) this.modelCache.delete(key);
      // Strict offline mode, or a different default provider, changes which lists may be asked for.
      if (valid.strictOffline !== undefined || switched) this.modelCache.clear();
      const settings = settingsSchema.parse({...merged, reasoning: merged.reasoning ?? undefined});
      // What cannot be read back is not saved: the schema's limits add up to more than the file may hold (control characters are six bytes each).
      const text = `${JSON.stringify(stamp({...settings, reasoning: settings.reasoning ?? null}), null, 2)}\n`;
      if (Buffer.byteLength(text) > SETTINGS_FILE_MAX_BYTES) throw new Error(`These settings are too large to be saved: the file would hold ${Math.ceil(Buffer.byteLength(text) / 1024)} KiB and the most is ${SETTINGS_FILE_MAX_BYTES / 1024} KiB. Shorten the context text, or remove saved endpoints or prices, and save again.`);
      await atomicText(join(this.home, "settings.json"), text, { durable: true });
      return this.settingsView(settings);
    });
  }
  /** What the engine's circuit breaker said of each provider in the last run that used it, for the badges in Settings (src/core/provider-health.ts). */
  async providerHealth(): Promise<ProviderHealthMap> {
    return readProviderHealthFile(this.home).catch(() => ({}));
  }
  private async settingsView(settings: Settings): Promise<SettingsView> {
    const credentials = await readCredentials(this.home);
    const effective = effectiveCredentials(credentials);
    const apiKeyConfigured = (settings.provider === "openai" || settings.provider === "anthropic" || settings.provider === "morph") && !!effective[settings.provider];
    // What Settings says about encryption never stops Settings from opening: a folder whose marker cannot be read shows no secrets line.
    const secrets = await secretsView(this.home).catch(() => undefined);
    return {...settings, home: this.home, apiKeyConfigured, providers: await providerStatuses(false, credentials, settings.customEndpoints ?? [], this.accounts), data: await dataVersionView(this.home), ...(secrets ? {secrets} : {})};
  }
  /** Turns encryption of the saved secrets on, from Settings. Turning it off or changing the key is `omniwarrant secrets`: it is not offered over the dashboard's API. */
  async enableSecrets(): Promise<{ settings: SettingsView; change: SecretsChange }> {
    const change = await enableSecrets(this.home);
    return { settings: await this.getSettings(), change };
  }
  /** What Settings > Tools shows. Whether a key is saved, never the key. */
  /** Whether the image of each optional code analysis tool is here (Settings > Tools). */
  async analysers(): Promise<CodeToolsResponse> {
    return { analysers: await this.codeTools.states() };
  }
  /** Builds one tool's image: only ever on the person's request. */
  async buildAnalyser(tool: CodeTool): Promise<CodeToolsResponse> {
    await this.codeTools.build(tool);
    return this.analysers();
  }
  async toolsView(): Promise<ToolsView> {
    return { nvdKey: !!(await readToolSecret(this.home, "nvd")) };
  }
  /** The mailbox and callback settings of Settings > Tools, without the password or the token. */
  async receiversView(): Promise<ReceiversView> {
    return receiversView(this.home);
  }

  async saveReceiver(kind: "mailbox" | "callback", patch: ReceiverPatch): Promise<ReceiversView> {
    return saveReceiver(this.home, kind, patch);
  }

  /** What a temporary callback address needs on this computer, for the confirmation before its download. */
  async tunnelProgram(): Promise<TunnelProgramResponse> {
    return { program: await tunnelProgram(this.home) };
  }
  /** Switches the temporary address on: only on the person's confirmation of the file, downloaded then if it is not here. */
  async enableTunnel(file: string): Promise<ReceiversView> {
    return enableTunnel(this.home, file, this.outbound.fetch("tunnel-download"));
  }

  async saveNvdKey(key: string): Promise<ToolsView> {
    await saveToolSecret(this.home, "nvd", key);
    return this.toolsView();
  }
  async removeNvdKey(): Promise<ToolsView> {
    await removeToolSecret(this.home, "nvd");
    return this.toolsView();
  }
  /**
   * Checks a key before it is saved by listing the provider's models with it.
   * Only a key the provider refuses fails (KeyRejectedError); a provider that
   * cannot be reached or cannot list models is not proof the key is bad.
   */
  async verifyCredential(provider: CredentialProvider, key: string): Promise<void> {
    const endpoint = this.endpointForRef(provider as ProviderRef, await this.getConfiguration());
    if (isCustomRef(provider) && (!endpoint || endpoint.auth === "none")) return;
    const request = this.outbound.fetch("key-check");
    try { await this.modelLister(provider as ProviderRef, {key, endpoint, request}); }
    catch (failure) { if (failure instanceof KeyRejectedError) throw failure; }
    // A public model list (OpenRouter) says nothing about the key: check it where the provider can.
    if (endpoint && this.checkEndpointKey) await this.checkEndpointKey(endpoint, key, request).catch(failure => { if (!isOutboundRefusal(failure)) throw failure; });
  }
  async configureCredential(provider: CredentialProvider, key: string): Promise<SettingsView> {
    await saveCredential(this.home, provider, key);
    this.modelCache.delete(provider);
    return this.getSettings();
  }
  async removeCredential(provider: CredentialProvider): Promise<SettingsView> {
    await deleteSavedCredential(this.home, provider);
    this.modelCache.delete(provider);
    return this.getSettings();
  }
  /** Who the signed-in command-line providers are, for Settings only: returned as read, never written or logged. */
  /** Saves a file the Assistant made in the workspace's exports folder, never over an earlier one, and returns its full path. */
  private async writeExport(name: string, body: string | Uint8Array): Promise<string> {
    const folder = join(this.home, "exports");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const safe = basename(name), dot = safe.lastIndexOf("."), stem = dot > 0 ? safe.slice(0, dot) : safe, ending = dot > 0 ? safe.slice(dot) : "";
    for (let copy = 1; ; copy++) {
      const path = join(folder, copy === 1 ? safe : `${stem}-${copy}${ending}`);
      try {
        await writeFile(path, body, { mode: 0o600, flag: "wx" });
        return path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST" || copy >= 100) throw error;
      }
    }
  }

  subscriptionView(stored = false) { return stored ? this.subscriptions.stored() : this.subscriptions.view(); }
  subscriptionAction(id: SubscriptionId, input: SubscriptionActionInput) { return this.subscriptions.act(id, input); }
  async providerAccounts() {
    return subscriptionAccounts({ codex: this.outbound.cliRunner("account-check", runCli) });
  }
  async refreshProviders() {
    return providerStatuses(true, await readCredentials(this.home), (await this.getConfiguration()).customEndpoints ?? [], this.accounts);
  }
  private async visible(report: Report, store: Store): Promise<Report> {
    const local = this.active.get(report.id);
    if (local) return structuredClone(local.report);
    if (report.state === "running" && !(await store.isRunning(report.id))) {
      return {...report, state: "cancelled", phase: "Scan interrupted", error: "The scan process stopped. Resume to retry unfinished work."};
    }
    return report;
  }
  async listScans(root?: string): Promise<Report[]> {
    const stores = root ? [new Store(await realpath(root), this.home)] : await projectStores(this.home);
    const groups = await Promise.all(stores.map(async store => Promise.all((await store.history()).map(report => this.visible(report, store)))));
    return groups.flat().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  async getScan(id: string): Promise<Report> {
    const active = this.active.get(id);
    if (active) return structuredClone(active.report);
    const report = (await this.listScans()).find(scan => scan.id === id);
    if (!report) throw new Error(`Scan ${id} not found.`);
    return report;
  }
  async listFindings(root?: string): Promise<FindingRecord[]> {
    const latest = new Map<string, Report>();
    const reports = await this.listScans(root);
    // Running scans are excluded: the council can still reject their candidates.
    // Keep the previous finished findings visible until a new scan completes.
    const settled = reports.filter(report => report.state !== "running");
    for (const report of settled) if (!latest.has(report.root) && (report.state === "complete" || report.findings.length > 0)) latest.set(report.root, report);
    for (const report of settled) if (!latest.has(report.root)) latest.set(report.root, report);
    const groups = await Promise.all([...latest.values()].map(async report => {
      const store = new Store(report.root, this.home), triage = await store.triage(), live = await readLiveChecks(store);
      return report.findings.map(finding => ({...finding, ...triageState(finding, triage), ...liveOf(live, finding.id), key: `${report.id}:${finding.id}`, scanId: report.id, project: report.project, root: report.root, cweInfo: cweInfo(finding.cwe, finding.cweClaimed)}));
    }));
    return groups.flat();
  }
  async listScanFindings(scanId: string): Promise<FindingRecord[]> {
    const report = await this.getScan(scanId);
    const store = new Store(report.root, this.home), triage = await store.triage(), live = await readLiveChecks(store);
    return report.findings.map(finding => ({...finding, ...triageState(finding, triage), ...liveOf(live, finding.id), key: `${report.id}:${finding.id}`, scanId: report.id, project: report.project, root: report.root, cweInfo: cweInfo(finding.cwe, finding.cweClaimed)}));
  }
  async getFinding(scanId: string, findingId: string): Promise<FindingRecord> {
    const report = await this.getScan(scanId), finding = report.findings.find(item => item.id === findingId)
      ?? report.findings.flatMap(item => item.duplicateReports ?? []).find(item => item.id === findingId);
    if (!finding) throw new Error(`Finding ${findingId} not found.`);
    const store = new Store(report.root, this.home), triage = await store.triage(), live = await readLiveChecks(store);
    return {...finding, ...triageState(finding, triage), ...liveOf(live, finding.id), key: `${scanId}:${findingId}`, scanId, project: report.project, root: report.root, cweInfo: cweInfo(finding.cwe, finding.cweClaimed)};
  }
  async updateFinding(scanId: string, findingId: string, patch: TriagePatch): Promise<FindingRecord> {
    const valid = triagePatchSchema.parse(patch), report = await this.getScan(scanId);
    const finding = report.findings.find(item => item.id === findingId)
      ?? report.findings.flatMap(item => item.duplicateReports ?? []).find(item => item.id === findingId);
    if (!finding) throw new Error(`Finding ${findingId} not found.`);
    const store = new Store(report.root, this.home), triage = await store.update([findingId], valid, { [findingId]: finding.severity });
    return {...finding, ...triageState(finding, triage), ...liveOf(await readLiveChecks(store), finding.id), key: `${scanId}:${findingId}`, scanId, project: report.project, root: report.root, cweInfo: cweInfo(finding.cwe, finding.cweClaimed)};
  }
  /**
   * One change of status, reason or disclosure state for many findings, code scans and pentests alike (a key is `scan:finding`
   * or `pentest:run:finding`). Every finding is looked up before anything is written, so a key that names nothing changes
   * nothing; each project's triage and each pentest's triage is then written once. Returns the findings as they are now.
   */
  async updateFindings(request: BulkTriagePatch): Promise<(FindingRecord | PentestFindingRecord)[]> {
    const { keys, ...change } = bulkTriagePatchSchema.parse(request);
    const unique = [...new Set(keys)];
    const code = unique.filter(key => !isPentestKey(key)), pentest = unique.filter(isPentestKey);
    const commits = [await this.planFindingUpdates(code, change), await this.pentests.planFindingUpdates(pentest, change)];
    const updated = new Map<string, FindingRecord | PentestFindingRecord>();
    for (const commit of commits) for (const finding of await commit()) updated.set(finding.key, finding);
    return unique.map(key => updated.get(key)!);
  }
  private async planFindingUpdates(keys: readonly string[], change: TriagePatch): Promise<() => Promise<FindingRecord[]>> {
    const wanted = keys.map(key => {
      const [scanId, findingId, ...rest] = key.split(":");
      if (!scanId || !findingId || rest.length) throw new Error("Invalid finding key: use scan-id:finding-id.");
      return { scanId, findingId };
    });
    const reports = new Map<string, Report>();
    for (const scanId of new Set(wanted.map(item => item.scanId))) reports.set(scanId, await this.getScan(scanId));
    const located = wanted.map(({ scanId, findingId }) => {
      const report = reports.get(scanId)!;
      const finding = report.findings.find(item => item.id === findingId) ?? report.findings.flatMap(item => item.duplicateReports ?? []).find(item => item.id === findingId);
      if (!finding) throw new Error(`Finding ${findingId} not found.`);
      return { report, finding };
    });
    return async () => {
      const ids = new Map<string, string[]>();
      for (const { report, finding } of located) ids.set(report.root, [...(ids.get(report.root) ?? []), finding.id]);
      const triage = new Map<string, TriageMap>(), live = new Map<string, Awaited<ReturnType<typeof readLiveChecks>>>();
      for (const [root, list] of ids) {
        const store = new Store(root, this.home);
        triage.set(root, await store.update(list, change));
        live.set(root, await readLiveChecks(store));
      }
      return located.map(({ report, finding }) => ({...finding, ...triageState(finding, triage.get(report.root)!), ...liveOf(live.get(report.root)!, finding.id), key: `${report.id}:${finding.id}`, scanId: report.id, project: report.project, root: report.root, cweInfo: cweInfo(finding.cwe, finding.cweClaimed)}));
    };
  }
  /** `audit` is recorded with a scan of a public repository (auditPublicRepository): the link it came from. */
  async startScan(input: StartScanInput, audit?: Report["audit"]): Promise<Report> {
    const valid = startScanSchema.parse(input);
    return this.exclusive(() => this.startingWork(async () => {
      if (this.closing) throw new Error("The scanner is shutting down.");
      const root = await realpath(resolve(valid.path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new Error(`No folder at ${valid.path}.`);
        if (error.code === "EACCES" || error.code === "EPERM") throw new Error(`OmniWarrant can't read ${valid.path}.`);
        throw error;
      });
      if (!(await stat(root)).isDirectory()) throw new Error("Scan path must be a directory.");
      const current = await this.getConfiguration();
      const switched = valid.provider !== undefined && valid.provider !== current.provider;
      const merged = {...current, ...(switched ? {model: await this.modelFor(valid.provider!, current), reasoning: undefined} : {}), ...valid};
      this.requireModel(merged.provider, merged.model, merged);
      const settings = settingsSchema.parse({...merged, reasoning: merged.reasoning ?? undefined});
      await this.allowProvider(settings);
      const credentials = await readCredentials(this.home);
      if (this.checkProvider) await requireProvider(settings.provider, credentials, settings.customEndpoints ?? [], this.accounts);
      const client = this.clientFactory(settings, effectiveCredentials(credentials));
      const report = newReport(root, settings.model);
      report.provider = settings.provider;
      if (audit) report.audit = audit;
      initializeExecution(report, settings);
      await new Store(root, this.home).save(report);
      this.launch(report, settings, client, await this.scanLimits(settings));
      return structuredClone(report);
    }));
  }
  /** Downloads one of the person's GitHub repositories and scans it, as any folder, with the provider chosen in Settings. */
  async analyzeRepository(repository: string): Promise<Report> {
    await this.readyToScan();
    const { path } = await this.github.download(repository, folder => this.scanning(folder));
    return this.startScan({ path });
  }
  /** Scans a public repository named by a link, which is kept with the scan. Only the code is read: nothing is ever tested online. */
  async auditPublicRepository(input: unknown): Promise<Report> {
    const request = publicAuditSchema.safeParse(input);
    if (!request.success) throw new GitHubError(400, GITHUB_MESSAGES.badLink);
    await this.readyToScan();
    const { path, link } = await this.github.downloadPublic(request.data.link, folder => this.scanning(folder));
    return this.startScan({ path }, { link });
  }
  /** Asked before anything is downloaded: with no AI ready there would be nothing to scan it with. */
  private async readyToScan(): Promise<void> {
    await this.backups.refuseNewWork();
    const settings = await this.getConfiguration();
    if (this.checkProvider) await requireProvider(settings.provider, await readCredentials(this.home), settings.customEndpoints ?? [], this.accounts);
  }
  /** Whether a scan, in this process or another, is reading `root`. */
  private async scanning(root: string): Promise<boolean> {
    if ([...this.active.values()].some(entry => entry.report.root === root)) return true;
    const store = new Store(root, this.home);
    for (const report of await store.history()) if (report.state === "running" && await store.isRunning(report.id)) return true;
    return false;
  }
  async resumeScan(id: string, options: {steps?: number} = {}): Promise<Report> {
    const valid = z.object({steps: z.number().int().min(1).max(30).optional()}).strict().parse(options);
    return this.exclusive(() => this.startingWork(async () => {
      if (this.closing) throw new Error("The scanner is shutting down.");
      if (this.active.has(id)) throw new Error("This scan is already running.");
      const report = await this.getScan(id), store = new Store(report.root, this.home);
      if (await store.isRunning(id)) throw new Error("This scan is running in another process.");
      if (report.state === "complete") throw new Error("This scan is already complete. Start a new scan to review changes.");
      if (!report.execution || report.execution.planVersion !== 2) throw new Error("This scan has no resumable checkpoint. Start a new scan.");
      const settings = settingsSchema.parse({...await this.getConfiguration(), ...report.execution, provider: report.provider ?? "openai", model: report.model, reasoning: report.execution.reasoning, steps: valid.steps ?? report.execution.steps});
      await this.allowProvider(settings);
      const credentials = await readCredentials(this.home);
      if (this.checkProvider) await requireProvider(settings.provider, credentials, settings.customEndpoints ?? [], this.accounts);
      const client = this.clientFactory(settings, effectiveCredentials(credentials));
      report.execution.steps = settings.steps;
      report.state = "running"; report.phase = "Resuming scan"; report.finishedAt = undefined; report.error = undefined; report.paused = undefined;
      this.launch(report, settings, client, await this.scanLimits(settings));
      return structuredClone(report);
    }));
  }
  /**
   * The ceilings a scan runs under: Codex and Claude Code run a program per agent, so they
   * get at most 8 at once; the spend limit applies where the model's prices are known.
   */
  private async scanLimits(settings: Settings): Promise<ScanLimits> {
    const cli = settings.provider === "codex" || settings.provider === "claude-code";
    // The price the person entered for this model, else Morph's published one, else the built-in list.
    const prices: ScanLimits["prices"] = cli ? undefined : (await this.priceViewFor(settings, settings.provider, settings.model)).prices;
    return {...(cli ? {maxConcurrent: 8} : {}), spendUsd: settings.maxScanUsd ?? DEFAULT_SCAN_USD, ...(prices ? {prices} : {})};
  }
  private launch(report: Report, settings: Settings, client: AgentClient, limits: ScanLimits = {}): void {
    const abort = new AbortController(), control = new ScanControl();
    const store = new Store(report.root, this.home);
    const entry: ActiveScan = {report, abort, control, done: Promise.resolve(report)};
    this.active.set(report.id, entry);
    const lookup = settings.vulnLookups === true ? (input: Record<string, unknown>, signal: AbortSignal) => this.intel.lookup(input, { signal }) : undefined;
    const packages = settings.vulnLookups === true ? (list: PackageVersion[], signal: AbortSignal) => this.intel.packages(list, { signal }) : undefined;
    const tools = { static: settings.staticAnalysis === true, binaries: settings.binaryAnalysis === true };
    const analyse = tools.static || tools.binaries ? (project: Project, signal: AbortSignal) => this.codeTools.run(project, tools, signal) : undefined;
    entry.done = scan({report, store, client, signal: abort.signal, control, ...settings, limits, ...(lookup ? { lookup } : {}), ...(packages ? { packages } : {}), ...(analyse ? { analyse } : {}), onChange() {}})
      .catch(error => {
        // Lock acquisition can fail before the scanner's own error handler. Never overwrite another owner's report.
        report.state = "failed"; report.phase = "Scan could not start";
        report.error = error instanceof Error ? error.message : "Scan failed.";
        throw error;
      })
      .finally(() => { this.active.delete(report.id); });
    // Background failures are observed even when a dashboard caller does not await the scan.
    void entry.done.catch(() => {});
  }
  async waitForScan(id: string): Promise<Report> {
    const active = this.active.get(id);
    return active ? structuredClone(await active.done) : this.getScan(id);
  }
  async cancelScan(id: string): Promise<Report> {
    const active = this.active.get(id);
    if (!active) {
      const report = await this.getScan(id);
      if (report.state === "running") throw new Error("This scan belongs to another process. Stop it from its original terminal.");
      throw new Error("This scan is not running.");
    }
    active.abort.abort(new Error("Scan cancelled by the user."));
    return structuredClone(await active.done);
  }
  async shutdown(): Promise<void> {
    this.closing = true;
    this.github.shutdown();
    // First, so that its run is cancelled and its challenge's containers are removed before anything else closes.
    await this.bench.shutdown();
    await this.operations;
    const entries = [...this.active.values()];
    for (const entry of entries) entry.abort.abort(new Error("Scanner shutting down."));
    await Promise.allSettled([...entries.map(entry => entry.done), this.chats.shutdown(), this.pentests.shutdown()]);
    // The last connections are on the record before the process ends.
    await this.outbound.flush();
  }
}
