import { spellHiddenCharacters } from "../../shared/hidden-text";
import type { CiLead, CiRule } from "../../shared/local-checks";
import { maskShapes } from "../../core/sarif-redaction";

/* Rules for GitHub Actions workflows and composite actions, read line by line. Nothing is run or fetched. */

export const WORKFLOW_PATH = /(^|\/)(\.github\/workflows\/[^/]+\.ya?ml|action\.ya?ml)$/i;
export const OTHER_CI_PATH = /(^|\/)(\.gitlab-ci\.ya?ml|\.circleci\/config\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|\.travis\.ya?ml|jenkinsfile)$/i;

/** The fields of an event that whoever opens an issue, a pull request or a comment writes. */
const STRANGER = /github\.head_ref|github\.event\.(issue\.(title|body)|pull_request\.(title|body|head\.(ref|label|repo\.(default_branch|description|homepage)))|(comment|review|review_comment)\.body|discussion\.(title|body)|pages(\.\*|\[\d+\])?\.page_name|(head_commit|commits(\.\*|\[\d+\])?)\.(message|author\.(email|name))|workflow_run\.(head_branch|display_title|head_commit\.message))/i;

const short = (text: string) => maskShapes(spellHiddenCharacters(text)).slice(0, 160);

export function checkWorkflow(file: string, text: string): CiLead[] {
  const leads: CiLead[] = [];
  const add = (line: number, rule: CiRule, detail = "") => leads.push({ file, line, rule, detail: short(detail) });
  const lines = text.replace(/\r/g, "").split("\n").map(line => /^\s*#/.test(line) ? "" : line.replace(/\s#[^"']*$/, ""));
  const workflow = /\.github\/workflows\//i.test(file);
  const target = lines.findIndex(line => /\bpull_request_target\b/.test(line));
  if (workflow && target >= 0) add(target + 1, "pr-target");
  let script = -1;
  lines.forEach((line, index) => {
    const indent = line.search(/\S/);
    if (script >= 0 && indent >= 0 && indent <= script) script = -1;
    const key = /^(\s*(?:-\s+)?)(run|script)\s*:/.exec(line);
    if (key) script = key[1]!.length;
    if (script >= 0) for (const expression of line.matchAll(/\$\{\{([^}]*)\}\}/g)) {
      if (STRANGER.test(expression[1]!)) add(index + 1, "script-injection", expression[1]!.trim());
    }
    if (/^\s*permissions\s*:\s*['"]?write-all\b/.test(line)) add(index + 1, "write-all");
    const uses = /^\s*(?:-\s+)?uses\s*:\s*['"]?([^'"\s]+)/.exec(line)?.[1];
    if (uses && !uses.startsWith("./") && !(uses.startsWith("docker://") ? /@sha256:[0-9a-f]{64}$/i : /@[0-9a-f]{40}$/i).test(uses)) add(index + 1, "unpinned-action", uses);
    if (workflow && (target >= 0 || lines.some(l => /\bworkflow_run\s*:/.test(l))) && /^\s*(-\s+)?ref\s*:.*(github\.event\.pull_request\.head\.|github\.head_ref|refs\/pull\/|github\.event\.workflow_run\.head_)/.test(line)) add(index + 1, "pr-target-checkout");
  });
  if (workflow && lines.some(line => /^jobs\s*:/.test(line)) && !lines.some(line => /^\s*permissions\s*:/.test(line))) add(1, "no-permissions");
  return leads;
}
