import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/**
 * The pentest service starts, resumes and retests a run for whoever calls it, and the consent dialog's answer is something its callers
 * hand in (the dashboard's routes and the Assistant's cards check it first). This keeps that from resting on the next caller's care: every
 * call in `src/` must pass an approval, and an approval that is written out as `undefined` or `null` does not count.
 */

const SRC = resolve(import.meta.dir, "..", "src");
/** How many arguments each call carries at least: the pentest, (the run), then the approval. */
const NEEDS: Record<string, number> = { startRun: 2, resumeRun: 3, retestIssue: 3 };

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "engine" ? [] : files(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The top-level arguments of the call whose opening parenthesis is at `open`. */
function argumentsAt(text: string, open: number): string[] {
  const found: string[] = [];
  let depth = 0, start = open + 1, quote = "";
  for (let index = open; index < text.length; index++) {
    const char = text[index]!;
    if (quote) { if (char === "\\") index++; else if (char === quote) quote = ""; continue; }
    if (char === "\"" || char === "'" || char === "`") quote = char;
    else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      depth--;
      if (depth === 0) { found.push(text.slice(start, index).trim()); break; }
    } else if (char === "," && depth === 1) { found.push(text.slice(start, index).trim()); start = index + 1; }
  }
  return found.filter(argument => argument !== "");
}

test("every call that starts, resumes or retests a run in src/ passes the dialog's approval", () => {
  const calls: string[] = [];
  const bad: string[] = [];
  for (const file of files(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\.(startRun|resumeRun|retestIssue)\(/g)) {
      const name = match[1]!;
      const args = argumentsAt(text, match.index! + match[0].length - 1);
      const line = text.slice(0, match.index).split("\n").length;
      const where = `${relative(SRC, file).replaceAll("\\", "/")}:${line} ${name}(${args.join(", ")})`;
      calls.push(where);
      const approval = args[NEEDS[name]! - 1];
      if (args.length < NEEDS[name]! || approval === "undefined" || approval === "null") bad.push(where);
    }
  }
  // The scan is not empty: the dashboard's three routes and the Assistant's three cards are there.
  expect(calls.length).toBeGreaterThanOrEqual(6);
  expect(bad).toEqual([]);
});
