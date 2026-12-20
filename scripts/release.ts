import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { license, version } from "../package.json";
import { isReleaseKey } from "../src/core/updates";
import { missingDigests } from "../src/harnesses/pentest/images";
import { IMAGE_REGISTRY, RELEASE_KEYS, RELEASE_REPOSITORY } from "../src/shared/identity";
import { CHECKSUMS, releaseProblems, sbomName, writeChecksums } from "./release/assets";
import { releaseNotes } from "./release/changelog";
import { preflightProblems } from "./release/preflight";
import { cycloneDx, declaredLicense, installPath, type BunLock } from "./release/sbom";

// The steps of .github/workflows/release.yml that are more than a command, and the check to run before tagging:
//   bun run release:check [tag]          is this checkout ready to be released? (the workflow's first job; it also asks that
//                                        every sandbox image of these sources has a digest, once images are published)
//   bun scripts/release.ts notes <x.y.z> prints the release notes: the CHANGELOG.md section of that version
//   bun scripts/release.ts sbom [dir]    writes the component list (CycloneDX) into dir (default dist/sbom)
//   bun scripts/release.ts verify [dir]  checks that dir holds a complete, signed release (default dist/releases)
//   bun scripts/release.ts checksums [dir]  writes SHA256SUMS for every file in dir (default dist/releases)
// Nothing here uses the network, and nothing here ever reads a private key: signing is scripts/sign-release.ts.
const root = resolve(import.meta.dir, "..");
const [command, ...args] = process.argv.slice(2);
const inActions = process.env.GITHUB_ACTIONS === "true";

function fail(problems: string[]): never {
  for (const problem of problems) console.error(inActions ? `::error::${problem}` : `- ${problem}`);
  process.exit(1);
}
const folder = (name: string | undefined, fallback: string) => resolve(root, name || fallback);
const changelog = () => readFile(join(root, "CHANGELOG.md"), "utf8");

switch (command) {
  case "check": {
    const tag = args[0]?.trim() || `v${version}`;
    const problems = preflightProblems({
      tag, version, changelog: await changelog(), keys: RELEASE_KEYS, validKey: isReleaseKey,
      repository: RELEASE_REPOSITORY, hostRepository: process.env.GITHUB_REPOSITORY || undefined,
      imageRegistry: IMAGE_REGISTRY, imagesWithoutDigest: missingDigests(join(root, "src/harnesses/pentest/engine")),
    });
    if (problems.length) fail(problems);
    console.log(`Ready: ${tag} can be released.`);
    break;
  }
  case "notes": {
    const wanted = args[0]?.replace(/^v/, "");
    if (!wanted) fail(["Usage: bun scripts/release.ts notes <x.y.z>"]);
    const notes = releaseNotes(await changelog(), wanted);
    if (notes === undefined) fail([`CHANGELOG.md has no entry for ${wanted}.`]);
    process.stdout.write(`${notes}\n`);
    break;
  }
  case "sbom": {
    const lock = Bun.JSONC.parse(await readFile(join(root, "bun.lock"), "utf8")) as BunLock;
    const licenses = new Map<string, string>();
    for (const key of Object.keys(lock.packages ?? {})) {
      try {
        const declared = declaredLicense(JSON.parse(await readFile(join(root, installPath(key), "package.json"), "utf8")));
        if (declared) licenses.set(key, declared);
      } catch { /* not installed here (another system's binding, say): the lock still names it */ }
    }
    const bom = cycloneDx({
      lock, app: { name: "omniwarrant", version, license }, bunVersion: (await readFile(join(root, ".bun-version"), "utf8")).trim(),
      timestamp: new Date().toISOString(), licenseOf: key => licenses.get(key),
    });
    // A list with no npm package would mean bun.lock was not read as it should be: never publish that.
    if (!bom.components.some(component => component.purl?.startsWith("pkg:npm/") && component.scope === "required")) fail(["The component list has no required npm package: bun.lock was not read as expected."]);
    const directory = folder(args[0], "dist/sbom");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, sbomName(version)), `${JSON.stringify(bom, null, 2)}\n`);
    const count = (scope: string) => bom.components.filter(component => component.scope === scope).length;
    console.log(`${sbomName(version)}: ${bom.components.length} components (${count("required")} in the executables, ${count("excluded")} build tools).`);
    break;
  }
  case "verify": {
    const directory = folder(args[0], "dist/releases");
    const problems = await releaseProblems(directory, version, RELEASE_KEYS);
    if (problems.length) fail(problems);
    console.log(`${directory} holds a complete release of ${version}: every archive is signed and matches its checksum.`);
    break;
  }
  case "checksums": {
    const directory = folder(args[0], "dist/releases");
    const text = await writeChecksums(directory);
    console.log(`${CHECKSUMS}:\n${text.trimEnd()}`);
    break;
  }
  default:
    fail(["Usage: bun scripts/release.ts check [tag] | notes <x.y.z> | sbom [dir] | verify [dir] | checksums [dir]"]);
}
