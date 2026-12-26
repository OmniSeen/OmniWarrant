import { posix } from "node:path";

/**
 * The files of the snapshot that a Python, Ruby, PHP, Java, Kotlin or Go file names, for source-graph.ts.
 * Static leads read from the text alone: nothing is run, and a name that two files could answer to is often left out.
 */

const MAX_PACKAGE_FILES = 10, MAX_SAME_NAME = 3;
const GO_STANDARD = new Set("archive arena bufio builtin bytes cmp compress container context crypto database debug embed encoding errors expvar flag fmt go hash html image index io iter log maps math mime net os path plugin reflect regexp runtime slices sort strconv strings structs sync syscall testing text time unicode unsafe weak".split(" "));

export function sourceLinker(files: ReadonlyMap<string, string>): (path: string, source: string) => string[] {
  const directories = new Map<string, string[]>(), names = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string) => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
  for (const path of files.keys()) {
    add(directories, posix.dirname(path), path);
    add(names, posix.basename(path).toLowerCase(), path);
  }

  // Ruby on Rails loads a class by its name, without a require: app/<kind>/admin/user_policy.rb answers to Admin::UserPolicy.
  const constants = new Map<string, string[]>();
  for (const path of files.keys()) {
    const match = path.match(/(?:^|\/)(?:app\/[^/]+(?:\/concerns)?|lib)\/(.+)\.rb$/);
    if (match) add(constants, match[1]!, path);
  }

  const first = (...candidates: string[]) => candidates.find(path => files.has(path));
  const join = (...parts: string[]) => posix.normalize(posix.join(...parts));
  /** The files whose path ends with these segments, whole segments only. */
  const ending = (suffix: string, ignoreCase = false) => (names.get(posix.basename(suffix).toLowerCase()) ?? []).filter(path => {
    const [have, want] = ignoreCase ? [path.toLowerCase(), suffix.toLowerCase()] : [path, suffix];
    return have === want || have.endsWith("/" + want);
  });
  const few = (found: string[]) => (found.length <= MAX_SAME_NAME ? found : []);
  const words = (source: string) => new Set(source.match(/\b[A-Za-z_]\w*\b/g) ?? []);

  function python(path: string, source: string): string[] {
    const found: string[] = [];
    const roots: string[] = [];
    for (let folder = posix.dirname(path); folder !== "."; folder = posix.dirname(folder)) roots.push(folder);
    roots.push("", "src");
    const module = (base: string) => first(base + ".py", base + "/__init__.py");
    const resolve = (bases: string[], wanted: string[]) => {
      for (const base of bases) {
        const own = module(base);
        const inside = wanted.map(name => module(join(base, name)));
        const hits = inside.filter((hit): hit is string => !!hit);
        if (!own && !hits.length) continue;
        found.push(...hits);
        if (own && (!wanted.length || hits.length < wanted.length)) found.push(own);
        return;
      }
    };
    for (const m of source.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#;]+)/gm)) {
      const dots = m[1]!.length, rest = m[2]!.split(".").filter(Boolean);
      const wanted = m[3]!.replace(/#.*$/gm, "").replace(/[()\\]/g, " ").split(",").map(item => item.trim().split(/\s+/)[0]!).filter(name => /^\w+$/.test(name));
      let bases: string[];
      if (dots) {
        const folders = posix.dirname(path).split("/").filter(part => part !== ".");
        if (dots - 1 > folders.length) continue;
        bases = [join(folders.slice(0, folders.length - (dots - 1)).join("/") || ".", ...rest)];
      } else bases = roots.map(root => join(root || ".", ...rest));
      resolve(bases, wanted);
    }
    for (const m of source.matchAll(/^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)/gm)) {
      for (const item of m[1]!.split(",")) {
        const parts = item.trim().split(/\s+/)[0]!.split(".");
        resolve(roots.map(root => join(root || ".", ...parts)), []);
      }
    }
    return found;
  }

  function ruby(path: string, source: string): string[] {
    const found: string[] = [];
    for (const m of source.matchAll(/^[ \t]*(require_relative|require|load)[ \t(]+["']([^"'\n]+)["']/gm)) {
      const spec = m[2]!.replace(/\.rb$/, "") + ".rb";
      const hit = m[1] === "require_relative" ? first(join(posix.dirname(path), spec)) : first(join("lib", spec), join("app", spec), join(spec));
      if (hit) found.push(hit);
    }
    const code = source.replace(/^[ \t]*#.*$/gm, "");
    for (const name of new Set(code.match(/\b[A-Z]\w*(?:::[A-Z]\w*)*/g) ?? [])) {
      const key = name.split("::").map(part => part.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase()).join("/");
      const hits = constants.get(key);
      if (hits?.length === 1) found.push(hits[0]!);
    }
    return found;
  }

  function php(path: string, source: string): string[] {
    const found: string[] = [];
    for (const m of source.matchAll(/\b(?:require|include)(?:_once)?\b[ \t(]*(?:(?:__DIR__|dirname\([ \t]*__FILE__[ \t]*\))[ \t]*\.[ \t]*)?["']([^"'\n$]+\.(?:php|phtml|inc))["']/g)) {
      const spec = m[1]!.replace(/^\/+/, "");
      const hit = first(join(posix.dirname(path), spec), join(spec));
      if (hit) found.push(hit);
    }
    // PSR-4: the first segments of a namespace are a folder of their own (App\ is app/), so the longest ending of the name is looked for.
    for (const m of source.matchAll(/^[ \t]*use[ \t]+(?!function\b|const\b)\\?([A-Za-z_]\w*(?:\\\w+)*)(\\\{[^}]*\})?/gm)) {
      const prefix = m[1]!.split("\\");
      const classes = m[2] ? m[2].slice(2, -1).split(",").map(item => [...prefix, ...item.trim().split(/\s+/)[0]!.split("\\")]) : [prefix];
      for (const segments of classes) {
        for (let start = 0; start < segments.length - 1; start++) {
          const hits = ending(segments.slice(start).join("/") + ".php", true);
          if (!hits.length) continue;
          found.push(...few(hits));
          break;
        }
      }
    }
    return found;
  }

  function jvm(path: string, source: string): string[] {
    const found: string[] = [];
    const used = words(source);
    const isJvm = (file: string) => /\.(java|kts?)$/.test(file);
    const stem = (file: string) => posix.basename(file).replace(/\.\w+$/, "");
    const inFolder = (folder: string) => [...directories].filter(([name]) => name === folder || name.endsWith("/" + folder)).flatMap(([, list]) => list).filter(isJvm);
    const type = (name: string) => few([...ending(name + ".java"), ...ending(name + ".kt")]);
    for (const m of source.matchAll(/^[ \t]*import[ \t]+(static[ \t]+)?([\w.]+?)(\.\*)?[ \t]*(?:;|$|[ \t]as[ \t])/gm)) {
      const segments = m[2]!.split(".");
      if (m[1] && !m[3]) segments.pop();
      if (!segments.length) continue;
      if (m[3] && !m[1]) {
        found.push(...inFolder(segments.join("/")).filter(file => used.has(stem(file))));
        continue;
      }
      let hits = type(segments.join("/"));
      // A nested class (the file is its outer class), or a Kotlin function declared at the top of some file of the package.
      if (!hits.length && segments.length > 2) {
        const name = segments[segments.length - 1]!;
        hits = type(segments.slice(0, -1).join("/"));
        if (!hits.length) hits = few(inFolder(segments.slice(0, -1).join("/")).filter(file =>
          new RegExp(`\\b(?:fun|val|var|class|object|interface)[ \\t]+(?:<[^>\\n]*>[ \\t]*)?(?:[\\w.<>?]+\\.)?${name}\\b`).test(files.get(file)!)));
      }
      found.push(...hits);
    }
    // Classes of the same package need no import.
    for (const file of directories.get(posix.dirname(path)) ?? []) if (isJvm(file) && used.has(stem(file))) found.push(file);
    return found;
  }

  const declared = new Map<string, string[]>();
  /** The functions, methods and types a Go file declares. */
  function declarations(file: string): string[] {
    let list = declared.get(file);
    if (!list) {
      list = [...files.get(file)!.matchAll(/^(?:func(?:[ \t]*\([^)]*\))?|type)[ \t]+([A-Za-z_]\w*)/gm)].map(m => m[1]!).filter(name => name !== "init" && name !== "main");
      declared.set(file, list);
    }
    return list;
  }

  function go(path: string, source: string): string[] {
    const found: string[] = [];
    const isGo = (file: string) => file.endsWith(".go") && !file.endsWith("_test.go");
    const specs: [string | undefined, string][] = [];
    for (const m of source.matchAll(/^import[ \t]+(?:([\w.]+)[ \t]+)?"([^"\n]+)"/gm)) specs.push([m[1], m[2]!]);
    for (const block of source.matchAll(/^import[ \t]*\(([^)]*)\)/gm))
      for (const m of block[1]!.matchAll(/^[ \t]*(?:([\w.]+)[ \t]+)?"([^"\n]+)"/gm)) specs.push([m[1], m[2]!]);
    for (const [alias, spec] of specs) {
      const segments = spec.split("/");
      if (GO_STANDARD.has(segments[0]!)) continue;
      // The module's own name (go.mod) comes first and is no folder: the longest ending of the path that is a folder with Go files.
      let folder: string | undefined;
      for (let start = 0; start < segments.length && !folder; start++) {
        const suffix = segments.slice(start).join("/");
        // A third party's module (github.com/…) is not matched on its last word alone.
        if (start > 0 && segments[0]!.includes(".") && segments.length - start < 2) break;
        folder = [...directories.keys()].find(name => (name === suffix || name.endsWith("/" + suffix)) && directories.get(name)!.some(isGo));
      }
      if (!folder) continue;
      const inside = directories.get(folder)!.filter(isGo);
      const name = alias ?? (/^v\d+$/.test(segments.at(-1)!) ? segments.at(-2)! : segments.at(-1)!);
      const called = new Set([...source.matchAll(new RegExp(`\\b${name.replace(/\W/g, "")}\\.([A-Z]\\w*)`, "g"))].map(m => m[1]!));
      const declaring = inside.filter(file => declarations(file).some(item => called.has(item)));
      found.push(...(declaring.length ? declaring : inside.slice(0, MAX_PACKAGE_FILES)));
    }
    // Files of the same package call each other without an import.
    const used = words(source);
    for (const file of directories.get(posix.dirname(path)) ?? []) if (file !== path && isGo(file) && declarations(file).some(item => used.has(item))) found.push(file);
    return found;
  }

  const readers: Record<string, (path: string, source: string) => string[]> = {
    ".py": python, ".rb": ruby, ".php": php, ".java": jvm, ".kt": jvm, ".kts": jvm, ".go": go,
  };
  return (path, source) => [...new Set(readers[posix.extname(path).toLowerCase()]?.(path, source) ?? [])].filter(target => target !== path);
}
