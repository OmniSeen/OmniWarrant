import { z } from "zod";
import { say } from "./i18n-mark";

/*
 * The optional analysis tools of a code audit (src/harnesses/code-scanning/analysers). Each is off until the person
 * switches it on, and its image is built only when they ask. What a tool reports is an unverified lead, never a finding.
 */

export const codeTools = ["static", "binaries"] as const;
export type CodeTool = typeof codeTools[number];
export const CODE_TOOL_NAMES: Record<CodeTool, string> = { static: "Opengrep", binaries: "Ghidra" };

export const imageStates = ["absent", "building", "ready", "failed", "no-docker"] as const;
export type ImageState = typeof imageStates[number];
export interface CodeToolsResponse { analysers: Record<CodeTool, ImageState> }

export const staticRules = ["command", "eval", "sql", "html", "deserialize", "tls", "hash", "memory"] as const;
export type StaticRule = typeof staticRules[number];

const notRun = ["no-docker", "no-image", "failed"] as const;

export const codeToolChecksSchema = z.object({
  static: z.object({
    state: z.enum(["done", ...notRun]),
    rules: z.number().int().nonnegative(),
    leads: z.array(z.object({ file: z.string(), line: z.number().int().positive(), rule: z.enum(staticRules) })),
    more: z.number().int().nonnegative(),
  }).optional(),
  binaries: z.object({
    state: z.enum(["done", "none", ...notRun]),
    /** Compiled binaries found among the files audited; `files` holds those that were read. */
    found: z.number().int().nonnegative(),
    files: z.array(z.object({
      file: z.string(), format: z.string(),
      imports: z.array(z.string()), strings: z.array(z.string()),
      calls: z.array(z.object({ name: z.string(), from: z.string() })),
      excerpts: z.array(z.object({ name: z.string(), code: z.string() })),
    })),
  }).optional(),
});
export type CodeToolChecks = z.infer<typeof codeToolChecksSchema>;
export type StaticChecks = NonNullable<CodeToolChecks["static"]>;
export type BinaryChecks = NonNullable<CodeToolChecks["binaries"]>;
export type BinaryReading = BinaryChecks["files"][number];

export function ruleSentence(rule: StaticRule): string {
  switch (rule) {
    case "command": return say("A command is built and run here.");
    case "eval": return say("Text is run as code here.");
    case "sql": return say("An SQL statement is built from pieces of text here.");
    case "html": return say("Text is written into a page without escaping here.");
    case "deserialize": return say("Data is turned back into objects by a function that can run code.");
    case "tls": return say("Certificate checking is switched off here.");
    case "hash": return say("A weak hash is used here.");
    case "memory": return say("A C function that does not check the size of its buffer is used here.");
  }
}

function notRunSentence(tool: CodeTool, state: typeof notRun[number]): string {
  const values = { tool: CODE_TOOL_NAMES[tool] };
  if (state === "no-docker") return say("{tool} was not run: Docker is not available.", values);
  if (state === "no-image") return say("{tool} was not run: its image is not built (Settings, Tools).", values);
  return say("{tool} did not finish, so its leads are missing or incomplete.", values);
}

/** What the tools that were switched on add to "checked" and "not checked". A tool left off adds nothing. */
export function codeToolStatement(tools: CodeToolChecks | undefined): { checked: string[]; notChecked: string[] } {
  const checked: string[] = [], notChecked: string[] = [];
  const source = tools?.static, binaries = tools?.binaries;
  if (source?.state === "done") checked.push(say("Opengrep applied {rules} rules written for OmniWarrant: {count} leads for the reviewers, not findings.", { rules: source.rules, count: source.leads.length + source.more }));
  else if (source) notChecked.push(notRunSentence("static", source.state));
  if (binaries?.state === "none") notChecked.push(say("Ghidra was not run: no compiled binary was found among the files audited."));
  else if (binaries) {
    if (binaries.files.length) checked.push(say("Ghidra read {count} of {found} compiled binaries. What it reports is a lead for the reviewers, not a finding.", { count: binaries.files.length, found: binaries.found }));
    if (binaries.state !== "done") notChecked.push(notRunSentence("binaries", binaries.state));
  }
  return { checked, notChecked };
}
