/**
 * Finds English written straight into the dashboard: text between tags, a placeholder, a title, an aria-label or a label that does not
 * go through `t()`. `tests/i18n-hardcoded.test.ts` runs it on every file of web/src, so that a new sentence cannot skip the dictionaries.
 *
 * `bun scripts/i18n-hardcoded.ts [files...]` lists what it finds (all of web/src by default).
 *
 * The files are parsed, not searched, so a comment, a class name or a `t("...")` call is never taken for text. What is looked at:
 * - in .tsx files: JSX text, the strings an expression between tags can render, and the props that hold words (TEXT_PROPS);
 * - in .tsx and .ts files: the properties that hold words in an object (`{ label: "..." }`), and messages set on a screen.
 * Text inside <code>, <kbd>, <pre> and <samp> is what is typed or shown by a machine and is left alone.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAst } from "vite";

const ROOT = join(import.meta.dir, "..");

export interface Hardcoded {
  file: string;
  line: number;
  kind: "text" | "prop" | "property" | "message";
  text: string;
  /** The object key it sits under, for a property. */
  key?: string;
}

/** Props and attributes whose value a person reads. */
const TEXT_PROPS = new Set([
  "placeholder", "title", "aria-label", "aria-description", "aria-roledescription", "aria-valuetext", "alt", "label", "description",
  "heading", "subtitle", "hint", "tooltip", "confirmLabel", "cancelLabel", "actionLabel", "busyLabel", "emptyText", "empty", "text",
  "caption", "message", "note", "summary", "headline", "detail", "action", "where", "prefix", "filtered", "all",
]);

/** Properties of an object that hold words a screen shows. */
const TEXT_KEYS = new Set([
  "label", "title", "description", "hint", "note", "headline", "detail", "message", "summary", "heading", "placeholder", "text", "tooltip", "caption",
]);

/** Calls whose first argument is shown to the person. */
const MESSAGE_CALLS = new Set(["setError", "setMessage", "setNotice", "setFailure", "setStatus", "confirm", "alert"]);

const MACHINE_ELEMENTS = new Set(["code", "kbd", "pre", "samp", "style", "script"]);

/** Names that are the same in every language: products, APIs, formats and units. */
export const NAMES = new Set([
  "OmniWarrant", "OpenHack", "GitHub", "Docker", "Docker Desktop", "Anthropic", "OpenAI", "Claude", "Claude Code", "Claude Agent", "Codex",
  "Morph", "Chat Completions", "Responses",
  "Markdown", "JSON", "CSV", "SARIF", "HAR", "GraphQL", "OpenAPI", "WSL 2", "Ctrl", "Shift", "Alt", "Enter", "Esc", "Tab",
]);

/** A place where a plain string is meant to stay as written: one exact string, or every value of one object key in a file. */
export interface Exception {
  file: string;
  text?: string;
  key?: string;
  why: string;
}

/** The few exceptions, each with why. A new one needs the same: a reason it is not words for a person. */
export const EXCEPTIONS: readonly Exception[] = [
  { file: "web/src/App.tsx", text: "this page", why: "ErrorBoundary's `where` is never shown: it only picks the layout of the error page" },
  { file: "web/src/main.tsx", text: "the dashboard", why: "ErrorBoundary's `where` is never shown: it only picks the layout of the error page" },
  { file: "web/src/provider-presets.ts", key: "label", why: "the names of the providers" },
  { file: "web/src/components/provider-brand-marks.ts", key: "title", why: "the names of the providers" },
  { file: "web/src/components/CustomEndpointSettings.tsx", text: "api-key", why: "an example of an HTTP header name, typed as it is" },
  { file: "web/src/pages/pentests/NewPentest.tsx", text: "app.example.com, http://localhost:3000", why: "an example of hosts to type" },
  { file: "web/src/pages/pentests/PentestForm.tsx", text: "staging.example.com, api.staging.example.com", why: "an example of hosts to type" },
  { file: "web/src/pages/pentests/PentestForm.tsx", text: "pay.example.com, *.billing.example.com, 10.0.0.0/8", why: "an example of hosts to type" },
  { file: "web/src/pages/GitHubPage.tsx", text: "Iv23li…", why: "an example of a GitHub App client ID" },
  { file: "web/src/pages/pentests/ScanImportParts.tsx", text: "C:\\scans\\httpx.jsonl", why: "an example of a file path to type" },
];

const excepted = (exceptions: readonly Exception[], file: string, text: string, key: string | undefined) =>
  exceptions.some((exception) => exception.file === file && (exception.text === text || (exception.key !== undefined && exception.key === key)));

/** Whether a string says something a translator would translate. */
function isWords(value: string): boolean {
  const text = value.replace(/\{\w*\}/g, " ").trim();
  if (!/\p{L}/u.test(text)) return false;
  if (NAMES.has(text)) return false;
  // Acronyms, keys and units ("URL", "CWE-", "K", "×"): no word is written in lower case.
  if (!/\p{Ll}{2}/u.test(text) && text.replace(/[^\p{L}]/gu, "").length <= 4) return false;
  // An address (with or without its scheme), a path or an identifier is not a sentence.
  if (/^(?:https?:\/\/\S+|[#./]\S*|[\w-]+(?:\.[\w-]+)+(?:\/\S*)?)$/.test(text)) return false;
  return true;
}

/** An object's value is often an identifier ("low", "queued"): only a sentence, or a capitalized word, is taken for text. */
function looksWritten(value: string): boolean {
  return isWords(value) && (/\p{L}\s+\S*\p{L}/u.test(value) || /^\p{Lu}\p{Ll}+[.…:?!]?$/u.test(value.trim()));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;

function unwrap(node: Node): Node {
  while (node && ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "ParenthesizedExpression"].includes(node.type)) node = node.expression;
  return node;
}

/** The strings an expression can put on the screen: its branches, what it joins, its templates' fixed parts. Not what a call returns. */
function rendered(node: Node): { node: Node; text: string }[] {
  node = unwrap(node);
  if (!node) return [];
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [{ node, text: node.value }] : [];
    case "TemplateLiteral": {
      const fixed = node.quasis.map((quasi: Node) => quasi.value.cooked ?? quasi.value.raw).join("{}");
      return [{ node, text: fixed }, ...node.expressions.flatMap(rendered)];
    }
    case "ConditionalExpression":
      return [...rendered(node.consequent), ...rendered(node.alternate)];
    case "LogicalExpression":
      return node.operator === "&&" ? rendered(node.right) : [...rendered(node.left), ...rendered(node.right)];
    case "BinaryExpression":
      return node.operator === "+" ? [...rendered(node.left), ...rendered(node.right)] : [];
    case "ArrayExpression":
      return node.elements.flatMap(rendered);
    case "CallExpression": {
      // `[...].join(" · ")` and `text.toLowerCase()` still show what they were given.
      const callee = unwrap(node.callee);
      if (callee?.type !== "MemberExpression") return [];
      return ["join", "toLowerCase", "toUpperCase", "trim", "filter"].includes(callee.property?.name) ? rendered(callee.object) : [];
    }
    default:
      return [];
  }
}

const nameOf = (node: Node): string => (node?.type === "JSXIdentifier" || node?.type === "Identifier" ? node.name : node?.type === "Literal" ? String(node.value) : node?.name?.name ?? "");

export function findHardcoded(file: string, source: string, exceptions: readonly Exception[] = EXCEPTIONS): Hardcoded[] {
  const tsx = file.endsWith(".tsx");
  const ast = parseAst(source, { lang: tsx ? "tsx" : "ts" }) as Node;
  const found: Hardcoded[] = [];
  const seen = new Set<Node>();
  const lineOf = (index: number) => source.slice(0, index).split("\n").length;
  const report = (node: Node, kind: Hardcoded["kind"], text: string, key?: string) => {
    const shown = text.replace(/\s+/g, " ").trim();
    if (seen.has(node) || excepted(exceptions, file, shown, key)) return;
    seen.add(node);
    found.push({ file, line: lineOf(node.start), kind, text: shown, ...(key ? { key } : {}) });
  };

  const walk = (node: Node, machine: boolean): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, machine);
      return;
    }
    if (typeof node.type !== "string") return;
    if (node.type === "JSXElement") {
      const inside = machine || MACHINE_ELEMENTS.has(nameOf(node.openingElement.name));
      walk(node.openingElement, inside);
      walk(node.children, inside);
      return;
    }
    if (node.type === "JSXText" && !machine) {
      const text = String(node.value).replace(/&[a-z]+;/g, " ");
      if (isWords(text)) report(node, "text", text);
      return;
    }
    if (node.type === "JSXAttribute") {
      const name = nameOf(node.name);
      if (TEXT_PROPS.has(name) && node.value) {
        const value = node.value.type === "JSXExpressionContainer" ? node.value.expression : node.value;
        for (const string of rendered(value)) if (isWords(string.text)) report(string.node, "prop", string.text);
      }
      // A prop may hold elements, whose own text is looked at.
      walk(node.value, machine);
      return;
    }
    if (node.type === "JSXExpressionContainer" && !machine) {
      // Only reached for an expression between tags: an attribute's is handled above and seen only once.
      for (const string of rendered(node.expression)) if (isWords(string.text) && !node.isAttribute) report(string.node, "text", string.text);
    }
    if (node.type === "Property" && TEXT_KEYS.has(nameOf(node.key))) {
      for (const string of rendered(node.value)) if (looksWritten(string.text)) report(string.node, "property", string.text, nameOf(node.key));
    }
    if (node.type === "CallExpression" && MESSAGE_CALLS.has(nameOf(node.callee))) {
      for (const string of rendered(node.arguments[0])) if (looksWritten(string.text)) report(string.node, "message", string.text);
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "type" && child && typeof child === "object") walk(child, machine);
    }
  };

  // An attribute's expression is not text between tags.
  const markAttributes = (node: Node): void => {
    if (!node || typeof node !== "object") return;
    if (node.type === "JSXAttribute" && node.value?.type === "JSXExpressionContainer") node.value.isAttribute = true;
    for (const child of Object.values(node)) if (child && typeof child === "object") markAttributes(child);
  };
  markAttributes(ast);
  walk(ast, false);
  return found;
}

/** Every source file of the dashboard but the translation layer, by path from the repository's root, with "/" as separator. */
export function dashboardFiles(root: string = ROOT): string[] {
  return readdirSync(join(root, "web/src"), { recursive: true, encoding: "utf8" })
    .map((entry) => `web/src/${entry.split("\\").join("/")}`)
    .filter((path) => /\.tsx?$/.test(path) && !path.startsWith("web/src/i18n/"))
    .sort();
}

export function scanFiles(files: readonly string[], root: string = ROOT, exceptions: readonly Exception[] = EXCEPTIONS): Hardcoded[] {
  return files.flatMap((file) => findHardcoded(file, readFileSync(join(root, file), "utf8"), exceptions));
}

if (import.meta.main) {
  const files = process.argv.slice(2).map((file) => file.split("\\").join("/"));
  const found = scanFiles(files.length ? files : dashboardFiles());
  for (const item of found) console.log(`${item.file}:${item.line} [${item.kind}] ${JSON.stringify(item.text)}`);
  console.log(`i18n-hardcoded: ${found.length} string${found.length === 1 ? "" : "s"} not translated`);
  process.exit(found.length ? 1 : 0);
}
