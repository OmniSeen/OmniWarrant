import { say } from "./i18n-mark";
import type { PentestHumanCheck, PentestHumanChecks } from "./pentest";

/*
 * Human checks (a CAPTCHA, a one-time-code prompt or a two-factor step) as a run's files carry them. The engine
 * never tries to solve, skip or evade one: the step it guards is "not tested: a person must decide" (see
 * engine/src/ph4/human_checks.py). These functions only read and show what the engine wrote.
 *
 * A run's report and events are files on disk, so nothing in them is trusted: every field is typed and cut. A
 * value that is wrong is repaired toward showing more "not tested" lines, never fewer.
 */

const CATEGORIES: PentestHumanCheck["category"][] = ["captcha", "challenge", "otp", "2fa"];
const VIAS: PentestHumanCheck["via"][] = ["frame", "widget", "wording", "field", "header", "response"];
const MAX_ITEMS = 200;

export const HUMAN_CHECK_REASON = "a person must decide";

const text = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit) : "";

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** One human check from a report item or a "human_check" event, or undefined when it is not one. */
export function parseHumanCheck(value: unknown): PentestHumanCheck | undefined {
  if (!isRecord(value)) return undefined;
  const kind = text(value.kind, 80);
  const category = CATEGORIES.find(item => item === value.category);
  if (!kind || !category) return undefined;
  const count = typeof value.count === "number" && Number.isInteger(value.count) && value.count > 0 ? Math.min(value.count, 1_000_000) : 1;
  const intents = Array.isArray(value.intents) ? value.intents.map(item => text(item, 80)).filter(Boolean).slice(0, 20) : [];
  const first = text(value.first_seen ?? value.firstSeen, 40);
  return {
    kind, category,
    host: text(value.host, 100),
    path: text(value.path, 120),
    via: VIAS.find(item => item === value.via) ?? "response",
    count, intents,
    ...(first ? { firstSeen: first } : {}),
  };
}

/** A report's `human_checks`, or undefined when the run has none on record (an older run, or a run that failed early). */
export function parseHumanChecks(value: unknown): PentestHumanChecks | undefined {
  if (!isRecord(value)) return undefined;
  const items = (Array.isArray(value.items) ? value.items : []).flatMap(item => parseHumanCheck(item) ?? []).slice(0, MAX_ITEMS);
  // Anything but a probe that said it was installed counts as one that was not: a run is never shown as watched on a guess.
  return { probe: value.probe === "installed" ? "installed" : "unavailable", items };
}

const sameCheck = (check: PentestHumanCheck) => [check.kind, check.host, check.path].join("\u0000");

/** Where a check stands: host and route, or what the command that showed it left unnamed. */
export function humanCheckWhere(check: Pick<PentestHumanCheck, "host" | "path">): string {
  return `${check.host}${check.path}` || say("a route the command did not name");
}

/** "hCaptcha at app.example.com/login" */
export function humanCheckLabel(check: Pick<PentestHumanCheck, "kind" | "host" | "path">): string {
  return say("{kind} at {where}", { kind: check.kind, where: humanCheckWhere(check) });
}

/** The same place seen again (in another part of a run, or by another worker) is one check: the counts add up. */
export function mergeChecks(...lists: PentestHumanCheck[][]): PentestHumanCheck[] {
  const merged = new Map<string, PentestHumanCheck>();
  for (const item of lists.flat()) {
    const known = merged.get(sameCheck(item));
    if (!known) {
      merged.set(sameCheck(item), { ...item, intents: [...item.intents] });
      continue;
    }
    known.count += item.count;
    known.intents = [...new Set([...known.intents, ...item.intents])];
    if (item.firstSeen && (!known.firstSeen || item.firstSeen < known.firstSeen)) known.firstSeen = item.firstSeen;
  }
  return [...merged.values()];
}

const raw = (check: PentestHumanCheck) => ({
  kind: check.kind, category: check.category, host: check.host, path: check.path, via: check.via, count: check.count,
  first_seen: check.firstSeen ?? "", intents: check.intents, status: "not_tested", reason: HUMAN_CHECK_REASON,
});

/**
 * The report's `human_checks` for a run that was continued: the two parts' checks, each place once. The probe counts as
 * installed only when it was in both parts. Returns the report's own shape, or undefined when neither part has one.
 */
export function mergeHumanChecks(earlier: unknown, later: unknown): Record<string, unknown> | undefined {
  const a = parseHumanChecks(earlier), b = parseHumanChecks(later);
  if (!a && !b) return undefined;
  const items = mergeChecks(a?.items ?? [], b?.items ?? []);
  const probe = [a, b].every(part => !part || part.probe === "installed") ? "installed" : "unavailable";
  return { probe, count: items.length, items: items.map(raw), note: items.length ? `these steps were not tested: ${HUMAN_CHECK_REASON}.` : "" };
}
