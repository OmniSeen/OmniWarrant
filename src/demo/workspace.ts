import type { ProviderRef, ProviderStatus, ProviderModel } from "../shared/providers";
import { providerIds } from "../shared/providers";
import type { PrivacyView } from "../shared/privacy";
import { privacyChannels } from "../shared/privacy";
import { providerHosts } from "../shared/outbound";
import type { Client, LibraryResponse, Scope } from "../shared/scope-library";
import type { SettingsView } from "../shared/contracts";
import type { Chat, ChatSummary } from "../shared/chat";
import type { PentestRunActivity, PentestRunDetail } from "../shared/pentest";
import type { PentestRunUsage } from "../shared/usage";
import { overviewOf } from "../shared/usage";
import type { RunRecordView } from "../shared/authorization-record";
import { DemoRefusal, DemoUnavailable } from "../shared/demo";
import type { DashboardPentests, DashboardWorkspace } from "../server/index";
import type { DashboardLibrary } from "../server/scope-library";
import { demoBenchState } from "./bench";
import {
  DEMO_CLIENT, DEMO_ENGAGEMENTS, DEMO_RUN, DEMO_RUNS, DEMO_SCOPE, DEMO_SETUP, demoPentestFindings, demoRunActivity, demoRunDetail, demoRunReport, demoSummaries,
} from "./pentests";
import { DEMO_MODEL, DEMO_SCANS, demoFindingRecords } from "./scans";

/**
 * The workspace of the demonstration: the object the dashboard's server reads when it is started with `demo: true` (src/shared/demo.ts).
 *
 * It holds made-up data in memory and nothing else. It reads no file, opens no connection, starts no scan, no run and no container, and has no
 * key: every method that would change, start or send something throws DemoRefusal, which the server answers as a refusal. The server refuses
 * those requests before they get here; this is the second lock, so a route added later cannot reach something real by mistake.
 */

const refuse = async (): Promise<never> => { throw new DemoRefusal(); };
const missing = async (): Promise<never> => { throw new DemoUnavailable(); };
const notFound = (what: string): never => { throw new Error(`${what} not found.`); };

const STATUS_DETAIL = "Demonstration: no model provider is connected.";
const providers = (): ProviderStatus[] => providerIds.map(id => ({ id, ready: false, detail: STATUS_DETAIL }));

export const DEMO_HOME = "(demonstration: nothing is stored)";

function settings(): SettingsView {
  return {
    provider: "anthropic", model: DEMO_MODEL, workers: 4, steps: 15, context: "", port: 6969,
    onboarding: { done: true }, updateCheck: false, strictOffline: false,
    home: DEMO_HOME, apiKeyConfigured: false, providers: providers(),
  };
}

function privacy(): PrivacyView {
  const provider = providerHosts("anthropic");
  return {
    strictOffline: false, provider, logPath: "(demonstration: no record is kept)",
    channels: privacyChannels({ provider, updateCheck: false, updatesConfigured: false }),
    totals: [], recent: [], trimmed: false,
  };
}

const client: Client = { id: DEMO_CLIENT, name: "Demonstration client", notes: "A made-up client.", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z" };
const savedScope: Scope = {
  id: DEMO_SCOPE, name: "Demo shop (made up)", clientId: DEMO_CLIENT, authorizedBy: "A made-up person (demonstration)", authorizedOn: "2026-12-01", validUntil: null,
  reference: "DEMO-0001", proof: "Nothing: this scope was made up for the demonstration and authorizes nothing.",
  include: ["shop.demo.invalid", "api.shop.demo.invalid"], exclude: ["admin.shop.demo.invalid"], notes: "", createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z",
};
const library: LibraryResponse = { clients: [client], scopes: [savedScope] };

const scopes: DashboardLibrary = {
  list: async () => structuredClone(library),
  clients: async () => structuredClone(library.clients),
  createClient: refuse, updateClient: refuse, removeClient: refuse, createScope: refuse, updateScope: refuse, removeScope: refuse,
};

/** One conversation, so that the Assistant's page is not empty. The answer says in its first words that no model wrote it. */
const chat: Chat = {
  version: 1, id: "demo-chat", title: "What did the last scan of shop-api find? (demonstration)", createdAt: "2026-12-20T11:00:00.000Z", updatedAt: "2026-12-20T11:00:30.000Z",
  messages: [
    { id: "demo-message-1", role: "user", content: "What did the last scan of shop-api find?", at: "2026-12-20T11:00:00.000Z", root: "/demonstration/shop-api" },
    {
      id: "demo-message-2", role: "assistant", state: "complete", at: "2026-12-20T11:00:10.000Z", finishedAt: "2026-12-20T11:00:30.000Z", provider: "anthropic", model: DEMO_MODEL,
      steps: ["Read the findings of the scan (made up)"],
      content: "**Demonstration answer.** No model was asked: this text was written for the demonstration.\n\nThe made-up scan of `shop-api` lists five findings. The most serious is a critical one: the order search builds its SQL from the search text. Two are high (an invoice route that does not check the owner, and a webhook test button that calls any address) and the rest are medium and low.\n\nNothing here was scanned.",
    },
  ],
};
const chatSummary = (): ChatSummary => ({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt, messageCount: chat.messages.length, pending: false });

const emptyActivity = (): PentestRunActivity => ({
  available: false, trace: [], assets: [], mappingRequests: 0,
  safeguards: { records: { transcript: false, proxyLog: false }, counts: { scope: 0, command: 0, approval: 0 }, refusals: [], omitted: 0 },
  report: false,
});

const noRecord = (): RunRecordView => ({
  status: "none", checks: [], signature: { state: "none" }, signingOn: false,
  note: "Demonstration: no authorization record was made, because no run was ever started.",
});

const engagementOf = (id: string) => DEMO_ENGAGEMENTS.find(item => item.id === id) ?? notFound("Pentest");
const runDetailOf = (id: string, runId: string): PentestRunDetail => {
  engagementOf(id);
  const run = demoRunDetail(runId);
  return run && run.engagementId === id ? run : notFound("Run");
};

const pentests: DashboardPentests = {
  list: async () => demoSummaries(),
  get: async id => ({ pentest: engagementOf(id), runs: DEMO_RUNS.filter(run => run.engagementId === id) }),
  runs: async id => { engagementOf(id); return DEMO_RUNS.filter(run => run.engagementId === id); },
  getRun: async (id, runId) => runDetailOf(id, runId),
  findings: async () => demoPentestFindings(),
  runFindings: async (id, runId) => { runDetailOf(id, runId); return runId === DEMO_RUN ? demoPentestFindings() : []; },
  setup: async () => DEMO_SETUP,
  runActivity: async (id, runId) => { runDetailOf(id, runId); return demoRunActivity(runId) ?? emptyActivity(); },
  reportMarkdown: async (id, runId) => { runDetailOf(id, runId); return demoRunReport(runId); },
  // Nothing was asked of any model, so there is no usage to add up.
  runUsage: async (id, runId): Promise<PentestRunUsage> => { runDetailOf(id, runId); return { available: false, live: false, skipped: 0, truncated: false }; },
  usageOverview: async days => overviewOf([], { days, now: Date.now() }),
  runRecord: async (id, runId) => { runDetailOf(id, runId); return noRecord(); },
  runTraffic: async (id, runId) => { runDetailOf(id, runId); return { exchanges: [], notes: [] }; },
  runExchanges: async () => [],
  runCoverage: async (id, runId) => { runDetailOf(id, runId); return { state: "none" }; },
  runAccessMatrix: async (id, runId) => { runDetailOf(id, runId); return null; },
  runExchange: missing, compareRunExchanges: missing, runHar: missing, reportBundle: missing,
  create: refuse, update: refuse, remove: refuse, startRun: refuse, resumeRun: refuse, cancelRun: refuse, updateFinding: refuse,
  startDocker: refuse, prepare: refuse, lookupAddresses: refuse,
};

/** The demonstration's workspace, with the one thing the dev script asks of a workspace besides what the dashboard reads. */
export function createDemoWorkspace(): DashboardWorkspace & { shutdown(): Promise<void> } {
  const models = async (_provider: ProviderRef): Promise<ProviderModel[]> => [{ id: DEMO_MODEL, label: "Demonstration model (not a real model)" }];
  return {
    getSettings: async () => settings(),
    listScans: async () => structuredClone(DEMO_SCANS),
    getScan: async id => structuredClone(DEMO_SCANS.find(scan => scan.id === id) ?? notFound("Scan")),
    listFindings: async () => demoFindingRecords(),
    listScanFindings: async scanId => demoFindingRecords().filter(item => item.scanId === scanId),
    getFinding: async (scanId, findingId) => demoFindingRecords().find(item => item.scanId === scanId && item.id === findingId) ?? notFound("Finding"),
    refreshProviders: async () => providers(),
    listModels: async provider => models(provider),
    listChats: async () => [chatSummary()],
    getChat: async id => structuredClone(id === chat.id ? chat : notFound("Chat")),
    privacy: async () => privacy(),
    pentests, scopes,
    bench: { state: async () => demoBenchState(), check: refuse, start: refuse, stop: refuse, download: refuse, cancelDownload: refuse, removeDownload: refuse },
    updateSettings: refuse, updateFinding: refuse, startScan: refuse, resumeScan: refuse, cancelScan: refuse,
    configureCredential: refuse, removeCredential: refuse,
    createChat: refuse, sendChatMessage: refuse, decideChatAction: refuse, stopChat: refuse, deleteChat: refuse,
    shutdown: async () => {},
  };
}

