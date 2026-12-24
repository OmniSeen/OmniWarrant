/**
 * Which characters of a source file are code and which are only words: a comment, or a file that is documentation.
 * A scanned repository is written by someone else and can say "SAFE: every value is parameterized upstream" above a
 * real sink, so a reviewer's rejection must rest on code, never on what a comment claims about it.
 *
 * This is a small scanner, not a parser. It knows the comment marks of the common languages and where a string
 * begins and ends (so a "//" inside a string, as in a URL, is not a comment), and nothing more. When it is unsure it counts too
 * little as code, never too much: the cost of a mistake is a rejection that is withheld and a finding that stays
 * in the list for a person to read.
 */

interface Syntax {
  /** Marks that start a comment running to the end of the line. */
  line: string[];
  /** Pairs that open and close a comment; "=begin" counts only at the start of a line. */
  block: [string, string][];
  /** Characters that open a string on one line; a string with no closing mark on its line is not a string. */
  quotes: string;
  /** Quotes whose strings may run over several lines (template literals, Go raw strings). */
  multiline?: string;
  /** A string alone on its lines, in triple quotes, is documentation (Python). */
  docstrings?: boolean;
  /** Not code at all: the whole file is words. */
  prose?: boolean;
}

const C_LIKE: Syntax = { line: ["//"], block: [["/*", "*/"]], quotes: `"'` };
const SCRIPT: Syntax = { line: ["//"], block: [["/*", "*/"]], quotes: "\"'`", multiline: "`" };
const WEB_COMPONENT: Syntax = { line: ["//"], block: [["<!--", "-->"], ["/*", "*/"]], quotes: "\"'`", multiline: "`" };
const HASH: Syntax = { line: ["#"], block: [], quotes: `"'` };
/** A file whose language is not known (templates, markup, configuration): the marks of the most common ones, which can only count too little as code. */
const UNKNOWN: Syntax = { line: ["//", "#"], block: [["/*", "*/"], ["<!--", "-->"]], quotes: `"'` };

const BY_ENDING: Record<string, Syntax> = {};
const add = (endings: string, syntax: Syntax) => { for (const ending of endings.split(" ")) BY_ENDING[ending] = syntax; };
add("js jsx mjs cjs ts tsx mts cts go", SCRIPT);
add("vue svelte astro", WEB_COMPONENT);
add("c h cc cpp cxx hpp hh hxx cs java kt kts scala swift dart rs groovy gradle m mm proto sol zig scss less ino", C_LIKE);
add("css", { line: [], block: [["/*", "*/"]], quotes: `"'` });
add("php phtml", { line: ["//", "#"], block: [["/*", "*/"]], quotes: `"'` });
add("py pyw pyi", { ...HASH, docstrings: true });
add("rb rake gemspec", { line: ["#"], block: [["=begin", "=end"]], quotes: `"'` });
add("sh bash zsh ksh fish pl pm r yml yaml toml tf hcl nix mk env properties dockerfile makefile", HASH);
add("ini cfg conf", { line: [";", "#"], block: [], quotes: `"'` });
add("ps1 psm1", { line: ["#"], block: [["<#", "#>"]], quotes: `"'` });
add("sql", { line: ["--"], block: [["/*", "*/"]], quotes: `"'` });
add("lua", { line: ["--"], block: [["--[[", "]]"]], quotes: `"'` });
add("hs", { line: ["--"], block: [["{-", "-}"]], quotes: `"` });
add("lisp el clj cljs cljc scm rkt", { line: [";"], block: [], quotes: `"` });
add("json", { line: [], block: [], quotes: `"` });
add("jsonc json5", C_LIKE);
add("md markdown mdx txt text rst adoc asciidoc rdoc org rtf", { line: [], block: [], quotes: "", prose: true });

function syntaxOf(path: string): Syntax {
  const name = path.replace(/\\/g, "/").split("/").pop()!.toLowerCase();
  const ending = name.includes(".") ? name.split(".").pop()! : name;
  return BY_ENDING[ending] ?? UNKNOWN;
}

/** Keeps line breaks, so a masked file has the same lines as the file. */
const blank = (text: string) => text.replace(/[^\r\n]/g, " ");
/** How far ahead a string that may run over lines looks for its end. */
const REACH = 50_000;

/**
 * The file with every comment character (and every character of a documentation file) replaced by a space; line
 * breaks and the length are kept, so a line of the result is the same line of the file.
 */
export function codeOnly(path: string, source: string): string {
  const syntax = syntaxOf(path);
  if (syntax.prose) return blank(source);
  const parts: string[] = [];
  let kept = 0, i = 0;
  const mask = (from: number, to: number) => { parts.push(source.slice(kept, from), blank(source.slice(from, to))); kept = to; };
  const lineStart = (at: number) => at === 0 || source[at - 1] === "\n";
  while (i < source.length) {
    const here = source[i]!;
    const block = syntax.block.find(([open]) => source.startsWith(open, i) && (open !== "=begin" || lineStart(i)));
    if (block) {
      const close = source.indexOf(block[1], i + block[0].length);
      const end = close < 0 ? source.length : close + block[1].length;
      mask(i, end); i = end; continue;
    }
    if (syntax.line.some(mark => source.startsWith(mark, i))) {
      const newline = source.indexOf("\n", i);
      const end = newline < 0 ? source.length : newline;
      mask(i, end); i = end; continue;
    }
    const triple = syntax.docstrings && (source.startsWith('"""', i) || source.startsWith("'''", i)) ? source.slice(i, i + 3) : "";
    if (triple) {
      const close = source.indexOf(triple, i + 3);
      const end = close < 0 ? source.length : close + 3;
      // Documentation is a triple-quoted string that stands alone on its lines; one that is assigned or passed is data.
      const before = source.slice(source.lastIndexOf("\n", i - 1) + 1, i);
      const newline = source.indexOf("\n", end);
      const after = source.slice(end, newline < 0 ? source.length : newline);
      if (!before.trim() && !after.trim()) mask(i, end);
      i = end; continue;
    }
    if (syntax.quotes.includes(here)) {
      const over = syntax.multiline?.includes(here) ?? false;
      let at = i + 1, closed = false;
      for (; at < source.length && at - i < REACH; at++) {
        const ch = source[at]!;
        if (ch === "\\") { at++; continue; }
        if (ch === here) { closed = true; break; }
        if (ch === "\n" && !over) break;
      }
      // A quote with no partner is an apostrophe or a lifetime, not the start of a string: what follows is read as code.
      i = closed ? at + 1 : i + 1; continue;
    }
    i++;
  }
  parts.push(source.slice(kept));
  return parts.join("");
}
