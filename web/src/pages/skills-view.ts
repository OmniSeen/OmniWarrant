import type { SkillCall, SkillCallSummary, SkillEntry, SkillUsage } from "../../../src/shared/skills";
import { dateLocale, t } from "../i18n";
import { pentestHash } from "./pentests/routes";

/*
 * What Settings > Skills says, worked out from what the server sent, so that the words can be tested without drawing the page.
 * Nothing here asks the server for anything or decides anything about a run.
 */

/** "1 call", "3 calls" (English only: the sentences on screen have their own translated forms, below). */
export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString(dateLocale)} ${count === 1 ? one : many}`;

const number = (count: number) => count.toLocaleString(dateLocale);
const callCount = (count: number) => (count === 1 ? t("1 call") : t("{count} calls", { count: number(count) }));
const runCount = (count: number) => (count === 1 ? t("1 run") : t("{count} runs", { count: number(count) }));

/** The two lists the tabs show: the platform's own skills and the owner's, each in the order the server sent them (by name). */
export function groupSkills(skills: readonly SkillEntry[]): { shipped: SkillEntry[]; owner: SkillEntry[] } {
  return { shipped: skills.filter(skill => skill.origin === "shipped"), owner: skills.filter(skill => skill.origin === "owner") };
}

/** Whether the switch for a skill is on: the setting names the skills that are off, so a skill that is not named is on. */
export const isOn = (off: readonly string[] | undefined, name: string) => !(off ?? []).includes(name);

/** Whether the tester is offered a skill in the next run: it is on, and the engine would take it. */
export const offered = (skill: SkillEntry, off: readonly string[] | undefined) => isOn(off, skill.name) && !skill.problem;

/** The word beside a switch. A skill the engine would leave out says so, whatever the switch says. */
export function stateWord(skill: SkillEntry, off: readonly string[] | undefined): string {
  if (skill.problem) return t("Not usable");
  return isOn(off, skill.name) ? t("On@@skill") : t("Off@@skill");
}

/** The badge that says what a skill's license is. A skill with none says so: it is the owner's to know. */
export const licenseBadge = (skill: Pick<SkillEntry, "license">) => skill.license || t("No license stated");

/** The badge that says where a skill came from, and for the owner's, that the platform has not reviewed it. */
export const originBadge = (skill: Pick<SkillEntry, "origin">) => (skill.origin === "shipped" ? t("Shipped") : t("Yours, not reviewed"));

export const calls = (usage: SkillUsage, name: string): SkillCallSummary | undefined => usage.skills.find(item => item.name === name);

/** "Asked for 3 times in 2 runs" or "Never asked for in the runs on this machine". */
export function callsLine(summary: SkillCallSummary | undefined): string {
  if (!summary || summary.calls === 0) return t("Not asked for yet");
  const times = number(summary.calls), inRuns = number(summary.runs);
  if (summary.calls === 1) return summary.runs === 1 ? t("Asked for once in 1 run") : t("Asked for once in {runs} runs", { runs: inRuns });
  return summary.runs === 1 ? t("Asked for {times} times in 1 run", { times }) : t("Asked for {times} times in {runs} runs", { times, runs: inRuns });
}

/** The files beside a skill's SKILL.md: how many the engine takes. */
export const filesLine = (skill: Pick<SkillEntry, "files">) => (!skill.files.length ? "" : skill.files.length === 1 ? t("1 file beside it") : t("{count} files beside it", { count: number(skill.files.length) }));

/** What the tab for the owner's folder is named, with how many skills it holds. */
export const countLabel = (name: string, count: number) => `${name} (${number(count)})`;

/** Where a run is in the dashboard. */
export const runHref = (pentestId: string, runId: string) => pentestHash(pentestId, "runs", runId);
/** A run as a person can name it: the start of its id. */
export const runLabel = (runId: string) => t("Run {id}", { id: runId.slice(0, 8) });

/** The skills that were never asked for, among the ones there are, by name. */
export function neverAsked(skills: readonly SkillEntry[], usage: SkillUsage): string[] {
  const asked = new Set(usage.skills.map(item => item.name));
  return skills.filter(skill => !skill.problem && !asked.has(skill.name)).map(skill => skill.name);
}

/** The line above the tables: what was counted, and over how many runs. */
export function usageSummary(usage: SkillUsage): string {
  if (usage.runs === 0 && usage.unreadable === 0) return t("No pentest run is on this machine yet.");
  return t("{found} that found a skill, {missing} for a name no skill had, in {runs} read.", { found: callCount(usage.calls), missing: callCount(usage.notFound), runs: runCount(usage.runs) });
}

/** The note about runs that could not be read, or nothing. */
export const unreadableNote = (usage: SkillUsage) => !usage.unreadable ? "" : usage.unreadable === 1
  ? t("1 run could not be read, so its calls are not counted. A run whose trace is sealed needs the encryption key.")
  : t("{count} runs could not be read, so their calls are not counted. A run whose trace is sealed needs the encryption key.", { count: number(usage.unreadable) });

/** A call as a line of words: what was asked for, and whether a skill had that name. */
export const callWords = (call: SkillCall) => (call.found ? t("Loaded") : t("No such skill"));
