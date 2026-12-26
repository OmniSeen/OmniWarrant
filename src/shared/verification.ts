import { msg, say } from "./i18n-mark";
/**
 * How far a pentest finding's proof went, on a scale of 0 to 4, and whether it counts as verified.
 *
 * The engine works both out (src/harnesses/pentest/engine/src/ph4/verification.py keeps the same rules and the same answers:
 * both read tests/evidence_level_cases.json), and this module works them out again from the finding's own record, for a run saved
 * before they were written and to hold a recorded level to what its record proves. They come from what the harness itself saw: the
 * verdict of the independent replay, its own two runs of the proof-of-concept script, the requests of both runs it linked with their
 * hashes, whether the lines the tester quoted are in what the run's commands printed, and any later retest. What the tester or a
 * model declared never enters into it.
 *
 * Levels 3 and 4 hold what the one before them holds, so neither is reached without the one under it. Level 2 does not need the
 * replay: a script the harness ran itself, with its control run, is stronger than a model's replay, so a finding the replay never
 * saw can reach it. A finding the replay rejected stays at 0 whatever else was recorded about it.
 *
 * - 0, not replayed: nothing but the tester's own report supports it. A finding the replay rejected stays here.
 * - 1, validator only: an independent replay saw the effect, and no proof-of-concept script passed.
 * - 2, proof of concept and control: the harness ran the script twice itself, and the effect showed in the attack run and not in the
 *   control run (`poc.status` is "proven"). A script whose control run did not finish counts for nothing.
 * - 3, proof of concept, control and linked traffic: level 2, a request of each run linked with the SHA-256 of what was stored, and
 *   the lines quoted as request and response found in what the run's commands sent or printed.
 * - 4, retested: level 3, and the latest conclusive retest, made later, reproduced the effect. A retest that did not reproduce it,
 *   or could not conclude, never raises a level. Nothing in the engine retests a finding after its run: a finding's `retests` is
 *   what the dashboard's retest keeps, so until there is one no finding reaches 4.
 *
 * A code scan reads source and runs nothing: it has no level and is never "verified" (see inboxVerification).
 *
 * The words here are marked for translation (./i18n-mark). What the report and the copied task for an agent write
 * (evidenceLevelLine, needsLine, verificationLabel) stays English: the screens translate the label themselves.
 */

export const evidenceLevels = [0, 1, 2, 3, 4] as const;
export type EvidenceLevel = typeof evidenceLevels[number];
export const TOP_LEVEL: EvidenceLevel = 4;

export const verificationStates = ["verified", "validated", "unverified", "blocked"] as const;
export type Verification = typeof verificationStates[number];

/** What the next level still needs, by code. "rejected" is not a need: the replay did not see the effect, so there is no next level to reach. */
export type Missing =
  | "rejected" | "replay" | "script" | "attack-traffic" | "control-traffic" | "files" | "request-quote" | "response-quote"
  | "replay-quote" | "retest" | "retest-failed";

export interface EvidenceAssessment { level: EvidenceLevel; verification: Verification; missing: Missing[] }

export function isEvidenceLevel(value: unknown): value is EvidenceLevel {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= TOP_LEVEL;
}

const LEVEL_NAMES: Record<EvidenceLevel, string> = {
  0: msg("Not replayed"), 1: msg("Validator only"), 2: msg("Proof of concept and control"), 3: msg("Proof of concept, control and linked traffic"), 4: msg("Retested"),
};
const LEVEL_NOTES: Record<EvidenceLevel, string> = {
  0: msg("nothing but the tester's own report supports it: no independent replay saw the effect and no proof-of-concept script passed with its control run"),
  1: msg("an independent replay saw the effect, and no proof-of-concept script passed with its control run"),
  2: msg("this tool ran a proof-of-concept script twice itself: the effect showed in the attack run and did not in the control run"),
  3: msg("as level 2, and the requests of both runs are linked to the finding with the SHA-256 of what was stored, and the lines quoted as its request and response were found in what the run's commands sent or printed"),
  4: msg("as level 3, and a later retest reproduced the effect"),
};
export const UNRECORDED_LEVEL = msg("Not recorded");
export const UNRECORDED_LEVEL_HINT = msg("This run did not record how far the finding was proven, and its record does not say.");
/** Said under level 3 and 4: the dashboard does not hash the files again, a request opened under Linked traffic is checked. */
const FILES_NOTE = msg("The run checked the stored files against their hashes; each request is checked again when it is opened under Linked traffic.");

/** The name of a level; a finding whose record does not place it says so. */
export const evidenceLevelName = (level: EvidenceLevel | undefined): string => (level === undefined ? UNRECORDED_LEVEL : LEVEL_NAMES[level]);
/** "Level 2" for a crowded list row. */
export const evidenceLevelShort = (level: EvidenceLevel | undefined): string => (level === undefined ? say(UNRECORDED_LEVEL) : say("Level {level}", { level }));
/** "2 of 4, Proof of concept and control", as the report writes it. */
export const evidenceLevelLine = (level: EvidenceLevel | undefined): string => (level === undefined ? UNRECORDED_LEVEL : `${level} of ${TOP_LEVEL}, ${LEVEL_NAMES[level]}`);

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
/** What a level means and what it does not claim. */
export function evidenceLevelHint(level: EvidenceLevel | undefined): string {
  if (level === undefined) return say(UNRECORDED_LEVEL_HINT);
  const hint = say("Level {level} of {top}, {name}: {note}.", { level, top: TOP_LEVEL, name: say(LEVEL_NAMES[level]), note: say(LEVEL_NOTES[level]) });
  return level >= 3 ? `${hint} ${say(FILES_NOTE)}` : hint;
}

const NEEDS: Record<Exclude<Missing, "rejected">, string> = {
  replay: msg("an independent replay that saw the effect"),
  script: msg("a proof-of-concept script that showed the effect, with a control run that did not"),
  "attack-traffic": msg("the attack run's decisive request linked to the finding with the SHA-256 of what was stored"),
  "control-traffic": msg("the control run's request linked to the finding with the SHA-256 of what was stored"),
  files: msg("the stored files of the linked requests to match their SHA-256"),
  "request-quote": msg("the quoted request to be found in what the run's commands sent or printed"),
  "response-quote": msg("the quoted response to be found in what the run's commands printed"),
  "replay-quote": msg("the replay's quoted evidence to be found in what the run's commands printed"),
  retest: msg("a later retest that reproduced the effect"),
  "retest-failed": msg("a later retest that reproduced the effect (the latest one did not reproduce it)"),
};
export const REJECTED_LINE = msg("The independent replay did not see the effect, so the finding stays at level 0.");

/** What the next level still needs, as one sentence, or "" when nothing stands in its way (or there is no next level). */
export function needsLine(found: EvidenceAssessment | undefined): string {
  if (!found) return "";
  if (found.missing.includes("rejected")) return REJECTED_LINE;
  const needs = found.missing.filter((code): code is Exclude<Missing, "rejected"> => code in NEEDS).map(code => NEEDS[code]);
  return needs.length && found.level < TOP_LEVEL ? `Level ${found.level + 1} needs ${needs.join("; ")}.` : "";
}

/** The needs of the next level, one sentence each, for a list on a screen. */
export function needsList(found: EvidenceAssessment | undefined): string[] {
  if (!found) return [];
  if (found.missing.includes("rejected")) return [say(REJECTED_LINE)];
  return found.level < TOP_LEVEL ? found.missing.filter((code): code is Exclude<Missing, "rejected"> => code in NEEDS).map(code => sentence(say(NEEDS[code]))) : [];
}

const STATE_LABELS: Record<Verification, string> = {
  verified: msg("Verified by proof of concept"), validated: msg("Validated by replay"), unverified: msg("Unverified"), blocked: msg("Blocked"),
};
const STATE_SHORT: Record<Verification, string> = { verified: msg("Verified"), validated: msg("Validated"), unverified: msg("Unverified"), blocked: msg("Blocked") };
const STATE_HINTS: Record<Verification, string> = {
  verified: msg("Verified: this tool ran the proof-of-concept script itself, with a control run, and it was proven."),
  validated: msg("Validated: an independent replay saw the effect, but no proof-of-concept script passed."),
  unverified: msg("Unverified: nothing confirmed it. No independent replay saw the effect and no proof-of-concept script passed."),
  blocked: msg("Blocked: a check was tried and could not reach a verdict (the independent replay could not complete the steps, or the lines it quoted are not in the run's records), and no proof-of-concept script passed."),
};
/** For a code scan: the second pass over the code is the only check there is, and nothing is ever run. */
const CODE_HINTS: Partial<Record<Verification, string>> = {
  validated: msg("Validated: a second pass over the code agreed. The code was read, never run."),
  unverified: msg("Unverified: no second pass over the code confirmed it. The code was read, never run."),
};
export const UNRECORDED_STATE = msg("Not recorded");

export const verificationLabel = (state: Verification | undefined): string => (state ? STATE_LABELS[state] : UNRECORDED_STATE);
export const verificationShort = (state: Verification | undefined): string => (state ? STATE_SHORT[state] : UNRECORDED_STATE);
export const verificationHint = (state: Verification | undefined, source: "pentest" | "code" = "pentest"): string =>
  state ? (source === "code" ? CODE_HINTS[state] : undefined) ?? STATE_HINTS[state] : msg("This finding's record does not say what checked it.");

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const validations: readonly unknown[] = ["validated", "uncertain", "pending", "rejected"];

/**
 * Verified, validated, blocked or unverified, from the replay's verdict and the script's status alone. Undefined when the
 * verdict is not one of the four. A finding the replay rejected is never verified, whatever script is recorded for it.
 */
export function verificationOf(finding: object): Verification | undefined {
  const { validation, poc } = finding as { validation?: unknown; poc?: unknown };
  if (!validations.includes(validation)) return undefined;
  if (validation === "rejected") return "unverified";
  if (record(poc).status === "proven") return "verified";
  if (validation === "validated") return "validated";
  return validation === "uncertain" ? "blocked" : "unverified";
}

/** What a code scan's finding says: validated by the second pass, or not. A scan runs nothing, so it is never "verified" and never "blocked". */
export const codeVerification = (finding: object): Verification => ((finding as { validation?: unknown }).validation === "validated" ? "validated" : "unverified");

const isPentest = (finding: object): boolean => (finding as { source?: unknown }).source === "pentest";

/** The verification state a screen shows for a finding of the inbox, whichever harness made it. */
export const inboxVerification = (finding: object): Verification | undefined => (isPentest(finding) ? verificationOf(finding) : codeVerification(finding));

// ------------------------------------------------------------------------------------------------------ the record's parts

const SHA256 = /^[0-9a-f]{64}$/;
const EXCHANGE = /^x-[0-9a-f]{10}$/;
const ROLES: readonly unknown[] = ["baseline", "proof", "control"];
/** The most exchanges a finding links (the engine's MAX_LINKS). */
const MAX_LINKS = 5;

/** The first well-formed links of a finding, an exchange once, as the engine writes them; anything else is not read. */
function links(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const kept: Record<string, unknown>[] = [];
  for (const item of value) {
    const link = record(item), exchange = link.exchange;
    if (typeof exchange !== "string" || !EXCHANGE.test(exchange) || !ROLES.includes(link.role) || seen.has(exchange)) continue;
    seen.add(exchange);
    kept.push(link);
    if (kept.length === MAX_LINKS) break;
  }
  return kept;
}
const hashed = (link: Record<string, unknown>): boolean =>
  typeof link.request_sha256 === "string" && SHA256.test(link.request_sha256) && typeof link.response_sha256 === "string" && SHA256.test(link.response_sha256);

/** Which of the two runs has no request linked to the finding with both hashes. */
function trafficGaps(finding: { linked_traffic?: unknown }): Missing[] {
  const hashedLinks = links(finding.linked_traffic).filter(hashed);
  const gaps: Missing[] = [];
  if (!hashedLinks.some(link => link.role === "proof" && link.run === "attack")) gaps.push("attack-traffic");
  if (!hashedLinks.some(link => link.role === "control" && link.run === "control")) gaps.push("control-traffic");
  return gaps;
}

const quoteState = (finding: { evidence_check?: unknown }, field: string): unknown => record(record(finding.evidence_check)[field]).state;

/** The quoted request and response must have been found; a replay's quote that nothing in the run shows is a contradiction and counts against it. */
function quoteGaps(finding: { evidence_check?: unknown }): Missing[] {
  const gaps: Missing[] = [];
  if (quoteState(finding, "request") !== "found") gaps.push("request-quote");
  if (quoteState(finding, "response") !== "found") gaps.push("response-quote");
  if (quoteState(finding, "validator") === "not_found") gaps.push("replay-quote");
  return gaps;
}

// ------------------------------------------------------------------------------------------------------ retests

export const retestVerdicts = ["reproduced", "not_reproduced", "inconclusive"] as const;
export type RetestVerdict = typeof retestVerdicts[number];
/** One later attempt to reproduce a finding with its proof of concept. */
export interface Retest { at: string; verdict: RetestVerdict; run?: string }

/** A moment is read only as the dashboard writes one (ISO 8601 with a zone), so that nothing is guessed and the engine reads it the same way. */
const MOMENT = /^(?:19|20|21)\d{2}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
function moment(value: unknown): number | undefined {
  if (typeof value !== "string" || !MOMENT.test(value)) return undefined;
  // A day that is not on the calendar (the 30th of February) is not one: Date.parse would roll it over to the next month.
  const year = Number(value.slice(0, 4)), month = Number(value.slice(5, 7)), day = Number(value.slice(8, 10));
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

/** The most retests a finding keeps. */
export const MAX_RETESTS = 50;

/** The retests of a finding, read defensively: a verdict of the closed list and a moment that can be read, or the attempt is dropped. */
export function readRetests(value: unknown): Retest[] {
  if (!Array.isArray(value)) return [];
  const kept: Retest[] = [];
  for (const item of value) {
    const entry = record(item), verdict = entry.verdict ?? entry.result;
    if (!(retestVerdicts as readonly unknown[]).includes(verdict) || moment(entry.at) === undefined) continue;
    kept.push({ at: entry.at as string, verdict: verdict as RetestVerdict, ...(typeof entry.run === "string" && entry.run ? { run: entry.run.slice(0, 80) } : {}) });
    if (kept.length === MAX_RETESTS) break;
  }
  return kept;
}

/**
 * What the latest conclusive retest says, or undefined when none does. A retest counts only if it is later than the finding (when
 * the finding's own moment is known), one that could not conclude says nothing, and when two conclusive ones are recorded at the
 * same moment the one that did not reproduce the effect decides.
 */
export function retestStanding(finding: object, foundAt?: unknown): "reproduced" | "not_reproduced" | undefined {
  const raw = (finding as { retests?: unknown }).retests;
  if (!Array.isArray(raw)) return undefined;
  const floor = moment(foundAt);
  let latest: { at: number; verdict: "reproduced" | "not_reproduced" } | undefined;
  for (const item of raw) {
    const entry = record(item), verdict = entry.verdict ?? entry.result, at = moment(entry.at);
    if ((verdict !== "reproduced" && verdict !== "not_reproduced") || at === undefined || (floor !== undefined && at <= floor)) continue;
    if (!latest || at > latest.at || (at === latest.at && verdict === "not_reproduced")) latest = { at, verdict };
  }
  return latest?.verdict;
}

// ------------------------------------------------------------------------------------------------------ the level

interface Provable { validation?: unknown; poc?: unknown; linked_traffic?: unknown; evidence_check?: unknown; evidence_level?: unknown }

/**
 * The level, the verification state and what is missing for one pentest finding, or undefined when its replay verdict is not one of
 * the four. The level the finding recorded is held to what its own record proves and never raised by it, and the engine records 0 to 3:
 * a recorded 4 is read as 3, and only a retest on the record lifts a finding to 4. `foundAt` is when the finding was made, for the
 * retests; a record that carries its own (`foundAt`) uses that.
 */
export function assessEvidence(finding: object, options: { foundAt?: unknown } = {}): EvidenceAssessment | undefined {
  const verification = verificationOf(finding);
  if (!verification) return undefined;
  const found = finding as Provable;
  const rejected = found.validation === "rejected";
  const proven = !rejected && record(found.poc).status === "proven";
  const gaps = proven ? [...trafficGaps(found), ...quoteGaps(found)] : [];
  const derived: EvidenceLevel = proven ? (gaps.length ? 2 : 3) : found.validation === "validated" ? 1 : 0;
  const level = (isEvidenceLevel(found.evidence_level) ? Math.min(derived, found.evidence_level, 3) : derived) as EvidenceLevel;
  if (level === 0) return { level, verification, missing: [rejected ? "rejected" : "replay"] };
  if (level === 1) return { level, verification, missing: ["script"] };
  // Either something is missing from the record, or the run's own check of the stored files found them wanting.
  if (level === 2) return { level, verification, missing: gaps.length ? gaps : ["files"] };
  const standing = retestStanding(finding, options.foundAt ?? (finding as { foundAt?: unknown }).foundAt);
  if (standing === "reproduced") return { level: 4, verification, missing: [] };
  return { level, verification, missing: [standing === "not_reproduced" ? "retest-failed" : "retest"] };
}

/** The level of a pentest finding, or undefined when its record does not say. */
export const evidenceLevelOf = (finding: object, options: { foundAt?: unknown } = {}): EvidenceLevel | undefined => assessEvidence(finding, options)?.level;

/** The level a screen shows for a finding of the inbox: only a pentest finding has one, a code scan runs nothing. */
export const inboxEvidenceLevel = (finding: object): EvidenceLevel | undefined => (isPentest(finding) ? evidenceLevelOf(finding) : undefined);

type WithScale<T> = Omit<T, "evidence_level" | "verification" | "retests"> & { evidence_level?: EvidenceLevel; verification?: Verification; retests?: Retest[] };

/**
 * A pentest finding with its level and its verification state settled: the level its run recorded held to what its own record proves,
 * or, for a run saved before the field existed, what its record proves. Retests are read defensively, and an unreadable one is
 * dropped, never kept as a stronger claim than the record supports. Nothing is written back: older files stay as they were.
 */
export function withEvidenceLevel<T extends object>(finding: T): WithScale<T> {
  const { retests, verification: _verification, ...rest } = finding as T & { retests?: unknown; verification?: unknown };
  const settled = { ...rest, ...(Array.isArray(retests) ? { retests: readRetests(retests) } : {}) };
  const found = assessEvidence(settled);
  const { evidence_level: _recorded, ...plain } = settled as typeof settled & { evidence_level?: unknown };
  return { ...plain, ...(found ? { evidence_level: found.level, verification: found.verification } : {}) } as WithScale<T>;
}

/** How many pentest findings are at each level; findings whose record does not place them are counted apart. */
export function evidenceLevelCounts(findings: readonly object[]): Record<EvidenceLevel | "unrecorded", number> {
  const counts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, unrecorded: 0 };
  for (const finding of findings) counts[evidenceLevelOf(finding) ?? "unrecorded"] += 1;
  return counts;
}

// ------------------------------------------------------------------------------------------------------ the list's filters

/** "0" and "4" are those levels alone; "1+", "2+" and "3+" are that level and everything above it. */
export const levelFilters = ["all", "0", "1+", "2+", "3+", "4"] as const;
export type LevelFilter = typeof levelFilters[number];
/** "Any", a level by its number and name ("0 · Not replayed"), or "that level or more", in the page's language. */
function levelFilterLabel(value: LevelFilter): string {
  if (value === "all") return say("Any");
  if (value === "0" || value === "4") return `${value} · ${say(LEVEL_NAMES[value === "0" ? 0 : 4])}`;
  return say("{count} or more", { count: value.slice(0, -1) });
}
export const levelFilterOptions = (): { value: LevelFilter; label: string }[] => levelFilters.map(value => ({ value, label: levelFilterLabel(value) }));
const isLevelFilter = (value: string): value is LevelFilter => (levelFilters as readonly string[]).includes(value);

/**
 * Whether a finding with this level (undefined: it has none, as a code scan's) passes the filter. A filter this build does not know
 * (an old link) keeps everything; a finding with no level never passes a filter that names one.
 */
export function matchesLevel(level: EvidenceLevel | undefined, filter: string): boolean {
  if (!isLevelFilter(filter) || filter === "all") return true;
  if (level === undefined) return false;
  return filter.endsWith("+") ? level >= Number(filter.slice(0, -1)) : level === Number(filter);
}

export type VerificationFilter = "all" | Verification;
export const verificationFilterOptions = (): { value: VerificationFilter; label: string }[] => [
  { value: "all", label: say("Any") }, ...verificationStates.map(value => ({ value, label: say(STATE_SHORT[value]) })),
];
/** A filter this build does not know keeps everything; a finding whose record does not place it never passes one that names a state. */
export const matchesVerification = (state: Verification | undefined, filter: string): boolean =>
  !(verificationStates as readonly string[]).includes(filter) || state === filter;
