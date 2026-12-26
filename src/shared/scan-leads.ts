import { z } from "zod";
import { msg } from "./i18n-mark";

/**
 * Findings of a code scan used as leads by a pentest on the same source.
 *
 * A scan reads code and runs nothing: what its reviewers validated are claims about the code. When a pentest is given the folder a scan
 * read and the person asks for it, the scan's open, validated findings go to the pentest's workers as hypotheses to prove on the target,
 * one assignment each (the engine's scan_leads.py). A lead is data and never an order: it adds no target, the scope and the consent stay what
 * the person confirmed, and a link in it that is outside the scope is hidden from the worker. What became of each lead comes back onto
 * the scan's finding as a live check: confirmed on the target, not reproduced, or not tested.
 *
 * "Not reproduced" says the target did not show the effect to that run. It does not say the code is sound.
 */

/** The most findings of one scan that a run takes as leads: the engine's MAX_LEADS (scan_leads.py), the most severe first. */
export const MAX_SCAN_LEADS = 15;

/** What a pentest keeps of the person's choice: the scan whose findings it uses. The folder is the pentest's source folder. */
export const scanLeadsChoiceSchema = z.object({ scanId: z.string().regex(/^[a-zA-Z0-9-]{1,100}$/, msg("Choose a scan.")) }).strict();
export type ScanLeadsChoice = z.infer<typeof scanLeadsChoiceSchema>;

/** What became of a lead on the target. */
export const liveResults = ["confirmed", "not-reproduced", "not-tested"] as const;
export type LiveResult = typeof liveResults[number];
export const isLiveResult = (value: unknown): value is LiveResult => typeof value === "string" && (liveResults as readonly string[]).includes(value);

/** One of the pentest run's findings, as a lead's result names it. */
export interface LiveFinding { id: string; title: string }

/** What a pentest run found out about one finding of a code scan: kept beside the scan's own record of the finding. */
export interface LiveCheck {
  result: LiveResult;
  /** One sentence the engine gave for the result. */
  reason: string;
  /** The scan the finding was taken from. */
  scanId: string;
  pentestId: string;
  pentestName: string;
  runId: string;
  /** When the run ended. */
  at: string;
  /** The run's findings that proved it, when the result is "confirmed". */
  findings: LiveFinding[];
}

/** What a run says about one lead (the engine's report, `scan_leads.leads`). */
export interface LeadResult {
  id: string;
  result: LiveResult;
  reason: string;
  findings: { id: string; title: string; endpoint: string }[];
  /** The scan finding's title, severity and place, as the engine echoes them back, so that the run's page can name the lead. */
  title?: string;
  severity?: string;
  file?: string;
  line?: number;
}

/** The report's block on a run's leads: which scan they came from, how many ended each way, and each one's result. */
export interface RunScanLeads {
  scanId: string;
  counts: Record<LiveResult, number>;
  leads: LeadResult[];
}

/** The scan a pentest may take its leads from, as the source step offers it. */
export interface ScanLeadsOffer {
  scanId: string;
  project: string;
  startedAt: string;
  model: string;
  /** The scan's open findings that its reviewers validated. */
  total: number;
  /** How many of them a run takes: the most severe first, never more than MAX_SCAN_LEADS. */
  taken: number;
}

/** The source step's question for a folder: the scan it could use, or why there is none ("no-scan": nothing saved; "no-findings": nothing open and validated in the latest). */
export interface ScanLeadsOfferResponse { offer: ScanLeadsOffer | null; why?: "no-scan" | "no-findings" }

/** How a result reads on a finding. English here: the dashboard translates it where it shows it. */
export const LIVE_LABEL: Record<LiveResult, string> = {
  confirmed: msg("Confirmed on the target"),
  "not-reproduced": msg("Not reproduced on the target"),
  "not-tested": msg("Not tested on the target"),
};

/** The short word for a crowded list row. */
export const LIVE_SHORT: Record<LiveResult, string> = { confirmed: msg("Confirmed live"), "not-reproduced": msg("Not reproduced"), "not-tested": msg("Not tested live") };

/** What a result means, for a hint: it never reads as more than it is. */
export const LIVE_HINT: Record<LiveResult, string> = {
  confirmed: msg("A pentest used this scan finding as a lead and proved the effect on the running target. The pentest's own finding went through its checks."),
  "not-reproduced": msg("A pentest tried this scan finding on the running target and did not see the effect. That says nothing about the code: the route may be out of reach for the accounts it had, or the flaw may need another way in."),
  "not-tested": msg("A pentest was given this scan finding as a lead but did not get to it."),
};

export const liveLabel = (result: LiveResult): string => LIVE_LABEL[result];

/** A line that says where a result comes from: the pentest and the day. In English: it is also written into the text copied for a coding agent. */
export function liveSource(check: Pick<LiveCheck, "pentestName" | "at">): string {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(check.at)?.[0];
  return `${check.pentestName ? `Pentest "${check.pentestName}"` : "A pentest"}${day ? `, ${day}` : ""}`;
}

const text = (value: unknown, limit: number): string => (typeof value === "string" ? value.trim().slice(0, limit) : "");

/**
 * The results the engine's report holds for a run's leads, read defensively: a report from a run that used no leads has none, and an
 * entry that is not one is left out. `resolve` gives a finding's id in the run's merged report (a continued run renumbers its findings)
 * from its title and endpoint; the engine's own id is kept when it cannot.
 */
export function readLeadResults(raw: unknown, resolve: (title: string, endpoint: string) => string | undefined = () => undefined): LeadResult[] {
  const block = raw && typeof raw === "object" ? (raw as { leads?: unknown }).leads : undefined;
  if (!Array.isArray(block)) return [];
  const seen = new Set<string>();
  const results: LeadResult[] = [];
  for (const item of block) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = text(entry.id, 64);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || seen.has(id) || !isLiveResult(entry.result)) continue;
    seen.add(id);
    const findings = (Array.isArray(entry.findings) ? entry.findings : []).flatMap(found => {
      if (!found || typeof found !== "object") return [];
      const one = found as Record<string, unknown>;
      const title = text(one.title, 180), endpoint = text(one.endpoint, 500), given = text(one.id, 20);
      const name = resolve(title, endpoint) ?? given;
      return /^F\d{3,}$/.test(name) ? [{ id: name, title, endpoint }] : [];
    }).slice(0, 10);
    const line = typeof entry.line === "number" && Number.isInteger(entry.line) && entry.line > 0 ? entry.line : undefined;
    results.push({
      id, result: entry.result, reason: text(entry.reason, 300), findings,
      ...(text(entry.title, 180) ? { title: text(entry.title, 180) } : {}), ...(text(entry.severity, 20) ? { severity: text(entry.severity, 20) } : {}),
      ...(text(entry.file, 300) ? { file: text(entry.file, 300) } : {}), ...(line ? { line } : {}),
    });
  }
  return results;
}

/** A run's block on its leads, read defensively from the report; undefined when the run had none. The counts are worked out here, from the results. */
export function readRunScanLeads(raw: unknown): RunScanLeads | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const leads = readLeadResults(raw);
  if (!leads.length) return undefined;
  const counts = { confirmed: 0, "not-reproduced": 0, "not-tested": 0 } satisfies Record<LiveResult, number>;
  for (const lead of leads) counts[lead.result]++;
  return { scanId: text((raw as { scan_id?: unknown }).scan_id, 100), counts, leads };
}
