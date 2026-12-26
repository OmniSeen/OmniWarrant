import { z } from "zod";
import { codeToolChecksSchema, codeToolStatement } from "./code-tools";
import { say } from "./i18n-mark";

/*
 * What a code audit checks by rule, on this computer and without a model: components with known vulnerabilities
 * (src/harnesses/code-scanning/components.ts), committed secrets (secrets.ts) and CI workflow files (ci.ts). What
 * they report are leads, kept apart from the findings that the reviewers confirm. A report keeps codes and numbers;
 * the sentences are built here, so the dashboard shows them in the reader's language and a report file in English.
 */

/** off: the setting is off, nothing was sent. done: every exact version was checked. partial: some were not. failed: none was. */
export const lookupStates = ["off", "done", "partial", "failed"] as const;
export type LookupState = typeof lookupStates[number];

export const componentVulnerabilitySchema = z.object({
  id: z.string(), aliases: z.array(z.string()), severity: z.string().optional(), summary: z.string(), fixed: z.array(z.string()),
  /** Listed by CISA as exploited in the wild (KEV). */
  exploited: z.boolean(),
});
export const vulnerableComponentSchema = z.object({
  ecosystem: z.string(), name: z.string(), version: z.string(), file: z.string(), line: z.number().int().positive(),
  vulnerabilities: z.array(componentVulnerabilitySchema), total: z.number().int().nonnegative(),
});
export type VulnerableComponent = z.infer<typeof vulnerableComponentSchema>;

export const manifestGaps = ["no-lockfile", "format", "unreadable", "limit", "unpinned", "private"] as const;
export type ManifestGap = typeof manifestGaps[number];

export const secretKinds = ["private-key", "service-key", "assigned", "url-password", "key-store"] as const;
export type SecretKind = typeof secretKinds[number];

export const ciRules = ["script-injection", "write-all", "no-permissions", "unpinned-action", "pr-target", "pr-target-checkout"] as const;
export type CiRule = typeof ciRules[number];

export const localChecksSchema = z.object({
  components: z.object({
    lookup: z.enum(lookupStates),
    /** The lockfiles and manifests that were read. */
    files: z.array(z.string()),
    /** Exact versions found in them, and how many of those the databases answered about. */
    found: z.number().int().nonnegative(), checked: z.number().int().nonnegative(),
    /** Whether the list of exploited vulnerabilities (CISA KEV) could be read. */
    kev: z.boolean(),
    vulnerable: z.array(vulnerableComponentSchema),
    gaps: z.array(z.object({ file: z.string(), gap: z.enum(manifestGaps), count: z.number().int().positive().optional() })),
    /** What the lookup itself said it could not do, in OmniWarrant's own words. */
    notes: z.array(z.string()),
  }),
  secrets: z.object({
    /** How many files were searched. */
    files: z.number().int().nonnegative(),
    leads: z.array(z.object({ file: z.string(), line: z.number().int().positive(), kind: z.enum(secretKinds), name: z.string().optional() })),
    more: z.number().int().nonnegative(),
  }),
  ci: z.object({
    workflows: z.array(z.string()),
    /** Configuration of another CI system, which no rule reads. */
    other: z.array(z.string()),
    leads: z.array(z.object({ file: z.string(), line: z.number().int().positive(), rule: z.enum(ciRules), detail: z.string() })),
    more: z.number().int().nonnegative(),
  }),
  /** The optional analysis tools, for those switched on (src/shared/code-tools.ts). */
  tools: codeToolChecksSchema.optional(),
});
export type LocalChecks = z.infer<typeof localChecksSchema>;
export type ComponentChecks = LocalChecks["components"];
export type SecretLead = LocalChecks["secrets"]["leads"][number];
export type CiLead = LocalChecks["ci"]["leads"][number];

export function secretSentence(kind: SecretKind): string {
  switch (kind) {
    case "private-key": return say("A private key is written in this file.");
    case "service-key": return say("A key or token of a known service is written in this file.");
    case "assigned": return say("A value that looks like a secret is assigned here.");
    case "url-password": return say("An address here carries a password.");
    case "key-store": return say("A key store is in the folder; its content was not read.");
  }
}

export function ciSentence(rule: CiRule): string {
  switch (rule) {
    case "script-injection": return say("Text that a stranger can write is inserted into a script.");
    case "write-all": return say("The workflow token can write to everything.");
    case "no-permissions": return say("No permissions are set, so the token gets the repository's default.");
    case "unpinned-action": return say("An action is not pinned to a commit, so its code can change.");
    case "pr-target": return say("The workflow runs on pull_request_target, with the repository's secrets and token.");
    case "pr-target-checkout": return say("The workflow checks out a contribution's code while it holds the repository's secrets and token.");
  }
}

export function gapSentence(gap: ManifestGap, count = 1): string {
  switch (gap) {
    case "no-lockfile": return say("No lockfile, so the exact versions are not known and were not checked.");
    case "format": return say("This lockfile format is not read; its components were not checked.");
    case "unreadable": return say("This file could not be read; its components were not checked.");
    case "limit": return say("Too large to read in full; some components were not checked.");
    case "unpinned": return say("{count} dependencies have no exact version here and were not checked.", { count });
    case "private": return say("{count} dependencies come from a private, local or unrecognised source and were not sent anywhere.", { count });
  }
}

export function componentSentence(components: ComponentChecks): string {
  const { lookup, found, checked, vulnerable, files } = components;
  if (!files.length) return say("No lockfile or manifest with exact versions was read: components with known vulnerabilities were not checked.");
  if (lookup === "off") return say("Components were NOT checked for known vulnerabilities: vulnerability lookups are off (Settings, Tools). {found} exact versions were found and nothing was sent.", { found });
  if (lookup === "failed") return say("Components were NOT checked for known vulnerabilities: the database could not be asked. {found} exact versions were found.", { found });
  if (!found) return say("No exact version was found in the files read, so no component was checked.");
  return say("{checked} of {found} exact versions were checked against OSV: {count} have known vulnerabilities.", { checked, found, count: vulnerable.length });
}

export interface CoverageStatement { checked: string[]; notChecked: string[] }

/**
 * What an audit did and did not look at, so that no reader takes it for more than it was. `read` and `files` are the
 * source files the reviewers were given and the files the snapshot holds.
 */
export function coverageStatement(scan: { inventory: { files: number; skipped: number; limited: boolean }; readFiles: readonly string[]; local?: LocalChecks; state: string }): CoverageStatement {
  const checked: string[] = [], notChecked: string[] = [];
  const { inventory, local } = scan;
  checked.push(say("{read} of {files} source files were opened by the reviewers.", { read: scan.readFiles.length, files: inventory.files }));
  if (scan.state !== "complete") notChecked.push(say("The review is not complete."));
  if (inventory.skipped) notChecked.push(say("{count} files or folders were skipped and not reviewed.", { count: inventory.skipped }));
  if (inventory.limited) notChecked.push(say("Part of the project was left out of the review."));
  notChecked.push(say("Nothing was run: this is a reading of the source, not a test of a running application."));
  notChecked.push(say("The code of installed dependencies, git history, and files excluded by .gitignore or .omniwarrantignore were not looked at."));
  if (!local) {
    notChecked.push(say("This audit did not check components, committed secrets or CI workflows by rule."));
    return { checked, notChecked };
  }
  const components = componentSentence(local.components);
  const componentsRan = local.components.files.length && (local.components.lookup === "done" || local.components.lookup === "partial") && local.components.checked;
  (componentsRan ? checked : notChecked).push(components);
  if (local.components.gaps.length) notChecked.push(say("Some dependencies could not be checked; see the list of components."));
  checked.push(say("{count} files were searched for committed secrets by their shape.", { count: local.secrets.files }));
  notChecked.push(say("A secret with no recognisable shape can be missed."));
  if (local.ci.workflows.length) checked.push(say("{count} GitHub Actions files were checked by rule.", { count: local.ci.workflows.length }));
  else notChecked.push(say("No GitHub Actions workflow was found, so no CI rule applied."));
  if (local.ci.other.length) notChecked.push(say("Other CI configuration was not checked by rule: {files}.", { files: local.ci.other.slice(0, 5).join(", ") }));
  const tools = codeToolStatement(local.tools);
  checked.push(...tools.checked);
  notChecked.push(...tools.notChecked);
  return { checked, notChecked };
}
