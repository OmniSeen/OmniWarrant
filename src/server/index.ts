import { existsSync } from "node:fs";
import { extname, resolve } from "node:path";
import { z } from "zod";
import type { LocalWorkspace } from "../core/workspace";
import type { LocalPentests } from "../harnesses/pentest/pentests";
import type { CredentialProvider } from "../core/credentials";
import { SecretsLockedError } from "../core/secrets";
import { KeyRejectedError } from "../providers/models";
import type { ProviderId, ProviderRef } from "../shared/providers";
import { isOutboundRefusal } from "../shared/outbound";
import type { ProviderHealthResponse } from "../shared/fallback";
import { NOT_TESTABLE, ProviderTestSetupError, canTestProvider, providerTestInputSchema, type ProviderTestResponse } from "../shared/provider-test";
import { engagementInputSchema, engagementPatchSchema, pentestTriagePatchSchema, type EngagementInput, type EngagementPatch, type PentestSetup } from "../shared/pentest";
import { LiveBrowserError, liveBrowserRequestSchema, type LiveBrowserResponse } from "../shared/live-browser";
import { AssignmentControlError, cancelRequestSchema, noteRequestSchema, pauseRequestSchema, type AssignmentControlRequest, type AssignmentControlResponse } from "../shared/assignment-control";
import { isNamedAuthorizer } from "../shared/authorizer";
import { AUTHORIZER_REQUIRED, resumeRequestSchema, runRequestSchema, type RunConsent } from "../shared/pentest-consent";
import { retestRequestSchema, type RetestHistoryResponse } from "../shared/retests";
import { RetestRefused } from "../harnesses/pentest/retests";
import { ExtensionRefused } from "../shared/run-budget";
import { addressLookupSchema, type AddressLookupResponse } from "../shared/pentest-addresses";
import { scanImportCheckSchema, scanImportSchema } from "../shared/scan-import";
import { ScanFileError } from "../harnesses/pentest/scan-streams";
import { dashboardApproval } from "../core/run-consent";
import { SARIF_MEDIA_TYPE, codeFindingsSarif, pentestFindingsSarif, sarifText, type SarifLog } from "../core/sarif";
import { usageDays } from "../shared/usage";
import type { DoctorReport, DoctorResponse, ReadyResponse } from "../shared/doctor";
import type { SkillResponse, SkillsResponse } from "../shared/skills";
import { settingsPatchSchema, startScanSchema, triagePatchSchema } from "../shared/contracts";
import { bulkTriagePatchSchema, isPentestKey } from "../shared/triage";
import { chatAskSchema } from "../shared/chat";
import { externalCallSchema } from "../core/external-access";
import { connectCommand } from "./connect";
import { dashboardFile } from "./static";
import { standalone } from "./embedded";
import { localRequestError, mutationRequestError, securityHeaders } from "./security";
import { noteServingPort } from "../core/dashboard-ports";
import { DashboardAccess, SIGN_IN_NEEDED, SIGN_IN_PARAMETER, signInPage } from "./session";
import { DirectoryListingError, directoryListSchema, listDirectories } from "./directories";
import { FolderPickerError, pickNativeFolder, type FolderPicker } from "./folder-picker";
import { openFindingSource, sourceEditors } from "./editors";
import { randomBytes } from "node:crypto";
import { version } from "../../package.json";
import type { Updater } from "../core/updates";
import { BackupError } from "../core/backup";
import { backupRoute, backupStatus, type DashboardBackups } from "./backups";
import { exportRoute } from "./exports";
import { benchRoute, type DashboardBench } from "./bench";
import { labRoute, type DashboardLabs } from "./labs";
import { toolsRoute, type DashboardMcp, type DashboardTools } from "./tools";
import { githubRoute, type DashboardGitHub } from "./github";
import { memoryRoute, type DashboardMemory } from "./pentest-memory";
import { libraryRoute, type DashboardLibrary } from "./scope-library";
import { DEMO_HEADER, DEMO_HEADER_VALUE, DemoRefusal, DemoUnavailable, demoRequestError } from "../shared/demo";
import { quotaRequestSchema, type QuotaResponse } from "../shared/quota";

export type DashboardWorkspace = Pick<LocalWorkspace,
  "getSettings" | "updateSettings" | "listScans" | "getScan" | "listFindings" | "listScanFindings" |
  "getFinding" | "updateFinding" | "startScan" | "resumeScan" | "cancelScan" |
  "configureCredential" | "removeCredential" | "refreshProviders" | "listModels" |
  "listChats" | "getChat" | "createChat" | "sendChatMessage" | "decideChatAction" | "stopChat" | "deleteChat"
> & {
  pentests?: DashboardPentests; verifyCredential?: LocalWorkspace["verifyCredential"]; privacy?: LocalWorkspace["privacy"]; practiceStatus?: LocalWorkspace["practiceStatus"];
  modelPrice?: LocalWorkspace["modelPrice"]; enableSecrets?: LocalWorkspace["enableSecrets"]; backups?: DashboardBackups;
  updateFindings?: LocalWorkspace["updateFindings"];
  providerAccounts?: LocalWorkspace["providerAccounts"];
  subscriptionView?: LocalWorkspace["subscriptionView"];
  subscriptionAction?: LocalWorkspace["subscriptionAction"];
  /** What pentests remember (src/server/pentest-memory.ts). */
  pentestMemory?: DashboardMemory;
  /** The library of saved clients and scopes (src/server/scope-library.ts). */
  scopes?: DashboardLibrary;
  /** The Benchmarks page (src/server/bench.ts). */
  bench?: DashboardBench;
  /** The local practice labs (src/server/labs.ts). */
  labs?: DashboardLabs;
  /** Settings > Tools (src/server/tools.ts). */
  mcp?: DashboardMcp;
  toolsView?: DashboardTools["toolsView"]; saveNvdKey?: DashboardTools["saveNvdKey"]; removeNvdKey?: DashboardTools["removeNvdKey"]; analysers?: DashboardTools["analysers"]; buildAnalyser?: DashboardTools["buildAnalyser"];
  receiversView?: DashboardTools["receiversView"]; saveReceiver?: DashboardTools["saveReceiver"]; tunnelProgram?: DashboardTools["tunnelProgram"]; enableTunnel?: DashboardTools["enableTunnel"];
  /** The GitHub page: the connection, and "Analyze" on a repository (src/server/github.ts). */
  github?: DashboardGitHub; analyzeRepository?: LocalWorkspace["analyzeRepository"]; auditPublicRepository?: LocalWorkspace["auditPublicRepository"];
}
  // The Test connection button on a provider (src/providers/connection-test.ts).
  & { testProvider?: LocalWorkspace["testProvider"] }
  & { quota?: LocalWorkspace["quota"] }
  // What the engine's circuit breaker said of each provider in the last run that used it (src/core/provider-health.ts).
  & { providerHealth?: LocalWorkspace["providerHealth"] }
  // An AI app connected by MCP (src/core/external-access.ts).
  & { externalTools?: LocalWorkspace["externalTools"]; externalCall?: LocalWorkspace["externalCall"] };

export type DashboardPentests = Pick<LocalPentests,
  "list" | "get" | "create" | "update" | "remove" | "runs" | "getRun" | "startRun" | "cancelRun" |
  "findings" | "updateFinding" | "setup" | "startDocker" | "prepare" | "runActivity" | "reportMarkdown" | "runFindings" | "resumeRun" | "runUsage" | "usageOverview" | "lookupAddresses" | "runRecord" | "reportBundle" |
  "runTraffic" | "runExchange" | "runExchanges" | "compareRunExchanges" | "runHar" | "runCoverage" | "runAccessMatrix"
> & Partial<Pick<LocalPentests, "consentProviders" | "controlAssignment" | "liveBrowser" | "scanLeadsOffer" | "skills" | "skill" | "retestIssue" | "retestHistory" | "checkScanImport" | "importScan" | "scanImports" | "removeScanImport">>;

/** Pentest forms show the first validation message, which names the field to fix. */
function pentestInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path.join(".");
  throw new HttpError(400, issue ? `${field ? `${field}: ` : ""}${issue.message}` : "Invalid pentest data.");
}

/** A scan file the person pointed at that cannot be read is a mistake of theirs to fix: its message says what, and never quotes the file. */
async function readingScan<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { throw error instanceof ScanFileError ? new HttpError(400, error.message) : error; }
}

/**
 * A pentest saved or edited from the dashboard names who authorized it: the new pentest assistant, the Settings
 * form and the Assistant's cards all ask for the name, and so does the API, whoever calls it. Only a request that
 * leaves `authorization` out of an edit has nothing to name.
 */
function requireNamedAuthorizer(raw: unknown, { optional }: { optional: boolean }): void {
  const authorization = raw && typeof raw === "object" ? (raw as { authorization?: unknown }).authorization : undefined;
  if (authorization === undefined && optional) return;
  const name = authorization && typeof authorization === "object" ? (authorization as { authorizedBy?: unknown }).authorizedBy : undefined;
  if (!isNamedAuthorizer(name)) throw new HttpError(400, `authorization.authorizedBy: ${AUTHORIZER_REQUIRED}`);
}

export interface DashboardOptions {
  workspace: DashboardWorkspace;
  port?: number;
  webDir?: string;
  /** Explicit development origins only. Production has no cross-origin access. */
  devOrigins?: readonly string[];
  /** Opens the native folder chooser; tests inject a fake. Defaults to the operating system dialog. */
  pickDirectory?: FolderPicker;
  /**
   * What a dashboard that `omniwarrant` started has: its identity, the token only the owner can read (`dashboard-<port>.json`) and how to stop it.
   * With it the whole API asks for that token or for a browser session that `omniwarrant` signed in (src/server/session.ts); `sessionKey` signs
   * the sessions, and a dashboard that restarts with the same key keeps its browsers signed in. A dashboard without it (a test, or the development
   * server of `bun scripts/dev.ts`, whose page is on another origin) has no owner to ask and answers every local request, as before.
   */
  lifecycle?: { home: string; instanceId: string; token: string; activeScans: () => number; shutdown: () => Promise<void>; sessionKey?: string };
  /** Checks for and installs new versions; absent where the dashboard is embedded in a test. */
  updater?: Pick<Updater, "view" | "install" | "busy">;
  /** The installation check behind GET /api/doctor (what `omniwarrant doctor` prints). It looks at this machine only. */
  diagnose?: (options: { refresh: boolean }) => Promise<DoctorReport>;
  /**
   * Serves a demonstration (src/demo/): every response says so in a header, and only plain reads are answered, so nothing can be changed, started
   * or sent. Only `bun scripts/dev.ts --demo` passes it; the dashboard `omniwarrant` starts never does.
   */
  demo?: boolean;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** A finding's key: `scan-id:finding-id` for a code scan, `pentest-id:run-id:finding-id` for a pentest. */
const CODE_FINDING_KEY = /^[a-zA-Z0-9-]+:[a-zA-Z0-9-]+$/;
const PENTEST_FINDING_KEY = /^[a-f0-9-]{36}:[a-f0-9-]{36}:[A-Za-z0-9_-]{1,40}$/;
const resumeSchema = z.object({ steps: z.number().int().min(1).max(30).optional() }).strict();
const credentialSchema = z.object({ key: z.string().trim().min(1).max(8192).regex(/^[^\s\u0000-\u001f\u007f]+$/) }).strict();
const subscriptionActionSchema = z.object({ action: z.enum(["install", "signin", "add", "remove", "move"]), account: z.string().regex(/^(current|[a-f0-9-]{36})$/).optional(), by: z.union([z.literal(-1), z.literal(1)]).optional() }).strict();
const emptyBodySchema = z.object({}).strict();

async function body(request: Request): Promise<unknown> {
  const error = mutationRequestError(request);
  if (error) throw new HttpError(403, error);
  try { return await request.json(); }
  catch { throw new HttpError(400, "The request body must be valid JSON."); }
}

/** A SARIF log as a download, with the dashboard's own headers: the file is never taken for a page. */
function sarifDownload(log: SarifLog, name: string, headers: Headers): Response {
  headers.set("Content-Type", `${SARIF_MEDIA_TYPE}; charset=utf-8`);
  headers.set("Content-Disposition", `attachment; filename="${name}"`);
  return new Response(sarifText(log), { headers });
}

function routeId(value: string): string {
  if (!/^[a-zA-Z0-9-]+$/.test(value)) throw new HttpError(400, "Invalid scan or finding ID.");
  return value;
}

function errorStatus(error: Error): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof DemoUnavailable) return 404;
  if (error instanceof DemoRefusal) return 403;
  if (error instanceof DirectoryListingError) return error.status;
  if (error instanceof FolderPickerError) return error.status;
  if (error instanceof BackupError) return backupStatus(error);
  if (error instanceof AssignmentControlError) return error.status;
  if (error instanceof LiveBrowserError) return error.status;
  // A limit that cannot be raised that way: the reason is the message, and the person can change the request.
  if (error instanceof ExtensionRefused) return 400;
  // Sealed secrets that cannot be opened: a conflict the person can fix (restore the key), with a message that says how.
  if (error instanceof SecretsLockedError) return 409;
  if (error instanceof z.ZodError) return 400;
  if (/not found|no saved scan/i.test(error.message)) return 404;
  if (/already answering|not answering/i.test(error.message)) return 409;
  if (/action already ran|action was cancelled|action is no longer available|wait for the answer to finish/i.test(error.message)) return 409;
  if (/Docker is not running|Docker is not installed|Install Docker|engine is missing|Stop the running pentest/i.test(error.message)) return 409;
  if (/shutting down/i.test(error.message)) return 503;
  if (/already running|already complete|another process|scan lock|currently running|not running|no resumable checkpoint|storage is busy/i.test(error.message)) return 409;
  if (/invalid|must |requires?|cannot |can't |not a directory|no folder at|ENOENT|not resumable|API.key|no source/i.test(error.message)) return 400;
  return 500;
}

function defaultWebDir(): string {
  const bundled = resolve(import.meta.dir, "web");
  return existsSync(bundled) ? bundled : resolve(import.meta.dir, "../../dist/web");
}

export function startDashboard(options: DashboardOptions): Bun.Server<void> {
  const workspace = options.workspace;
  const webDir = options.webDir ?? defaultWebDir();
  const devOrigins = options.devOrigins ?? [];
  for (const origin of devOrigins) {
    const url = new URL(origin);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname) || url.origin !== origin) {
      throw new Error("Development origins must be exact local HTTP origins.");
    }
  }
  const pickDirectory = options.pickDirectory ?? pickNativeFolder;
  let picking = false;
  // A monitor may ask often, and each answer runs Docker commands: one answer is shared for a moment, and a second request
  // that arrives while one is being worked out waits for it.
  let readiness: { at: number; pending: Promise<PentestSetup> } | undefined;
  const readySetup = (pentests: DashboardPentests) => {
    if (!readiness || Date.now() - readiness.at > 1500) {
      const pending = pentests.setup();
      readiness = { at: Date.now(), pending };
      pending.catch(() => { if (readiness?.pending === pending) readiness = undefined; });
    }
    return readiness.pending;
  };
  const diagnosing = new Map<boolean, Promise<DoctorReport>>();
  const diagnoseOnce = (diagnose: NonNullable<DashboardOptions["diagnose"]>, refresh: boolean) => {
    let pending = diagnosing.get(refresh);
    if (!pending) { pending = diagnose({ refresh }).finally(() => diagnosing.delete(refresh)); diagnosing.set(refresh, pending); }
    return pending;
  };
  const port = options.port ?? 6969;
  let shutdownRequested = false;
  const access = options.lifecycle ? new DashboardAccess(options.lifecycle.token, options.lifecycle.sessionKey ?? randomBytes(32).toString("hex")) : undefined;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid dashboard port.");

  const server = Bun.serve<void>({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 64 * 1024,
    async fetch(request, server) {
      const headers = new Headers({ ...securityHeaders, "Cache-Control": "no-store" });
      const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
      const requestError = localRequestError(request, server.port!, devOrigins);
      if (requestError) return json({ error: requestError }, 403);
      // A demonstration marks every answer, and refuses what is not a plain read before anything is looked at (src/shared/demo.ts).
      if (options.demo) {
        headers.set(DEMO_HEADER, DEMO_HEADER_VALUE);
        const refused = request.method === "OPTIONS" ? undefined : demoRequestError(request.method, new URL(request.url).pathname);
        if (refused) return json({ error: refused }, 403);
      }
      const origin = request.headers.get("origin");
      if (origin && devOrigins.includes(origin)) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Vary", "Origin");
        if (request.method === "OPTIONS") {
          headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE");
          headers.set("Access-Control-Allow-Headers", "Content-Type, X-OmniWarrant-Client");
          return new Response(null, { status: 204, headers });
        }
      }
      try {
        const url = new URL(request.url);
        const path = url.pathname;
        const method = request.method;
        if (path === "/api/health" && method === "GET") {
          const home = options.lifecycle?.home ?? (await workspace.getSettings()).home;
          return json({ app: "omniwarrant", version, home, ...(options.demo ? { demo: true } : {}), ...(options.lifecycle ? {instanceId: options.lifecycle.instanceId, activeScans: options.lifecycle.activeScans()} : {}) });
        }
        // How `omniwarrant` signs a browser in: with the instance token it gets a one-time code, and opens the page with it (`/?session=<code>`).
        // A cookie does not do here, so that a signed-in browser cannot hand out more sign-ins.
        if (path === "/api/session") {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          if (!access) throw new HttpError(404, "API route not found.");
          if (!access.holdsToken(request)) throw new HttpError(403, "Only the local owner of this dashboard can sign in a browser.");
          z.object({}).strict().parse(await body(request));
          return json({ code: access.mintCode() }, 201);
        }
        // Every other route of the API is for the owner: `omniwarrant` (the token) or a browser it signed in (the cookie). Only the question of who
        // answers on this port, above, is open to any program on this machine.
        if (access && (path === "/api" || path.startsWith("/api/")) && !access.allows(request, server.port!)) throw new HttpError(401, SIGN_IN_NEEDED);
        // Whether a pentest can start: the answer of pentests.setup(), with status 200 when it can and 503 when it cannot, so that
        // `curl --fail` works as a check. `/api/health` says only that the dashboard is up.
        if (path === "/api/ready") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          if (!workspace.pentests) throw new HttpError(404, "Pentesting is not available in this install.");
          const setup = await readySetup(workspace.pentests);
          return json({ ready: setup.ready, version, setup } satisfies ReadyResponse, setup.ready ? 200 : 503);
        }
        // The full installation check, for the Settings page: the report `omniwarrant doctor` prints. ?refresh=1 asks the Codex and
        // Claude Code programs for their login again.
        if (path === "/api/doctor") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          if (!options.diagnose) throw new HttpError(404, "Not found.");
          return json({ report: await diagnoseOnce(options.diagnose, url.searchParams.get("refresh") === "1") } satisfies DoctorResponse);
        }
        // An update ends with a restart, which would stop anything started in the meantime.
        if (options.updater?.busy && method !== "GET" && path !== "/api/shutdown" && !path.startsWith("/api/update")) throw new HttpError(409, "OmniWarrant is updating. Try again when it has restarted.");
        if (path === "/api/shutdown") {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          const input = z.object({ instanceId: z.string() }).strict().parse(await body(request));
          const lifecycle = options.lifecycle;
          if (!lifecycle || !access || input.instanceId !== lifecycle.instanceId || !access.holdsToken(request)) {
            throw new HttpError(403, "This dashboard can only be stopped by its local owner.");
          }
          if (!shutdownRequested) {
            shutdownRequested = true;
            // Return the acknowledgement before gracefully closing the listening server.
            setTimeout(() => { void lifecycle.shutdown().catch(() => console.error("OmniWarrant could not finish shutting down cleanly.")); }, 50);
          }
          return json({ stopping: true }, 202);
        }
        if (path === "/api/scans") {
          if (method === "GET") return json({ scans: await workspace.listScans() });
          if (method === "POST") return json({ scan: await workspace.startScan(startScanSchema.parse(await body(request))) }, 202);
          throw new HttpError(405, "Method not allowed.");
        }
        // The Export window (POST /api/findings/export) and a code scan's report (GET /api/scans/<id>/report): src/server/exports.ts.
        const exported = await exportRoute({ path, method, request, headers, workspace, version, body, json });
        if (exported) return exported;
        const remembered = await memoryRoute({ path, method, request, memory: workspace.pentestMemory, body, json });
        if (remembered) return remembered;
        // The library of saved clients and scopes: records kept on this machine, never an approval (src/server/scope-library.ts).
        if (path === "/api/scopes" || path === "/api/clients" || path.startsWith("/api/scopes/") || path.startsWith("/api/clients/")) {
          if (!workspace.scopes) throw new HttpError(404, "Saved scopes are not available in this install.");
          const saved = await libraryRoute({ path, method, request, library: workspace.scopes, body, json });
          if (saved) return saved;
        }
        // The Benchmarks page (src/server/bench.ts): a benchmark starts only with the consent dialog's answer.
        const benchmarked = await benchRoute({ path, method, request, bench: workspace.bench, body, json });
        if (benchmarked) return benchmarked;
        const lab = await labRoute({ path, method, request, labs: workspace.labs, body, json });
        if (lab) return lab;
        const tools = await toolsRoute({ path, method, request, tools: workspace.toolsView ? workspace as DashboardTools : undefined, mcp: workspace.mcp, body, json });
        if (tools) return tools;
        // The GitHub page (src/server/github.ts).
        const github = await githubRoute({
          path, method, request, github: workspace.github, analyze: workspace.analyzeRepository?.bind(workspace), audit: workspace.auditPublicRepository?.bind(workspace), body, json,
          longRunning: () => server.timeout(request, 0),
        });
        if (github) return github;
        const scanFindingsRoute = path.match(/^\/api\/scans\/([^/]+)\/findings$/);
        if (scanFindingsRoute) {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          return json({ findings: await workspace.listScanFindings(routeId(decodeURIComponent(scanFindingsRoute[1]!))) });
        }
        // The scan's confirmed findings as SARIF 2.1.0 (src/core/sarif.ts), the file `omniwarrant scan --sarif` writes. A scan that is
        // still working has not said what its code holds, and a file from it would tell GitHub that the alerts it lacks are fixed.
        const scanSarifRoute = path.match(/^\/api\/scans\/([^/]+)\/sarif$/);
        if (scanSarifRoute) {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          const id = routeId(decodeURIComponent(scanSarifRoute[1]!));
          if ((await workspace.getScan(id)).state === "running") throw new HttpError(409, "This scan is still running. Download its SARIF file when it ends.");
          return sarifDownload(codeFindingsSarif(await workspace.listScanFindings(id)), `omniwarrant-scan-${id}.sarif`, headers);
        }
        const scanRoute = path.match(/^\/api\/scans\/([^/]+)(?:\/(resume|cancel))?$/);
        if (scanRoute) {
          const id = routeId(decodeURIComponent(scanRoute[1]!));
          const action = scanRoute[2];
          if (!action && method === "GET") return json({ scan: await workspace.getScan(id) });
          if (action && method === "POST") {
            const input = await body(request);
            if (action === "resume") return json({ scan: await workspace.resumeScan(id, resumeSchema.parse(input)) }, 202);
            z.object({}).strict().parse(input);
            return json({ scan: await workspace.cancelScan(id) });
          }
          throw new HttpError(405, "Method not allowed.");
        }
        if (path === "/api/findings") {
          if (method === "GET") return json({ findings: await workspace.listFindings() });
          // One change of status, reason or disclosure state for many findings, code and pentest alike: {keys, status?, reason?, disclosure?}.
          if (method === "PATCH") {
            if (!workspace.updateFindings) throw new HttpError(404, "Changing several findings at once is not available in this install.");
            // Checked here so the person reads which field to fix (a risk accepted needs its reason).
            const input = pentestInput(bulkTriagePatchSchema, await body(request));
            for (const key of input.keys) if (!(isPentestKey(key) ? PENTEST_FINDING_KEY : CODE_FINDING_KEY).test(key)) throw new HttpError(400, "Invalid finding key.");
            return json({ findings: await workspace.updateFindings(input) });
          }
          throw new HttpError(405, "Method not allowed.");
        }
        if (path === "/api/editors") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          return json(await sourceEditors());
        }
        const openRoute = path.match(/^\/api\/findings\/([^/]+)\/open-source$/);
        if (openRoute) {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          // body() enforces the local mutation guard (X-OmniWarrant-Client) before the editor launches.
          const input = z.object({ editor: z.string().max(80).optional() }).strict().parse(await body(request));
          const parts = decodeURIComponent(openRoute[1]!).split(":");
          if (parts.length !== 2) throw new HttpError(400, "Invalid finding key.");
          const finding = await workspace.getFinding(routeId(parts[0]!), routeId(parts[1]!));
          try { await openFindingSource(finding, input.editor); }
          catch (error) { throw new HttpError(400, error instanceof Error && !("code" in error) ? error.message : "The source file or editor could not be opened."); }
          return json({ opened: true });
        }
        const findingRoute = path.match(/^\/api\/findings\/([^/]+)$/);
        if (findingRoute) {
          const parts = decodeURIComponent(findingRoute[1]!).split(":");
          if (parts.length !== 2) throw new HttpError(400, "Invalid finding key.");
          const scanId = routeId(parts[0]!);
          const findingId = routeId(parts[1]!);
          if (method === "GET") return json({ finding: await workspace.getFinding(scanId, findingId) });
          if (method !== "PATCH") throw new HttpError(405, "Method not allowed.");
          return json({ finding: await workspace.updateFinding(scanId, findingId, triagePatchSchema.parse(await body(request))) });
        }
        // An AI app connected by MCP (src/core/external-access.ts). A signed-in browser reads how to connect one; the tools and their
        // calls are for `omniwarrant mcp` alone, which holds this instance's token.
        if (path === "/api/connect") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          const settings = await workspace.getSettings();
          return json({ connect: connectCommand({ home: options.lifecycle?.home ?? settings.home, port: server.port!, savedPort: settings.port }) });
        }
        if (path === "/api/connect/tools" || path === "/api/connect/call") {
          if (!access?.holdsToken(request)) throw new HttpError(403, "Only the MCP connection of this computer's owner can do this.");
          if (!workspace.externalTools || !workspace.externalCall) throw new HttpError(404, "Not found.");
          if (path === "/api/connect/tools") {
            if (method !== "GET") throw new HttpError(405, "Method not allowed.");
            return json({ tools: await workspace.externalTools() });
          }
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          return json({ reply: await workspace.externalCall(externalCallSchema.parse(await body(request)), request.signal) });
        }
        if (path === "/api/chats") {
          if (method === "GET") return json({ chats: await workspace.listChats() });
          if (method === "POST") return json({ chat: await workspace.createChat(chatAskSchema.parse(await body(request))) }, 202);
          throw new HttpError(405, "Method not allowed.");
        }
        // An action card's Run / Cancel: POST /api/chats/<id>/actions/<actionId> {decision, consent?}. A card that creates or starts a
        // pentest, resumes a run or moves a target runs only with the consent dialog's answer (src/core/chat-consent.ts).
        const actionRoute = path.match(/^\/api\/chats\/([^/]+)\/actions\/([a-zA-Z0-9-]+)$/);
        if (actionRoute) {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          const id = routeId(decodeURIComponent(actionRoute[1]!));
          return json({ chat: await workspace.decideChatAction(id, actionRoute[2]!, await body(request)) });
        }
        const chatRoute = path.match(/^\/api\/chats\/([^/]+)(?:\/(messages|stop))?$/);
        if (chatRoute) {
          const id = routeId(decodeURIComponent(chatRoute[1]!));
          const action = chatRoute[2];
          if (!action && method === "GET") return json({ chat: await workspace.getChat(id) });
          if (!action && method === "DELETE") {
            if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Deleting a chat expects an empty JSON object.");
            await workspace.deleteChat(id);
            return json({ deleted: true });
          }
          if (action === "messages" && method === "POST") return json({ chat: await workspace.sendChatMessage(id, chatAskSchema.parse(await body(request))) }, 202);
          if (action === "stop" && method === "POST") {
            if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Stopping a chat expects an empty JSON object.");
            return json({ chat: await workspace.stopChat(id) });
          }
          throw new HttpError(405, "Method not allowed.");
        }
        // What the pentests asked their models, request by request, added up by day and model (counts only, read from the runs' own files).
        if (path === "/api/usage") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          if (!workspace.pentests) throw new HttpError(404, "Pentesting is not available in this install.");
          return json({ usage: await workspace.pentests.usageOverview(usageDays(url.searchParams.get("days"))) });
        }
        // The pentest skills Settings lists, whether each is on, and how often the testers asked for each (counted from the runs' own files on this
        // machine). Read only: the switches are the `skillsOff` setting, saved through PATCH /api/settings.
        if (path === "/api/skills" || path.startsWith("/api/skills/")) {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          const pentests = workspace.pentests;
          if (!pentests?.skills || !pentests.skill) throw new HttpError(404, "Pentesting is not available in this install.");
          if (path === "/api/skills") return json({ skills: await pentests.skills() } satisfies SkillsResponse);
          // The names are the ones the list shows: plain characters, and a question mark where a folder's name held anything else.
          const named = path.match(/^\/api\/skills\/([A-Za-z0-9._?-]{1,64})$/);
          if (!named) throw new HttpError(400, "Invalid skill name.");
          return json({ skill: await pentests.skill(named[1]!) } satisfies SkillResponse);
        }
        if (path === "/api/pentests" || path.startsWith("/api/pentests/")) {
          const pentests = workspace.pentests;
          if (!pentests) throw new HttpError(404, "Pentesting is not available in this install.");
          if (path === "/api/pentests") {
            if (method === "GET") return json({ pentests: await pentests.list() });
            if (method === "POST") {
              // Checked here for a readable error; created from what was sent, so limits left out take the Settings defaults.
              const raw = await body(request);
              pentestInput(engagementInputSchema, raw);
              requireNamedAuthorizer(raw, { optional: false });
              return json({ pentest: await pentests.create(raw as EngagementInput) }, 201);
            }
            throw new HttpError(405, "Method not allowed.");
          }
          if (path === "/api/pentests/setup") {
            if (method === "GET") return json({ setup: await pentests.setup() });
            throw new HttpError(405, "Method not allowed.");
          }
          // The consent dialog's "Look up addresses" button: where each host it lists points. Only that button sends it, and every name goes
          // through the record of connections, which strict offline mode can refuse (src/harnesses/pentest/addresses.ts).
          if (path === "/api/pentests/addresses") {
            if (method !== "POST") throw new HttpError(405, "Method not allowed.");
            const { targets } = pentestInput(addressLookupSchema, await body(request));
            // Many names on a slow resolver can take longer than the default idle time.
            server.timeout(request, 60);
            return json({ addresses: await pentests.lookupAddresses(targets) } satisfies AddressLookupResponse);
          }
          if (path === "/api/pentests/docker/start" || path === "/api/pentests/sandbox/prepare") {
            if (method !== "POST") throw new HttpError(405, "Method not allowed.");
            if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "This action expects an empty JSON object.");
            // Starting Docker can take a minute or two; the native app opens meanwhile.
            server.timeout(request, 0);
            if (path === "/api/pentests/docker/start") return json({ setup: await pentests.startDocker() });
            void pentests.prepare().catch(() => {});
            return json({ setup: await pentests.setup() }, 202);
          }
          // The scan whose findings a pentest on this folder could use as leads (src/shared/scan-leads.ts): which scan, and how many findings.
          // It reads this machine's saved scans and sends nothing anywhere.
          if (path === "/api/pentests/scan-leads") {
            if (method !== "GET") throw new HttpError(405, "Method not allowed.");
            if (!pentests.scanLeadsOffer) throw new HttpError(404, "Using the findings of a scan is not available in this install.");
            const folder = url.searchParams.get("path") ?? "";
            if (folder.length > 4096) throw new HttpError(400, "The folder's path is too long.");
            return json(await pentests.scanLeadsOffer(folder));
          }
          if (path === "/api/pentests/findings") {
            if (method === "GET") return json({ findings: await pentests.findings() });
            throw new HttpError(405, "Method not allowed.");
          }
          const findingMatch = path.match(/^\/api\/pentests\/findings\/([^/]+)$/);
          if (findingMatch) {
            const key = decodeURIComponent(findingMatch[1]!);
            if (!PENTEST_FINDING_KEY.test(key)) throw new HttpError(400, "Invalid finding key.");
            if (method !== "PATCH") throw new HttpError(405, "Method not allowed.");
            return json({ finding: await pentests.updateFinding(key, pentestInput(pentestTriagePatchSchema, await body(request))) });
          }
          // A scan file the person already has (nmap, httpx, ffuf or nuclei output), read by code on this machine as leads for the pentest. The check
          // reads it against the scope being built and stores nothing; an import is stored with the pentest. A file of up to 256 MiB takes a while.
          if (path === "/api/pentests/scan-check") {
            if (method !== "POST") throw new HttpError(405, "Method not allowed.");
            if (!pentests.checkScanImport) throw new HttpError(404, "Importing a scan is not available in this install.");
            const check = pentests.checkScanImport.bind(pentests);
            const input = pentestInput(scanImportCheckSchema, await body(request));
            server.timeout(request, 0);
            return json({ summary: await readingScan(() => check(input)) });
          }
          const importsMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/imports(?:\/([0-9a-f]{8}))?$/);
          if (importsMatch) {
            const [, id = "", importId] = importsMatch;
            if (!pentests.importScan || !pentests.scanImports || !pentests.removeScanImport) throw new HttpError(404, "Importing a scan is not available in this install.");
            if (!importId && method === "GET") return json(await pentests.scanImports(id));
            if (!importId && method === "POST") {
              const input = pentestInput(scanImportSchema, await body(request));
              server.timeout(request, 0);
              const importScan = pentests.importScan.bind(pentests);
              return json(await readingScan(() => importScan(id, input)), 201);
            }
            if (importId && method === "DELETE") {
              if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Removing an import expects an empty JSON object.");
              await pentests.removeScanImport(id, importId);
              return json({ deleted: true });
            }
            throw new HttpError(405, "Method not allowed.");
          }
          const runFileMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/(activity|report|findings|usage|record|bundle|sarif|har)$/);
          if (runFileMatch) {
            const [, id = "", runId = "", what] = runFileMatch;
            if (method !== "GET") throw new HttpError(405, "Method not allowed.");
            if (what === "activity") return json({ activity: await pentests.runActivity(id, runId) });
            if (what === "usage") return json({ usage: await pentests.runUsage(id, runId) });
            if (what === "findings") return json({ findings: await pentests.runFindings(id, runId) });
            // The authorization record, checked now: Verified, Altered, or why it could not be checked (src/core/authorization-record.ts).
            if (what === "record") return json({ record: await pentests.runRecord(id, runId) });
            // The report bundle: the masked report with the record, to be checked offline with `omniwarrant verify`.
            if (what === "bundle") {
              const bundle = await pentests.reportBundle(id, runId);
              return new Response(Bun.file(bundle.path), {
                headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${bundle.name}"`, "Cache-Control": "no-store" },
              });
            }
            // The run's confirmed findings as SARIF 2.1.0, read through the same masking as the findings route: the endpoint as a logical
            // location, the proof of concept's result as properties, and no script, request or response (src/core/sarif.ts).
            if (what === "sarif") {
              const run = await pentests.getRun(id, runId);
              if (run.state === "running" || run.state === "queued") throw new HttpError(409, "This run is still working. Download its SARIF file when it ends.");
              return sarifDownload(pentestFindingsSarif(await pentests.runFindings(id, runId)), `pentest-${runId.slice(0, 8)}.sarif`, headers);
            }
            // The run's exchanges as a HAR 1.2 file. ?credentials=1 is the dashboard's box "Include credentials"; it is off unless asked for.
            if (what === "har") {
              const credentials = url.searchParams.get("credentials");
              if (credentials !== null && credentials !== "0" && credentials !== "1") throw new HttpError(400, "credentials must be 0 or 1.");
              // A long run records tens of thousands of exchanges; reading and masking them can take longer than the default idle time.
              server.timeout(request, 120);
              const har = await pentests.runHar(id, runId, { includeCredentials: credentials === "1" });
              headers.set("Content-Type", "application/json; charset=utf-8");
              headers.set("Content-Disposition", `attachment; filename="${har.name}"`);
              headers.set("X-OmniWarrant-HAR-Entries", String(har.exported));
              headers.set("X-OmniWarrant-HAR-Total", String(har.total));
              if (har.truncated) headers.set("X-OmniWarrant-HAR-Truncated", har.truncated);
              return new Response(har.text, { headers });
            }
            return new Response(await pentests.reportMarkdown(id, runId), {
              headers: {
                "Content-Type": "text/markdown; charset=utf-8",
                "Content-Disposition": `attachment; filename="pentest-report-${runId.slice(0, 8)}.md"`,
                "Cache-Control": "no-store",
              },
            });
          }
          // The requests of the test accounts replayed as the other identities, with what each got back: read only, a suspicion and no verdict.
          const accessMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/access-matrix$/);
          if (accessMatch) {
            const [, id = "", runId = ""] = accessMatch;
            if (method !== "GET") throw new HttpError(405, "Method not allowed.");
            return json({ matrix: await pentests.runAccessMatrix(id, runId) });
          }
          // Two of those exchanges set side by side: calculated from what the engine stored, read only, no verdict.
          const compareMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/traffic\/compare$/);
          if (compareMatch) {
            const [, id = "", runId = ""] = compareMatch;
            if (method !== "GET") throw new HttpError(405, "Method not allowed.");
            return json({ comparison: await pentests.compareRunExchanges(id, runId, url.searchParams.get("first") ?? "", url.searchParams.get("second") ?? "") });
          }
          // The requests and responses a run kept as evidence of its findings: the list, and one exchange with its two messages.
          const trafficMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/traffic(?:\/(x-[0-9a-f]{10}))?$/);
          if (trafficMatch) {
            const [, id = "", runId = "", exchangeId] = trafficMatch;
            if (method !== "GET") throw new HttpError(405, "Method not allowed.");
            return exchangeId ? json({ exchange: await pentests.runExchange(id, runId, exchangeId) }) : json({ traffic: await pentests.runTraffic(id, runId) });
          }
          // Which routes the run attacked with which classes and as whom, for its Coverage tab: read only, from the engine's coverage record.
          const coverageMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/coverage$/);
          if (coverageMatch) {
            const [, id = "", runId = ""] = coverageMatch;
            if (method !== "GET") throw new HttpError(405, "Method not allowed.");
            return json({ coverage: await pentests.runCoverage(id, runId) });
          }
          // Watching the tester's browser and taking it over (src/shared/live-browser.ts). A POST even to look, so that it carries the same
          // protections as a change. What is typed goes to the browser alone: a refusal here says nothing of what was sent.
          const browserMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/browser$/);
          if (browserMatch) {
            const [, id = "", runId = ""] = browserMatch;
            if (method !== "POST") throw new HttpError(405, "Method not allowed.");
            if (!pentests.liveBrowser) throw new HttpError(404, "The live browser is not available in this install.");
            const asked = liveBrowserRequestSchema.safeParse(await body(request));
            if (!asked.success) throw new HttpError(400, "Invalid browser request.");
            return json({ browser: await pentests.liveBrowser(id, runId, asked.data) } satisfies LiveBrowserResponse);
          }
          // The owner's hand on one assignment of a run that is working: pause, resume, cancel with a reason, or a note for its tester (src/shared/assignment-control.ts).
          // None of them can name a target or touch a rule. A resume is a way of letting a run go on, so it carries the consent dialog's answer like the run's own resume.
          const intentMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs\/([a-f0-9-]{36})\/intents\/([^/]+)\/(pause|resume|cancel|note)$/);
          if (intentMatch) {
            const [, id = "", runId = "", rawIntent = "", action = ""] = intentMatch;
            if (method !== "POST") throw new HttpError(405, "Method not allowed.");
            if (!pentests.controlAssignment) throw new HttpError(404, "Steering an assignment is not available in this install.");
            // An id that is not valid percent-encoding is no assignment's: refused before anything is read.
            const intent = (() => { try { return decodeURIComponent(rawIntent); } catch { throw new HttpError(400, "Invalid assignment ID."); } })();
            const input = await body(request);
            let asked: AssignmentControlRequest;
            if (action === "resume") {
              const { consent } = pentestInput(runRequestSchema, input);
              const { pentest } = await pentests.get(id);
              const checked = dashboardApproval(consent, "resume-assignment", pentest, Date.now(), await pentests.consentProviders?.(id));
              if (!checked.ok) throw new HttpError(409, checked.message);
              asked = { action: "resume", approval: checked.approval };
            } else if (action === "cancel") asked = { action: "cancel", ...pentestInput(cancelRequestSchema, input) };
            else if (action === "note") asked = { action: "note", ...pentestInput(noteRequestSchema, input) };
            else {
              pentestInput(pauseRequestSchema, input);
              asked = { action: "pause" };
            }
            return json({ assignment: await pentests.controlAssignment(id, runId, intent, asked) } satisfies AssignmentControlResponse, 202);
          }
          // Retesting one issue: its saved proof of concept is replayed with its control run, with no model. It sends real traffic to the targets,
          // so it starts only with the consent dialog's answer, as a run does (src/core/run-consent.ts). GET reads an issue's history.
          const retestMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/retests$/);
          if (retestMatch) {
            const id = retestMatch[1]!;
            if (!pentests.retestIssue || !pentests.retestHistory) throw new HttpError(404, "API route not found.");
            if (method === "GET") {
              const issue = url.searchParams.get("issue") ?? "";
              if (!issue || issue.length > 100) throw new HttpError(400, "Name the issue whose retests to read.");
              return json({ history: await pentests.retestHistory(id, issue) } satisfies RetestHistoryResponse);
            }
            if (method !== "POST") throw new HttpError(405, "Method not allowed.");
            const { issue, consent } = pentestInput(retestRequestSchema, await body(request));
            const { pentest } = await pentests.get(id);
            // A retest asks no model, so the dialog names no provider and none is checked; the hosts and exclusions it listed must be the pentest's own.
            const checked = dashboardApproval(consent, "start", pentest, Date.now());
            if (!checked.ok) throw new HttpError(409, checked.message);
            try { return json({ run: await pentests.retestIssue(id, issue, checked.approval) }, 202); }
            catch (failure) { throw failure instanceof RetestRefused ? new HttpError(409, failure.message) : failure; }
          }
          const runMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})\/runs(?:\/([a-f0-9-]{36})(?:\/(cancel|resume))?)?$/);
          if (runMatch) {
            const id = runMatch[1]!, runId = runMatch[2], action = runMatch[3];
            // A run starts or resumes only with the consent dialog's answer: who the person named as the authorizer and
            // the hosts the dialog listed. It becomes the run's dated record of that consent (src/core/run-consent.ts).
            const consentFor = async (what: "start" | "resume", consent: RunConsent) => {
              const { pentest } = await pentests.get(id);
              // The model providers a run would send the target's data to now: the dialog must have named them.
              const checked = dashboardApproval(consent, what, pentest, Date.now(), await pentests.consentProviders?.(id));
              if (!checked.ok) throw new HttpError(409, checked.message);
              return checked.approval;
            };
            if (!runId && method === "GET") return json({ runs: await pentests.runs(id) });
            if (!runId && method === "POST") {
              const { consent } = pentestInput(runRequestSchema, await body(request));
              return json({ run: await pentests.startRun(id, await consentFor("start", consent)) }, 202);
            }
            if (runId && !action && method === "GET") return json({ run: await pentests.getRun(id, runId) });
            if (runId && action === "resume" && method === "POST") {
              // The consent is the same as for any resume; `extend` may raise the limit that paused the run, for this continuation only.
              const { consent, extend } = pentestInput(resumeRequestSchema, await body(request));
              return json({ run: await pentests.resumeRun(id, runId, await consentFor("resume", consent), extend) }, 202);
            }
            if (runId && action === "cancel" && method === "POST") {
              if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Stopping a pentest expects an empty JSON object.");
              return json({ run: await pentests.cancelRun(id, runId) });
            }
            throw new HttpError(405, "Method not allowed.");
          }
          const engagementMatch = path.match(/^\/api\/pentests\/([a-f0-9-]{36})$/);
          if (engagementMatch) {
            const id = engagementMatch[1]!;
            if (method === "GET") {
              // Beside the pentest and its runs: the model providers a run would send the target's data to, which the consent dialog names.
              const providers = await pentests.consentProviders?.(id);
              return json({ ...(await pentests.get(id)), ...(providers ? { providers } : {}) });
            }
            if (method === "PATCH") {
              // Validate for field errors, but pass the raw body: an edit changes only the keys it sends.
              const raw = await body(request);
              pentestInput(engagementPatchSchema, raw);
              requireNamedAuthorizer(raw, { optional: true });
              return json({ pentest: await pentests.update(id, raw as EngagementPatch) });
            }
            if (method === "DELETE") {
              if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Deleting a pentest expects an empty JSON object.");
              await pentests.remove(id);
              return json({ deleted: true });
            }
            throw new HttpError(405, "Method not allowed.");
          }
          throw new HttpError(404, "API route not found.");
        }
        if (path === "/api/update" || path.startsWith("/api/update/")) {
          const updater = options.updater;
          if (!updater) throw new HttpError(404, "Not found.");
          if (path === "/api/update" && method === "GET") return json({ update: await updater.view() });
          if ((path === "/api/update/check" || path === "/api/update/install") && method === "POST") {
            if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "This request expects an empty JSON object.");
            if (path === "/api/update/check") return json({ update: await updater.view({ check: true }) });
            if (updater.busy) return json({ update: await updater.view() }, 202);
            // Updating restarts the dashboard, which would stop work in progress.
            if ((options.lifecycle?.activeScans() ?? 0) > 0) throw new HttpError(409, "A scan or pentest is running. Update when it finishes.");
            // The download runs on after this reply; the dashboard reads its progress from GET /api/update.
            void updater.install().catch(() => {});
            return json({ update: await updater.view() }, 202);
          }
          throw new HttpError(405, "Method not allowed.");
        }
        // What may leave this machine, and the record of what did: read-only. The strict offline switch is a setting (PATCH /api/settings).
        if (path === "/api/privacy") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          if (!workspace.privacy) throw new HttpError(404, "Not found.");
          return json({ privacy: await workspace.privacy() });
        }
        // Backing up and restoring the data folder (src/server/backups.ts).
        if (path === "/api/practice-status") {
          // Whether the hosted practice sites answer. The page sends no address: the server tries only those written in its own list.
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          if (!workspace.practiceStatus) throw new HttpError(404, "Not found.");
          return json(await workspace.practiceStatus());
        }
        if (path === "/api/backups" || path.startsWith("/api/backups/")) {
          if (!workspace.backups) throw new HttpError(404, "Not found.");
          const answer = await backupRoute({ path, method, request, backups: workspace.backups, body, json, longRunning: () => server.timeout(request, 0) });
          if (answer) return answer;
        }
        if (path === "/api/settings") {
          if (method === "GET") return json({ settings: await workspace.getSettings() });
          if (method === "PATCH") return json({ settings: await workspace.updateSettings(settingsPatchSchema.parse(await body(request))) });
          throw new HttpError(405, "Method not allowed.");
        }
        // Turning on encryption of the saved secrets. Turning it off and changing the key are `omniwarrant secrets` only.
        if (path === "/api/secrets/enable") {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          if (!workspace.enableSecrets) throw new HttpError(404, "Not found.");
          if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Turning on encryption expects an empty JSON object.");
          try {
            const { settings, change } = await workspace.enableSecrets();
            return json({ settings, sealed: { apiKeys: change.apiKeys, pentestSecrets: change.pentestSecrets, traces: change.traces }, failed: change.failed.length });
          } catch (failure) {
            if (failure instanceof SecretsLockedError) throw new HttpError(409, failure.message);
            throw new HttpError(500, "Could not turn on encryption. Run omniwarrant secrets enable in a terminal to see why.");
          }
        }
        if (path === "/api/providers/accounts") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          // A demonstration shows nobody's real account.
          return json({ accounts: options.demo ? [] : await workspace.providerAccounts?.() ?? [] });
        }
        // The Claude Code and Codex accounts (src/providers/account-setup.ts). Each POST is a button of Settings.
        if (path === "/api/providers/subscriptions") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          server.timeout(request, 0);
          return json(options.demo || !workspace.subscriptionView ? { programs: [] } : await workspace.subscriptionView(new URL(request.url).searchParams.get("stored") === "1"));
        }
        const subscriptionRoute = path.match(/^\/api\/providers\/subscriptions\/(codex|claude-code)$/);
        if (subscriptionRoute) {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          if (options.demo || !workspace.subscriptionAction) throw new HttpError(404, "API route not found.");
          const input = subscriptionActionSchema.safeParse(await body(request));
          if (!input.success) throw new HttpError(400, "An account action expects a JSON object naming the action.");
          server.timeout(request, 0);
          try { return json(await workspace.subscriptionAction(subscriptionRoute[1] as "codex" | "claude-code", input.data)); }
          catch (failure) { throw new HttpError(409, failure instanceof Error ? failure.message : "The account action could not be done."); }
        }
        if (path === "/api/providers/refresh") {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Provider refresh expects an empty JSON object.");
          return json({ providers: await workspace.refreshProviders() });
        }
        // What each connected provider says is left of the account (src/core/quota.ts). A POST: it contacts providers, so only the person's press does it.
        if (path === "/api/quota") {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          if (!workspace.quota) throw new HttpError(404, "API route not found.");
          const input = quotaRequestSchema.safeParse(await body(request));
          if (!input.success) throw new HttpError(400, "A quota check expects a JSON object with, at most, a provider.");
          server.timeout(request, 0);
          return json({ quotas: await workspace.quota(input.data.provider as ProviderRef | undefined) } satisfies QuotaResponse);
        }
        // The state each provider was left in by the last run that used it: Healthy, Degraded or Tripped (src/shared/fallback.ts).
        if (path === "/api/providers/health") {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          return json({ health: workspace.providerHealth ? await workspace.providerHealth() : {} } satisfies ProviderHealthResponse);
        }
        const modelsRoute = path.match(/^\/api\/providers\/(openai|anthropic|morph|codex|claude-code|custom:[a-f0-9-]{36})\/models$/);
        if (modelsRoute) {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          const provider = modelsRoute[1] as ProviderRef;
          try { return json({ models: await workspace.listModels(provider, url.searchParams.get("refresh") === "1") }); }
          catch (failure) { throw new HttpError(502, failure instanceof Error ? failure.message : "The provider could not list its models."); }
        }
        // What a model costs and where the figure comes from (entered, published or built in), for the price pill.
        const priceRoute = path.match(/^\/api\/providers\/(openai|anthropic|morph|custom:[a-f0-9-]{36})\/price$/);
        if (priceRoute) {
          if (method !== "GET") throw new HttpError(405, "Method not allowed.");
          if (!workspace.modelPrice) throw new HttpError(404, "API route not found.");
          const model = url.searchParams.get("model")?.trim() ?? "";
          if (!model || model.length > 200) throw new HttpError(400, "Name the model to price.");
          return json({ price: await workspace.modelPrice(priceRoute[1] as ProviderRef, model) });
        }
        // A real, short request to a provider that can run pentests, to see what it can do (src/providers/connection-test.ts). It sends made-up text only.
        const testRoute = path.match(/^\/api\/providers\/(openai|anthropic|morph|codex|claude-code|custom:[a-f0-9-]{36})\/test$/);
        if (testRoute) {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          if (!workspace.testProvider) throw new HttpError(404, "Not found.");
          const provider = testRoute[1] as ProviderRef;
          const input = providerTestInputSchema.safeParse(await body(request));
          if (!input.success) throw new HttpError(400, "A connection test expects a JSON object with, at most, a model.");
          if (!canTestProvider(provider)) throw new HttpError(400, NOT_TESTABLE);
          // A test takes as long as the endpoint does, which can outlast the server's idle timeout; it stops when the page goes away.
          server.timeout(request, 0);
          try { return json({ test: await workspace.testProvider(provider, { ...(input.data.model ? { model: input.data.model } : {}), signal: request.signal }) } satisfies ProviderTestResponse); }
          catch (failure) {
            // Only OmniWarrant's own sentences go back: strict offline mode's refusal, or what the provider still needs in Settings.
            if (isOutboundRefusal(failure)) throw new HttpError(409, failure.message);
            if (failure instanceof ProviderTestSetupError) throw new HttpError(400, failure.message);
            throw failure;
          }
        }
        const credentialRoute = path.match(/^\/api\/providers\/(openai|anthropic|morph|custom:[a-f0-9-]{36})\/credentials$/);
        if (credentialRoute) {
          if (method !== "POST" && method !== "DELETE") throw new HttpError(405, "Method not allowed.");
          const provider = credentialRoute[1] as CredentialProvider;
          const input = await body(request);
          if (method === "DELETE") {
            if (!emptyBodySchema.safeParse(input).success) throw new HttpError(400, "Removing saved credentials expects an empty JSON object.");
            try { return json({ settings: await workspace.removeCredential(provider) }); }
            catch (failure) {
              if (failure instanceof SecretsLockedError) throw new HttpError(409, failure.message);
              throw new HttpError(500, "Could not finish removing the saved API key. Check the OmniWarrant data directory and retry.");
            }
          }
          const parsed = credentialSchema.safeParse(input);
          if (!parsed.success) throw new HttpError(400, "Provide a nonempty API key of at most 8192 characters, without whitespace or control characters.");
          // A key the provider refuses is not saved. The message is OmniWarrant's own, never the provider's response.
          try { await workspace.verifyCredential?.(provider, parsed.data.key); }
          catch (failure) { throw new HttpError(400, failure instanceof KeyRejectedError ? failure.message : "Could not check the API key. Try again."); }
          try { return json({ settings: await workspace.configureCredential(provider, parsed.data.key) }); }
          catch (failure) {
            if (failure instanceof SecretsLockedError) throw new HttpError(409, failure.message);
            throw new HttpError(500, "Could not finish saving the API key. Check the OmniWarrant data directory and retry.");
          }
        }
        if (path === "/api/directories/list") {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          return json(await listDirectories(directoryListSchema.parse(await body(request))));
        }
        if (path === "/api/directories/pick") {
          if (method !== "POST") throw new HttpError(405, "Method not allowed.");
          if (!emptyBodySchema.safeParse(await body(request)).success) throw new HttpError(400, "Choosing a folder expects an empty JSON object.");
          if (picking) throw new FolderPickerError(409, "A folder chooser is already open. Finish or cancel it first.");
          picking = true;
          // The user may keep the native dialog open well past the default idle timeout.
          server.timeout(request, 0);
          try {
            const chosen = await pickDirectory(request.signal);
            return json({ path: typeof chosen === "string" && chosen ? chosen : null });
          } finally { picking = false; }
        }
        if (path === "/api" || path.startsWith("/api/")) throw new HttpError(404, "API route not found.");
        if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed.");
        // The sign-in link `omniwarrant` opens: the code is spent, the browser gets its cookie and is sent to the page without the code in its address.
        if (access && method === "GET" && path === "/" && url.searchParams.has(SIGN_IN_PARAMETER)) {
          if (!access.redeemCode(url.searchParams.get(SIGN_IN_PARAMETER) ?? "")) return signInPage(headers, method, "This sign-in link has expired or was already used.");
          headers.set("Set-Cookie", access.newCookie(server.port!));
          headers.set("Location", "/");
          return new Response(null, { status: 303, headers });
        }
        const file = await dashboardFile(webDir, path, standalone && options.webDir === undefined);
        if (!file) {
          if (path === "/" && !existsSync(resolve(webDir, "index.html"))) {
            return new Response("The dashboard has not been built. Run `bun run build`, then start OmniWarrant again.", { status: 503, headers });
          }
          throw new HttpError(404, "File not found.");
        }
        // The page itself is only for a signed-in browser (scripts, styles and images hold nothing of the dashboard's data and stay open).
        if (access && extname(file) === ".html" && !access.hasSession(request, server.port!)) return signInPage(headers, method);
        const asset = Bun.file(file);
        headers.set("Content-Type", asset.type || "application/octet-stream");
        if (extname(file) !== ".html" && path.startsWith("/assets/")) headers.set("Cache-Control", "public, max-age=31536000, immutable");
        return new Response(method === "HEAD" ? null : asset, { headers });
      } catch (value) {
        const error = value instanceof Error ? value : new Error("The local request failed.");
        const status = errorStatus(error);
        const message = error instanceof z.ZodError
          ? "Invalid request data. Check the supplied fields and values."
          : error instanceof URIError ? "The URL is malformed."
          : status >= 500 && !(error instanceof HttpError) && !(error instanceof FolderPickerError) ? "The local request could not be completed. Check the OmniWarrant data directory and try again."
          : error.message;
        return json({ error: message }, error instanceof URIError ? 400 : status);
      }
    },
  });
  // The port it listens on (a port of 0 is one the system picked): the egress proxy of every pentest this process starts refuses it.
  noteServingPort(server.port);
  return server;
}
