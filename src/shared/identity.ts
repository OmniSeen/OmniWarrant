import { msg } from "./i18n-mark";

/**
 * Everything OmniWarrant knows about places outside this repository: where its releases are published,
 * the keys they are signed with, the registry its sandbox images come from, and the links the dashboard shows.
 *
 * OmniWarrant has no servers of its own and has published nothing yet, so every value here starts empty, and an
 * empty value switches the feature that needs it off:
 *   - no release repository or no signing key: the updater never contacts anyone and installs nothing;
 *   - no image registry: the sandbox images are built on this machine and never pulled;
 *   - no link: the dashboard shows none.
 * The owner fills these in when the first release exists. The signing key is made by the owner and only its public
 * half goes here (`bun run release:key`); the private half never enters this repository.
 *
 * Nothing that belongs to OpenHack may come back: tests/identity.test.ts fails if an OpenHack address or its
 * release key appears anywhere in what the repository ships.
 */

/** The GitHub repository releases are published to, as "owner/name". */
export const RELEASE_REPOSITORY: string | undefined = undefined;

/**
 * The Ed25519 public keys (base64, DER SPKI) a release may be signed with. An update is installed only when one of
 * them signed it. To rotate, add the new key one release before signing with it.
 */
export const RELEASE_KEYS: readonly string[] = [];

/** The registry and namespace pentest sandbox images are pulled from, for example "ghcr.io/owner". */
export const IMAGE_REGISTRY: string | undefined = undefined;

/**
 * The public client ID of the GitHub App people connect their GitHub account through (the GitHub page). It is not a
 * secret. While it is empty the page asks for one, and nothing is sent to GitHub until someone presses Connect.
 */
export const GITHUB_CLIENT_ID: string | undefined = undefined;

/** The GitHub App's name in its public link (github.com/apps/<name>), for the link that installs it on an account. */
export const GITHUB_APP_SLUG: string | undefined = undefined;

/** The documentation page the sidebar links to. */
export const DOCS_URL: string | undefined = undefined;

/** Where the source of this build can be obtained (AGPL-3.0 section 13). */
export const SOURCE_URL: string | undefined = undefined;

export interface ReleaseSource {
  /** "owner/name" on GitHub. */
  repository: string;
  /** Answers with the newest release as JSON: { "tag_name": "v1.2.3" }. */
  latestUrl: string;
  /** The files of release `x.y.z` are at `${downloadBase}/vx.y.z/<file>`. */
  downloadBase: string;
}

// GitHub's own rules: an owner is 1 to 39 letters, digits and single hyphens; a repository is 1 to 100 of letters,
// digits, dots, hyphens and underscores, and is never "." or "..".
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/**
 * The addresses for a release repository, or undefined when there is none. A value that is not a plain
 * "owner/name" is refused, so a typo can never turn into a different host or path.
 */
export function releaseSource(repository: string | undefined): ReleaseSource | undefined {
  if (repository === undefined) return undefined;
  if (!REPOSITORY.test(repository)) throw new Error("The release repository must be a GitHub repository written owner/name.");
  return {
    repository,
    latestUrl: `https://api.github.com/repos/${repository}/releases/latest`,
    downloadBase: `https://github.com/${repository}/releases/download`,
  };
}

export type ProjectLinkKind = "docs" | "source";
export interface ProjectLink { kind: ProjectLinkKind; label: string; href: string }

/** The links the sidebar shows, given the two addresses above: only those that are set, and only https addresses. */
export function projectLinks(docs: string | undefined, source: string | undefined): ProjectLink[] {
  const links: ProjectLink[] = [];
  if (docs?.startsWith("https://")) links.push({ kind: "docs", label: msg("Docs"), href: docs });
  if (source?.startsWith("https://")) links.push({ kind: "source", label: msg("Source code"), href: source });
  return links;
}
