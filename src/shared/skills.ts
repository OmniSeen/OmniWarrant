import { z } from "zod";
import { msg } from "./i18n-mark";

/*
 * What Settings > Skills shows, and the one setting behind its switches.
 *
 * A skill is a written procedure the pentest tester loads by name (the engine's skills.py). Nothing here runs, sends or
 * decides anything about a pentest's scope, pace, marker or consent: a skill turned off is only text the tester is not
 * offered, and the engine leaves it out of the run's library (`skills_off` in its engagement).
 */

/** A skill's name, as the engine takes it: 1 to 64 lower-case letters, digits and single hyphens (skills.py). */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SKILL_NAME = 64;
/** The most names the setting keeps, and the most the engine takes (skills.py MAX_OFF): every skill there can be, with room to spare. */
export const MAX_SKILLS_OFF = 128;

export const skillNameSchema = z.string().max(MAX_SKILL_NAME).regex(SKILL_NAME, msg("A skill is named with lower-case letters, digits and single hyphens."));
/** The skills turned off in Settings, by name. A name with no skill behind it is kept: the skill may be back in its folder later. */
export const skillsOffSchema = z.array(skillNameSchema).max(MAX_SKILLS_OFF).transform(names => [...new Set(names)].sort());

export type SkillOrigin = "shipped" | "owner";

/** One skill, as the list shows it. */
export interface SkillEntry {
  name: string;
  origin: SkillOrigin;
  description: string;
  /** The license its front matter names; empty when it names none. */
  license: string;
  /** False when the skill is turned off in Settings. The switch: whether the tester is offered it in runs started or resumed from now on. */
  enabled: boolean;
  /** Why the engine would leave the skill out of a run whatever the switch says. Only a skill of the owner's folder can have one. */
  problem?: string;
  /** The text files beside the SKILL.md that the engine takes, by their path in the skill's folder. */
  files: string[];
  /** How long the skill's text is: what the tester reads, and keeps, when it loads the skill. */
  characters: number;
}

/** What the tester asked a skill for, summed over the runs on this machine. */
export interface SkillCallSummary {
  /** The skill's name, or the name asked for when no skill had it (plain characters only). */
  name: string;
  /** How many times it was asked for. */
  calls: number;
  /** In how many runs. */
  runs: number;
  /** When it was last asked for (the run's start plus the time into the run), and in which run. */
  last?: { at: string; pentestId: string; runId: string };
}

/** One call of the skill tool. It holds the skill's name and whether there was one, never what the tester wrote in the call. */
export interface SkillCall {
  at: string;
  skill: string;
  found: boolean;
  pentestId: string;
  runId: string;
}

/** The local count of calls. Read from the runs' own records on this machine each time it is asked for, and kept nowhere else. */
export interface SkillUsage {
  /** Calls that found a skill, by skill, most asked for first. */
  skills: SkillCallSummary[];
  /** Names that no skill had, most asked for first. */
  missing: SkillCallSummary[];
  /** The newest calls, newest first. */
  recent: SkillCall[];
  /** Every call that found a skill, and every one that did not. */
  calls: number;
  notFound: number;
  /** The runs that were read, and how many of them could not be (a trace that is sealed with a key that is missing). */
  runs: number;
  unreadable: number;
}

export interface SkillsView {
  skills: SkillEntry[];
  /** The folder the owner's own skills go in, and whether it is there yet. */
  folder: { path: string; exists: boolean };
  /** False when the platform's own skills could not be found: the engine's files are not where this copy looks. */
  shippedFound: boolean;
  usage: SkillUsage;
}

/** One skill with its text, for the preview. */
export interface SkillDetail {
  name: string;
  origin: SkillOrigin;
  description: string;
  license: string;
  enabled: boolean;
  problem?: string;
  /** The text the tester reads when it loads the skill, as the engine hands it over (front matter taken off). */
  body: string;
  /** The files beside the SKILL.md, with their text. */
  files: { path: string; text: string }[];
}

export interface SkillsResponse { skills: SkillsView }
export interface SkillResponse { skill: SkillDetail }

/** A skill's name as it is shown: plain characters, and not long. The names asked for by the tester are text a model wrote. */
export const shownSkillName = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, "?").slice(0, MAX_SKILL_NAME) || "?";

/** The list of names turned off once a skill is switched: sorted, once each, and bounded. */
export function withSkillSwitched(off: readonly string[], name: string, enabled: boolean): string[] {
  const names = new Set(off);
  if (enabled) names.delete(name); else names.add(name);
  return [...names].sort().slice(0, MAX_SKILLS_OFF);
}
