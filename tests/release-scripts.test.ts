import { afterEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { version as appVersion } from "../package.json";
import { signedMessage } from "../src/core/updates";
import { CHECKSUMS, archiveName, checksumsText, expectedArchives, releaseProblems, sbomName, writeChecksums } from "../scripts/release/assets";
import { releaseNotes } from "../scripts/release/changelog";
import { preflightProblems, type PreflightInput } from "../scripts/release/preflight";
import { cycloneDx, declaredLicense, installPath, licenseChoice, type BunLock, type CycloneDx } from "../scripts/release/sbom";
import { signArchive } from "../scripts/release-signing";
import { releaseTargets } from "../scripts/targets";

// What the release workflow (.github/workflows/release.yml) relies on: the notes it publishes, the checks that stop a
// release that could not work, the check that nothing unsigned or changed is published, and the component list.

const ROOT = resolve(import.meta.dir, "..");
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-release-test-"));
  roots.push(root);
  return root;
}

/* ── The release notes ── */

const CHANGELOG = [
  "# Changelog", "", "Intro text that belongs to no release.", "",
  "## [Unreleased]", "", "### Added", "", "- Next thing.", "",
  "## [2.2.0] - 2027-01-10", "",
  "Summary line.", "", "### Added", "", "- **Thing**: did a thing.", "", "    indented code stays indented", "",
  "### Security", "", "- A fix.", "",
  "## [2.2.01] - 2027-01-05", "", "Not this one.", "",
  "## [2.1.0]", "", "- Older.", "",
  "[Unreleased]: https://example.invalid/compare/v2.2.0...HEAD",
  "[2.1.0]: https://example.invalid/releases/v2.1.0", "",
].join("\n");

describe("the release notes are the changelog section of the version", () => {
  test("a section comes back without its heading and without the blank lines around it, and keeps its inside as written", () => {
    expect(releaseNotes(CHANGELOG, "2.2.0")).toBe([
      "Summary line.", "", "### Added", "", "- **Thing**: did a thing.", "", "    indented code stays indented", "", "### Security", "", "- A fix.",
    ].join("\n"));
  });

  test("the version is matched whole: 2.2.0 never picks up 2.2.01, 2.2.0-rc.1 or a heading that only starts like it", () => {
    expect(releaseNotes(CHANGELOG, "2.2.01")).toBe("Not this one.");
    expect(releaseNotes(CHANGELOG, "2.2")).toBeUndefined();
    expect(releaseNotes("## [2.2.0-rc.1] - 2027-01-01\n\n- rc\n", "2.2.0")).toBeUndefined();
    expect(releaseNotes("## [2.2.0]x\n\n- odd\n", "2.2.0")).toBeUndefined();
    expect(releaseNotes("## [2.2.0]\n\n- bare heading\n", "2.2.0")).toBe("- bare heading");
  });

  test("the last section stops before the link definitions at the end of the file, and the one above it at the next heading", () => {
    expect(releaseNotes(CHANGELOG, "2.1.0")).toBe("- Older.");
    expect(releaseNotes(CHANGELOG, "Unreleased")).toBe("### Added\n\n- Next thing.");
  });

  test("a missing section, an empty one and one holding only blank lines give nothing, so a release without notes is refused", () => {
    expect(releaseNotes(CHANGELOG, "9.9.9")).toBeUndefined();
    expect(releaseNotes("## [2.0.0]\n\n## [1.0.0]\n\n- x\n", "2.0.0")).toBeUndefined();
    expect(releaseNotes("## [2.0.0]\r\n \t\r\n  \r\n## [1.0.0]\r\n- x\r\n", "2.0.0")).toBeUndefined();
    expect(releaseNotes("", "2.0.0")).toBeUndefined();
  });

  test("a Windows checkout with CRLF line endings gives the same notes", () => {
    expect(releaseNotes(CHANGELOG.replace(/\n/g, "\r\n"), "2.2.0")).toBe(releaseNotes(CHANGELOG, "2.2.0"));
  });

  test("the real CHANGELOG.md is read the way a release's section will be: each section's notes stop before the next heading", async () => {
    const text = await readFile(join(ROOT, "CHANGELOG.md"), "utf8");
    const labels = [...text.matchAll(/^## \[([^\]]+)\]/gm)].map(match => match[1]!);
    expect(labels).toContain("Unreleased");
    const read = labels.map(label => releaseNotes(text, label));
    // [Unreleased] is empty right after a release is cut, so only some section has to have notes.
    expect(read.some(notes => notes !== undefined)).toBe(true);
    for (const notes of read) if (notes !== undefined) {
      expect(notes).not.toMatch(/^## /m);
      expect(notes).toBe(notes.trim());
    }
  });
});

/* ── What stops a release that could not work ── */

const key = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
const READY: PreflightInput = {
  tag: "v2.2.0", version: "2.2.0", changelog: CHANGELOG, keys: [key], validKey: candidate => candidate === key,
  repository: "example-owner/example-repo", hostRepository: "example-owner/example-repo",
};

describe("the checks before a release", () => {
  test("a tag that matches package.json, a changelog entry, a release key and the right repository are no problem", () => {
    expect(preflightProblems(READY)).toEqual([]);
  });

  test("without a tag the one package.json would get is checked, which is what a dry run and bun run release:check do", () => {
    expect(preflightProblems({ ...READY, tag: undefined })).toEqual([]);
    expect(preflightProblems({ ...READY, tag: "  ", version: "2.0.0" })).toEqual([expect.stringContaining("CHANGELOG.md has no entry for 2.0.0")]);
  });

  test("a tag that is not package.json's version is refused, because the archives and the updater would not find each other", () => {
    const problems = preflightProblems({ ...READY, tag: "v2.3.0" });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("tag v2.3.0 does not match version 2.2.0 in package.json");
    // The changelog is read for the tagged version too, so a changelog that was prepared for another one is caught.
    expect(problems[1]).toContain("no entry for 2.3.0");
  });

  test("only stable versions are released: a tag that is not v and three numbers, or an unstable package.json version, is refused", () => {
    for (const tag of ["2.2.0", "v2.2", "v2.2.0-rc.1", "v2.2.0.1", "release-2.2.0", "v2.2.0x"]) {
      expect(preflightProblems({ ...READY, tag }).some(problem => problem.includes("is not a release tag"))).toBe(true);
    }
    expect(preflightProblems({ ...READY, tag: "v2.2.0-beta.1", version: "2.2.0-beta.1" }).some(problem => problem.includes("is not a release tag"))).toBe(true);
    expect(preflightProblems({ ...READY, version: "2.2.0-beta.1" }).some(problem => problem.includes("not a stable version"))).toBe(true);
  });

  test("a changelog with no entry for the version is refused and says what to do", () => {
    const problems = preflightProblems({ ...READY, changelog: CHANGELOG.replace("## [2.2.0] - 2027-01-10", "## [Unreleased]") });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Rename [Unreleased] to [2.2.0]");
    expect(preflightProblems({ ...READY, changelog: "## [2.2.0]\n\n\n## [2.1.0]\n- x\n" })[0]).toContain("no entry for 2.2.0");
  });

  test("a release no copy of OmniWarrant would accept is refused: no key, or a value that is not an Ed25519 public key", () => {
    expect(preflightProblems({ ...READY, keys: [] })).toEqual([expect.stringContaining("RELEASE_KEYS in src/shared/identity.ts is empty")]);
    expect(preflightProblems({ ...READY, keys: [key, "not a key"] })).toEqual([expect.stringContaining("not an Ed25519 public key")]);
  });

  test("a release published where no copy of OmniWarrant looks is refused, whatever the case of the name", () => {
    expect(preflightProblems({ ...READY, repository: undefined })).toEqual([expect.stringContaining("RELEASE_REPOSITORY in src/shared/identity.ts is not set")]);
    const elsewhere = preflightProblems({ ...READY, hostRepository: "someone-else/fork" });
    expect(elsewhere).toHaveLength(1);
    expect(elsewhere[0]).toContain("published to someone-else/fork");
    expect(elsewhere[0]).toContain("example-owner/example-repo");
    expect(preflightProblems({ ...READY, hostRepository: "Example-Owner/Example-Repo" })).toEqual([]);
    // Run on a developer's machine there is no host repository, and only the rest is checked.
    expect(preflightProblems({ ...READY, hostRepository: undefined })).toEqual([]);
  });

  test("every problem is reported at once, not one per attempt", () => {
    expect(preflightProblems({ ...READY, tag: "v9.9.9", keys: [], repository: undefined })).toHaveLength(4);
  });
});

/* ── A complete, signed release ── */

const VERSION = "9.9.9";
const newPair = () => generateKeyPairSync("ed25519");
const signer = newPair();
const stranger = newPair();
const publicKey = (pair: ReturnType<typeof newPair>) => pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KEYS = [publicKey(signer)];
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const signature = (archive: string, digest: string, pair: ReturnType<typeof newPair> = signer) => `${sign(null, signedMessage(archive, digest), pair.privateKey).toString("base64")}\n`;

/** A folder shaped like dist/releases after the build jobs and the signing step: all archives, their checksum files and signatures, and the component list. */
async function release(): Promise<string> {
  const dir = await folder();
  for (const archive of expectedArchives(VERSION)) {
    const bytes = Buffer.from(`pretend this is ${archive}`);
    await writeFile(join(dir, archive), bytes);
    await writeFile(join(dir, `${archive}.sha256`), `${sha256(bytes)}  ${archive}\n`);
    await writeFile(join(dir, `${archive}.sig`), signature(archive, sha256(bytes)));
  }
  await writeFile(join(dir, sbomName(VERSION)), "{}\n");
  return dir;
}

describe("the archives of a release", () => {
  test("there is one per target, .zip for Windows and .tar.gz elsewhere, named as the updater and the installer look for them", () => {
    expect(expectedArchives("2.2.0")).toEqual([
      "omniwarrant-2.2.0-darwin-arm64.tar.gz", "omniwarrant-2.2.0-darwin-x64.tar.gz",
      "omniwarrant-2.2.0-linux-arm64.tar.gz", "omniwarrant-2.2.0-linux-x64.tar.gz",
      "omniwarrant-2.2.0-windows-arm64.zip", "omniwarrant-2.2.0-windows-x64.zip",
    ]);
    expect(expectedArchives("2.2.0")).toHaveLength(releaseTargets.length);
    expect(archiveName("2.2.0", "bun-linux-x64")).toBe("omniwarrant-2.2.0-linux-x64.tar.gz");
  });

  test("the names match what scripts/package-standalone.ts writes, so a change on one side shows up here", async () => {
    const packaging = await readFile(join(ROOT, "scripts/package-standalone.ts"), "utf8");
    expect(packaging).toContain("const name = `omniwarrant-${version}-${platform}`;");
    expect(packaging).toContain('const archive = `${name}.${windows ? "zip" : "tar.gz"}`;');
    expect(packaging).toContain("await writeFile(`${archivePath}.sha256`, `${hash}  ${archive}\\n`);");
  });
});

describe("the check that a release is complete and signed before it is published", () => {
  test("a release with every archive, its checksum file and a signature by a release key has no problem", async () => {
    expect(await releaseProblems(await release(), VERSION, KEYS)).toEqual([]);
  });

  test("the Windows zips are signed too: a release whose zip has no signature is refused, and the problem names the zip", async () => {
    const dir = await release();
    await rm(join(dir, "omniwarrant-9.9.9-windows-x64.zip.sig"));
    expect(await releaseProblems(dir, VERSION, KEYS)).toEqual(["omniwarrant-9.9.9-windows-x64.zip.sig is missing: the archive was not signed."]);
  });

  test("what the repository's own signing code writes is accepted by this check, for the Windows zips as for the tarballs", async () => {
    const dir = await folder();
    for (const archive of expectedArchives(VERSION)) {
      const bytes = Buffer.from(`pretend this is ${archive}`);
      await writeFile(join(dir, archive), bytes);
      await writeFile(join(dir, `${archive}.sha256`), `${sha256(bytes)}  ${archive}\n`);
      await signArchive(dir, archive, signer.privateKey, KEYS);
    }
    await writeFile(join(dir, sbomName(VERSION)), "{}\n");
    expect(await readdir(dir)).toContain("omniwarrant-9.9.9-windows-arm64.zip.sig");
    expect(await releaseProblems(dir, VERSION, KEYS)).toEqual([]);
    // The same signatures are refused when the keys the app trusts are not the signer's.
    expect((await releaseProblems(dir, VERSION, [publicKey(stranger)])).length).toBe(expectedArchives(VERSION).length);
  });

  test("an archive that changed after it was built is refused, even with a signature that was made for it afterwards", async () => {
    const dir = await release();
    const archive = "omniwarrant-9.9.9-linux-x64.tar.gz";
    await writeFile(join(dir, archive), "someone replaced this file");
    // The signing step signs whatever it is given, so the build's own checksum file is what shows the change.
    await writeFile(join(dir, `${archive}.sig`), signature(archive, sha256("someone replaced this file")));
    expect(await releaseProblems(dir, VERSION, KEYS)).toEqual([`${archive} is not what its checksum file says: it changed after it was built.`]);
  });

  test("a signature by someone else, or made for another archive, is refused", async () => {
    const dir = await release();
    const [first, second] = expectedArchives(VERSION) as [string, string];
    await writeFile(join(dir, `${first}.sig`), signature(first, sha256(await readFile(join(dir, first))), stranger));
    await writeFile(join(dir, `${second}.sig`), await readFile(join(dir, `${first}.sig`)));
    await writeFile(join(dir, `${expectedArchives(VERSION)[2]}.sig`), "not a signature\n");
    const problems = await releaseProblems(dir, VERSION, KEYS);
    expect(problems).toHaveLength(3);
    for (const problem of problems) expect(problem).toContain("is not a valid signature of this archive by a release key");
  });

  test("with no release key built into the app nothing can be checked, so nothing is accepted", async () => {
    const problems = await releaseProblems(await release(), VERSION, []);
    expect(problems).toEqual([expect.stringContaining("No release key is built into OmniWarrant")]);
  });

  test("a missing archive, a missing or malformed checksum file and a missing component list are each reported", async () => {
    const dir = await release();
    const [first, second, third] = expectedArchives(VERSION) as [string, string, string];
    await rm(join(dir, first));
    await rm(join(dir, `${second}.sha256`));
    await writeFile(join(dir, `${third}.sha256`), "nothing like a checksum\n");
    await rm(join(dir, sbomName(VERSION)));
    expect(await releaseProblems(dir, VERSION, KEYS)).toEqual([
      `${first} is missing or empty.`,
      `${second}.sha256 is missing.`,
      `${third}.sha256 is not "<sha256>  ${third}".`,
      `${sbomName(VERSION)} is missing.`,
    ]);
  });

  test("a file that is not part of a release is not published with it", async () => {
    const dir = await release();
    await writeFile(join(dir, "notes-to-self.txt"), "oops");
    await mkdir(join(dir, "a-folder"));
    expect(await releaseProblems(dir, VERSION, KEYS)).toEqual(["a-folder is not part of a release.", "notes-to-self.txt is not part of a release."]);
  });

  test("an empty archive is refused, and so is a folder that does not exist", async () => {
    const dir = await release();
    await writeFile(join(dir, "omniwarrant-9.9.9-darwin-x64.tar.gz"), "");
    expect((await releaseProblems(dir, VERSION, KEYS))[0]).toBe("omniwarrant-9.9.9-darwin-x64.tar.gz is missing or empty.");
    expect(await releaseProblems(join(dir, "nowhere"), VERSION, KEYS)).toHaveLength(1);
  });

  test("another version's files are not mistaken for this release's", async () => {
    const dir = await release();
    expect(await releaseProblems(dir, "9.9.8", KEYS)).not.toEqual([]);
  });
});

describe("SHA256SUMS", () => {
  test("lists every file but itself as `<sha256>  <name>`, sorted by name, ready for sha256sum -c", async () => {
    const dir = await release();
    const text = await writeChecksums(dir);
    const lines = text.trimEnd().split("\n");
    const names = lines.map(line => line.slice(66));
    expect(names).toEqual([...names].sort());
    expect(names).not.toContain(CHECKSUMS);
    expect(names).toContain("omniwarrant-9.9.9-windows-x64.zip");
    expect(names).toContain("omniwarrant-9.9.9-windows-x64.zip.sig");
    expect(names).toContain(sbomName(VERSION));
    expect(lines).toHaveLength(expectedArchives(VERSION).length * 3 + 1);
    for (const line of lines) {
      const [, digest, name] = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line) ?? [];
      expect(digest).toBe(sha256(await readFile(join(dir, name!))));
    }
    expect(await readFile(join(dir, CHECKSUMS), "utf8")).toBe(text);
  });

  test("writing it again gives the same list: it never counts itself", async () => {
    const dir = await release();
    const first = await writeChecksums(dir);
    expect(await writeChecksums(dir)).toBe(first);
    expect(await checksumsText(dir)).toBe(first);
  });

  test("a complete release with its list still has no problem, and a list that no longer matches its files is reported", async () => {
    const dir = await release();
    await writeChecksums(dir);
    expect(await releaseProblems(dir, VERSION, KEYS)).toEqual([]);
    await writeFile(join(dir, sbomName(VERSION)), '{"changed": true}\n');
    expect(await releaseProblems(dir, VERSION, KEYS)).toEqual([`${CHECKSUMS} does not match the files beside it.`]);
  });
});

/* ── The component list ── */

const digest = (text: string) => `sha512-${createHash("sha512").update(text).digest("base64")}`;
const LOCK: BunLock = {
  workspaces: { "": { dependencies: { a: "^1" }, devDependencies: { tool: "^1" } } },
  packages: {
    a: ["a@1.0.0", "", { dependencies: { b: "^1", "@s/c": "^1" }, peerDependencies: { opt: "*" }, optionalPeers: ["opt"] }, digest("a")],
    b: ["b@1.2.3", "", {}, digest("b1")],
    "@s/c": ["@s/c@2.0.0", "", { dependencies: { b: "^2" } }, digest("c")],
    "@s/c/b": ["b@2.0.0", "", {}, digest("b2")],
    opt: ["opt@1.0.0", "", {}, digest("opt")],
    tool: ["tool@1.0.0", "", { dependencies: { b: "^1", "dev-only": "^1" } }, digest("tool")],
    "dev-only": ["dev-only@3.0.0-beta.1+build", "", {}, digest("dev")],
    "from-git": ["from-git@github:someone/from-git#abc123", "", {}, ""],
    workspace: ["workspace-package@workspace:packages/x"],
  },
};
const SBOM_INPUT = { lock: LOCK, app: { name: "omniwarrant", version: "2.2.0", license: "AGPL-3.0-only" }, bunVersion: "1.4.5", timestamp: "2027-01-10T00:00:00.000Z" };
const byRef = (bom: CycloneDx, ref: string) => bom.components.find(component => component["bom-ref"] === ref);
const dependsOn = (bom: CycloneDx, ref: string) => bom.dependencies.find(item => item.ref === ref)?.dependsOn;

describe("the component list (CycloneDX)", () => {
  const bom = cycloneDx(SBOM_INPUT);

  test("it is a CycloneDX 1.5 document about the application, with a serial number, a timestamp and a root component", () => {
    expect(bom).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.5", version: 1, metadata: { timestamp: "2027-01-10T00:00:00.000Z" } });
    expect(bom.serialNumber).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(bom.metadata.component).toMatchObject({ type: "application", name: "omniwarrant", version: "2.2.0", "bom-ref": "pkg:generic/omniwarrant@2.2.0", licenses: [{ expression: "AGPL-3.0-only" }] });
  });

  test("a package the application needs is `required`, one only a build tool needs is `excluded`, and one both need stays `required`", () => {
    expect(byRef(bom, "pkg:npm/a@1.0.0")?.scope).toBe("required");
    expect(byRef(bom, "pkg:npm/b@1.2.3")?.scope).toBe("required");
    expect(byRef(bom, "pkg:npm/%40s/c@2.0.0")?.scope).toBe("required");
    expect(byRef(bom, "pkg:npm/b@2.0.0")?.scope).toBe("required");
    expect(byRef(bom, "pkg:npm/tool@1.0.0")?.scope).toBe("excluded");
    expect(byRef(bom, "pkg:npm/dev-only@3.0.0-beta.1%2Bbuild")?.scope).toBe("excluded");
  });

  test("a package nothing leads to is `optional`, and an optional peer dependency is not followed", () => {
    expect(byRef(bom, "pkg:npm/opt@1.0.0")?.scope).toBe("optional");
  });

  test("each package carries its exact version, package URL, scope split into group and name, and the hash from the lock as hex", () => {
    expect(byRef(bom, "pkg:npm/%40s/c@2.0.0")).toMatchObject({ type: "library", group: "@s", name: "c", version: "2.0.0", purl: "pkg:npm/%40s/c@2.0.0" });
    expect(byRef(bom, "pkg:npm/a@1.0.0")?.hashes).toEqual([{ alg: "SHA-512", content: createHash("sha512").update("a").digest("hex") }]);
    expect(byRef(bom, "pkg:npm/a@1.0.0")).not.toHaveProperty("group");
  });

  test("two versions of one package are two components, and each dependent points at the one it resolves to", () => {
    expect(byRef(bom, "pkg:npm/b@1.2.3")).toBeDefined();
    expect(byRef(bom, "pkg:npm/b@2.0.0")).toBeDefined();
    expect(dependsOn(bom, "pkg:npm/a@1.0.0")).toEqual(["pkg:npm/%40s/c@2.0.0", "pkg:npm/b@1.2.3"]);
    // @s/c has a copy of b of its own inside it, and that is the one it uses.
    expect(dependsOn(bom, "pkg:npm/%40s/c@2.0.0")).toEqual(["pkg:npm/b@2.0.0"]);
    expect(dependsOn(bom, "pkg:npm/tool@1.0.0")).toEqual(["pkg:npm/b@1.2.3", "pkg:npm/dev-only@3.0.0-beta.1%2Bbuild"]);
  });

  test("a package from a git source has no package URL but is still listed, and a workspace entry is left out", () => {
    const git = bom.components.find(component => component.name === "from-git");
    expect(git).toMatchObject({ version: "github:someone/from-git#abc123", scope: "optional" });
    expect(git).not.toHaveProperty("purl");
    expect(git).not.toHaveProperty("hashes");
    expect(bom.components.some(component => component.name.includes("workspace"))).toBe(false);
  });

  test("the Bun runtime and the font the executables embed are listed, with the Bun version from .bun-version", () => {
    expect(byRef(bom, "pkg:github/oven-sh/bun@bun-v1.4.5")).toMatchObject({ type: "platform", name: "Bun", version: "1.4.5", scope: "required" });
    expect(byRef(bom, "font:inter-latin")).toMatchObject({ type: "data", name: "Inter", licenses: [{ expression: "OFL-1.1" }] });
  });

  test("the graph starts at the application, which depends on what it declares, the runtime and the font", () => {
    expect(dependsOn(bom, "pkg:generic/omniwarrant@2.2.0")).toEqual(["font:inter-latin", "pkg:github/oven-sh/bun@bun-v1.4.5", "pkg:npm/a@1.0.0", "pkg:npm/tool@1.0.0"]);
  });

  test("every reference in it points at something that is listed, and no reference is used twice", () => {
    const refs = new Set([bom.metadata.component["bom-ref"], ...bom.components.map(component => component["bom-ref"])]);
    expect(refs.size).toBe(bom.components.length + 1);
    expect(bom.dependencies.map(item => item.ref).sort()).toEqual([...refs].sort());
    for (const item of bom.dependencies) for (const ref of item.dependsOn) expect(refs.has(ref)).toBe(true);
  });

  test("the same lock gives the same document, and a change of content changes its serial number", () => {
    expect(cycloneDx(SBOM_INPUT)).toEqual(bom);
    const other = cycloneDx({ ...SBOM_INPUT, lock: { ...LOCK, packages: { ...LOCK.packages, b: ["b@1.2.4", "", {}, digest("b1")] } } });
    expect(other.serialNumber).not.toBe(bom.serialNumber);
    expect(cycloneDx({ ...SBOM_INPUT, timestamp: "2030-01-01T00:00:00.000Z" }).serialNumber).toBe(bom.serialNumber);
  });

  test("a license the package declares is listed as an SPDX expression when it is one, and as the text it wrote otherwise", () => {
    const withLicenses = cycloneDx({ ...SBOM_INPUT, licenseOf: key => ({ a: "MIT", b: "(MIT OR Apache-2.0)", tool: "SEE LICENSE IN LICENSE.md" } as Record<string, string>)[key] });
    expect(byRef(withLicenses, "pkg:npm/a@1.0.0")?.licenses).toEqual([{ expression: "MIT" }]);
    expect(byRef(withLicenses, "pkg:npm/b@1.2.3")?.licenses).toEqual([{ expression: "(MIT OR Apache-2.0)" }]);
    expect(byRef(withLicenses, "pkg:npm/tool@1.0.0")?.licenses).toEqual([{ license: { name: "SEE LICENSE IN LICENSE.md" } }]);
    expect(byRef(withLicenses, "pkg:npm/opt@1.0.0")).not.toHaveProperty("licenses");
    expect(licenseChoice("UNLICENSED")).toBeUndefined();
    expect(licenseChoice("  ")).toBeUndefined();
    expect(licenseChoice("MIT AND")).toEqual([{ license: { name: "MIT AND" } }]);
    expect(declaredLicense({ license: "ISC" })).toBe("ISC");
    expect(declaredLicense({ license: { type: "MIT" } })).toBe("MIT");
    expect(declaredLicense({ licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] })).toBe("MIT OR Apache-2.0");
    expect(declaredLicense({})).toBeUndefined();
    expect(declaredLicense(null)).toBeUndefined();
  });

  test("a package nested inside another is looked up where it sits on disk", () => {
    expect(installPath("zod")).toBe("node_modules/zod");
    expect(installPath("@types/node")).toBe("node_modules/@types/node");
    expect(installPath("@types/node/undici-types")).toBe("node_modules/@types/node/node_modules/undici-types");
    expect(installPath("parse-entities/@types/unist")).toBe("node_modules/parse-entities/node_modules/@types/unist");
  });
});

describe("the component list of this repository", () => {
  async function real(): Promise<{ lock: BunLock; bom: CycloneDx; bunVersion: string }> {
    const lock = Bun.JSONC.parse(await readFile(join(ROOT, "bun.lock"), "utf8")) as BunLock;
    const bunVersion = (await readFile(join(ROOT, ".bun-version"), "utf8")).trim();
    return { lock, bunVersion, bom: cycloneDx({ ...SBOM_INPUT, lock, bunVersion, app: { name: "omniwarrant", version: appVersion, license: "AGPL-3.0-only" } }) };
  }
  const named = (bom: CycloneDx, name: string) => bom.components.find(component => component.purl?.startsWith(`pkg:npm/${name}@`));

  test("every package in bun.lock is in it, with its exact version, and the Bun runtime has the pinned version", async () => {
    const { lock, bom, bunVersion } = await real();
    const listed = new Set(bom.components.flatMap(component => component.purl ?? []));
    for (const [, [ident]] of Object.entries(lock.packages ?? {}) as [string, [string]][]) {
      const at = ident.lastIndexOf("@");
      const name = ident.slice(0, at), version = ident.slice(at + 1);
      const purl = `pkg:npm/${name.startsWith("@") ? `%40${name.slice(1)}` : name}@${version}`;
      expect(listed.has(purl)).toBe(true);
    }
    expect(byRef(bom, `pkg:github/oven-sh/bun@bun-v${bunVersion}`)).toBeDefined();
    expect(bom.metadata.component.version).toBe(appVersion);
  });

  test("what the application declares is `required` and the build tools are `excluded`", async () => {
    const { lock, bom } = await real();
    for (const name of Object.keys(lock.workspaces?.[""]?.dependencies ?? {})) expect(named(bom, name.startsWith("@") ? `%40${name.slice(1)}` : name)?.scope).toBe("required");
    for (const name of ["vite", "typescript"]) expect(named(bom, name)?.scope).toBe("excluded");
    expect(bom.components.filter(component => component.scope === "required").length).toBeGreaterThan(50);
  });

  test("every reference in the graph points at a listed component", async () => {
    const { bom } = await real();
    const refs = new Set([bom.metadata.component["bom-ref"], ...bom.components.map(component => component["bom-ref"])]);
    for (const item of bom.dependencies) for (const ref of item.dependsOn) expect(refs.has(ref)).toBe(true);
    expect(refs.size).toBe(bom.components.length + 1);
  });
});

/* ── The command line the workflow runs ── */

async function runRelease(...args: string[]) {
  const child = Bun.spawn([process.execPath, join(ROOT, "scripts/release.ts"), ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe", env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_REPOSITORY: "" } });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, out, err };
}

describe("scripts/release.ts", () => {
  test("notes prints the section of the changelog, and fails for a version that has none", async () => {
    const text = await readFile(join(ROOT, "CHANGELOG.md"), "utf8");
    const label = [...text.matchAll(/^## \[([^\]]+)\]/gm)].map(match => match[1]!).find(candidate => releaseNotes(text, candidate) !== undefined)!;
    const found = await runRelease("notes", label);
    expect(found.code).toBe(0);
    expect(found.out).toBe(`${releaseNotes(text, label)}\n`);
    const missing = await runRelease("notes", "0.0.1");
    expect(missing.code).not.toBe(0);
    expect(missing.out).toBe("");
    expect(missing.err).toContain("no entry for 0.0.1");
  }, 30_000);

  test("check refuses a tag that is not this package's version", async () => {
    const refused = await runRelease("check", "v0.0.1");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(`tag v0.0.1 does not match version ${appVersion} in package.json`);
  }, 30_000);

  test("sbom writes the component list into the folder it is given", async () => {
    const dir = join(await folder(), "sbom");
    const made = await runRelease("sbom", dir);
    expect(made.code).toBe(0);
    const bom = JSON.parse(await readFile(join(dir, sbomName(appVersion)), "utf8")) as CycloneDx;
    expect(bom.bomFormat).toBe("CycloneDX");
    expect(bom.metadata.component.version).toBe(appVersion);
    expect(bom.components.some(component => component.name === "zod" && component.scope === "required")).toBe(true);
  }, 60_000);

  test("verify refuses a folder that is not a complete signed release, and checksums writes the list for the files it finds", async () => {
    const dir = await folder();
    await writeFile(join(dir, "a.txt"), "a");
    const refused = await runRelease("verify", dir);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("is missing or empty");
    const listed = await runRelease("checksums", dir);
    expect(listed.code).toBe(0);
    expect(await readFile(join(dir, CHECKSUMS), "utf8")).toBe(`${sha256("a")}  a.txt\n`);
  }, 30_000);

  test("an unknown command fails with the list of commands", async () => {
    const unknown = await runRelease("publish-everything");
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("Usage: bun scripts/release.ts");
  }, 30_000);
});
