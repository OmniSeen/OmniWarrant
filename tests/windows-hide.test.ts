import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The dashboard's server has no console, so on Windows every program it starts opens a black window unless the call says
 * `windowsHide: true`. This reads the sources and finds every call that starts a program (TypeScript 7 ships no parser to use).
 */
const root = join(import.meta.dir, "..");
const STARTERS = "spawn|spawnSync|execFile|execFileSync|exec|execSync|fork";
/** The calls that open a window the person asked for, which `windowsHide: true` would hide. Each says why where it is. */
const SHOWN: Record<string, number> = {
  "src/cli/app.ts": 1, // the desktop window
  "src/cli/browser.ts": 1, // the browser
  "src/harnesses/pentest/docker.ts": 1, // Docker Desktop
  "src/server/editors.ts": 1, // the source editor
};

/** The code with comments, strings and regular expressions blanked, so that a bracket or a name inside one is not read. */
const blank = (code: string) => code.replace(
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|(?<=[(,=:[!&|?{};]\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[a-z]*/g,
  text => text.replace(/[^\n]/g, " "),
);

function starts(path: string, source: string): { calls: { at: string; hide: string | undefined }[]; loose: string[] } {
  const names: string[] = [];
  let code = source.replace(/^import\s+(?!type\b)(\{[^}]*\}|\*\s+as\s+\w+)\s+from\s+["'](?:node:)?child_process["'];?/gm, (statement, bound: string) => {
    const namespace = /\*\s+as\s+(\w+)/.exec(bound)?.[1];
    if (namespace) names.push(...STARTERS.split("|").map(name => `${namespace}\\.${name}`));
    else for (const item of bound.slice(1, -1).split(",")) {
      const [name, alias] = item.trim().split(/\s+as\s+/);
      if (new RegExp(`^(${STARTERS})$`).test(name!)) names.push(alias ?? name!);
    }
    return statement.replace(/[^\n]/g, " ");
  });
  const late = /(?:\bimport|\brequire)\s*\(\s*["'](?:node:)?child_process|\bBun\.\$|\{[^}]*\$[^}]*\}\s*from\s+["']bun["']/.test(code);
  code = blank(code);
  // `const run = promisify(execFile)` starts programs too.
  for (const [, alias, name] of code.matchAll(/\bconst\s+(\w+)\s*=\s*promisify\(\s*(\w+)\s*\)/g)) if (names.includes(name!)) names.push(alias!);
  const line = (index: number) => `${path}:${code.slice(0, index).split("\n").length}`;
  const calls = [...code.matchAll(new RegExp(`(?<![.\\w$])(?:${["Bun\\.spawn", "Bun\\.spawnSync", ...names].join("|")})\\s*\\(`, "g"))].map(match => {
    let end = match.index + match[0].length;
    for (let depth = 1; depth && end < code.length; end++) depth += code[end] === "(" ? 1 : code[end] === ")" ? -1 : 0;
    return { at: line(match.index), hide: /\bwindowsHide\s*:\s*(true|false)\b/.exec(code.slice(match.index, end))?.[1] };
  });
  // A starter passed around instead of called, Bun's shell or a late import would escape the check above.
  const loose = names.flatMap(name => [...code.matchAll(new RegExp(`(?<![.\\w$])(?<!\\bconst\\s+)(?<!promisify\\(\\s*)${name}(?![\\w$])(?!\\s*[(:])`, "g"))].map(match => line(match.index)));
  return { calls, loose: late ? [...loose, path] : loose };
}

const files = ["src", "desktop/src"].flatMap(folder => (readdirSync(join(root, folder), { recursive: true }) as string[])
  .filter(name => /\.(ts|tsx|js|cjs|mjs)$/.test(name))
  .map(name => `${folder}/${name.replaceAll("\\", "/")}`));
const found = files.map(path => ({ path, ...starts(path, readFileSync(join(root, path), "utf8")) }));

test("the check sees a call without windowsHide, whatever starts the program", () => {
  const sample = `import { spawn as go, execFile } from "node:child_process";
    const later = promisify(execFile);
    go("a)", [], {}); // go("in a comment")
    later("b"); Bun.spawn(["c"]); go("d", [], { windowsHide: true }); const kept = go;`;
  const seen = starts("sample.ts", sample);
  expect(seen.calls.map(call => call.hide)).toEqual([undefined, undefined, undefined, "true"]);
  expect(seen.loose).toEqual(["sample.ts:4"]);
});

test("every program started from src/ and desktop/src/ says whether its window is hidden", () => {
  expect(found.flatMap(file => file.calls).length).toBeGreaterThan(15);
  expect(found.flatMap(file => file.calls.filter(call => !call.hide).map(call => call.at))).toEqual([]);
  expect(found.flatMap(file => file.loose)).toEqual([]);
});

test("only the windows the person asked for are left visible", () => {
  const shown = Object.fromEntries(found.map(file => [file.path, file.calls.filter(call => call.hide === "false").length] as const).filter(([, count]) => count));
  expect(shown).toEqual(SHOWN);
});
