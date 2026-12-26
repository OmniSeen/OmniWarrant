import { basename, posix } from "node:path";
import type { IntelEcosystem } from "../../shared/intel";
import type { ManifestGap } from "../../shared/local-checks";

/*
 * Reads lockfiles and manifests, without running anything, and lists each package with its exact version. A package
 * from a private, local or unrecognised source is counted and left out: its name is never sent anywhere.
 */

export interface Component { ecosystem: IntelEcosystem; name: string; version: string; file: string; line: number }
export interface ManifestRead { components: Component[]; unpinned: number; private: number; format?: false }

/** The files read for components, whether or not the reviewers are given them too. */
export const MANIFEST_NAME = /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|pipfile\.lock|requirements([-_.][\w.-]*)?\.txt|go\.mod|cargo\.lock|composer\.lock|gemfile\.lock|pom\.xml|gradle\.lockfile|buildscript-gradle\.lockfile|build\.gradle(\.kts)?|libs\.versions\.toml|packages\.lock\.json)$/i;

const PUBLIC_REGISTRY = /^https:\/\/(registry\.npmjs\.org|registry\.yarnpkg\.com|registry\.npmmirror\.com)\//i;
const EXACT = /^\d[0-9A-Za-z._+~-]{0,39}$/;

type Add = (ecosystem: IntelEcosystem, name: string, version: string, line: number) => void;
interface Out { add: Add; unpinned(): void; private(): void }

/** A line finder for JSON keys: the first line each `"key":` is written on. */
function keyLines(text: string): (key: string) => number {
  const found = new Map<string, number>();
  text.split("\n").forEach((line, index) => {
    const key = /^\s*"((?:[^"\\]|\\.){1,300})"\s*:/.exec(line)?.[1];
    if (key !== undefined && !found.has(key)) found.set(key, index + 1);
  });
  return key => found.get(key) ?? 1;
}
const object = (value: unknown): Record<string, any> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};

function npmLock(text: string, out: Out) {
  const lock = object(JSON.parse(text)), line = keyLines(text);
  const one = (name: string, entry: Record<string, any>, key: string) => {
    const resolved = String(entry.resolved ?? "");
    if (entry.link || (resolved && !PUBLIC_REGISTRY.test(resolved)) || /^(file|link|git|https?|workspace)[:+]/.test(String(entry.version ?? ""))) return out.private();
    const alias = /^npm:(.+)@([^@]+)$/.exec(String(entry.version ?? ""));
    out.add("npm", alias?.[1] ?? String(entry.name ?? name), alias?.[2] ?? String(entry.version ?? ""), line(key));
  };
  if (lock.packages) {
    for (const [key, value] of Object.entries(object(lock.packages))) {
      const at = key.lastIndexOf("node_modules/");
      if (at >= 0) one(key.slice(at + 13), object(value), key);
    }
    return;
  }
  const walk = (dependencies: unknown, depth: number) => {
    for (const [name, value] of Object.entries(object(dependencies))) {
      one(name, object(value), name);
      if (depth < 30) walk(object(value).dependencies, depth + 1);
    }
  };
  walk(lock.dependencies, 0);
}

function pnpmLock(lines: string[], out: Out) {
  let inside = false;
  lines.forEach((raw, index) => {
    if (/^\S/.test(raw)) { inside = raw.startsWith("packages:"); return; }
    if (!inside || !/^ {2}\S.*:\s*(\{\})?\s*$/.test(raw)) return;
    const key = raw.trim().replace(/:\s*(\{\})?$/, "").replace(/^['"]|['"]$/g, "").replace(/\(.*$/, "").replace(/^\//, "");
    const found = /^((?:@[^/@]+\/)?[^/@]+)[@/]([^@/_]+)(?:_.*)?$/.exec(key);
    if (found && EXACT.test(found[2]!)) out.add("npm", found[1]!, found[2]!, index + 1);
    else out.private();
  });
}

function yarnLock(lines: string[], out: Out) {
  let name = "", local = false, version = "", at = 0, foreign = false;
  const flush = () => {
    if (name && version) { if (local || foreign) out.private(); else out.add("npm", name, version, at); }
    name = ""; version = ""; local = false; foreign = false;
  };
  lines.forEach((raw, index) => {
    if (/^[^\s#].*:\s*$/.test(raw)) {
      flush();
      const spec = raw.replace(/:\s*$/, "").split(",")[0]!.trim().replace(/^"|"$/g, "");
      const split = spec.indexOf("@", 1);
      if (split < 0) return;
      name = spec.slice(0, split); at = index + 1;
      const range = spec.slice(split + 1), alias = /^npm:((?:@[^/@]+\/)?[^@]+)@/.exec(range);
      if (alias) name = alias[1]!;
      local = /^(workspace|file|link|portal|patch|git|https?|ssh)[:+@]/.test(range) || /^[\w.-]+\/[\w.-]+(#|$)/.test(range);
    } else if (name) {
      const found = /^\s+version:?\s+"?([^"\s]+)"?/.exec(raw);
      if (found && !version) version = found[1]!;
      const resolved = /^\s+resolved\s+"([^"]+)"/.exec(raw)?.[1];
      if (resolved && !PUBLIC_REGISTRY.test(resolved)) foreign = true;
    }
  });
  flush();
}

function bunLock(lines: string[], out: Out) {
  lines.forEach((raw, index) => {
    const found = /^\s*"[^"]+":\s*\["((?:@[^/@"]+\/)?[^@"]+)@([^"]+)"(?:,\s*"([^"]*)")?/.exec(raw);
    if (!found) return;
    const [, name, version, registry] = found;
    if (!EXACT.test(version!) || (registry && !PUBLIC_REGISTRY.test(registry))) out.private();
    else out.add("npm", name!, version!, index + 1);
  });
}

/** The `[[package]]` blocks of the TOML lockfiles: poetry, uv and Cargo. */
function tomlPackages(lines: string[]): { name: string; version: string; line: number; body: string }[] {
  const found: { name: string; version: string; line: number; body: string }[] = [];
  let current: (typeof found)[number] | undefined;
  lines.forEach((raw, index) => {
    if (raw.startsWith("[[")) { current = raw.startsWith("[[package]]") ? { name: "", version: "", line: index + 1, body: "" } : undefined; if (current) found.push(current); return; }
    if (!current) return;
    current.body += `${raw}\n`;
    const field = /^(name|version)\s*=\s*"([^"]*)"/.exec(raw);
    if (field && !current[field[1] as "name" | "version"]) current[field[1] as "name" | "version"] = field[2]!;
  });
  return found.filter(entry => entry.name && entry.version);
}

function requirements(lines: string[], out: Out) {
  // Another index may serve private packages under any name, so then no name is sent.
  const elsewhere = lines.some(line => /^\s*(--index-url|--extra-index-url|-i)[\s=]+(?!https:\/\/pypi\.org\/)/.test(line));
  lines.forEach((raw, index) => {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line || line.startsWith("--")) return;
    if (/^-[rcf]\b/.test(line)) return;
    const pinned = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*===?\s*([0-9A-Za-z][0-9A-Za-z.+!_-]*)(?=\s*($|;|\\|--))/.exec(line);
    if (/^-e\b|:\/\/|^\.|^\//.test(line)) out.private();
    else if (!pinned) out.unpinned();
    else if (elsewhere) out.private();
    else out.add("PyPI", pinned[1]!, pinned[2]!, index + 1);
  });
}

function pipfileLock(text: string, out: Out) {
  const lock = object(JSON.parse(text)), line = keyLines(text);
  const foreign = new Set((Array.isArray(object(lock._meta).sources) ? lock._meta.sources : []).filter((s: any) => !String(s?.url).startsWith("https://pypi.org/")).map((s: any) => s?.name));
  for (const group of [lock.default, lock.develop]) for (const [name, value] of Object.entries(object(group))) {
    const entry = object(value), version = /^==(.+)$/.exec(String(entry.version ?? ""))?.[1];
    if (entry.git || entry.path || entry.file || foreign.has(entry.index)) out.private();
    else if (version) out.add("PyPI", name, version, line(name));
    else out.unpinned();
  }
}

function goMod(lines: string[], out: Out) {
  const local = new Set(lines.flatMap(line => /^\s*(?:replace\s+)?(\S+)(?:\s+v\S+)?\s+=>\s+\.{0,2}\//.exec(line)?.[1] ?? []));
  let block = false;
  lines.forEach((raw, index) => {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (/^require\s*\($/.test(line)) { block = true; return; }
    if (block && line === ")") { block = false; return; }
    const found = block ? /^(\S+)\s+v(\S+)$/.exec(line) : /^require\s+(\S+)\s+v(\S+)$/.exec(line);
    if (!found) return;
    if (local.has(found[1]!)) out.private();
    else out.add("Go", found[1]!, found[2]!.replace(/\+incompatible$/, ""), index + 1);
  });
}

function composerLock(text: string, out: Out) {
  const lock = object(JSON.parse(text)), lines = text.split("\n");
  const line = (name: string) => Math.max(1, lines.findIndex(l => l.includes(`"name": "${name}"`)) + 1);
  for (const list of [lock.packages, lock["packages-dev"]]) for (const value of Array.isArray(list) ? list : []) {
    const entry = object(value), name = String(entry.name ?? ""), version = String(entry.version ?? "").replace(/^v(?=\d)/, "");
    if (!String(entry["notification-url"] ?? "").startsWith("https://packagist.org/")) out.private();
    else if (EXACT.test(version)) out.add("Packagist", name, version, line(name));
    else out.unpinned();
  }
}

function gemfileLock(lines: string[], out: Out) {
  let section = "", remote = true;
  lines.forEach((raw, index) => {
    if (/^\S/.test(raw)) { section = raw.trim(); remote = true; return; }
    const from = /^ {2}remote:\s*(\S+)/.exec(raw)?.[1];
    if (from) { remote = /^https:\/\/rubygems\.org\/?$/.test(from); return; }
    const found = /^ {4}([\w.-]+) \(([^)-]+)(?:-[^)]*)?\)$/.exec(raw);
    if (!found) return;
    if (section === "GEM" && remote) out.add("RubyGems", found[1]!, found[2]!, index + 1);
    else out.private();
  });
}

function pom(text: string, out: Out) {
  const source = text.replace(/<!--[\s\S]*?-->/g, comment => comment.replace(/[^\n]/g, ""));
  const properties = new Map<string, string>();
  for (const block of source.matchAll(/<properties>([\s\S]*?)<\/properties>/g))
    for (const property of block[1]!.matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g)) properties.set(property[1]!, property[2]!);
  for (const dependency of source.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const body = dependency[1]!.replace(/<exclusions>[\s\S]*?<\/exclusions>/g, "");
    const field = (name: string) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(body)?.[1] ?? "";
    const version = field("version").replace(/^\$\{([^}]+)\}$/, (whole, key: string) => properties.get(key) ?? whole);
    const group = field("groupId"), artifact = field("artifactId");
    if (!group || !artifact) continue;
    if (EXACT.test(version)) out.add("Maven", `${group}:${artifact}`, version, source.slice(0, dependency.index).split("\n").length);
    else out.unpinned();
  }
}

function gradle(name: string, lines: string[], out: Out) {
  if (name.endsWith("gradle.lockfile")) {
    lines.forEach((raw, index) => {
      const found = /^([\w.-]+):([\w.-]+):([^=\s]+)=/.exec(raw);
      if (found) out.add("Maven", `${found[1]}:${found[2]}`, found[3]!, index + 1);
    });
    return;
  }
  if (name === "libs.versions.toml") {
    const versions = new Map(lines.flatMap(line => { const v = /^([\w.-]+)\s*=\s*"([^"]+)"/.exec(line); return v ? [[v[1]!, v[2]!] as const] : []; }));
    lines.forEach((raw, index) => {
      const module = /(?:module\s*=\s*|=\s*)"([\w.-]+:[\w.-]+)(?::([^"]+))?"/.exec(raw);
      if (!module) return;
      const ref = /version\.ref\s*=\s*"([^"]+)"/.exec(raw)?.[1];
      const version = module[2] ?? (ref ? versions.get(ref) : /version\s*=\s*"([^"]+)"/.exec(raw)?.[1]);
      if (version && EXACT.test(version) && !version.includes("+")) out.add("Maven", module[1]!, version, index + 1);
      else out.unpinned();
    });
    return;
  }
  lines.forEach((raw, index) => {
    const found = /^\s*(?:implementation|api|compile|compileOnly|runtimeOnly|testImplementation|classpath|annotationProcessor|kapt|ksp|developmentOnly)\b[\s(]*(?:(?:enforcedPlatform|platform)\()?["']([\w.-]+):([\w.-]+)(?::([^"'@]*))?/.exec(raw);
    if (!found) return;
    if (found[3] && EXACT.test(found[3]) && !found[3].includes("+")) out.add("Maven", `${found[1]}:${found[2]}`, found[3], index + 1);
    else out.unpinned();
  });
}

/** `format: false` says the file is of a kind this does not read. Throws when a file it reads is broken. */
export function parseManifest(path: string, text: string): ManifestRead {
  const read: ManifestRead = { components: [], unpinned: 0, private: 0 };
  const out: Out = {
    add: (ecosystem, name, version, line) => { read.components.push({ ecosystem, name, version, file: path, line }); },
    unpinned: () => { read.unpinned++; }, private: () => { read.private++; },
  };
  const name = basename(path).toLowerCase(), lines = text.replace(/\r/g, "").split("\n"), whole = lines.join("\n");
  if (name === "package-lock.json" || name === "npm-shrinkwrap.json") npmLock(whole, out);
  else if (name === "pnpm-lock.yaml") pnpmLock(lines, out);
  else if (name === "yarn.lock") yarnLock(lines, out);
  else if (name === "bun.lock") bunLock(lines, out);
  else if (name === "poetry.lock" || name === "uv.lock") for (const entry of tomlPackages(lines)) {
    const source = name === "uv.lock" ? /^source\s*=.*$/m.exec(entry.body)?.[0] : /\[package\.source\][\s\S]*/.exec(entry.body)?.[0];
    const known = name === "uv.lock" ? !!source && /registry\s*=\s*"https:\/\/pypi\.org\/simple"/.test(source) : !source || /url\s*=\s*"https:\/\/pypi\.org\//.test(source);
    if (known) out.add("PyPI", entry.name, entry.version, entry.line); else out.private();
  }
  else if (name === "cargo.lock") for (const entry of tomlPackages(lines)) {
    if (/^source\s*=\s*"(registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index|sparse\+https:\/\/index\.crates\.io\/)"/m.test(entry.body)) out.add("crates.io", entry.name, entry.version, entry.line);
    else out.private();
  }
  else if (/^requirements.*\.txt$/.test(name)) requirements(lines, out);
  else if (name === "pipfile.lock") pipfileLock(whole, out);
  else if (name === "go.mod") goMod(lines, out);
  else if (name === "composer.lock") composerLock(whole, out);
  else if (name === "gemfile.lock") gemfileLock(lines, out);
  else if (name === "pom.xml") pom(whole, out);
  else if (name.endsWith("gradle.lockfile") || /^build\.gradle(\.kts)?$/.test(name) || name === "libs.versions.toml") gradle(name, lines, out);
  else read.format = false;
  return read;
}

const LOCKED: readonly { manifest: RegExp; needs: RegExp; locks: readonly string[] }[] = [
  { manifest: /(^|\/)package\.json$/i, needs: /"(dev|optional|peer)?[dD]ependencies"\s*:\s*\{\s*"/, locks: ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"] },
  { manifest: /(^|\/)pyproject\.toml$/i, needs: /dependencies/, locks: ["poetry.lock", "uv.lock"] },
  { manifest: /(^|\/)pipfile$/i, needs: /packages/, locks: ["Pipfile.lock"] },
  { manifest: /(^|\/)cargo\.toml$/i, needs: /dependencies/, locks: ["Cargo.lock"] },
  { manifest: /(^|\/)gemfile$/i, needs: /^\s*gem\s/m, locks: ["Gemfile.lock"] },
  { manifest: /(^|\/)composer\.json$/i, needs: /"require(-dev)?"/, locks: ["composer.lock"] },
  { manifest: /\.(csproj|fsproj|vbproj)$/i, needs: /PackageReference/, locks: [] },
];

export interface ManifestSet { files: string[]; components: Component[]; gaps: { file: string; gap: ManifestGap; count?: number }[] }

/**
 * Every exact version the project's lockfiles and manifests name, each package once. `sources` are the files the
 * reviewers are given, which say whether a manifest has dependencies and no lockfile beside or above it.
 */
export function readComponents(manifests: ReadonlyMap<string, string>, sources: ReadonlyMap<string, string>): ManifestSet {
  const set: ManifestSet = { files: [], components: [], gaps: [] };
  const seen = new Set<string>();
  const paths = [...manifests.keys()].sort();
  const lower = new Set(paths.map(path => path.toLowerCase()));
  for (const path of paths) {
    let read: ManifestRead;
    try { read = parseManifest(path, manifests.get(path)!); }
    catch { set.gaps.push({ file: path, gap: "unreadable" }); continue; }
    if (read.format === false) { set.gaps.push({ file: path, gap: "format" }); continue; }
    set.files.push(path);
    if (read.unpinned) set.gaps.push({ file: path, gap: "unpinned", count: read.unpinned });
    if (read.private) set.gaps.push({ file: path, gap: "private", count: read.private });
    for (const component of read.components) {
      const key = JSON.stringify([component.ecosystem, component.name, component.version]);
      if (!seen.has(key)) { seen.add(key); set.components.push(component); }
    }
  }
  for (const [path, text] of sources) {
    const rule = LOCKED.find(item => item.manifest.test(path));
    if (!rule || !rule.needs.test(text)) continue;
    let folder = posix.dirname(path), locked = false;
    for (;;) {
      if (rule.locks.some(lock => lower.has((folder === "." ? lock : `${folder}/${lock}`).toLowerCase()))) { locked = true; break; }
      if (folder === ".") break;
      folder = posix.dirname(folder);
    }
    if (!locked) set.gaps.push({ file: path, gap: "no-lockfile" });
  }
  return set;
}
