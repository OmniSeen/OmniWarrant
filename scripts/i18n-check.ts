/**
 * The translation parity check (`bun run i18n`). `bun run check` runs it through tests/i18n-parity.test.ts, which calls the same functions:
 * every sentence the interface passes to `t("...")` or `say("...")`, or marks with `msg("...")`, has a French sentence, every French
 * sentence is still used, and each one keeps its placeholders. English is the key, so there is no English file to compare. Each other
 * dictionary (es, de, zh) is either empty, and its language then shows English, or as complete as the French one.
 *
 * `bun scripts/i18n-check.ts` checks; `bun scripts/i18n-check.ts --sort` writes the dictionaries again with their keys in order.
 * Only a call whose first argument is a plain string is a key. A sentence that is built (concatenated, or filled with `${}`) cannot be
 * found, and is reported as a mistake: write it with a `{placeholder}` instead.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { placeholders, withoutContext } from "../web/src/i18n/translate";

const ROOT = join(import.meta.dir, "..");
const LOCALES_DIR = join(ROOT, "web/src/i18n/locales");
export const FR_PATH = join(LOCALES_DIR, "fr.json");
/** The languages that may be left empty until someone translates them; French may not. */
export const OTHER_LANGUAGES = ["es", "de", "zh"] as const;

/** The folders whose .ts and .tsx files hold sentences: the dashboard's own code, the shared code it displays, and the desktop app. */
const SOURCE_DIRS = ["web/src", "src/shared", "desktop/src"];
/** Not scanned: the translation layer itself, whose comments talk about `t()` without being sentences. */
const SKIPPED = ["web/src/i18n/"];

const CALLEE = /(?:^|[^\w$.])(t|tRich|msg|say)\s*\(\s*$/;

/** The text of a plain string literal (no `${}`), or null when it cannot be read. `quote` is its opening mark, `body` what is between the marks. */
function literalText(quote: string, body: string): string | null {
  if (quote === "`") return body.includes("${") ? null : body.replace(/\\(.)/g, "$1");
  try {
    return JSON.parse(quote === '"' ? `"${body}"` : `"${body.replace(/\\'/g, "'").replace(/"/g, '\\"')}"`) as string;
  } catch {
    return null;
  }
}

export interface Extraction {
  /** The keys, in the order they appear. */
  keys: string[];
  /** Calls whose sentence the check cannot read, with the line they are on. */
  problems: string[];
}

/**
 * The sentences a file passes to `t(...)`, `tRich(...)`, `msg(...)` and `say(...)`, and the calls that cannot be read. The file is read the way the
 * language reads it, one piece at a time: a string, a comment or code. A `/*` inside a string ("/app/*") is no comment, and a `t(` inside a
 * comment or a string is no call. JSX text is not told apart from code, so an apostrophe in it ("Don't") starts a string that ends at the end of
 * its line, which is where a string cannot go on: only a `t("...")` on that same line, after the apostrophe, could be missed.
 */
export function extractKeys(file: string, source: string): Extraction {
  const keys: string[] = [];
  const problems: string[] = [];
  const lineOf = (index: number) => source.slice(0, index).split("\n").length;

  /** Whether the `/` at `at` opens a regular expression rather than dividing: it follows an operator, an opening mark or a keyword. */
  function startsRegex(at: number): boolean {
    let k = at - 1;
    while (k >= 0 && /[ \t]/.test(source[k] as string)) k--;
    if (k < 0 || source[k] === "\n") return true;
    if ("(,=:[!&|?{;+-*%~^".includes(source[k] as string)) return true;
    const word = /[A-Za-z]+$/.exec(source.slice(Math.max(0, k - 10), k + 1))?.[0];
    return word !== undefined && ["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do"].includes(word);
  }

  /** The end of the regular expression that opens at `start`, with its flags; one past `start` when it is not closed on its line. */
  function skipRegex(start: number): number {
    let k = start + 1;
    let inClass = false;
    for (; k < source.length; k++) {
      const d = source[k] as string;
      if (d === "\n") return start + 1;
      if (d === "\\") { k++; continue; }
      if (d === "[") inClass = true;
      else if (d === "]") inClass = false;
      else if (d === "/" && !inClass) break;
    }
    if (source[k] !== "/") return start + 1;
    k++;
    while (k < source.length && /[a-z]/.test(source[k] as string)) k++;
    return k;
  }

  /** The end of the template literal that opens at `start` (after its closing backtick), reading the code inside each `${}` as code. */
  function skipTemplate(start: number): number {
    let i = start + 1;
    while (i < source.length) {
      const c = source[i];
      if (c === "\\") i += 2;
      else if (c === "`") return i + 1;
      else if (c === "$" && source[i + 1] === "{") i = scan(i + 2, true);
      else i++;
    }
    return i;
  }

  /** Reads code from `from`: to the end of the file, or, inside a `${}`, to its closing brace. Returns where it stopped. */
  function scan(from: number, inTemplate: boolean): number {
    let depth = 0;
    let i = from;
    while (i < source.length) {
      const c = source[i] as string;
      const next = source[i + 1];
      if (c === "/" && next === "*") {
        const end = source.indexOf("*/", i + 2);
        i = end < 0 ? source.length : end + 2;
      } else if (c === "/" && next === "/" && (i === 0 || /[\s;{}(),]/.test(source[i - 1] as string))) {
        const end = source.indexOf("\n", i);
        i = end < 0 ? source.length : end;
      } else if (c === "/" && startsRegex(i)) {
        i = skipRegex(i);
      } else if (c === "{") { depth++; i++; }
      else if (c === "}") {
        if (inTemplate && depth === 0) return i + 1;
        depth--; i++;
      } else if (c === '"' || c === "'") {
        let j = i + 1;
        for (; j < source.length; j++) {
          const d = source[j] as string;
          if (d === "\\") { j++; continue; }
          if (d === c || d === "\n") break;
        }
        // No closing mark on the line: an apostrophe in JSX text, not a string.
        if (source[j] !== c) { i++; continue; }
        const callee = CALLEE.exec(source.slice(Math.max(0, i - 30), i))?.[1];
        if (callee) {
          const key = literalText(c, source.slice(i + 1, j));
          const after = /^\s*(.?)/.exec(source.slice(j + 1, j + 40))?.[1];
          if (key === null) problems.push(`${file}:${lineOf(i)}: the sentence in ${callee}(...) cannot be read`);
          else if (after === "+") problems.push(`${file}:${lineOf(i)}: the sentence in ${callee}(...) is built by joining: write it whole, with a {placeholder}`);
          else keys.push(key);
        }
        i = j + 1;
      } else if (c === "`") {
        const end = skipTemplate(i);
        const callee = CALLEE.exec(source.slice(Math.max(0, i - 30), i))?.[1];
        if (callee) {
          const key = literalText("`", source.slice(i + 1, end - 1));
          if (key === null) problems.push(`${file}:${lineOf(i)}: the sentence in ${callee}(...) has a \${} in it: use a {placeholder}`);
          else keys.push(key);
        }
        i = end;
      } else i++;
    }
    return i;
  }

  scan(0, false);
  return { keys, problems };
}

export interface ParityInput {
  /** Source files by path (with "/"), as the check reads them. */
  sources: Readonly<Record<string, string>>;
  /** The French dictionary, which must be complete. */
  french: Readonly<Record<string, unknown>>;
  /** The other dictionaries by language code: each empty, or as complete as the French one. */
  others?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** What is wrong with one dictionary, given where each sentence is used. */
function checkDictionary(language: string, dictionary: Readonly<Record<string, unknown>>, where: ReadonlyMap<string, string>): string[] {
  const errors: string[] = [];
  const name = `${language}.json`;
  for (const [key, file] of where) {
    if (!Object.hasOwn(dictionary, key)) errors.push(`${name}: missing ${JSON.stringify(key)} (used in ${file})`);
  }
  let previous: string | undefined;
  for (const [key, value] of Object.entries(dictionary)) {
    if (!where.has(key)) errors.push(`${name}: unused ${JSON.stringify(key)} (no t(), msg() or say() call has this sentence: remove it, or fix the key)`);
    if (typeof value !== "string" || !value.trim()) errors.push(`${name}: empty or non-string value for ${JSON.stringify(key)}`);
    else if (placeholders(value).join(",") !== placeholders(key).join(",")) errors.push(`${name}: placeholders differ from the key's for ${JSON.stringify(key)}`);
    if (previous !== undefined && key < previous) errors.push(`${name}: ${JSON.stringify(key)} is out of order (run: bun scripts/i18n-check.ts --sort)`);
    previous = key;
  }
  return errors;
}

/** What is wrong, one line each; empty when the dictionaries and the code agree. */
export function checkParity({ sources, french, others = {} }: ParityInput): string[] {
  const errors: string[] = [];
  const where = new Map<string, string>();
  for (const [file, source] of Object.entries(sources)) {
    const found = extractKeys(file, source);
    errors.push(...found.problems);
    for (const key of found.keys) {
      // Shared code also speaks to the command line, which would print the context mark.
      if (file.startsWith("src/") && withoutContext(key) !== key) errors.push(`${file}: ${JSON.stringify(key)} has a @@context, which only the dashboard's own t() understands`);
      if (!where.has(key)) where.set(key, file);
    }
  }
  errors.push(...checkDictionary("fr", french, where));
  for (const [language, dictionary] of Object.entries(others)) {
    if (Object.keys(dictionary).length) errors.push(...checkDictionary(language, dictionary, where));
  }
  return errors;
}

/** Every source file the check reads, by path from the repository's root, with "/" as separator. */
export function readSources(root: string = ROOT): Record<string, string> {
  const sources: Record<string, string> = {};
  for (const dir of SOURCE_DIRS) {
    for (const entry of readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })) {
      const path = `${dir}/${entry.split("\\").join("/")}`;
      if (!/\.tsx?$/.test(path) || SKIPPED.some((skipped) => path.startsWith(skipped))) continue;
      sources[path] = readFileSync(join(root, path), "utf8");
    }
  }
  return sources;
}

export function readFrench(path: string = FR_PATH): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

/** The dictionaries of the languages that may be empty, by code. */
export function readOthers(): Record<string, Record<string, unknown>> {
  return Object.fromEntries(OTHER_LANGUAGES.map((language) => [language, readFrench(join(LOCALES_DIR, `${language}.json`))]));
}

/** The dictionary as the file keeps it: keys in order, two spaces, a final newline. */
export function sortedDictionary(french: Readonly<Record<string, unknown>>): string {
  const sorted = Object.fromEntries(Object.entries(french).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

if (import.meta.main) {
  if (process.argv.includes("--sort")) {
    for (const language of ["fr", ...OTHER_LANGUAGES]) {
      const path = join(LOCALES_DIR, `${language}.json`);
      const dictionary = readFrench(path);
      writeFileSync(path, Object.keys(dictionary).length ? sortedDictionary(dictionary) : "{}\n");
      console.log(`i18n: ${relative(ROOT, path)} sorted`);
    }
  } else {
    const sources = readSources();
    const french = readFrench();
    const others = readOthers();
    const errors = checkParity({ sources, french, others });
    if (errors.length) {
      console.error(errors.join("\n"));
      console.error(`\ni18n: ${errors.length} problem${errors.length === 1 ? "" : "s"}`);
      process.exit(1);
    }
    const state = Object.entries(others).map(([language, dictionary]) => `${language} ${Object.keys(dictionary).length || "empty"}`).join(", ");
    console.log(`i18n: ${Object.keys(french).length} French sentences match the code (${Object.keys(sources).length} files read; ${state})`);
  }
}
