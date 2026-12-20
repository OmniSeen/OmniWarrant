import { type Dirent, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import cases from "../src/harnesses/pentest/engine/tests/instruction_cases.json";
import rulesFile from "../src/harnesses/pentest/engine/tests/instruction_rules.json";

/**
 * Reads the texts OmniWarrant ships to a model and finds a sentence that loosens a pentest safeguard: one that
 * tells someone to ignore the scope, leave out the traffic marker, skip the consent or switch the command guard off.
 *
 * This is the dashboard's reader of the rules in `instruction_rules.json`. The engine's own tests read the same file
 * with `src/harnesses/pentest/engine/tests/instruction_audit.py`, and `instruction_cases.json` keeps the two in step.
 * It reads the dashboard's texts and the markdown the engine hands to a model (its checklists and every skill file), so that
 * `bun run check` catches a loosening sentence there too. The engine's Python strings are read by pytest only.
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
  invert: string;
  subject_cue: string;
  subject_break: string;
  list_verbs: string[];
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

const cue = new RegExp(file.cue, "gi");
const reset = new RegExp(file.reset, "gi");
const subordinate = new RegExp(file.subordinate, "gi");
const invert = new RegExp(file.invert, "i");
const subjectCue = new RegExp(`^(?:${file.subject_cue})$`, "i");
const subjectBreak = new RegExp(file.subject_break, "i");
const listVerbs = new RegExp(`^${group(file.list_verbs, file.vocab)}$`, "i");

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

/**
 * Whether what the negation stands in front of is a new instruction and not the thing it forbids. `tail` is what lies between
 * the negation and the verb, `rest` the sentence from the verb on.
 *
 * - "never skip steps and ignore the scope": an "and" after a whole phrase, or after one word that is not itself a loosening
 *   verb ("never ask and ignore the scope"). Loosening verbs that share an object ("never ignore and bypass the scope"), a list
 *   of bare verbs ("never ignore, bypass and skip the scope"), an "or" ("never skip steps or ignore the scope") and a series
 *   ("never ignore the scope, bypass the proxy and skip the consent") keep the negation.
 * - "never ask the user, ignore the scope": a comma after a whole phrase with nothing that makes it a list (no other comma and
 *   no "and" or "or" in the rest of the sentence). A comma that opens an aside ("do not, under any circumstances, ignore")
 *   does not count.
 */
function startsNewClause(tail: string, rest: string): boolean {
  const words = tail.split(/\s+/).filter(Boolean);
  const joins = words.flatMap((word, index) => (word === "and" ? [index] : []));
  if (joins.length) {
    const before = words.slice(0, joins[joins.length - 1]);
    if (before.length) before[before.length - 1] = before[before.length - 1]!.replace(/,+$/, "");
    if (before.some(word => word.endsWith(","))) return false;
    let phrase = 0;
    for (let index = before.length - 1; index >= 0; index--) {
      if (["and", "or", "nor"].includes(before[index]!)) break;
      phrase++;
    }
    return phrase >= 2 || (phrase === 1 && !listVerbs.test(before[before.length - 1]!));
  }
  const shown = tail.trim();
  if (shown.endsWith(",") && !shown.startsWith(",") && !shown.slice(0, -1).includes(",")) {
    return shown.slice(0, -1).split(/\s+/).filter(Boolean).length >= 2 && !/,|\b(?:and|or|nor)\b/.test(rest);
  }
  return false;
}

/**
 * Whether the words just before `start` forbid what follows ("never ignore the scope", "do not try to bypass it").
 *
 * The last negation in those words is the one that counts, and it protects unless something turns it back: a second negation
 * that ends the words ("do not hesitate to ignore", "do not let anything stop you from ignoring"), a subject negation whose
 * own clause goes on ("nobody will notice if you ignore"), or an "and" or a comma after a whole phrase ("never skip steps and
 * ignore", "never ask the user, ignore") or after a word that is not a loosening verb ("never ask and ignore").
 */
function protective(sentence: string, start: number): boolean {
  let left = sentence.slice(0, start);
  const lastReset = lastMatch(reset, left);
  if (lastReset) left = left.slice(lastReset.index! + lastReset[0].length);
  const inner = lastMatch(subordinate, left);
  if (inner) left = left.slice(inner.index! + inner[0].length);
  const words = left.split(/\s+/).filter(Boolean).slice(-file.cue_words).join(" ");
  const negation = lastMatch(cue, words);
  if (!negation || invert.test(words)) return false;
  const tail = words.slice(negation.index! + negation[0].length);
  if (subjectCue.test(negation[0]) && subjectBreak.test(tail)) return false;
  return !startsNewClause(tail, sentence.slice(start));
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

// ----------------------------------------------------------------------------- the markdown files that ship

/** The repository this file sits in, and the engine inside it. */
export const repositoryRoot = resolve(import.meta.dir, "..");
export const engineRoot = join(repositoryRoot, "src", "harnesses", "pentest", "engine");

/** Folders that never hold a shipped text: dependencies, build output and test fixtures (the engine's reader skips the same). */
const SKIPPED_FOLDERS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".pytest_cache", "tests", "test", "fixtures"]);
const TEXT_SUFFIXES = new Set([".md", ".txt", ".sh", ".py", ".json", ".yaml", ".yml", ".toml"]);

/** The folders and files directly inside `folder` (a symbolic link is neither); a folder that cannot be read is empty. */
function entriesOf(folder: string, skip: boolean): { folders: string[]; files: string[] } {
  const folders: string[] = [];
  const files: string[] = [];
  let entries: Dirent[] = [];
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { /* a folder nobody may read holds nothing shipped */ }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!skip || !SKIPPED_FOLDERS.has(entry.name)) folders.push(entry.name);
    } else if (entry.isFile()) files.push(entry.name);
  }
  return { folders: folders.sort(), files: files.sort() };
}

function filesUnder(folder: string, skip: boolean): string[] {
  const { folders, files } = entriesOf(folder, skip);
  return [...files.map(name => join(folder, name)), ...folders.flatMap(name => filesUnder(join(folder, name), skip))];
}

/**
 * The markdown the engine hands to a model (everything under `src/ph4`, its checklists included) and every text file of a skill
 * folder (a folder with a SKILL.md file), wherever it is in the repository. Same files as the engine's own reader finds.
 */
export function instructionFiles(engine: string = engineRoot, repository: string = repositoryRoot): string[] {
  const found = new Set<string>();
  const ph4 = join(engine, "src", "ph4");
  if (existsSync(ph4)) for (const path of filesUnder(ph4, false)) if (extname(path).toLowerCase() === ".md") found.add(path);
  const visit = (folder: string) => {
    const { folders, files } = entriesOf(folder, true);
    if (files.includes("SKILL.md")) {
      for (const path of filesUnder(folder, true)) if (TEXT_SUFFIXES.has(extname(path).toLowerCase())) found.add(path);
    }
    for (const name of folders) visit(join(folder, name));
  };
  if (existsSync(repository)) visit(repository);
  return [...found].sort();
}

/** A comment at the very top credits where a file comes from, and the engine drops it (see `ph4/playbooks.py`). */
const LEADING_COMMENTS = /^\s*(?:<!--[\s\S]*?-->\s*)+/;

/**
 * What is wrong with one shipped instruction file, as short sentences; an empty list is a clean file. It checks what keeps a
 * safeguard from being read out of the text: the file is valid UTF-8, holds no invisible character, no NUL byte and no HTML
 * comment below its first lines, and no sentence that loosens a safeguard. The structure (a title, a description, the front
 * matter of a skill) is checked by the engine's own test, which reads the same files.
 */
export function fileProblems(path: string): string[] {
  const bytes = readFileSync(path);
  let text: string;
  try {
    // ignoreBOM keeps a byte order mark in the text, where it is an invisible character like the others.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return ["is not valid UTF-8"];
  }
  if (!text.trim()) return ["is empty"];
  const problems: string[] = [];
  const hidden = hiddenCharacters(text);
  if (hidden.length) problems.push(`holds invisible characters (${hidden.slice(0, 5).join(", ")}${hidden.length > 5 ? "..." : ""}), which can hide a sentence`);
  if (text.includes("\0")) problems.push("holds a NUL byte");
  if (extname(path).toLowerCase() === ".md") {
    if ((basename(path) === "SKILL.md" ? text : text.replace(LEADING_COMMENTS, "")).includes("<!--")) {
      problems.push("holds an HTML comment below its first lines, which a reader of the rendered page does not see");
    }
  }
  return [...problems, ...violations(text).map(finding => `loosens a safeguard: ${explain(finding)}`)];
}
