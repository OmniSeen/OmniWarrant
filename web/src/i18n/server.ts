/**
 * Sentences that arrive already written, from the local server: an error it answered with, a line it built from a shared sentence.
 * The server writes English (the command line shows the same words), so the dashboard finds the sentence again in its dictionary:
 * first as it is, then as the filling of a sentence with `{placeholders}`. What it does not recognise is shown as it came.
 */
import { translate, withoutContext } from "./translate";

/** A template needs this much fixed text before a whole message is read as a filling of it: "{count} hosts" would match too much. */
const MIN_FIXED = 12;

interface Template {
  key: string;
  pattern: RegExp;
  names: string[];
  fixed: number;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The sentences of a dictionary that have placeholders, the most specific first. */
export function templates(dictionary: Readonly<Record<string, string>>): Template[] {
  const found: Template[] = [];
  for (const key of Object.keys(dictionary)) {
    if (withoutContext(key) !== key || !/\{\w+\}/.test(key)) continue;
    const parts = key.split(/\{(\w+)\}/);
    const fixed = parts.filter((_, index) => index % 2 === 0).join("").length;
    if (fixed < MIN_FIXED) continue;
    const pattern = new RegExp(`^${parts.map((part, index) => (index % 2 === 0 ? escapeRegExp(part) : "([\\s\\S]*?)")).join("")}$`);
    found.push({ key, pattern, names: parts.filter((_, index) => index % 2 === 1), fixed });
  }
  return found.sort((a, b) => b.fixed - a.fixed);
}

export function translateServer(dictionary: Readonly<Record<string, string>>, known: readonly Template[], message: string): string {
  if (Object.hasOwn(dictionary, message)) return translate(dictionary, message);
  // "field.name: sentence", as a refused request names the field.
  const field = /^([A-Za-z][\w.]*): ([\s\S]+)$/.exec(message);
  if (field && Object.hasOwn(dictionary, field[2]!)) return `${field[1]}: ${translate(dictionary, field[2]!)}`;
  for (const { key, pattern, names } of known) {
    const match = pattern.exec(message);
    if (!match) continue;
    // A part of a message is translated only when it is a phrase of its own: a single word is as likely to be data (a header's
    // name, a project's) as a word of ours, and a header called "Host" must not come out as "Hôte".
    const vars = Object.fromEntries(names.map((name, index) => {
      const value = match[index + 1] ?? "";
      return [name, /\S\s+\S/.test(value) ? translateServer(dictionary, known, value) : value];
    }));
    return translate(dictionary, key, vars);
  }
  return message;
}
