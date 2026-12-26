/**
 * The GitHub connection as the server and the GitHub page both see it, and the rules for what may be typed into it.
 * Pure data and functions; src/core/github.ts does the I/O.
 */

import { z } from "zod";
import { msg } from "./i18n-mark";

/** Everything the connection can tell the person when something does not work. None of them quotes what GitHub or git said. */
export const GITHUB_MESSAGES = {
  noClientId: msg("Enter your GitHub App's client ID first."),
  notAnApp: msg("That is not a GitHub App's client ID (they start with Iv). An OAuth App is not accepted: its access can write to your repositories."),
  badAppLink: msg("Enter the app's public link (it contains github.com/apps/) or the app's name."),
  notAccepted: msg("GitHub did not accept the request. Check the client ID, and that Enable Device Flow is on in your GitHub App."),
  declined: msg("The request was declined on GitHub. Nothing was connected."),
  codeExpired: msg("The code expired before it was accepted. Press Connect GitHub for a new one."),
  notConnected: msg("Connect your GitHub account first."),
  noComputerLogin: msg("Git has no GitHub login saved on this computer. Sign in once with Git or GitHub Desktop, or use your own GitHub App."),
  expired: msg("Your GitHub connection expired. Connect GitHub again."),
  revoked: msg("GitHub no longer accepts this connection. Disconnect, then connect again."),
  refused: msg("GitHub refused the request. Check the app's permissions, or try again in a few minutes."),
  unreachable: msg("GitHub could not be reached. Check your connection and try again."),
  badName: msg("This repository's name cannot be used as a folder name."),
  downloading: msg("This repository is already being downloaded."),
  scanning: msg("A scan of this repository is running. Wait for it to end or stop it first."),
  noGit: msg("Git is not installed. Install it from git-scm.com, then try again."),
  noAccess: msg("GitHub refused access to this repository. Check that your GitHub App is installed on it."),
  noSpace: msg("There is not enough disk space to download this repository."),
  stopped: msg("Downloading this repository took too long and was stopped."),
  downloadFailed: msg("The repository could not be downloaded."),
  badLink: msg("Paste the link of a repository on github.com. Other sites are not accepted."),
  noBranch: msg("That branch was not found. Paste the link of the repository or of one of its branches."),
  notPublic: msg("No public repository was found there. Private repositories are not read from a link."),
  cannotReplace: msg("The earlier copy of this repository could not be replaced. Close the programs that use its folder and try again."),
} as const;

/** A code the person types on GitHub to approve the connection (GitHub's device flow). */
export interface GitHubPending {
  userCode: string;
  verificationUri: string;
  /** ISO 8601. */
  expiresAt: string;
  /** How long to wait between two looks. */
  intervalSeconds: number;
}

/** Said wherever the login of this computer's Git can be chosen: what it is, and what it could do. */
export const COMPUTER_LOGIN_NOTE = msg("This uses the login Git saved on this computer. That login can usually change your repositories: OmniWarrant only reads them with it and keeps no copy of it.");

export interface GitHubStatus {
  connected: boolean;
  /** Set when the connection is the login Git saved on this computer, and not the person's GitHub App. */
  source?: "computer";
  login?: string;
  /** The GitHub App's public client ID in use; empty until one is supplied. */
  clientId: string;
  /** The app's installation page, where its repositories are chosen; absent while the app's name is unknown. */
  installUrl?: string;
  pending?: GitHubPending;
  /** Why the last attempt to connect ended, or why the connection stopped working. */
  problem?: string;
}

export interface GitHubRepository {
  /** "owner/name". */
  fullName: string;
  private: boolean;
  description?: string;
  /** ISO 8601, when it was last pushed to. */
  updatedAt?: string;
}

export interface GitHubRepositoryList {
  repositories: GitHubRepository[];
  /** There are more repositories than are listed. */
  truncated: boolean;
  /** The GitHub App is installed on at least one account. */
  installed: boolean;
  installUrl?: string;
}

export interface GitHubStatusResponse { github: GitHubStatus }
export type GitHubRepositoriesResponse = GitHubRepositoryList;

/**
 * Only a GitHub App's client ID is accepted (they start with "Iv"). An OAuth App is refused: what it is granted can write
 * to repositories, and a GitHub App can be limited to reading.
 */
export const isAppClientId = (value: string): boolean => /^Iv[A-Za-z0-9.]{6,60}$/.test(value);

/** The app's name, from its public link (https://github.com/apps/<name>) or typed alone; undefined when it is neither. */
export function appSlug(value: string): string | undefined {
  const name = value.trim().replace(/^https:\/\/github\.com\/apps\//i, "").replace(/\/$/, "");
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,60})$/.test(name) ? name : undefined;
}

export const installUrl = (slug: string): string => `https://github.com/apps/${slug}/installations/new`;

/** A device's name in Windows, which no folder can have, with or without an extension. */
const RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;

/**
 * The owner and name of "owner/name", or undefined for anything else. Both become folder names and part of an address,
 * so nothing that could mean another folder, another host or a command-line option gets through.
 */
export function repositoryName(fullName: string): { owner: string; name: string } | undefined {
  const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/([A-Za-z0-9_.-]{1,100})$/.exec(fullName);
  if (!match) return undefined;
  const [, owner, name] = match as unknown as [string, string, string];
  if (name === "." || name === ".." || name.endsWith(".") || /\.git$/i.test(name) || RESERVED.test(owner) || RESERVED.test(name)) return undefined;
  return { owner, name };
}

/** A branch or tag name as git accepts it, without anything that could be read as an option or another folder. */
const isBranchName = (value: string): boolean => /^[A-Za-z0-9_][A-Za-z0-9_.+/-]{0,199}$/.test(value) && !/\.\.|\/\/|[./]$|\.lock(?:\/|$)/.test(value);

/**
 * The repository a pasted link names: https://github.com/owner/name, with or without ".git", a branch (/tree/branch) or a
 * query. Any other address, another host included, gives undefined.
 */
export function repositoryLink(value: string): { owner: string; name: string; branch?: string } | undefined {
  const match = /^https:\/\/github\.com\/([^/?#\s]+)\/([^/?#\s]+?)(?:\.git)?(?:\/tree\/([^?#\s]+?))?\/?(?:[?#]\S*)?$/i.exec(value.trim());
  if (!match) return undefined;
  const [, owner, name, branch] = match;
  const repository = repositoryName(`${owner}/${name}`);
  if (!repository || (branch !== undefined && !isBranchName(branch))) return undefined;
  return { ...repository, ...(branch ? { branch } : {}) };
}

/** What auditing a public repository takes: its link. Only the code is read, so no authorization is asked. */
export const publicAuditSchema = z.object({ link: z.string().max(500) }).strict();
