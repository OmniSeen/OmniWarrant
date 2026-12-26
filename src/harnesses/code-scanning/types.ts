import { z } from "zod";
import { providerIds, isCustomRef } from "../../shared/providers";
import { localChecksSchema } from "../../shared/local-checks";
import { disclosureStates, NOTE_MAX, ratedSeverity, REASON_MAX, triageStatuses } from "../../shared/triage";

export const MAX_WORKERS = 100;
export const severities = ["critical", "high", "medium", "low"] as const;
/** What a person decides about a finding (src/shared/triage.ts); `resolved` and `dismissed` are the older names, still valid. */
export const statuses = triageStatuses;
/** Shared by every agent that assigns severity, so ratings are comparable. */
export const SEVERITY_RUBRIC = "Severity rubric. critical: an unauthenticated attacker, or any self-registered user, can execute code or commands, bypass authentication, take over other accounts, gain admin privileges, or read, modify or delete other users' data or arbitrary server files. high: the same kinds of impact but needing a meaningful precondition (a privileged account, victim interaction such as stored XSS, a non-default configuration), or exposure of secrets or credentials. medium: impact limited in scope, such as partial data disclosure, SSRF without shown internal reach, CSRF, open redirect or business-logic abuse with bounded loss. low: hardening and defense-in-depth gaps with little direct impact. Rate the realistic impact if exploited from the source; do not lower severity only because exploitation was not run.";
export const candidateSchema = z.object({
  title: z.string().min(1).max(180), severity: z.enum(severities),
  cwe: z.string().regex(/^CWE-\d+$/), file: z.string().min(1).max(500),
  line: z.number().int().positive(), endLine: z.number().int().positive(),
  summary: z.string().min(1).max(5000), evidence: z.string().min(1).max(6000),
  dataFlow: z.string().min(1).max(5000), impact: z.string().min(1).max(3000),
  remediation: z.string().min(1).max(5000),
});
/**
 * A defense that many routes or sinks share (a middleware, an authentication wrapper, a validator, a
 * sanitizer, a query-layer base class). The recon pass lists them once so that the reviewers who
 * try to disprove a candidate know where to look, and so that a rejection can point at the code.
 */
export const defenseKinds = ["authentication", "authorization", "validation", "sanitization", "framework", "other"] as const;
export const MAX_DEFENSES = 25;
export const defenseSchema = z.object({
  name: z.string().min(1).max(120), kind: z.enum(defenseKinds),
  file: z.string().min(1).max(500), line: z.number().int().positive(),
  covers: z.string().min(1).max(500),
  /** What it does not cover, such as the one output context an encoder is written for. Empty when none is known. */
  limits: z.string().max(500),
});
export type Defense = z.infer<typeof defenseSchema>;
/**
 * The project model as stored. `defenses` is the catalogue; reports saved before it existed lack it,
 * so it is optional here and required of the recon agent (`reconAnswerSchema`).
 */
export const reconSchema = z.object({
  overview: z.string().max(6000), stack: z.array(z.string()).max(30),
  entryPoints: z.array(z.string()).max(40), trustBoundaries: z.array(z.string()).max(30),
  risks: z.array(z.string()).max(12),
  defenses: z.array(defenseSchema).max(MAX_DEFENSES).optional(),
});
/** What the recon agent returns: the project model and the defense catalogue, which it must give (an empty list is valid). */
export const reconAnswerSchema = reconSchema.extend({ defenses: z.array(defenseSchema).max(MAX_DEFENSES) });
export type Recon = z.infer<typeof reconSchema>;
export const huntSchema = z.object({ findings: z.array(candidateSchema).max(12) });
/**
 * Whether a reviewed segment's defect reached the findings: "none" (no defect),
 * "reported" (in findings, or an existing candidate covers it) or "unreported"
 * (the reason describes a defect that is not in findings). An unreported
 * defect sends the segment to a recovery agent that files it.
 */
export const reviewDefects = ["none", "reported", "unreported"] as const;
const segmentReviewSchema = z.object({ key: z.string(), status: z.enum(["reviewed", "unreviewed"]), reason: z.string().min(1).max(1500) });
/** What a research agent returns. `defect` is required of the model. */
export const sourceReviewSchema = huntSchema.extend({
  reviews: z.array(segmentReviewSchema.extend({ defect: z.enum(reviewDefects) })).max(32),
});
/** Reviews as stored; checkpoints written before `defect` existed lack it. */
const storedReviewsSchema = z.array(segmentReviewSchema.extend({ defect: z.enum(reviewDefects).optional() })).max(32);
/**
 * The three gates a candidate must pass to be a finding: the code can run in production
 * (`reachable`), data the attacker chooses reaches the sink (`controlled`), and exploiting it
 * gives the attacker something they lack (`capability`). Each is decided from code that was read.
 */
export const gateNames = ["reachable", "controlled", "capability"] as const;
export const gateStates = ["pass", "fail", "unknown"] as const;
export type GateName = typeof gateNames[number];
export type GateState = typeof gateStates[number];
export const gatesSchema = z.object({ reachable: z.enum(gateStates), controlled: z.enum(gateStates), capability: z.enum(gateStates) });
export type Gates = z.infer<typeof gatesSchema>;
/**
 * A place in the source that a reviewer points at: the code found at `file`, `line` to `endLine`,
 * and the gate it speaks to. A rejection must carry one for a gate it says fails; "no citation, no
 * rejection". As stored, `code` is the source text of that range, not the reviewer's quotation of it.
 */
export const citationSchema = z.object({
  gate: z.enum(gateNames), file: z.string().min(1).max(500),
  line: z.number().int().positive(), endLine: z.number().int().positive(),
  code: z.string().min(1).max(2000),
});
export type Citation = z.infer<typeof citationSchema>;
export const MAX_CITATIONS = 4;
/**
 * One reviewer's verdict as stored. Verdicts recorded before the gates existed have neither `gates`
 * nor `citations`, so both are optional here and required of the reviewer (`reviewAnswerSchema`).
 */
export const verdictSchema = z.object({
  verdict: z.enum(["validated", "rejected", "uncertain"]),
  reason: z.string().min(1).max(5000), severity: z.enum(severities),
  gates: gatesSchema.optional(), citations: z.array(citationSchema).max(MAX_CITATIONS).optional(),
});
/** What an advocate, skeptic or judge returns. The gates and the (possibly empty) citations are required. */
export const reviewAnswerSchema = verdictSchema.extend({ gates: gatesSchema, citations: z.array(citationSchema).max(MAX_CITATIONS) });
export type ReviewAnswer = z.infer<typeof reviewAnswerSchema>;
/** The reviewers' verdicts kept with a finding, so a view of one finding needs nothing else from the scan. */
const verdictSummarySchema = z.object({
  verdict: z.enum(["validated", "rejected", "uncertain"]),
  gates: gatesSchema.optional(), citations: z.array(citationSchema).max(MAX_CITATIONS).optional(),
});
export const verdictsSchema = z.object({ advocate: verdictSummarySchema.optional(), validator: verdictSummarySchema.optional(), judge: verdictSummarySchema.optional() });
export type Verdicts = z.infer<typeof verdictsSchema>;
export type VerdictSummary = z.infer<typeof verdictSummarySchema>;
/**
 * What a sweep records. After a finding is confirmed, the scan searches the snapshot for other places with
 * the same root cause and settles each one: "finding" (a candidate for the reviewers, or one that already
 * holds the place), "eliminated" (the code that stops it is cited, and found where it is cited) or
 * "downgraded" (not exploitable as it stands, or not settled from the code that was read). Every place
 * ends in exactly one of the three, so the counts of a scan add up.
 */
export const sweepDispositions = ["finding", "eliminated", "downgraded"] as const;
export type SweepDisposition = typeof sweepDispositions[number];
/** The most places one sweep settles; the rest are counted and left unreviewed, so a sweep has a ceiling on what it costs. */
export const MAX_SWEEP_OCCURRENCES = 12;
/** The most new candidates one sweep files: each goes on to three reviewers and a proof of concept. */
export const MAX_SWEEP_NEW = 5;
/** The most new candidates the sweeps of one scan file between them: the ceiling on what sweeping adds to a scan's review. */
export const MAX_SWEEP_SCAN = 25;
export const MAX_SWEEP_QUERIES = 6;
export const sweepOccurrenceSchema = z.object({
  file: z.string().min(1).max(500), line: z.number().int().positive(), endLine: z.number().int().positive(),
  disposition: z.enum(sweepDispositions), reason: z.string().min(1).max(1500),
  /** "eliminated": the code that stops it, as it is in the source (never the model's copy of it). */
  defense: citationSchema.optional(),
  /** "finding", and a place that a candidate already covered: the candidate that holds it. */
  findingId: z.string().optional(),
});
export const sweepSchema = z.object({
  status: z.enum(["swept", "unavailable"]),
  /** The root cause that was searched for, in a sentence, and the literal strings that were searched. */
  pattern: z.string().max(600), queries: z.array(z.string().max(200)).max(MAX_SWEEP_QUERIES),
  occurrences: z.array(sweepOccurrenceSchema).max(MAX_SWEEP_OCCURRENCES),
  /** Places that matched beyond MAX_SWEEP_OCCURRENCES: counted, not settled. */
  unreviewed: z.number().int().nonnegative(),
  /** Places in tests and documentation, which a sweep leaves out. */
  outOfScope: z.number().int().nonnegative(),
  /** Why a sweep is "unavailable". */
  reason: z.string().max(1500).optional(),
});
export type Sweep = z.infer<typeof sweepSchema>;
export type SweepOccurrence = z.infer<typeof sweepOccurrenceSchema>;
export const pocLanguages = ["bash", "python", "javascript", "http"] as const;
/** What the proof-of-concept agent returns for one confirmed finding. */
export const proofSchema = z.object({
  possible: z.boolean(), reason: z.string().max(1500), language: z.enum(pocLanguages),
  prerequisites: z.string().max(1500), script: z.string().max(10000), expected: z.string().max(1500),
});
/**
 * A proof of concept written from the source for a confirmed finding. OmniWarrant
 * never runs it: a scan reads code and has no running target. "unavailable"
 * says why none was written.
 */
export const pocSchema = z.object({
  status: z.enum(["written", "unavailable"]), language: z.enum(pocLanguages).optional(),
  script: z.string().max(10000).optional(), prerequisites: z.string().max(1500).optional(),
  expected: z.string().max(1500).optional(), reason: z.string().max(1500).optional(),
  // What a check of the script found that the reader should look at before running it.
  warnings: z.array(z.string().max(300)).max(8).optional(),
});
export type ProofOfConcept = z.infer<typeof pocSchema>;
const reviewedCandidateSchema = candidateSchema.extend({
  id: z.string(), validation: z.enum(["pending", "validated", "rejected", "uncertain"]), validationReason: z.string(),
  poc: pocSchema.optional(),
  /** The number the model gave when it is not a CWE the embedded catalogue knows: `cwe` is then CWE-0 (src/core/knowledge.ts). */
  cweClaimed: z.string().regex(/^CWE-\d+$/).optional(),
  /** What each reviewer decided, with its gates and the code it cited; absent on findings judged before they were kept. */
  verdicts: verdictsSchema.optional(),
  /** What the sweep of this finding found elsewhere; set once the finding is confirmed and its sweep has run. */
  sweep: sweepSchema.optional(),
  /** Set on a finding that a sweep filed: the confirmed finding whose sweep found it. Such a finding is not swept again. */
  sweepOf: z.string().optional(),
});
export const findingSchema = reviewedCandidateSchema.extend({
  duplicateReports: z.array(reviewedCandidateSchema).optional(),
});
/** A finding's triage as stored. Files from before the reason and the disclosure state existed have neither, and read as they were. */
export const triageSchema = z.object({
  status: z.enum(statuses), note: z.string().max(NOTE_MAX),
  reason: z.string().max(REASON_MAX).optional(), disclosure: z.enum(disclosureStates).optional(),
  /** The owner's rating, when it is not the model's. */
  severity: z.enum(severities).optional(),
  updatedAt: z.string(),
});
export const agentEventSchema = z.object({ at: z.string(), actor: z.string(), text: z.string(), tone: z.enum(["success", "warning", "danger"]).optional() });
export const sourceSegmentSchema = z.object({ path: z.string(), from: z.number(), to: z.number(), start: z.number(), end: z.number() });
export type SourceSegment = z.infer<typeof sourceSegmentSchema>;
/**
 * The files of one source assignment that match the patterns of an attack family, the most exposed first
 * (at most three), each with the family it ranks best in, its place among the files that match that family
 * (1 is the most exposed) and its weighted matches there. The dashboard shows it as the assignment's static
 * risk. It says where the scan reads first, not what is wrong: an assignment whose files match nothing has none.
 */
export const staticRiskSchema = z.object({
  files: z.array(z.object({ path: z.string(), family: z.string().max(80), rank: z.number().int().positive(), hits: z.number().nonnegative() })).max(3),
});
export type StaticRisk = z.infer<typeof staticRiskSchema>;
export const agentTaskSchema = z.object({
  id: z.string(), role: z.enum(["planner", "research", "advocate", "validator", "judge", "proof", "sweep"]), title: z.string(), scope: z.array(z.string()),
  state: z.enum(["queued", "running", "complete", "failed", "blocked", "limited"]), elapsed: z.number(), duration: z.number(), files: z.number(),
  candidate: z.string().optional(), results: z.array(z.number()), trace: z.array(agentEventSchema),
  instruction: z.string().optional(), findingIds: z.array(z.string()).optional(), verdict: verdictSchema.optional(),
  segments: z.array(sourceSegmentSchema).optional(), stopReason: z.enum(["completed", "tool_limit"]).optional(),
  reviews: storedReviewsSchema.optional(), recoveryOf: z.string().optional(), recovered: z.boolean().optional(),
  risk: staticRiskSchema.optional(),
});
export type AgentTask = z.infer<typeof agentTaskSchema>;
export type AgentEvent = z.infer<typeof agentEventSchema>;
export const executionSchema = z.object({
  version: z.literal(1), workers: z.number().int().min(1).max(MAX_WORKERS), steps: z.number().int().min(1).max(30),
  context: z.string(), reasoning: z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
  sourceHash: z.string().optional(), paused: z.boolean(), elapsed: z.number(), cached: z.number(),
  tasks: z.array(agentTaskSchema), events: z.array(agentEventSchema),
  planVersion: z.literal(2).optional(),
  /**
   * 1: the reviewers of this scan decide the three gates, cite code to reject, and receive the defense
   * catalogue. Absent on a scan that began before; resuming it sets 1 and says so in its events, and
   * the reviews it already holds keep their earlier form.
   */
  reviewVersion: z.literal(1).optional(),
});
export const reportSchema = z.object({
  provider: z.string().refine(v => (providerIds as readonly string[]).includes(v) || isCustomRef(v)).optional(),
  version: z.literal(1), id: z.string(), project: z.string(), root: z.string(), model: z.string(),
  startedAt: z.string(), finishedAt: z.string().optional(),
  state: z.enum(["running", "complete", "cancelled", "failed", "partial"]), phase: z.string(), error: z.string().optional(),
  /** Set while the scan is paused at a limit; Resume clears it and continues. */
  paused: z.object({ reason: z.literal("spend"), limitUsd: z.number() }).optional(),
  /**
   * The spend limit this run of the scan works under and what it has spent of it so far, for the page's gauge. The limit counts each run
   * apart (Resume starts a fresh allowance), so this is not `usage.costUsd`, which adds every run. Absent where no limit can apply (the
   * model's price is not known, so its spend cannot be measured) and on scans saved before it was kept.
   */
  budget: z.object({ spendUsd: z.number().positive(), spentUsd: z.number().nonnegative() }).optional(),
  inventory: z.object({ files: z.number(), bytes: z.number(), skipped: z.number(), limited: z.boolean(), unread: z.array(z.object({type:z.string(),count:z.number(),examples:z.array(z.string())})).optional(), omissions: z.array(z.object({path:z.string(),reason:z.string()})).optional() }),
  readFiles: z.array(z.string()), recon: reconSchema.optional(), findings: z.array(findingSchema),
  /**
   * `costUsd` is the estimated model spend across every run of this scan, from the
   * model's published prices. It is absent where no price is known (subscription
   * CLIs, unpriced models) and on scans saved before it was recorded.
   */
  usage: z.object({ input: z.number(), output: z.number(), requests: z.number(), costUsd: z.number().nonnegative().optional() }),
  events: z.array(z.object({ at: z.string(), message: z.string() })),
  execution: executionSchema.optional(),
  /** What was checked by rule, without a model: leads on secrets, CI and components. Absent on scans saved before. */
  local: localChecksSchema.optional(),
  /** For a public repository audited from its link (GitHub page): the link. Scans made before 2026-12-26 also kept who confirmed, and when. */
  audit: z.object({ link: z.string(), authorizedBy: z.string().optional(), confirmedAt: z.string().optional() }).optional(),
});
export type Candidate = z.infer<typeof candidateSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type Report = z.infer<typeof reportSchema>;
export type Triage = z.infer<typeof triageSchema>;
export type Status = typeof statuses[number];
export type Severity = typeof severities[number];
export type TriageMap = Record<string, Triage>;
export const rank = (s: Severity) => severities.indexOf(s);
export const stateFor = (id: string, triage: TriageMap): Triage => triage[id] ?? { status: "open", note: "", updatedAt: "" };
/**
 * What a finding's record takes from its triage: the status, the note, the reason and the disclosure state, and its severity, which is
 * the owner's rating when they set one (the model's, as `originalSeverity`, stays on the record). Nothing is added to a finding nobody triaged.
 */
export function triageState(finding: { id: string; severity: Severity }, triage: TriageMap) {
  const { severity: owner, ...state } = stateFor(finding.id, triage);
  return { ...state, ...ratedSeverity(finding.severity, owner) };
}
