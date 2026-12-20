import { releaseNotes } from "./changelog";

export interface PreflightInput {
  /** The git tag being released, such as "v2.2.0". Without one, the tag the current package.json version would get. */
  tag?: string;
  /** The version in package.json: the release archives are named after it. */
  version: string;
  /** The text of CHANGELOG.md. */
  changelog: string;
  /** RELEASE_KEYS from src/shared/identity.ts. */
  keys: readonly string[];
  /** Whether a key is a real Ed25519 public key. */
  validKey: (key: string) => boolean;
  /** RELEASE_REPOSITORY from src/shared/identity.ts: where copies of OmniWarrant look for releases. */
  repository: string | undefined;
  /** The repository this workflow runs in (GITHUB_REPOSITORY), when it runs in CI. */
  hostRepository?: string;
  /** IMAGE_REGISTRY from src/shared/identity.ts: where the sandbox images are published. None means that none are, and the images are built on each machine. */
  imageRegistry?: string;
  /** The sandbox images of these sources that image-digests.json holds no digest for, as `<name>:<tag>` (`missingDigests`). */
  imagesWithoutDigest?: readonly string[];
}

const STABLE = /^\d+\.\d+\.\d+$/;

/**
 * What stands between this checkout and a release, as sentences a person can act on. An empty list means the
 * release can go ahead. Each check is one way a release would be published and then not be found, not be
 * accepted by the updater, or not carry its notes:
 * - the updater looks for the files of `v<x.y.z>` named `omniwarrant-<x.y.z>-...`, and the archives are named after
 *   package.json, so the tag and package.json must agree;
 * - the release body comes from the CHANGELOG.md section of that version;
 * - a copy of OmniWarrant installs an update only when one of the release keys built into it signed it, so with no
 *   key the signing step could not produce anything any copy would accept;
 * - a copy of OmniWarrant asks only the repository named in identity.ts for updates;
 * - when the sandbox images are published, an install downloads one only by a digest recorded in image-digests.json, so
 *   an image of these sources with no digest there would be built on every machine instead (docs/SANDBOX.md).
 */
export function preflightProblems(input: PreflightInput): string[] {
  const problems: string[] = [];
  const tag = input.tag?.trim() || `v${input.version}`;
  const match = /^v(\d+\.\d+\.\d+)$/.exec(tag);
  if (!match) problems.push(`The tag "${tag}" is not a release tag. A release tag is v and a stable version, such as v2.2.0.`);
  const tagged = match?.[1];
  if (!STABLE.test(input.version)) problems.push(`The version in package.json ("${input.version}") is not a stable version such as 2.2.0, and the updater ignores any other kind.`);
  else if (tagged && tagged !== input.version) {
    problems.push(`The tag ${tag} does not match version ${input.version} in package.json. The archives are named after package.json and the updater looks for files named after the tag: set package.json to ${tagged}, or tag v${input.version}.`);
  }
  const version = tagged ?? input.version;
  if (releaseNotes(input.changelog, version) === undefined) {
    problems.push(`CHANGELOG.md has no entry for ${version}. Rename [Unreleased] to [${version}] - YYYY-MM-DD and start a new empty [Unreleased] above it: that section is the release notes.`);
  }
  if (input.keys.length === 0) {
    problems.push("RELEASE_KEYS in src/shared/identity.ts is empty, so nothing could sign this release and no copy of OmniWarrant would install it. Make the key pair with bun run release:key and add its public key.");
  } else if (!input.keys.every(input.validKey)) {
    problems.push("RELEASE_KEYS in src/shared/identity.ts holds a value that is not an Ed25519 public key (base64 DER).");
  }
  if (input.repository === undefined) {
    problems.push("RELEASE_REPOSITORY in src/shared/identity.ts is not set, so no copy of OmniWarrant would look for this release.");
  } else if (input.hostRepository !== undefined && input.hostRepository.toLowerCase() !== input.repository.toLowerCase()) {
    problems.push(`This release would be published to ${input.hostRepository}, but copies of OmniWarrant look for releases in ${input.repository} (RELEASE_REPOSITORY in src/shared/identity.ts).`);
  }
  if (input.imageRegistry !== undefined && input.imagesWithoutDigest?.length) {
    problems.push(`image-digests.json has no digest for ${input.imagesWithoutDigest.join(", ")}, so every copy of this release would build those sandbox images instead of downloading them. Take the digests from the "Pentest sandbox images" workflow run of this commit on main (its image-digests artifact), run bun scripts/image-publish.ts record <that file>, and commit the result.`);
  }
  return problems;
}
