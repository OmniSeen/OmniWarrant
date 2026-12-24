import type { SkillCall, SkillCallSummary, SkillEntry, SkillUsage } from "../../../src/shared/skills";
import { pentestHash } from "./pentests/routes";

/*
 * What Settings > Skills says, worked out from what the server sent, so that the words can be tested without drawing the page.
 * Nothing here asks the server for anything or decides anything about a run.
 */

/** "1 call", "3 calls". */
export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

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
  if (skill.problem) return "Not usable";
  return isOn(off, skill.name) ? "On" : "Off";
}

/** The badge that says what a skill's license is. A skill with none says so: it is the owner's to know. */
export const licenseBadge = (skill: Pick<SkillEntry, "license">) => skill.license || "No license stated";

/** The badge that says where a skill came from, and for the owner's, that the platform has not reviewed it. */
export const originBadge = (skill: Pick<SkillEntry, "origin">) => (skill.origin === "shipped" ? "Shipped" : "Yours, not reviewed");

export const calls = (usage: SkillUsage, name: string): SkillCallSummary | undefined => usage.skills.find(item => item.name === name);

/** "Asked for 3 times in 2 runs" or "Never asked for in the runs on this machine". */
export function callsLine(summary: SkillCallSummary | undefined): string {
  if (!summary || summary.calls === 0) return "Not asked for yet";
  return `Asked for ${summary.calls === 1 ? "once" : `${summary.calls.toLocaleString()} times`} in ${plural(summary.runs, "run")}`;
}

/** The files beside a skill's SKILL.md: how many the engine takes. */
export const filesLine = (skill: Pick<SkillEntry, "files">) => (skill.files.length ? `${plural(skill.files.length, "file")} beside it` : "");

/** What the tab for the owner's folder is named, with how many skills it holds. */
export const countLabel = (name: string, count: number) => `${name} (${count.toLocaleString()})`;

/** Where a run is in the dashboard. */
export const runHref = (pentestId: string, runId: string) => pentestHash(pentestId, "runs", runId);
/** A run as a person can name it: the start of its id. */
export const runLabel = (runId: string) => `Run ${runId.slice(0, 8)}`;

/** The skills that were never asked for, among the ones there are, by name. */
export function neverAsked(skills: readonly SkillEntry[], usage: SkillUsage): string[] {
  const asked = new Set(usage.skills.map(item => item.name));
  return skills.filter(skill => !skill.problem && !asked.has(skill.name)).map(skill => skill.name);
}

/** The line above the tables: what was counted, and over how many runs. */
export function usageSummary(usage: SkillUsage): string {
  if (usage.runs === 0 && usage.unreadable === 0) return "No pentest run is on this machine yet.";
  return `${plural(usage.calls, "call")} that found a skill, ${plural(usage.notFound, "call")} for a name no skill had, in ${plural(usage.runs, "run")} read.`;
}

/** The note about runs that could not be read, or nothing. */
export const unreadableNote = (usage: SkillUsage) => usage.unreadable
  ? `${plural(usage.unreadable, "run")} could not be read, so ${usage.unreadable === 1 ? "its calls are" : "their calls are"} not counted. A run whose trace is sealed needs the encryption key.`
  : "";

/** A call as a line of words: what was asked for, and whether a skill had that name. */
export const callWords = (call: SkillCall) => (call.found ? "Loaded" : "No such skill");
