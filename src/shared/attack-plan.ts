import { z } from "zod";
import { fill, formatNumber, msg, say } from "./i18n-mark";

/**
 * The attack plan: which families of weakness a pentest's testers are assigned.
 *
 * The engine's swarm hands out one assignment for each family (src/harnesses/pentest/engine/src/ph4/swarm.py, FAMILIES), and
 * its plan is fixed code, so it can be shown before a run starts. The person can leave families out in the New pentest
 * assistant's "Attack plan" step (and later in the pentest's Settings); the choice is saved with the engagement as the families
 * left out, and the engine writes no assignment for them (src/harnesses/pentest/engine/src/ph4/attack_plan.py).
 *
 * It is a setting made before a run, by a person, and it can only take assignments away: it cannot add a host, a family or a
 * limit, and it changes nothing about the authorization, the consent a run asks for, the traffic marker, the scope and the
 * pacing of the egress proxy, or the command guard. What it saves is the families left out, never the families kept, so a
 * pentest saved without one (every pentest before this existed) is tested in full, and a family added to the engine later is
 * tested in full too.
 *
 * Leaving a family out lowers what a run covers, and the screens and the report say so: a run that never tried a family says
 * nothing about it. The list below is the engine's; tests/shared/attack-plan.test.ts reads swarm.py and fails when they differ.
 */

export interface AttackFamily {
  /** The engine's name for the family: what is saved and sent to the engine. */
  key: AttackFamilyKey;
  /** How a screen names it. */
  label: string;
  /** The engine's priority for it (the highest is handed to a tester first). */
  priority: number;
  /** What the testers try in it, in a sentence. */
  summary: string;
}

export const ATTACK_FAMILY_KEYS = [
  "access control",
  "injection",
  "authentication and sessions",
  "server-side requests and files",
  "client-side",
  "business logic",
  "information exposure",
] as const;
export type AttackFamilyKey = typeof ATTACK_FAMILY_KEYS[number];

/** The engine's families, in the order it hands them out (its priority, highest first, then its list). */
export const ATTACK_FAMILIES: readonly AttackFamily[] = [
  { key: "access control", label: msg("Access control"), priority: 9, summary: msg("Acting on other users' data by changing ids, calling routes with no session or the wrong role, setting role fields, and reaching administrative pages.") },
  { key: "injection", label: msg("Injection"), priority: 8, summary: msg("SQL, NoSQL, operating-system command, template and XML injection in every parameter, header, cookie and body field.") },
  { key: "authentication and sessions", label: msg("Authentication and sessions"), priority: 8, summary: msg("Login, registration and password reset, forged or weak tokens and cookies, brute-force limits, and whether logout really ends a session.") },
  { key: "server-side requests and files", label: msg("Server-side requests and files"), priority: 7, summary: msg("Server-side request forgery, file upload, path traversal, insecure deserialization, and debug or diagnostic endpoints.") },
  { key: "client-side", label: msg("Client-side"), priority: 6, summary: msg("Cross-site scripting, cross-site request forgery, cross-origin access that is too open, and open redirects.") },
  { key: "business logic", label: msg("Business logic"), priority: 6, summary: msg("Prices, quantities, discounts and coupons the client controls, concurrent requests, stock, and skipped steps of a workflow.") },
  { key: "information exposure", label: msg("Information exposure"), priority: 5, summary: msg("Secrets and personal data in responses, security headers and cookie flags, tokens kept in the browser, and verbose errors.") },
];

const BY_KEY = new Map<string, AttackFamily>(ATTACK_FAMILIES.map(family => [family.key, family]));
/** The family a name stands for, or undefined. */
export const attackFamily = (key: string): AttackFamily | undefined => BY_KEY.get(key);
const labelOf = (key: string): string => {
  const label = attackFamily(key)?.label;
  return label === undefined ? key : say(label).toLowerCase();
};
const isKnown = (name: unknown): name is AttackFamilyKey => typeof name === "string" && BY_KEY.has(name);

export const KEEP_ONE_FAMILY = msg("Keep at least one attack family: a pentest that tests nothing has no use.");

/** A name as a message quotes it: cut short and in quotes, since it is typed text and not words of ours. */
const quoted = (name: unknown): string => JSON.stringify(String(name).slice(0, 60));
const FAMILY_NAMES = ATTACK_FAMILY_KEYS.join(", ");
/** A name that is not a family, as a message: the name and the names that are. */
const notAFamily = (name: unknown): string => fill(msg("{name} is not an attack family. The families are {families}."), { name: quoted(name), families: FAMILY_NAMES });

/**
 * What a pentest saves of its plan: the families left out, each at most once. An unknown name is refused (never guessed at: it could
 * be a typo for a family the person meant to leave out) and so is a plan that leaves every family out. An empty list (or no plan at
 * all) is every family.
 */
export const attackPlanSchema = z.object({
  skip: z.array(z.enum(ATTACK_FAMILY_KEYS, { error: issue => notAFamily(issue.input) })).max(ATTACK_FAMILY_KEYS.length).default([]),
}).strict().refine(plan => new Set(plan.skip).size < ATTACK_FAMILY_KEYS.length, KEEP_ONE_FAMILY);
export type AttackPlanInput = z.input<typeof attackPlanSchema>;
/** A pentest's plan as it is saved and shown. */
export interface AttackPlan { skip: AttackFamilyKey[] }

/** The families left out as the engine lists them: each once, in the engine's order, and any name it does not know dropped. */
export function normalizeSkip(skip: readonly string[] | undefined | null): AttackFamilyKey[] {
  const chosen = new Set(skip ?? []);
  return ATTACK_FAMILY_KEYS.filter(key => chosen.has(key));
}

/** The families a pentest leaves out; none for a pentest saved with no plan. */
export const skippedFamilies = (pentest: { attackPlan?: { skip?: readonly string[] } | undefined } | undefined | null): AttackFamilyKey[] => normalizeSkip(pentest?.attackPlan?.skip);

/** The plan to save for a list of families left out: none at all for an empty list, so a pentest left whole is saved as it always was. */
export const planToSave = (skip: readonly string[] | undefined | null): AttackPlan | undefined => {
  const left = normalizeSkip(skip);
  return left.length ? { skip: left } : undefined;
};

/** The families kept after leaving `skip` out, and the same list with one more ticked or unticked: what a checkbox does. */
export function setFamilyKept(skip: readonly string[], key: AttackFamilyKey, kept: boolean): AttackFamilyKey[] {
  const left = new Set(normalizeSkip(skip));
  if (kept) left.delete(key); else left.add(key);
  return normalizeSkip([...left]);
}

/**
 * Why a plan cannot be used with a number of workers, or null. The assignments are the families', which only a run of 2 or more workers
 * writes (with 1 a single tester works through everything in turn), so a plan that leaves a family out has nothing to leave out of.
 * The engine refuses it too (ph4/attack_plan.py); it is said here so that the person can fix it before a run is asked for.
 */
export function workersPlanProblem(skip: readonly string[] | undefined | null, workers: number): string | null {
  if (!normalizeSkip(skip).length || workers >= 2) return null;
  return msg("Leaving a family out needs 2 or more workers: with 1 a single tester works through everything in turn, so there are no assignments to leave one out of. Raise the workers or test every family.");
}

/**
 * Why a plan cannot be used, or null. Leaving every family out is the only plan the engine refuses besides a name it does not know, and,
 * when the number of workers is given, leaving one out with a single worker.
 */
export function planProblem(skip: readonly string[], workers?: number): string | null {
  if (normalizeSkip(skip).length >= ATTACK_FAMILY_KEYS.length) return KEEP_ONE_FAMILY;
  return workers === undefined ? null : workersPlanProblem(skip, workers);
}

/**
 * Why a plan read back from a saved pentest cannot be used, or null: nothing saved is fine. A file edited by hand can hold anything, so
 * this reads it as untrusted. A name that is not one of the engine's is said by name and is never dropped silently: a run that tested
 * a family the person meant to leave out would be worse than one that did not start.
 */
export function storedPlanProblem(plan: unknown): string | null {
  if (plan === undefined) return null;
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return msg("This pentest's attack plan cannot be read.");
  const fields = Object.keys(plan);
  const stray = fields.find(field => field !== "skip");
  if (stray !== undefined) return fill(msg("This pentest's attack plan has a field the engine does not know: {field}."), { field: quoted(stray) });
  const skip = (plan as { skip?: unknown }).skip;
  if (skip === undefined) return null;
  if (!Array.isArray(skip)) return msg("This pentest's attack plan must list the families to leave out.");
  const unknown = skip.find(name => !isKnown(name));
  if (unknown !== undefined) return fill(msg("This pentest's attack plan lists {name}, which is not an attack family. The families are {families}."), { name: quoted(unknown), families: FAMILY_NAMES });
  return new Set(skip).size >= ATTACK_FAMILY_KEYS.length ? KEEP_ONE_FAMILY : null;
}

/** The list of names as words: "access control", "access control and injection", "a, b and c". Commas only when a name has an "and" in it. */
export function wordList(names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  if (names.some(name => name.includes(" and ") || name.includes(" et "))) return names.join(", ");
  return say("{list} and {last}", { list: names.slice(0, -1).join(", "), last: names[names.length - 1] ?? "" });
}

/** One line for the review, the run's setup and the command line: how many families are tested, and which are left out. */
export function planSummary(skip: readonly string[]): string {
  const left = normalizeSkip(skip);
  const total = ATTACK_FAMILY_KEYS.length;
  if (!left.length) return say("All {total} families", { total });
  return say("{kept} of {total} families, leaving out {left}", { kept: total - left.length, total, left: wordList(left.map(labelOf)) });
}

/**
 * What leaving families out costs, in words, or null when none is left out. It never says the rest is safe and never says a
 * left-out family is: it says nothing was assigned to it.
 */
export function planWarning(skip: readonly string[]): string | null {
  const left = normalizeSkip(skip);
  if (!left.length) return null;
  const names = wordList(left.map(labelOf));
  return left.length === 1
    ? say("Leaving out {names} lowers what this pentest covers: nothing is assigned to it, so a report with no finding there does not mean there is no weakness. The testers are told not to test it.", { names })
    : say("Leaving out {names} lowers what this pentest covers: nothing is assigned to them, so a report with no finding there does not mean there is no weakness. The testers are told not to test them.", { names });
}

/** What the plan is not: said under the warning, so that nobody takes a family left out for a block on requests. */
export const PLAN_NOT_A_FILTER = msg("A tester working on another family can still meet one of them, so this is not a filter on requests. What the pentest may reach and send is still decided by the scope, the excluded hosts and the safeguards, and the plan changes none of them.");

/* ── What a plan asks of the limits ── */

/** The share of the spend limit that testing gets while findings are checked afterwards (the engine's pentest.py): the rest is for checking and proving them. */
export const TESTING_SHARE_OF_SPEND = 0.7;
/** The part of that share the engine keeps back for closing (its spend_plan.py): never handed to an assignment. */
export const RESERVE_SHARE_OF_TESTING = 0.05;

export interface PlanLimits {
  /** The run's time limit, in minutes. */
  minutes: number;
  /** The run's spend limit, in dollars. */
  usd: number;
  /** Testers working at once: the pentest's workers (src/shared/pentest-workers.ts). */
  testers: number;
}

/** The limits a new pentest starts with when Settings sets none: the defaults of the engagement's budget (shared/pentest.ts). */
export const DEFAULT_PLAN_LIMITS = { minutes: 120, usd: 200 } as const;

export interface PlanEstimate {
  /** The families that are assigned, in the order they are handed to a tester. */
  checked: AttackFamily[];
  /** The families left out. */
  left: AttackFamily[];
  /** The first families, which start together: as many as there are testers. */
  startNow: AttackFamily[];
  /** The others, which start when a tester is free; a limit reached first can leave them unstarted. */
  startLater: AttackFamily[];
  /** How many turns of assignments the testers take: the families over the testers, rounded up. */
  rounds: number;
  /** What one family's assignment starts with, in dollars: the testing share of the spend limit, less the reserve, over the families. */
  usdEach: number;
}

/**
 * What a plan asks of the limits, as the engine plans it. These are ceilings and shares, not a forecast: a tester that finishes
 * early gives its time and spend back, and the run stops at its limits whatever the plan. Routes found while testing, the cells of
 * the coverage matrix nobody filled and the chaining of findings come as assignments after the families, and are not counted here.
 */
export function estimatePlan(skip: readonly string[], limits: PlanLimits): PlanEstimate {
  const left = normalizeSkip(skip);
  const checked = ATTACK_FAMILIES.filter(family => !left.includes(family.key));
  const testers = Math.max(1, Math.floor(limits.testers));
  const share = limits.usd * TESTING_SHARE_OF_SPEND * (1 - RESERVE_SHARE_OF_TESTING);
  return {
    checked,
    left: ATTACK_FAMILIES.filter(family => left.includes(family.key)),
    startNow: checked.slice(0, testers),
    startLater: checked.slice(testers),
    rounds: Math.max(1, Math.ceil(checked.length / testers)),
    usdEach: checked.length ? Math.round(share / checked.length * 100) / 100 : 0,
  };
}

/** Dollars as a person reads them: whole above ten, cents below. */
const dollars = (amount: number): string =>
  say("${amount}", { amount: amount >= 10 ? formatNumber(Math.round(amount)) : formatNumber(Number(amount.toFixed(2)), { minimumFractionDigits: 2 }) });

/**
 * The estimate as sentences for the screens: what the plan does to the length of the run and to its spend. Each one says what it
 * is a ceiling or a share of, so none reads as a promise.
 */
export function estimateLines(estimate: PlanEstimate, limits: PlanLimits): { time: string; spend: string } {
  const total = estimate.checked.length;
  const testers = Math.max(1, Math.floor(limits.testers));
  if (!total) return { time: say("No family is kept, so no assignment would run."), spend: say("No family is kept, so nothing would be spent on testing.") };
  const later = estimate.startLater.length;
  const start = total === 1
    ? say("The one assignment starts at once.")
    : total <= testers
      ? say("All {total} assignments start together.", { total })
      : later === 1
        ? say("The first {testers} start together; the last one starts when a tester is free ({rounds} rounds).", { testers, rounds: estimate.rounds })
        : say("The first {testers} start together; the other {later} start when a tester is free ({rounds} rounds).", { testers, later, rounds: estimate.rounds });
  const share = Math.round(TESTING_SHARE_OF_SPEND * 100);
  const amount = dollars(estimate.usdEach);
  return {
    time: [
      limits.minutes === 1 ? say("The run stops at 1 minute whatever the plan.") : say("The run stops at {minutes} minutes whatever the plan.", { minutes: limits.minutes }),
      start,
      say("A shorter plan usually finishes sooner, and none takes longer than the limit."),
    ].join(" "),
    spend: [
      say("The run stops at {amount} whatever the plan, and testing gets {share}% of it.", { amount: dollars(limits.usd), share }),
      total === 1 ? say("Each of the 1 assignment starts with about {amount}.", { amount }) : say("Each of the {total} assignments starts with about {amount}.", { total, amount }),
      say("Leaving a family out gives its share to the others and does not lower the limit."),
    ].join(" "),
  };
}

/* ── What a run's own record says of its plan ── */

export interface RecordedPlan {
  /** The families that were assigned. */
  families: string[];
  /** The families the person left out. */
  skipped: string[];
}

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, ATTACK_FAMILY_KEYS.length) : []);

/**
 * The plan as a run recorded it (the `attack_plan` of the engine's engagement.public.json and report), read defensively. Undefined
 * for a run from before it was recorded and for anything that is not a plan: such a run is never said to have tested every family.
 */
export function readRecordedPlan(value: unknown): RecordedPlan | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.families) || !Array.isArray(record.skipped)) return undefined;
  return { families: names(record.families), skipped: names(record.skipped) };
}

/** What a run's setup says of its plan, or undefined when it recorded none. */
export function recordedPlanText(value: unknown): string | undefined {
  const plan = readRecordedPlan(value);
  if (!plan) return undefined;
  if (!plan.skipped.length) return say("All {total} families", { total: plan.families.length });
  return say("{kept} of {total} families; left out by the owner: {left}", { kept: plan.families.length, total: plan.families.length + plan.skipped.length, left: wordList(plan.skipped.map(labelOf)) });
}
