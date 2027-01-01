import { ExportError, buildExport, fileSlug, prepareFinding, type ExportSource } from "../core/findings-export";
import { scanReport } from "../core/findings-report";
import { redactPatterns } from "../harnesses/pentest/redaction";
import type { FindingRecord, Report } from "../shared/contracts";
import { exportRequestSchema } from "../shared/findings-export";

/** What the export routes read of the dashboard's workspace: the same methods the Findings page and a scan's page use. */
export interface ExportWorkspace {
  listFindings(): Promise<FindingRecord[]>;
  listScanFindings(scanId: string): Promise<FindingRecord[]>;
  getScan(scanId: string): Promise<Report>;
  pentests?: {
    findings: NonNullable<ExportSource["pentestFindings"]>;
    runFindings: NonNullable<ExportSource["runFindings"]>;
    runExchanges?: ExportSource["runExchanges"];
  } | undefined;
}

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  /** The response headers every answer of the dashboard starts from (its security headers). */
  headers: Headers;
  workspace: ExportWorkspace;
  version: string;
  /** Reads the request's JSON body, after the local mutation guard (X-OmniWarrant-Client and application/json). */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
  /** For a test: the moment the file is made at. */
  now?: () => Date;
}

/** What an export reads, from the workspace. */
export function exportSource(workspace: ExportWorkspace): ExportSource {
  const pentests = workspace.pentests;
  return {
    codeFindings: () => workspace.listFindings(),
    scanFindings: scanId => workspace.listScanFindings(scanId),
    ...(pentests ? {
      pentestFindings: () => pentests.findings(),
      runFindings: (pentestId, runId) => pentests.runFindings(pentestId, runId),
      ...(pentests.runExchanges ? { runExchanges: (pentestId: string, runId: string, ids: readonly string[]) => pentests.runExchanges!(pentestId, runId, ids) } : {}),
    } : {}),
  };
}

/** The headers of a file the person downloads: the dashboard's own, with what the file is and what is in it. */
function download(headers: Headers, type: string, name: string, extra: Record<string, string> = {}): Headers {
  const answer = new Headers(headers);
  answer.set("Content-Type", type);
  answer.set("Content-Disposition", `attachment; filename="${name}"`);
  for (const [key, value] of Object.entries(extra)) answer.set(key, value);
  // Read by the page when it is served from another local origin in development.
  answer.set("Access-Control-Expose-Headers", "Content-Disposition, X-OmniWarrant-Findings, X-OmniWarrant-Export-Notes");
  return answer;
}

/** A code scan's report as Markdown, with the name its file takes. Secrets that look like secrets are masked. */
export async function scanReportFile(workspace: Pick<ExportWorkspace, "getScan" | "listScanFindings">, id: string, when: Date, version: string): Promise<{ name: string; text: string }> {
  const scan = await workspace.getScan(id);
  const findings = (await workspace.listScanFindings(id)).map(finding => prepareFinding(finding, { evidence: true, notes: false }));
  return {
    text: redactPatterns(scanReport(scan, findings, { generatedAt: when, version })),
    name: `omniwarrant-scan-${fileSlug(scan.project, 40) || "project"}-${when.toISOString().slice(0, 10).replaceAll("-", "")}.md`,
  };
}

/**
 * `POST /api/findings/export` makes the file the Export window asks for and sends it as a download (src/shared/findings-export.ts says what
 * can be asked, src/core/findings-export.ts makes the file). `GET /api/scans/<id>/report` is a code scan's report as Markdown.
 * Both read what the dashboard already shows and change nothing; neither sends anything anywhere. Returns undefined when the path is not one of these.
 */
export async function exportRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, headers, workspace, json } = context;
  const now = context.now ?? (() => new Date());
  try {
    if (path === "/api/findings/export") {
      if (method !== "POST") return json({ error: "Method not allowed." }, 405);
      const parsed = exportRequestSchema.safeParse(await context.body(request));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const field = issue?.path.join(".");
        return json({ error: issue ? `${field ? `${field}: ` : ""}${issue.message}` : "Invalid export request." }, 400);
      }
      const result = await buildExport(exportSource(workspace), parsed.data, { now: now(), version: context.version });
      // What could not be done, for the window to say after the download (a header holds ASCII only, so it is escaped).
      const notes = result.notes.join(" ").slice(0, 600);
      return new Response(result.body, { headers: download(headers, result.contentType, result.name, {
        "X-OmniWarrant-Findings": String(result.count), ...(notes ? { "X-OmniWarrant-Export-Notes": encodeURIComponent(notes) } : {}),
      }) });
    }
    const scanReportRoute = path.match(/^\/api\/scans\/([a-zA-Z0-9-]+)\/report$/);
    if (scanReportRoute) {
      if (method !== "GET") return json({ error: "Method not allowed." }, 405);
      const made = await scanReportFile(workspace, scanReportRoute[1]!, now(), context.version);
      return new Response(made.text, { headers: download(headers, "text/markdown; charset=utf-8", made.name) });
    }
  } catch (error) {
    if (error instanceof ExportError) return json({ error: error.message }, error.status);
    throw error;
  }
  return undefined;
}
