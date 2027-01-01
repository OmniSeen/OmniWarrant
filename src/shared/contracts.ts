import { z } from "zod";
import { msg } from "./i18n-mark";
import { customEndpointsSchema, providerIds, isCustomRef, type ProviderRef, type ProviderStatus } from "./providers";
import { providerContextsSchema } from "./context";
import { modelPricesSchema } from "./prices";
import { skillsOffSchema } from "./skills";
import { reasoningEfforts } from "../harnesses/code-scanning/openai";
import type { Finding, Report, Severity, Status } from "../harnesses/code-scanning/types";
import type { CweInfo } from "./knowledge";
import type { DataVersionView } from "./data";
import type { SecretsView } from "./secrets";
import type { DisclosureState } from "./triage";
import type { LiveCheck } from "./scan-leads";
export type { Finding, Report, Severity, StaticRisk, Status } from "../harnesses/code-scanning/types";
export type { CweInfo } from "./knowledge";

const modelSchema = z.string().trim().min(1).max(200);
const providerRefSchema = z.string().refine(value => (providerIds as readonly string[]).includes(value) || isCustomRef(value), msg("Unknown provider.")).transform(value => value as ProviderRef);
/**
 * The most settings.json is read back (and so the most it is allowed to hold when it is saved). A save whose file would be larger is
 * refused, because a file that is saved but cannot be read would take every screen that needs the settings down with it.
 */
export const SETTINGS_FILE_MAX_BYTES = 64 * 1024;
export const settingsSchema = z.object({
  provider: providerRefSchema,
  model: modelSchema,
  /** Each provider ref's own default model; `model` is the default provider's. */
  models: z.record(z.string(), modelSchema).optional(),
  /** Saved custom OpenAI-compatible endpoints; each is the provider ref `custom:<id>`. */
  customEndpoints: customEndpointsSchema.optional(),
  /** Prices the person entered, per model (USD per million tokens): they replace any other price and make cost estimates and spend limits possible. */
  modelPrices: modelPricesSchema.optional(),
  /** Per provider: the context window of its model and whether pentest conversations are compacted (src/shared/context.ts). */
  providerContext: providerContextsSchema.optional(),
  /**
   * The provider a new pentest starts with as its fallback, which answers when the pentest's own model cannot (src/shared/fallback.ts).
   * Unset or null means none: a fallback is something the person turns on, and each pentest shows it and can change it.
   */
  pentestFallback: z.object({ provider: providerRefSchema }).strict().nullable().optional(),
  /** The most agents a scan runs at once; the scanner starts only as many as it has work for. */
  workers: z.number().int().min(1).max(100),
  /** The most a scan may spend on the model per run, where the model's prices are known. */
  maxScanUsd: z.number().min(1).max(1000).optional(),
  steps: z.number().int().min(1).max(30),
  reasoning: z.enum(reasoningEfforts).optional(),
  context: z.string().max(12000),
  /** Limits a new pentest starts with; each pentest can change its own. Unset fields use the engine's defaults. */
  pentestDefaults: z.object({
    minutes: z.number().min(10).max(480).optional(),
    usd: z.number().min(0.1).max(1000).optional(),
    maxRequestsPerSecond: z.number().min(0.1).max(100).optional(),
    /** No longer set from Settings; kept so earlier saved settings still load. */
    reconMinutes: z.number().min(0).max(60).optional(),
    poc: z.enum(["required", "attach", "off"]).optional(),
  }).strict().optional(),
  port: z.number().int().min(1).max(65535),
  /** Whether OmniWarrant checks for a newer version on its own. Unset means no: it asks only when the person does. */
  updateCheck: z.boolean().optional(),
  /** Whether the list of practice targets asks its hosted sites if they answer (src/core/practice-status.ts). Unset means no. */
  practiceLiveCheck: z.boolean().optional(),
  /** Vulnerability lookups (src/core/intel.ts): the Assistant, scans and pentests may ask the public advisory databases. Unset means no. */
  vulnLookups: z.boolean().optional(),
  /** The optional analysis tools of a code audit (src/shared/code-tools.ts). Unset means off. */
  staticAnalysis: z.boolean().optional(),
  binaryAnalysis: z.boolean().optional(),
  /** Whether pentests reuse what earlier ones learned (src/harnesses/pentest/memory.ts). Unset means yes: it stays on this computer. */
  pentestMemory: z.boolean().optional(),
  /** Web search by the model provider's own search tool, for the Assistant and pentests (src/shared/web-search.ts). Unset means no. */
  webSearch: z.boolean().optional(),
  /** Whether an AI app of the person's own (an MCP client) may work OmniWarrant (src/core/external-access.ts). Unset means no. */
  mcpAccess: z.boolean().optional(),
  /**
   * Strict offline mode: OmniWarrant connects only to the model provider chosen above (and this machine) and refuses every other
   * host. Unset means off; it is a choice the person makes on the Privacy screen, never a default.
   */
  strictOffline: z.boolean().optional(),
  /**
   * Whether a pentest run's usage record (`usage.jsonl`, on this machine) also counts the bytes of each part of a request: the
   * instructions, the tool definitions, the earlier turns and the command output. They are numbers only and nothing leaves the
   * machine. Unset means yes; false leaves them out of the runs started or resumed from then on. The record's other counts (tokens,
   * cache, time, cost) are kept either way.
   */
  contextSizes: z.boolean().optional(),
  /**
   * The pentest skills turned off, by name (Settings > Skills; src/shared/skills.ts). A skill turned off is not offered to the tester in the
   * runs started or resumed from then on. Unset or empty means every skill is on. It takes written guidance away and changes no rule of a
   * pentest: the scope, the traffic marker, the pace, the consent and the command guard have no part in it.
   */
  skillsOff: skillsOffSchema.optional(),
  /**
   * First-run setup, kept with the workspace so it resumes after a reload and
   * shows only once. `done` is set when the first scan starts or setup is skipped.
   */
  onboarding: z.object({
    done: z.boolean().optional(),
    /** -1 is the welcome; 0–3 are provider, model, project and review. */
    step: z.number().int().min(-1).max(3).optional(),
    provider: providerRefSchema.optional(),
    path: z.string().max(4096).optional(),
  }).strict().optional(),
});
export type Settings = z.infer<typeof settingsSchema>;
export interface SettingsView extends Settings {
  home: string; apiKeyConfigured: boolean; providers: ProviderStatus[];
  /** The format of the files in `home`. */
  data?: DataVersionView;
  /** Whether the saved secrets in `home` are encrypted, and where the key is. */
  secrets?: SecretsView;
}
export const settingsPatchSchema = settingsSchema.partial().extend({reasoning: z.enum(reasoningEfforts).nullable().optional()}).strict();
export const startScanSchema = settingsSchema.omit({port: true, models: true, customEndpoints: true, modelPrices: true, providerContext: true, pentestFallback: true, onboarding: true, pentestDefaults: true, updateCheck: true, practiceLiveCheck: true, vulnLookups: true, staticAnalysis: true, binaryAnalysis: true, pentestMemory: true, webSearch: true, mcpAccess: true, strictOffline: true, contextSizes: true, skillsOff: true}).partial().extend({path: z.string().trim().min(1).max(4096)}).strict();
export type StartScanInput = z.infer<typeof startScanSchema>;
export { bulkTriagePatchSchema, triagePatchSchema } from "./triage";
export type { BulkTriagePatch, DisclosureState, TriagePatch, TriageStatus } from "./triage";
export interface FindingRecord extends Finding {
  key: string; scanId: string; project: string; root: string; status: Status; note: string; updatedAt: string;
  /** Why the status was chosen (src/shared/triage.ts); always there for a risk accepted. Absent until given. */
  reason?: string;
  /** Where a report of this finding stands (submitted, accepted, rejected, duplicate); absent means none. */
  disclosure?: DisclosureState;
  /** What the model rated the finding, when the owner rated it otherwise: `severity` is then the owner's. Absent when the two agree. */
  originalSeverity?: Severity;
  /** What the embedded catalogue says about this finding's CWE: its name and link (see src/core/knowledge.ts). */
  cweInfo?: CweInfo;
  /** What the latest pentest run that tried this finding on its target found out: confirmed there, not reproduced, or not tested (src/shared/scan-leads.ts). Absent until a pentest used it. */
  live?: LiveCheck;
}
export interface ScansResponse { scans: Report[] }
export interface ScanResponse { scan: Report }
export interface FindingsResponse { findings: FindingRecord[] }
export interface SettingsResponse { settings: SettingsView }
export interface ErrorResponse { error: string }
export interface SourceEditor { id: string; name: string; icon?: string }
export interface EditorInventory { editors: SourceEditor[]; automatic: string | null }
export interface DirectoryEntry { name: string; path: string }
export interface DirectoryListing { path: string; parent: string | null; directories: DirectoryEntry[]; truncated: boolean }
/** `path` is null when the user cancels the native folder chooser. */
export interface DirectoryPickResponse { path: string | null }
