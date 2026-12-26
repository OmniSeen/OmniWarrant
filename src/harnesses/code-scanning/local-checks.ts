import type { PackagesAnswer, PackageVersion } from "../../shared/intel";
import type { ComponentChecks, LocalChecks, LookupState } from "../../shared/local-checks";
import { checkWorkflow, OTHER_CI_PATH, WORKFLOW_PATH } from "./ci";
import { readComponents } from "./components";
import type { Project } from "./project";
import { findSecrets, maskSecrets } from "./secrets";

/*
 * The checks a code audit makes by rule, beside the reviewers: committed secrets, CI workflows and components with
 * known vulnerabilities. Their results are leads, never findings.
 */

/** Given only while the person has switched vulnerability lookups on (src/core/intel.ts). */
export type PackageLookup = (packages: PackageVersion[], signal: AbortSignal) => Promise<PackagesAnswer>;

const MAX_LEADS = 200, MAX_PACKAGES = 5000, MAX_VULNERABLE = 300;

/**
 * Secrets and CI. Every secret found in a file the reviewers are given is removed from the snapshot here, before any
 * model or tool sees it.
 */
export function checkSnapshot(project: Project): Pick<LocalChecks, "secrets" | "ci"> {
  const local = project.local;
  const secrets: LocalChecks["secrets"] = { files: 0, leads: [], more: 0 };
  const add = (lead: LocalChecks["secrets"]["leads"][number]) => { if (secrets.leads.length < MAX_LEADS) secrets.leads.push(lead); else secrets.more++; };
  const search = (file: string, text: string) => {
    secrets.files++;
    const spans = findSecrets(file, text);
    for (const span of spans) add({ file, line: span.line, kind: span.kind, ...(span.name ? { name: span.name } : {}) });
    return spans.length ? maskSecrets(text, spans) : text;
  };
  for (const [file, text] of local?.secrets ?? []) search(file, text);
  for (const file of local?.keyStores ?? []) add({ file, line: 1, kind: "key-store" });
  for (const [file, text] of project.files) project.files.set(file, search(file, text));

  const ci: LocalChecks["ci"] = { workflows: [], other: [], leads: [], more: 0 };
  for (const [file, text] of project.files) {
    if (OTHER_CI_PATH.test(file)) ci.other.push(file);
    if (!WORKFLOW_PATH.test(file)) continue;
    ci.workflows.push(file);
    for (const lead of checkWorkflow(file, text)) if (ci.leads.length < MAX_LEADS) ci.leads.push(lead); else ci.more++;
  }
  // A Jenkinsfile has no extension, so the snapshot only names it.
  ci.other.push(...project.unread.flatMap(type => type.examples.filter(path => OTHER_CI_PATH.test(path))));
  return { secrets, ci };
}

export async function checkComponents(project: Project, lookup: PackageLookup | undefined, signal: AbortSignal): Promise<ComponentChecks> {
  const set = readComponents(project.local?.manifests ?? new Map(), project.files);
  for (const item of project.local?.unread ?? []) set.gaps.push({ file: item.path, gap: item.large ? "limit" : "unreadable" });
  const base: ComponentChecks = { lookup: "off", files: set.files, found: set.components.length, checked: 0, kev: false, vulnerable: [], gaps: set.gaps, notes: [] };
  if (!lookup) return base;
  if (!set.components.length) return { ...base, lookup: "done", kev: true };
  const asked = set.components.slice(0, MAX_PACKAGES);
  let answer: PackagesAnswer;
  try { answer = await lookup(asked.map(({ ecosystem, name, version }) => ({ ecosystem, name, version })), signal); }
  catch {
    signal.throwIfAborted();
    // The error's own text is not kept: it is not ours.
    return { ...base, lookup: "failed" };
  }
  const checked = answer.found.filter(Boolean).length;
  const state: LookupState = !checked ? "failed" : checked === set.components.length ? "done" : "partial";
  const vulnerable = asked.flatMap((component, index) => {
    const found = answer.found[index];
    if (!found?.total) return [];
    return [{
      ...component, total: found.total,
      vulnerabilities: found.vulnerabilities.map(v => ({ id: v.id, aliases: v.aliases, ...(v.severity ? { severity: v.severity } : {}), summary: v.summary, fixed: v.fixed, exploited: !!v.exploited })),
    }];
  });
  // Those exploited in the wild come first, and are never the ones left out.
  const exploited = (item: (typeof vulnerable)[number]) => Number(item.vulnerabilities.some(v => v.exploited));
  vulnerable.sort((a, b) => exploited(b) - exploited(a));
  const notes = [...answer.notes];
  if (vulnerable.length > MAX_VULNERABLE) notes.push(`${vulnerable.length - MAX_VULNERABLE} more vulnerable components are not listed.`);
  return { ...base, lookup: state, checked, kev: answer.kev, vulnerable: vulnerable.slice(0, MAX_VULNERABLE), notes };
}
