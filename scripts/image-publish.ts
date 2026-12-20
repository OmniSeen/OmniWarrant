// What .github/workflows/pentest-images.yml asks of this repository's own code, kept here so that its rules can be tested:
//
//   bun scripts/image-publish.ts registry <owner>     where the images go, and whether the job's token can publish there
//   bun scripts/image-publish.ts anonymous <file>     can every image in <file> be downloaded without signing in?
//   bun scripts/image-publish.ts record <file>        put the digests the workflow wrote into the engine's image-digests.json
//
// It publishes nothing and signs in nowhere. `anonymous` asks the registry for each image's manifest with an empty Docker
// configuration, so no stored sign-in can make a private package look public. `record` only writes the one file that
// OmniWarrant reads the digests from, and only when the digests cover every image of these sources.
import { appendFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { DIGESTS_FILE, IMAGE_SPECS, digestKey, publishedDigests, pullReference } from "../src/harnesses/pentest/images";
import { IMAGE_REGISTRY } from "../src/shared/identity";

const ENGINE = resolve(import.meta.dir, "../src/harnesses/pentest/engine");
/** The registry the workflow's own token can publish to. */
export const GITHUB_REGISTRY = "ghcr.io";

export interface RegistryPlan {
  /** The registry to sign in to, or undefined when there is nothing to publish. */
  host?: string;
  /** Why the images cannot be published to the registry in identity.ts. */
  problem?: string;
}

/**
 * What the publishing job does with the registry in src/shared/identity.ts. Without one there is nothing to publish. The
 * job signs in to GitHub's registry with its own token, which can publish only packages of the owner of the repository it
 * runs in, so any other registry is a mistake to report now and not a refusal to find after an hour of building.
 */
export function registryPlan(registry: string | undefined, owner: string): RegistryPlan {
  if (!registry) return {};
  const [host, namespace] = registry.split("/");
  if (host !== GITHUB_REGISTRY) {
    return { problem: `IMAGE_REGISTRY in src/shared/identity.ts is ${registry}, which is not on ${GITHUB_REGISTRY}. The workflow signs in to ${GITHUB_REGISTRY} with the job's own token and cannot publish anywhere else: use ${GITHUB_REGISTRY}/${owner.toLowerCase()}, or change the workflow to sign in to the registry you chose.` };
  }
  if (namespace === undefined || namespace.toLowerCase() !== owner.toLowerCase()) {
    return { problem: `IMAGE_REGISTRY in src/shared/identity.ts is ${registry}, but this repository belongs to ${owner} and the job's token can publish only packages of its own owner. Set IMAGE_REGISTRY to ${GITHUB_REGISTRY}/${owner.toLowerCase()}.` };
  }
  return { host };
}

/**
 * The address of each image of these sources as an install asks Docker for it (by digest), taken from the digests in `file`.
 * `missing` names the images that file holds no digest for.
 */
export function pullReferences(root: string, registry: string, file: string): { references: string[]; missing: string[] } {
  const recorded = publishedDigests(root, file);
  const references: string[] = [], missing: string[] = [];
  for (const spec of IMAGE_SPECS) {
    const key = digestKey(root, spec), digest = recorded[key];
    if (digest) references.push(pullReference(spec.name, digest, registry)); else missing.push(key);
  }
  return { references, missing };
}

/** What to do about a package that is private: the one step that cannot be done from the repository. */
export const VISIBILITY_ADVICE = "A package that GitHub's registry has just created is private, and only its owner can make it public: open the package on GitHub (your profile or organization, Packages, the package, Package settings, Danger Zone, Change visibility), make it public, and run this job again (Actions, Pentest sandbox images, Run workflow, on main). Until then, no install can download that image and every pentest would build it on the machine instead.";

export interface AnonymousOptions {
  /** How many times to ask for one image before giving up (a registry can take a moment to show what was just pushed). */
  attempts?: number;
  /** How long to wait between two attempts, and the way to wait (replaced in tests, so that they do not). */
  pauseMs?: number;
  wait?: (milliseconds: number) => Promise<void>;
}

/**
 * The images among `references` that `canRead` cannot read, one sentence each. An empty list means that anyone can download
 * them. `canRead` must not use any sign-in of the machine it runs on.
 */
export async function anonymousProblems(references: readonly string[], canRead: (reference: string) => Promise<boolean>, options: AnonymousOptions = {}): Promise<string[]> {
  const attempts = Math.max(1, options.attempts ?? 3), pause = options.pauseMs ?? 10_000;
  const wait = options.wait ?? ((milliseconds: number) => new Promise<void>(done => setTimeout(done, milliseconds)));
  const problems: string[] = [];
  for (const reference of references) {
    let readable = false;
    for (let attempt = 1; attempt <= attempts && !readable; attempt++) {
      readable = await canRead(reference);
      if (!readable && attempt < attempts) await wait(pause);
    }
    if (!readable) problems.push(`${reference} cannot be read without signing in.`);
  }
  return problems;
}

/**
 * Whether the registry shows this image's manifest to someone who is not signed in: `docker manifest inspect` with a Docker
 * configuration folder that holds nothing, so the job's own sign-in is not there to help. Docker is not run for anything else.
 */
async function registryShows(reference: string, emptyConfiguration: string): Promise<boolean> {
  const child = Bun.spawn(["docker", "manifest", "inspect", reference], {
    env: { ...process.env, DOCKER_CONFIG: emptyConfiguration }, stdin: "ignore", stdout: "ignore", stderr: "ignore",
  });
  const timer = setTimeout(() => child.kill(), 120_000);
  try { return (await child.exited) === 0; } finally { clearTimeout(timer); }
}

/**
 * The text of image-digests.json for the images of these sources, from the digests in `file`: one line for each image, in
 * the order of IMAGE_SPECS, and nothing else, so a digest left over from an older version is not carried on.
 * `missing` names the images that file holds no digest for; the text is empty then.
 */
export function recordedDigests(root: string, file: string): { text: string; missing: string[] } {
  const recorded = publishedDigests(root, file);
  const entries: [string, string][] = [], missing: string[] = [];
  for (const spec of IMAGE_SPECS) {
    const key = digestKey(root, spec), digest = recorded[key];
    if (digest) entries.push([key, digest]); else missing.push(key);
  }
  return { text: missing.length ? "" : `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`, missing };
}

const inActions = process.env.GITHUB_ACTIONS === "true";
function say(level: "error" | "notice", text: string): void {
  (level === "error" ? console.error : console.log)(inActions ? `::${level}::${text}` : text);
}
function fail(...texts: string[]): never {
  for (const text of texts) say("error", text);
  process.exit(1);
}

if (import.meta.main) {
  const [command, argument] = process.argv.slice(2);
  switch (command) {
    case "registry": {
      if (!argument) fail("Usage: bun scripts/image-publish.ts registry <owner of the repository>");
      const plan = registryPlan(IMAGE_REGISTRY, argument);
      if (plan.problem) fail(plan.problem);
      if (!plan.host) say("notice", "No image registry is set (IMAGE_REGISTRY in src/shared/identity.ts), so there is nothing to publish.");
      // The workflow reads the answer from its step's outputs; run by hand, it is printed.
      const output = `host=${plan.host ?? ""}\n`;
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output); else process.stdout.write(output);
      break;
    }
    case "anonymous": {
      if (!argument) fail("Usage: bun scripts/image-publish.ts anonymous <image-digests.json written by the workflow>");
      if (!IMAGE_REGISTRY) { say("notice", "No image registry is set, so there is nothing to download."); break; }
      const { references, missing } = pullReferences(ENGINE, IMAGE_REGISTRY, resolve(argument));
      if (missing.length) fail(`${argument} has no digest for: ${missing.join(", ")}.`);
      const emptyConfiguration = await mkdtemp(join(tmpdir(), "omniwarrant-no-sign-in-"));
      let problems: string[];
      try { problems = await anonymousProblems(references, reference => registryShows(reference, emptyConfiguration)); }
      finally { await rm(emptyConfiguration, { recursive: true, force: true }); }
      if (problems.length) fail(...problems, VISIBILITY_ADVICE);
      console.log(`${references.length} images can be downloaded without signing in:\n${references.join("\n")}`);
      break;
    }
    case "record": {
      if (!argument) fail("Usage: bun scripts/image-publish.ts record <image-digests.json from the workflow run>");
      if (!IMAGE_REGISTRY) fail("No image registry is set (IMAGE_REGISTRY in src/shared/identity.ts): nothing is published, so there is no digest to record.");
      const { text, missing } = recordedDigests(ENGINE, resolve(argument));
      if (missing.length) fail(`${argument} has no digest for: ${missing.join(", ")}.`, "It comes from an older commit than this one, or from a run that did not finish. Take the image-digests artifact of the workflow run of this commit on main.");
      const target = join(ENGINE, DIGESTS_FILE);
      await writeFile(target, text);
      console.log(`Recorded ${IMAGE_SPECS.length} digests in ${relative(process.cwd(), target) || target}. Commit that file before tagging the release.`);
      break;
    }
    default:
      fail("Usage: bun scripts/image-publish.ts registry <owner> | anonymous <file> | record <file>");
  }
}
