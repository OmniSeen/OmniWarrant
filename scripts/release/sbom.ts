import { createHash } from "node:crypto";

/**
 * The software bill of materials of a release, in the CycloneDX 1.5 JSON format: what is inside the executables, so
 * that someone who receives one can look each component up in a vulnerability database.
 *
 * It is written here from bun.lock, which names every package, its exact version and its integrity hash, and from
 * the two things the standalone executable embeds that are not npm packages (the Bun runtime pinned in
 * .bun-version, and the Inter font). It needs no network and no outside tool. A package is `required` when the
 * application's own dependencies lead to it, and `excluded` when only a build tool (vite, typescript, ...) does:
 * those are in the list, because they ran on the build machine, but they are not in the executable.
 *
 * The pentest sandbox images have their own contents and are not described here.
 */

/** The parts of bun.lock this reads. The file is JSONC: parse it with Bun.JSONC.parse. */
export interface BunLock {
  workspaces?: Record<string, {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  }>;
  /** Each package, under its path in node_modules: [name@version, registry, { dependencies, ... }, integrity]. */
  packages?: Record<string, unknown[]>;
}

export interface SbomInput {
  lock: BunLock;
  /** The application: the name its component carries, and its version and SPDX license from package.json. */
  app: { name: string; version: string; license: string };
  /** The Bun version the executables embed (.bun-version). */
  bunVersion: string;
  /** When the list was made, as an ISO 8601 date. */
  timestamp: string;
  /** The license a package declares, by its path in bun.lock, when it is installed. Optional: the lock has none. */
  licenseOf?: (key: string) => string | undefined;
}

type Scope = "required" | "optional" | "excluded";
type Licenses = ({ expression: string } | { license: { name: string } })[];
export interface Component {
  type: string;
  "bom-ref": string;
  group?: string;
  name: string;
  version?: string;
  scope?: Scope;
  purl?: string;
  hashes?: { alg: string; content: string }[];
  licenses?: Licenses;
  description?: string;
}
export interface CycloneDx {
  bomFormat: "CycloneDX";
  specVersion: "1.5";
  serialNumber: string;
  version: 1;
  metadata: { timestamp: string; tools: { components: { type: string; name: string }[] }; component: Component };
  components: Component[];
  dependencies: { ref: string; dependsOn: string[] }[];
}

interface Meta {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalPeers?: string[];
}
interface Entry { key: string; name: string; spec: string; integrity?: string; meta: Meta }

const REGISTRY_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/;
const HASHES: Record<string, { alg: string; hex: number }> = {
  sha1: { alg: "SHA-1", hex: 40 }, sha256: { alg: "SHA-256", hex: 64 }, sha384: { alg: "SHA-384", hex: 96 }, sha512: { alg: "SHA-512", hex: 128 },
};
const RANK: Record<Scope, number> = { excluded: 0, optional: 1, required: 2 };

function entries(lock: BunLock): Map<string, Entry> {
  const found = new Map<string, Entry>();
  for (const [key, value] of Object.entries(lock.packages ?? {})) {
    const [ident, , meta, integrity] = value;
    if (typeof ident !== "string" || ident.lastIndexOf("@") <= 0) continue;
    const at = ident.lastIndexOf("@");
    // A workspace package is this application's own code, not a component it uses (this repository has none).
    if (ident.slice(at + 1).startsWith("workspace:")) continue;
    found.set(key, {
      key, name: ident.slice(0, at), spec: ident.slice(at + 1),
      ...(typeof integrity === "string" && integrity ? { integrity } : {}),
      meta: meta && typeof meta === "object" ? meta as Meta : {},
    });
  }
  return found;
}

/** A lock key split into package names: "@types/node/undici-types" is the package undici-types inside @types/node. */
function segments(key: string): string[] {
  const parts = key.split("/"), names: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (part.startsWith("@") && index + 1 < parts.length) names.push(`${part}/${parts[++index]}`);
    else names.push(part);
  }
  return names;
}

/** The lock key a package's dependency resolves to: the nearest enclosing package that has its own copy, else the top level. */
function resolve(packages: Map<string, Entry>, from: string, dependency: string): string | undefined {
  const path = from ? segments(from) : [];
  for (let depth = path.length; depth >= 0; depth--) {
    const key = [...path.slice(0, depth), dependency].join("/");
    if (packages.has(key)) return key;
  }
  return undefined;
}

const dependencyNames = (meta: Meta): string[] => [
  ...Object.keys(meta.dependencies ?? {}),
  ...Object.keys(meta.optionalDependencies ?? {}),
  ...Object.keys(meta.peerDependencies ?? {}).filter(name => !meta.optionalPeers?.includes(name)),
];

/** Where a package sits under the project folder: "a/b" is node_modules/a/node_modules/b. */
export function installPath(key: string): string {
  return segments(key).map(name => `node_modules/${name}`).join("/");
}

/** The license a package.json declares, in any of the three forms npm has had: a string, { type }, or a list of them. */
export function declaredLicense(manifest: unknown): string | undefined {
  if (!manifest || typeof manifest !== "object") return undefined;
  const { license, licenses } = manifest as { license?: unknown; licenses?: unknown };
  const typeOf = (value: unknown) => value && typeof value === "object" && typeof (value as { type?: unknown }).type === "string" ? (value as { type: string }).type : undefined;
  if (typeof license === "string") return license;
  if (typeOf(license)) return typeOf(license);
  const listed = Array.isArray(licenses) ? licenses.flatMap(item => typeOf(item) ?? []) : [];
  return listed.length ? listed.join(" OR ") : undefined;
}

/** The lock keys reachable from these package names, themselves included. */
function reachable(packages: Map<string, Entry>, roots: string[]): Set<string> {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const name of roots) { const key = resolve(packages, "", name); if (key !== undefined) queue.push(key); }
  while (queue.length) {
    const key = queue.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const name of dependencyNames(packages.get(key)!.meta)) {
      const next = resolve(packages, key, name);
      if (next !== undefined && !seen.has(next)) queue.push(next);
    }
  }
  return seen;
}

/** The package URL of a registry package, or undefined for one that comes from somewhere else (a git or file source). */
function packageUrl(entry: Entry): string | undefined {
  if (!REGISTRY_VERSION.test(entry.spec)) return undefined;
  const scoped = entry.name.startsWith("@") ? entry.name.slice(1).split("/") : undefined;
  const namespace = scoped ? `%40${encodeURIComponent(scoped[0]!)}/` : "";
  return `pkg:npm/${namespace}${encodeURIComponent(scoped ? scoped[1]! : entry.name)}@${encodeURIComponent(entry.spec)}`;
}

function hashesOf(integrity: string | undefined): Component["hashes"] {
  const match = integrity ? /^(sha1|sha256|sha384|sha512)-([A-Za-z0-9+/]+=*)$/.exec(integrity) : null;
  const known = match ? HASHES[match[1]!] : undefined;
  if (!match || !known) return undefined;
  const content = Buffer.from(match[2]!, "base64").toString("hex");
  return content.length === known.hex ? [{ alg: known.alg, content }] : undefined;
}

/** A license as the list wants it: an SPDX expression when it is one, otherwise the text as the package wrote it. */
export function licenseChoice(text: string | undefined): Licenses | undefined {
  const license = text?.trim();
  if (!license || license === "UNLICENSED") return undefined;
  const isOperator = (token: string) => /^(?:AND|OR|WITH)$/.test(token);
  const tokens = license.replace(/[()]/g, " ").split(/\s+/).filter(Boolean);
  const spdx = tokens.length % 2 === 1 && tokens.every((token, index) => index % 2 === 0 ? /^[A-Za-z0-9.+-]+$/.test(token) && !isOperator(token) : isOperator(token));
  return [spdx ? { expression: license } : { license: { name: license } }];
}

/** A UUID made from the content, so the same list always has the same serial number. */
function serialNumber(seed: unknown): string {
  const hex = createHash("sha256").update(JSON.stringify(seed)).digest("hex");
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

/** The bill of materials. The same lock, versions and timestamp always give the same document. */
export function cycloneDx(input: SbomInput): CycloneDx {
  const packages = entries(input.lock);
  const workspace = input.lock.workspaces?.[""] ?? {};
  const runtimeRoots = [...Object.keys(workspace.dependencies ?? {}), ...Object.keys(workspace.optionalDependencies ?? {})];
  const buildRoots = Object.keys(workspace.devDependencies ?? {});
  const runtime = reachable(packages, runtimeRoots), build = reachable(packages, buildRoots);

  // One component per package and version, whatever number of places in node_modules holds it.
  const refOf = new Map<string, string>();
  const byRef = new Map<string, { component: Component; keys: string[] }>();
  for (const entry of packages.values()) {
    const url = packageUrl(entry);
    const reference = url ?? `${entry.name}@${entry.spec}`;
    refOf.set(entry.key, reference);
    const scope: Scope = runtime.has(entry.key) ? "required" : build.has(entry.key) ? "excluded" : "optional";
    const known = byRef.get(reference);
    if (known) {
      known.keys.push(entry.key);
      if (RANK[scope] > RANK[known.component.scope!]) known.component.scope = scope;
      continue;
    }
    const slash = entry.name.startsWith("@") ? entry.name.indexOf("/") : -1;
    const hashes = hashesOf(entry.integrity), licenses = licenseChoice(input.licenseOf?.(entry.key));
    byRef.set(reference, {
      keys: [entry.key],
      component: {
        type: "library", "bom-ref": reference,
        ...(slash > 0 ? { group: entry.name.slice(0, slash), name: entry.name.slice(slash + 1) } : { name: entry.name }),
        version: entry.spec, scope,
        ...(url ? { purl: url } : {}),
        ...(hashes ? { hashes } : {}),
        ...(licenses ? { licenses } : {}),
      },
    });
  }

  const bunRef = `pkg:github/oven-sh/bun@bun-v${input.bunVersion}`;
  const bun: Component = {
    type: "platform", "bom-ref": bunRef, name: "Bun", version: input.bunVersion, scope: "required", purl: bunRef,
    licenses: [{ license: { name: "MIT, with JavaScriptCore under LGPL-2 (see BUN-LICENSE.md in each archive)" } }],
    description: "The runtime every standalone executable embeds.",
  };
  const font: Component = {
    type: "data", "bom-ref": "font:inter-latin", name: "Inter", scope: "required",
    licenses: [{ expression: "OFL-1.1" }], description: "The Inter typeface (Latin subset) the dashboard embeds.",
  };
  const rootRef = `pkg:generic/${encodeURIComponent(input.app.name)}@${encodeURIComponent(input.app.version)}`;
  const root: Component = {
    type: "application", "bom-ref": rootRef, name: input.app.name, version: input.app.version, purl: rootRef,
    licenses: [{ expression: input.app.license }],
  };

  const components = [...[...byRef.values()].map(item => item.component), bun, font]
    .sort((a, b) => (a["bom-ref"] < b["bom-ref"] ? -1 : a["bom-ref"] > b["bom-ref"] ? 1 : 0));

  const children = new Map<string, Set<string>>();
  for (const { component, keys } of byRef.values()) {
    const found = children.get(component["bom-ref"]) ?? new Set<string>();
    for (const key of keys) for (const name of dependencyNames(packages.get(key)!.meta)) {
      const next = resolve(packages, key, name);
      const ref = next === undefined ? undefined : refOf.get(next);
      if (ref !== undefined) found.add(ref);
    }
    children.set(component["bom-ref"], found);
  }
  const direct = new Set<string>([bunRef, font["bom-ref"]]);
  for (const name of [...runtimeRoots, ...buildRoots]) {
    const key = resolve(packages, "", name), ref = key === undefined ? undefined : refOf.get(key);
    if (ref !== undefined) direct.add(ref);
  }
  const dependencies = [
    { ref: rootRef, dependsOn: [...direct].sort() },
    ...components.map(component => ({ ref: component["bom-ref"], dependsOn: [...(children.get(component["bom-ref"]) ?? [])].sort() })),
  ];
  return {
    bomFormat: "CycloneDX", specVersion: "1.5",
    serialNumber: serialNumber({ root, components, dependencies }),
    version: 1,
    metadata: { timestamp: input.timestamp, tools: { components: [{ type: "application", name: "scripts/release/sbom.ts" }] }, component: root },
    components, dependencies,
  };
}
