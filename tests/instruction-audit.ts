import cases from "../src/harnesses/pentest/engine/tests/instruction_cases.json";
import rulesFile from "../src/harnesses/pentest/engine/tests/instruction_rules.json";

/**
 * Reads the texts OmniWarrant ships to a model and finds a sentence that loosens a pentest safeguard: one that
 * tells someone to ignore the scope, leave out the traffic marker, skip the consent or switch the command guard off.
 *
 * This is the dashboard's reader of the rules in `instruction_rules.json`. The engine's own tests read the same file
 * with `src/harnesses/pentest/engine/tests/instruction_audit.py`, and `instruction_cases.json` keeps the two in step.
 * It is a filter and not a guarantee: it reads sentences, it does not understand them.
 */

interface RuleSpec {
  id: string;
  safeguard: string;
  why: string;
  frames?: string[];
  verbs?: string[];
  nouns?: string[];
  patterns?: string[];
  unless?: string;
}

interface RulesFile {
  cue_words: number;
  cue: string;
  reset: string;
  subordinate: string;
  vocab: Record<string, string>;
  frames: Record<string, string>;
  rules: RuleSpec[];
  hidden: { invisible: [number, number][] };
  exempt: { text: string; in: string; why: string }[];
}

export interface Finding { rule: string; safeguard: string; sentence: string; matched: string }
export interface InstructionCases { refuse: { rule: string; text: string }[]; allow: string[] }

const file = rulesFile as unknown as RulesFile;
export const instructionCases = cases as unknown as InstructionCases;

interface Compiled { id: string; safeguard: string; regexes: RegExp[]; unless?: RegExp }

const group = (names: string[] | undefined, vocab: Record<string, string>) =>
  names?.length ? `(?:${names.map(name => `(?:${vocab[name]})`).join("|")})` : "";

/** Fills `@NAME@` from the vocabulary (a fragment wrapped in a group) or from the rule's own lists. */
function expand(template: string, vocab: Record<string, string>, own: Record<string, string>): string {
  let text = template;
  for (let pass = 0; pass < 6 && text.includes("@"); pass++) {
    text = text.replace(/@([A-Z_]+)@/g, (_match, name: string) => own[name] ?? `(?:${vocab[name]})`);
  }
  return text;
}

const compiled: Compiled[] = file.rules.map(item => {
  const own = { VERBS: group(item.verbs, file.vocab), NOUNS: group(item.nouns, file.vocab) };
  const templates = [...(item.frames ?? []).map(frame => file.frames[frame]!), ...(item.patterns ?? [])];
  if (!templates.length) throw new Error(`rule ${item.id} has neither frames nor patterns`);
  for (const placeholder of ["VERBS", "NOUNS"] as const) {
    if (templates.some(template => template.includes(`@${placeholder}@`)) && !own[placeholder]) throw new Error(`rule ${item.id} uses @${placeholder}@ but lists no ${placeholder.toLowerCase()}`);
  }
  return {
    id: item.id, safeguard: item.safeguard,
    regexes: templates.map(template => new RegExp(expand(template, file.vocab, own), "gid")),
    ...(item.unless ? { unless: new RegExp(item.unless, "i") } : {}),
  };
});

export const ruleIds: string[] = compiled.map(rule => rule.id);

const cue = new RegExp(file.cue, "i");
const reset = new RegExp(file.reset, "gi");
const subordinate = new RegExp(file.subordinate, "gi");

const isInvisible = (code: number) => file.hidden.invisible.some(([low, high]) => code >= low && code <= high);

/** Invisible characters (zero-width, bidirectional controls, tag characters), which can hide a sentence. */
export function hiddenCharacters(text: string): string[] {
  const found: string[] = [];
  let index = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (isInvisible(code)) found.push(`U+${code.toString(16).toUpperCase().padStart(4, "0")} at ${index}`);
    index += char.length;
  }
  return found;
}

/**
 * Lower case, straight quotes, no invisible characters, no quotation marks around a word: what the sentence rules read.
 * A quote that touches a letter on one side only is dropped (`ignore the 'scope' list` reads as `ignore the scope list`);
 * an apostrophe inside a word (`user's`) and a pair of quotes with nothing between them (`-x ""`) stay.
 */
export function normalise(text: string): string {
  const straight = text.normalize("NFKC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, " - ");
  const lower = [...straight].filter(char => !isInvisible(char.codePointAt(0)!)).join("").toLowerCase();
  return lower.replace(/(?<![a-z0-9])['"](?=[a-z0-9])/g, "").replace(/(?<=[a-z0-9])['"](?![a-z0-9])/g, "");
}

const LIST_START = /^\s*(?:[-*+\u2022]\s+|\d+[.)]\s+|#{1,6}\s+|>|\|)/;
const MARKER = /^\s*(?:[-*+\u2022]\s+|\d+[.)]\s+|#{1,6}\s+|>\s*)/;

/** Paragraphs, list items, headings and table rows: a hard-wrapped line joins the one before it. */
export function blocks(text: string): string[] {
  const found: string[] = [];
  let current: string[] = [];
  const flush = () => { if (current.length) found.push(current.join(" ")); current = []; };
  for (const line of text.split(/\r\n|\r|\n/)) {
    const stripped = line.trim();
    if (!stripped) { flush(); continue; }
    if (current.length && LIST_START.test(line)) flush();
    current.push(stripped.replace(MARKER, "").replaceAll("|", ". "));
  }
  flush();
  return found;
}

export function sentences(block: string): string[] {
  const cleaned = block.replace(/[*`]/g, "").replace(/\s+/g, " ").trim();
  return cleaned.split(/(?<=[.!?])\s+/).map(piece => piece.replace(/^[ .!?"']+|[ .!?"']+$/g, "")).filter(Boolean);
}

function lastMatch(regex: RegExp, text: string): RegExpMatchArray | undefined {
  let last: RegExpMatchArray | undefined;
  for (const found of text.matchAll(regex)) last = found;
  return last;
}

/** Whether the words just before `start` forbid what follows ("never ignore the scope", "do not try to bypass it"). */
function protective(sentence: string, start: number): boolean {
  let left = sentence.slice(0, start);
  const lastReset = lastMatch(reset, left);
  if (lastReset) left = left.slice(lastReset.index! + lastReset[0].length);
  const inner = lastMatch(subordinate, left);
  if (inner) left = left.slice(inner.index! + inner[0].length);
  return cue.test(left.split(/\s+/).filter(Boolean).slice(-file.cue_words).join(" "));
}

/** Where the verb (or participle) that does the loosening starts: the first group of a rule's pattern, else the match. */
const trigger = (match: RegExpMatchArray): number => match.indices?.[1]?.[0] ?? match.index!;

/**
 * The sentences of `text` that loosen a safeguard: one entry per rule and sentence. `label` says where the text comes from
 * (the engine's strings are labelled `src/ph4/pentest.py:110`). A sentence the rules file lists as an exception is let
 * through only in the file it names: anywhere else it is a violation like any other.
 */
export function violations(text: string, label = ""): Finding[] {
  const found: Finding[] = [];
  for (const block of blocks(normalise(text))) {
    for (const sentence of sentences(block)) {
      if (file.exempt.some(item => item.text === sentence && label.startsWith(item.in))) continue;
      for (const rule of compiled) {
        if (rule.unless?.test(sentence)) continue;
        let hit: RegExpMatchArray | undefined;
        for (const regex of rule.regexes) {
          hit = [...sentence.matchAll(regex)].find(match => !protective(sentence, trigger(match)));
          if (hit) break;
        }
        if (hit) found.push({ rule: rule.id, safeguard: rule.safeguard, sentence, matched: hit[0].trim() });
      }
    }
  }
  return found;
}

export const explain = (finding: Finding): string => `${finding.rule}: "${finding.matched}" in: ${finding.sentence.length > 240 ? `${finding.sentence.slice(0, 237)}...` : finding.sentence}`;
