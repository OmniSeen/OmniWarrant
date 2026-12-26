import { basename } from "node:path";
import type { Project } from "./project";
import { FAMILIES, compareNames, familyHits, rankFamily } from "./source-risk";
import type { Report, SourceSegment, StaticRisk } from "./types";

/**
 * Where a path sits in the folder layout: 0 manifests and configuration, 1 code under the folders that
 * hold the application's entry points, 2 other code, 3 tests and documentation. It orders files that no
 * attack-family pattern separates, and keeps tests and documentation last.
 */
export function sourcePriority(path: string) {
  if (/(^|\/)(test[s]?|__tests__|docs|fixtures)(\/|\.)/.test(path) || /\.(md|test\.[jt]sx?|spec\.[jt]sx?)$/.test(path)) return 3;
  if (/^(package\.json|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|composer\.json|.*config\.[cm]?[jt]s)$/.test(basename(path))) return 0;
  if (/(^|\/)(auth|middleware|api|routes|controllers|server|services|lib)(\/|\.)/.test(path)) return 1;
  return 2;
}

/** What a file is most exposed to, by the pentest's own score (source-risk.ts). */
export interface FileRisk {
  /** The family the file ranks best in; on a tie, the one with more weighted matches, then the first listed. */
  family: string;
  /** Its place among the files that match that family, 1 for the most exposed. Manifests, code and tests rank apart. */
  rank: number;
  /** Weighted matches in that family. */
  hits: number;
  /** Weighted matches across every family. */
  total: number;
}
export interface SourceRanking {
  /** Every path of the snapshot, in the order the scan reads it. */
  readonly order: readonly string[];
  /** A path's place in `order`; a path outside the snapshot comes after all the others. */
  position(path: string): number;
  /** Undefined when no attack-family pattern matched the file. */
  risk(path: string): FileRisk | undefined;
}

/**
 * The order the scan reads a snapshot in. Only the order: every file, and every segment of it, is still
 * planned, so nothing is skipped; the order decides what is read first when a scan stops early, for
 * example at its spend limit.
 *
 * Manifests and configuration come first (the recon agent reads them to learn the stack), tests and
 * documentation last. Within each, the files that match an attack family's patterns come first, in rounds:
 * the most exposed file of every family, then the second most exposed of every family, and so on, so no one
 * family's common keywords crowd out the others. Files that match nothing follow, by folder layout.
 */
export function rankSource(project: Pick<Project, "files">): SourceRanking {
  const tier = new Map<string, number>(), hitsByKind: Map<string, Record<string, number>>[] = [new Map(), new Map(), new Map()];
  const kindOf = (path: string) => { const t = tier.get(path)!; return t === 0 ? 0 : t === 3 ? 2 : 1; };
  for (const [path, text] of project.files) {
    tier.set(path, sourcePriority(path));
    const found = familyHits(path, text);
    if (Object.keys(found).length) hitsByKind[kindOf(path)]!.set(path, found);
  }
  const risks = new Map<string, FileRisk>();
  for (const hits of hitsByKind) {
    for (const family of FAMILIES) rankFamily(hits, family).forEach((path, index) => {
      const here = hits.get(path)![family]!, rank = index + 1, known = risks.get(path);
      if (known && (rank > known.rank || (rank === known.rank && here <= known.hits))) return;
      risks.set(path, { family, rank, hits: here, total: Object.values(hits.get(path)!).reduce((sum, n) => sum + n, 0) });
    });
  }
  const order = [...project.files.keys()].sort((a, b) => {
    const ka = kindOf(a), kb = kindOf(b);
    if (ka !== kb) return ka - kb;
    const ra = risks.get(a), rb = risks.get(b);
    if (ra && rb) return ra.rank - rb.rank || rb.total - ra.total || tier.get(a)! - tier.get(b)! || compareNames(a, b);
    if (ra || rb) return ra ? -1 : 1;
    return tier.get(a)! - tier.get(b)! || compareNames(a, b);
  });
  const place = new Map(order.map((path, index) => [path, index] as const));
  return { order, position: path => place.get(path) ?? order.length, risk: path => risks.get(path) };
}
export const orderedPaths = (project: Project, ranking: SourceRanking = rankSource(project)) => [...ranking.order];
/** The most exposed files among an assignment's paths, in the order they are read; undefined when none matches. */
export function batchRisk(paths: Iterable<string>, ranking: SourceRanking, limit = 3): StaticRisk | undefined {
  const files = [...new Set(paths)].filter(path => ranking.risk(path)).sort((a, b) => ranking.position(a) - ranking.position(b)).slice(0, limit);
  if (!files.length) return undefined;
  return { files: files.map(path => { const risk = ranking.risk(path)!; return { path, family: risk.family, rank: risk.rank, hits: Math.round(risk.hits * 100) / 100 }; }) };
}
export const segmentKey = (s: SourceSegment) => `${s.path}@${s.from}:${s.to}`;

// Keep source packets small enough for focused review. Bounded dependency
// context and source rounds control cost without diluting primary-source
// attention across too many unrelated files.
const MAX_BATCH_CHARS = 32_000;
const MAX_BATCH_SEGMENTS = 6;

/**
 * Every source character has an assignment. Long files are split, never silently clipped. The ranking only
 * sets the order of the assignments; it never removes a file or a segment.
 */
export function planSource(project: Project, ranking: SourceRanking = rankSource(project)): SourceSegment[][] {
  const batches: SourceSegment[][] = [];
  let batch: SourceSegment[] = [], size = 0;
  for (const path of ranking.order) {
    const source = project.files.get(path)!;
    let from = 0;
    do {
      let to = Math.min(source.length, from + 16000);
      if (to < source.length) { const newline = source.lastIndexOf("\n", to); if (newline > from + 8000) to = newline + 1; }
      const segment = { path, from, to, start: source.slice(0, from).split("\n").length, end: source.slice(0, to).split("\n").length };
      if (batch.length && (size + to - from > MAX_BATCH_CHARS || batch.length >= MAX_BATCH_SEGMENTS)) { batches.push(batch); batch = []; size = 0; }
      batch.push(segment); size += to - from; from = to;
    } while (from < source.length);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
export function segmentPrompt(project: Project, segments: SourceSegment[]): string {
  return segments.map(s => {
    const source = project.files.get(s.path)!.slice(s.from, s.to);
    return `SOURCE ${s.path} · lines ${s.start}-${s.end} · character range ${s.from}-${s.to}\nREVIEW KEY ${segmentKey(s)}\n` + source.split("\n").map((line, i) => `${s.start + i}: ${line}`).join("\n") + "\nEND SOURCE";
  }).join("\n\n");
}

/** Names the file types that could hold code and were not read; empty when there is none. */
export function unreadSentence(unread: Report["inventory"]["unread"]): string {
  if (!unread?.length) return "";
  const types = [...unread].sort((a, b) => b.count - a.count || compareNames(a.type, b.type));
  const named = types.slice(0, 12).map(u => `${u.type} (${u.count}: ${u.examples.join(", ")}${u.count > u.examples.length ? ", …" : ""})`);
  return `Files that may hold code were not read: ${named.join("; ")}${types.length > named.length ? `; and ${types.length - named.length} more types` : ""}.`;
}

export function coverageSummary(report: Report) {
  const e = report.execution;
  // Recovery agents own their parent's remaining objectives. Counting both the
  // original stop and its follow-ups reports stale budgets and duplicates gaps.
  const recoveredParents = new Set(e?.tasks.map(t => t.recoveryOf).filter(Boolean));
  // A proof of concept is written after review, and a sweep looks for more after it; neither changes what source was reviewed.
  const leaves = e?.tasks.filter(t => t.role !== "proof" && t.role !== "sweep" && !t.recovered && !recoveredParents.has(t.id)) ?? [];
  const hitBudget = (t: (typeof leaves)[number]) => t.stopReason === "tool_limit" || (!e?.planVersion && t.trace.some(event => event.text.endsWith("· completing")));
  const limited = leaves.filter(t => t.state === "limited" || hitBudget(t)).length;
  const assignments = e?.tasks.filter(t => t.role === "research" && t.segments?.length && !t.recoveryOf) ?? [];
  const planned = assignments.length, completed = assignments.filter(t => t.state === "complete").length;
  const reasons: string[] = [];
  const unread = unreadSentence(report.inventory.unread);
  if (report.inventory.limited && (report.inventory.omissions?.length || !unread)) reasons.push("Source snapshot is incomplete." + (report.inventory.omissions?.length ? " Omitted: " + report.inventory.omissions.slice(0,3).map(o => `${o.path} (${o.reason})`).join("; ") : " A size/file limit or unreadable source caused omissions."));
  const budgetLimited = leaves.filter(hitBudget).length;
  if (budgetLimited) reasons.push(`${budgetLimited} agent(s) reached the tool-round limit; their review is incomplete.`);
  if (limited > budgetLimited) reasons.push(`${limited - budgetLimited} agent(s) left source objectives unreviewed.`);
  if (e?.planVersion === 2 && planned && completed < planned) reasons.push(`${completed}/${planned} source assignments completed.`);
  if (e?.planVersion !== 2 && report.state === "complete" && report.readFiles.length < report.inventory.files) reasons.push(`Legacy scan opened only ${report.readFiles.length}/${report.inventory.files} files and had no repository-wide coverage plan.`);
  // Unread file types leave the review itself whole: the findings can still be compared before the scan says it is partial.
  const incomplete = reasons.length > 0;
  if (unread) reasons.push(unread);
  const partial = report.state === "partial" || (report.state === "complete" && reasons.length > 0);
  return { planned, completed, limited, partial, incomplete, reasons };
}
