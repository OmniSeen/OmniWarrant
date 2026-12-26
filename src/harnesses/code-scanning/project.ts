import { opendir, realpath, open, stat } from "node:fs/promises";
import { constants, type Dirent } from "node:fs";
import { relative, resolve, extname, basename, sep, isAbsolute } from "node:path";
import ignore, { type Ignore } from "ignore";
import { hasHiddenCharacters, spellHiddenCharacters } from "../../shared/hidden-text";
import { readSnapshotBytes } from "./source-reader";
import { MANIFEST_NAME } from "./components";

const excludedDirs = new Set([".git", ".omniwarrant", ".codex", ".claude", ".ssh", ".aws", ".azure", ".gnupg", "node_modules", "vendor", ".next", "dist", "build", "out", "coverage", ".venv", "venv", "__pycache__", ".cache", ".terraform"]);
// View and template files are source: what a page writes without escaping is decided in them. The pentest ranks the
// same ones (CODE in source_hints.py).
export const TEMPLATE_EXTENSIONS: readonly string[] = ".erb .ejs .jsp .jspx .jspf .tag .tagx .cshtml .vbhtml .razor .aspx .ascx .master .ashx .asmx .asax .asp .cfm .cfml .twig .hbs .handlebars .mustache .pug .jade .haml .slim .njk .nunjucks .jinja .jinja2 .j2 .liquid .ftl .ftlh .ftlx .vm .heex .eex .leex .gohtml .gotmpl .tmpl .tpl .marko .latte .mako .gsp .astro .htm .xhtml .phtml .xsl .xslt".split(" ");
const extensions = new Set([...TEMPLATE_EXTENSIONS, ...".mts .cts .properties .jsonc .json5 .ts .tsx .js .jsx .mjs .cjs .py .go .rs .rb .php .java .kt .kts .cs .c .h .cpp .hpp .swift .scala .ex .exs .erl .sh .bash .zsh .sql .prisma .graphql .gql .vue .svelte .html .json .yaml .yml .toml .xml .tf .md .conf .config .ini .gradle .r .dart .lua .pl".split(" ")]);
const namedSources = new Set(["Dockerfile", "Makefile", "Gemfile", "Procfile", "CMakeLists.txt"]);
// What cannot hold code: leaving one unread says nothing about coverage. Any other type left unread is named, and the
// snapshot is then incomplete, so a type nobody thought of is reported rather than passed over.
const notCode = new Set("png jpg jpeg gif webp avif bmp ico icns tif tiff heic psd ai eps woff woff2 ttf otf eot mp3 mp4 m4a aac wav ogg flac webm mov avi mkv pdf doc docx xls xlsx ppt pptx odt ods odp rtf txt rst adoc csv tsv jsonl ndjson geojson webmanifest po pot mo xlf xliff resx strings arb css scss sass less styl map lock sum mod log snap db sqlite sqlite3 crt cer csr pub asc gpg sig enc typed".split(" "));
const notCodeName = /^(licen[sc]e|copying|notice|authors|contributors|changelog|readme|codeowners|version|\.git|\..*ignore|\.gitattributes|\.gitmodules|\.gitkeep|\.keep|\.mailmap|\.editorconfig|\.nvmrc|\.(ruby|node|python)-version|\.tool-versions|\.browserslistrc|\.prettierrc|\.eslintrc|\.babelrc|\.stylelintrc|\.ds_store|\.terraform\.lock\.hcl)$/i;
const couldHoldCode = (name: string) => !notCodeName.test(name) && !notCode.has(extname(name).slice(1).toLowerCase());
const minified = /\.min\.[cm]?js$/i;
// A file named like a secret store is never read; one of these types is configuration, any other is code left unread.
const secretData = /\.(json|ya?ml|toml|xml|ini|conf|config|properties|md)$/i;
// An SVG is a picture unless it carries script, and then it is read like other source.
const scriptedSvg = /<script|javascript:|\son[a-z]+\s*=/i;
/** A file type that could hold code and was not read: how many files, and the first few. */
export interface UnreadType { type: string; count: number; examples: string[] }
const secretName = /^(\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|credentials(?:\..*)?|id_(rsa|ed25519|ecdsa)(?:\..*)?)$/i;
const secretExt = /\.(pem|key|p12|pfx|keystore)$/i;
const lockName = /^(bun\.lockb?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|uv\.lock|poetry\.lock|cargo\.lock)$/i;
const keyStore = /\.(p12|pfx|keystore)$/i;
const MAX_MANIFEST_BYTES = 8_000_000, MAX_MANIFEST_TOTAL = 32_000_000;
type Rule = { dir: string; matcher: Ignore };
/**
 * What the rule checks read and the reviewers never do: lockfiles, manifests and files named like a secret store.
 * It stays on this computer; no model tool reaches it.
 */
export interface LocalFiles { manifests: Map<string, string>; secrets: Map<string, string>; keyStores: string[]; unread: { path: string; large: boolean }[]; /** Compiled programs, for the optional binary analysis. */ binaries?: string[] }
export interface Project {
  root: string; files: Map<string, string>; bytes: number; skipped: number; limited: boolean; omissions: { path: string; reason: string }[]; unread: UnreadType[]; readFiles: Set<string>; local?: LocalFiles;
}

/** ELF, Windows (MZ), Mach-O and WebAssembly. A Java class shares a Mach-O number, and is told apart by the count after it. */
export function isCompiled(head: Buffer): boolean {
  const magic = head.readUInt32BE(0);
  if ([0x7f454c46, 0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0x0061736d].includes(magic)) return true;
  if (magic === 0xcafebabe) return head.readUInt32BE(4) < 20;
  // "MZ" and then binary: a text file can start with the two letters.
  return head[0] === 0x4d && head[1] === 0x5a && head.subarray(2, 8).includes(0);
}

// Snapshot once: model tools never reopen paths supplied by the model.
export async function inventory(path: string, signal?: AbortSignal): Promise<Project> {
  const root = await realpath(resolve(path));
  const local: LocalFiles = { manifests: new Map(), secrets: new Map(), keyStores: [], unread: [], binaries: [] };
  const project: Project = { root, files: new Map(), bytes: 0, skipped: 0, limited: false, omissions: [], unread: [], readFiles: new Set(), local };
  let manifestBytes = 0;
  /** Reads a file for the rule checks. A lockfile that cannot be read is named: its components go unchecked. */
  async function keep(full: string, name: string, kind: "manifests" | "secrets") {
    try {
      const max = kind === "secrets" ? 256_000 : MAX_MANIFEST_BYTES;
      if (local[kind].size >= 500) throw new Error("File too large or not regular");
      const text = await safeRead(full, max);
      if (kind === "manifests" && (manifestBytes += Buffer.byteLength(text)) > MAX_MANIFEST_TOTAL) throw new Error("File too large or not regular");
      local[kind].set(name, text);
    } catch (error) {
      signal?.throwIfAborted();
      if (kind === "manifests") local.unread.push({ path: spellHiddenCharacters(name), large: error instanceof Error && error.message === "File too large or not regular" });
    }
  }
  async function safeRead(full: string, max: number) {
    const target = await realpath(full), relativeTarget = relative(root, target);
    if (!relativeTarget || relativeTarget === ".." || relativeTarget.startsWith(`..${sep}`) || isAbsolute(relativeTarget)) throw new Error("Outside project");
    const before = await stat(target);
    if (!before.isFile() || before.size > max) throw new Error("File too large or not regular");
    // NONBLOCK prevents a concurrent replacement with a FIFO from hanging inventory.
    const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || await realpath(full) !== target) throw new Error("Source changed while being read");
      const bytes = await readSnapshotBytes(handle, before.size, max, signal);
      const after = await handle.stat(), current = await stat(target);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || current.dev !== opened.dev || current.ino !== opened.ino || await realpath(full) !== target) throw new Error("Source changed while being read");
      const controls = bytes.reduce((n, c) => n + (c < 32 && c !== 9 && c !== 10 && c !== 13 ? 1 : 0), 0);
      if (controls > Math.max(3, bytes.length * 0.01)) throw new Error("Binary source");
      try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { throw new Error("Source is not valid UTF-8"); }
    } finally { await handle.close(); }
  }
  /** Whether a file that is not source starts like a compiled program. Only its first bytes are read. */
  async function compiled(full: string): Promise<boolean> {
    try {
      const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const head = Buffer.alloc(8), info = await handle.stat();
        if (!info.isFile() || info.size > 50_000_000 || (await handle.read(head, 0, 8, 0)).bytesRead < 8) return false;
        return isCompiled(head);
      } finally { await handle.close(); }
    } catch { return false; }
  }
  function noteUnread(path: string) {
    const file = basename(path), type = spellHiddenCharacters(minified.test(file) ? ".min.js" : extname(file).toLowerCase() || "no extension").slice(0, 24);
    let entry = project.unread.find(u => u.type === type) ?? (project.unread.length < 40 ? undefined : project.unread.find(u => u.type === "other types"));
    if (!entry) project.unread.push(entry = { type: project.unread.length < 40 ? type : "other types", count: 0, examples: [] });
    entry.count++; project.limited = true;
    if (entry.examples.length < 3) entry.examples.push(spellHiddenCharacters(path).slice(0, 160));
  }
  let visited = 0, traversalLimited = false;
  // `namesOnly`: inside a folder named like a secret store, nothing is read, but code found there is named.
  async function walk(dir: string, inherited: Rule[], depth = 0, namesOnly = false) {
    signal?.throwIfAborted();
    if (traversalLimited) return;
    if (depth > 128) { project.limited = true; project.omissions.push({path: relative(root, dir), reason: "Directory depth limit"}); return; }
    if (await realpath(dir) !== dir) throw new Error("A source directory changed during inventory. Retry the scan.");
    const rules = [...inherited];
    for (const name of [".gitignore", ".omniwarrantignore"]) {
      try { rules.push({ dir, matcher: ignore().add(await safeRead(resolve(dir, name), 65536)) }); }
      catch (error: any) { if (error.code !== "ENOENT") throw new Error(`Cannot safely read ${relative(root, dir)}/${name}`); }
    }
    const entries: Dirent[] = [];
    const directory = await opendir(dir, {bufferSize: 128});
    for await (const entry of directory) {
      signal?.throwIfAborted();
      if (++visited > 100_000) {
        traversalLimited = true; project.limited = true;
        project.omissions.push({path: relative(root, dir) || ".", reason: "Directory entry limit"});
        break;
      }
      entries.push(entry);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      signal?.throwIfAborted();
      const full = resolve(dir, entry.name), name = relative(root, full).split(sep).join("/");
      let ignored = false;
      for (const rule of rules) {
        const match = rule.matcher.test(relative(rule.dir, full).split(sep).join("/") + (entry.isDirectory() ? "/" : ""));
        if (match.ignored) ignored = true;
        else if (match.unignored) ignored = false;
      }
      if (entry.isSymbolicLink() || excludedDirs.has(entry.name) || ignored) { project.skipped++; continue; }
      const plain = entry.isFile() && !namesOnly && !hasHiddenCharacters(entry.name);
      if (secretExt.test(entry.name) || lockName.test(entry.name)) {
        if (plain && keyStore.test(entry.name)) local.keyStores.push(name);
        else if (plain) await keep(full, name, lockName.test(entry.name) ? "manifests" : "secrets");
        project.skipped++; continue;
      }
      if (secretName.test(entry.name)) {
        project.skipped++;
        if (plain) await keep(full, name, "secrets");
        if (/^credentials/i.test(entry.name)) {
          if (entry.isDirectory() && !hasHiddenCharacters(entry.name)) await walk(full, rules, depth + 1, true);
          else if (entry.isFile() && couldHoldCode(entry.name) && !secretData.test(entry.name)) noteUnread(name);
        }
        continue;
      }
      // A name is the repository author's text, and it is written into prompts and reports: a line break in it could end a source packet and
      // start a forged one, a direction override could make a name read as another. Such a name is named as an omission, spelled out, never read.
      const unsafeName = hasHiddenCharacters(entry.name);
      const omitUnsafeName = () => { project.skipped++; project.limited = true; project.omissions.push({path: spellHiddenCharacters(name), reason: "File name with control or hidden characters"}); };
      if (entry.isDirectory()) { if (unsafeName) omitUnsafeName(); else await walk(full, rules, depth + 1, namesOnly); continue; }
      if (!entry.isFile()) { project.skipped++; continue; }
      const extension = extname(entry.name).toLowerCase(), svg = extension === ".svg";
      const manifest = plain && MANIFEST_NAME.test(entry.name);
      if (manifest) await keep(full, name, "manifests");
      if (namesOnly || minified.test(entry.name) || (!svg && !extensions.has(extension) && !namedSources.has(entry.name))) {
        project.skipped++;
        if (plain && !manifest && couldHoldCode(entry.name) && local.binaries!.length < 200 && await compiled(full)) local.binaries!.push(name);
        if (!manifest && couldHoldCode(entry.name) && !(namesOnly && secretData.test(entry.name))) noteUnread(name);
        continue;
      }
      if (unsafeName) { omitUnsafeName(); continue; }
      if (project.files.size >= 5000 || project.bytes >= 64_000_000) { project.skipped++; project.limited = true; project.omissions.push({path:name,reason:"Snapshot file or byte limit"}); continue; }
      try {
        const source = await safeRead(full, 256_000), size = Buffer.byteLength(source);
        if (svg && !scriptedSvg.test(source)) { project.skipped++; continue; }
        if (project.bytes + size > 64_000_000) { project.skipped++; project.limited = true; project.omissions.push({path:name,reason:"Snapshot file or byte limit"}); continue; }
        project.files.set(name, source); project.bytes += size;
      } catch (error) { signal?.throwIfAborted(); project.skipped++; project.limited = true; project.omissions.push({path:name,reason:error instanceof Error && ["Outside project", "File too large or not regular", "File exceeds source size limit", "Source changed while being read", "Binary source", "Source is not valid UTF-8"].includes(error.message) ? error.message : "Unreadable source"}); }
    }
  }
  await walk(root, []);
  return project;
}

export function useTool(project: Project, name: string, args: Record<string, unknown>): unknown {
  if (name === "list_files") {
    const offset = Number.isInteger(args.offset) ? Math.max(0, args.offset as number) : 0;
    const files = [...project.files.keys()].filter(f => f.includes(String(args.contains ?? "")));
    return { files: files.slice(offset, offset + 150), total: files.length, nextOffset: offset + 150 < files.length ? offset + 150 : null };
  }
  if (name === "read_file") {
    const path = String(args.path), source = project.files.get(path);
    if (source === undefined) return { error: "File not in scan snapshot. Use list_files for exact relative paths." };
    const lines = source.split("\n"), start = Math.max(1, Number.isInteger(args.start) ? args.start as number : 1);
    const end = Math.min(lines.length, start + 159);
    project.readFiles.add(path);
    return { path, totalLines: lines.length, start, end, source: lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l.slice(0, 1200)}`).join("\n").slice(0, 18000) };
  }
  if (name === "search") {
    const query = String(args.query ?? "").toLowerCase();
    if (!query) return { error: "Supply a non-empty literal search query." };
    const matches: { file: string; line: number; text: string }[] = [];
    for (const [file, source] of project.files) {
      if (!file.includes(String(args.pathContains ?? ""))) continue;
      for (const [index, line] of source.split("\n").entries()) {
        if (line.toLowerCase().includes(query)) matches.push({ file, line: index + 1, text: line.slice(0, 450) });
        if (matches.length >= 40) return { matches, truncated: true };
      }
    }
    return { matches, truncated: false };
  }
  return { error: "Unknown tool. Only list_files, read_file, and search are available." };
}
