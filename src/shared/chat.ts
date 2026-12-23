import { z } from "zod";
import { providerIds, isCustomRef } from "./providers";
import { AUTHORIZER_REQUIRED } from "./pentest-consent";
import { addressTableSchema } from "./pentest-addresses";

/** What a card says once its time is up (a card that needs the consent dialog is valid for a short while). */
export const EXPIRED_RESULT = "This card expired. Ask the Assistant again for a new one.";

/**
 * What a card that creates a pentest, starts or resumes a run, or moves a pentest's target needs
 * before it runs: the person's consent in the same dialog the dashboard uses (PentestConsentDialog).
 */
export const consentKinds = ["create", "create_and_start", "update", "start", "resume"] as const;
export const chatConsentRequestSchema = z.object({
  /** What running the card does; it decides the dialog's button. */
  kind: z.enum(consentKinds),
  /** The hosts the dialog lists: the scope, or the target's own host. */
  targets: z.array(z.string()).min(1),
  /** The hosts, domains, addresses and ranges the owner excluded, which the dialog lists in red; absent when there are none. */
  excluded: z.array(z.string()).max(100).optional(),
  /** The model providers the dialog names as receiving the target's data (src/shared/fallback.ts); absent when the card cannot say. */
  providers: z.array(z.string().max(120)).max(4).optional(),
  /** Who the pentest names as the authorizer, shown in the dialog so the person can check it. */
  authorizedBy: z.string(),
  reference: z.string(),
});
export type ChatConsentRequest = z.infer<typeof chatConsentRequestSchema>;

/**
 * A risky action the assistant prepared (create, edit or delete a pentest, start
 * or resume a pentest run, change settings, start a scan, and, after reading text
 * from outside OmniWarrant, triage a finding or start Docker). It runs only when
 * the person clicks Run on its card; a card that creates or starts a pentest also
 * needs the consent dialog.
 */
export const chatActionSchema = z.object({
  id: z.string(),
  tool: z.string(),
  title: z.string(),
  detail: z.array(z.string()),
  payload: z.record(z.string(), z.unknown()),
  state: z.enum(["pending", "running", "done", "failed", "cancelled", "expired"]),
  /** What happened when it ran. */
  result: z.string().optional(),
  /** Dashboard route to see the outcome ("#/pentests/<id>"). */
  link: z.string().optional(),
  decidedAt: z.string().optional(),
  /** Set when running the card needs the consent dialog: what the dialog names. */
  consent: chatConsentRequestSchema.optional(),
  /** A card that needs the consent dialog stops being valid at this time (ISO). */
  expiresAt: z.string().optional(),
});
export type ChatAction = z.infer<typeof chatActionSchema>;

/** Home chat: questions and actions across the dashboard, answered by any configured provider. */
export const chatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  at: z.string(),
  /** Assistant answers only. */
  state: z.enum(["pending", "complete", "failed", "stopped"]).optional(),
  /** Source steps the answer took ("Read src/app.ts"), live while answering. */
  steps: z.array(z.string()).optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  provider: z.string().refine(v => (providerIds as readonly string[]).includes(v) || isCustomRef(v)).optional(),
  model: z.string().optional(),
  /** User messages: the project the question was limited to (null = all projects). */
  root: z.string().nullable().optional(),
  /** Risky actions waiting for, or after, the person's Run / Cancel decision. */
  actions: z.array(chatActionSchema).optional(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const chatSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messages: z.array(chatMessageSchema),
});
export type Chat = z.infer<typeof chatSchema>;

export interface ChatSummary { id: string; title: string; updatedAt: string; messageCount: number; pending: boolean }

/**
 * A message: which provider and model answer, and which scanned project
 * (root) it may read source from. null = all projects. No model = the
 * provider's saved model.
 */
export const chatAskSchema = z.object({
  message: z.string().trim().min(1).max(16000),
  provider: z.string().refine(v => (providerIds as readonly string[]).includes(v) || isCustomRef(v)),
  model: z.string().trim().min(1).max(200).optional(),
  root: z.string().min(1).max(4096).nullable(),
}).strict();
export type ChatAsk = z.infer<typeof chatAskSchema>;

/**
 * The consent dialog's answer: its box was ticked, in a dialog that listed these hosts and named an
 * authorizer. Only the dialog builds it, and only a card with a `consent` request accepts it
 * (src/core/chat-consent.ts). An answer that names nobody is refused.
 */
export const chatConsentGivenSchema = z.object({
  agreed: z.literal(true),
  targets: z.array(z.string().max(300)).min(1).max(100),
  /** The excluded hosts the dialog listed; absent when it listed none. */
  excluded: z.array(z.string().max(300)).max(100).optional(),
  /** The model providers the dialog named as receiving the target's data. */
  providers: z.array(z.string().max(120)).max(4).optional(),
  /** Who the person named as the authorizer in the dialog (it opens with the card's own name); never empty. */
  authorizedBy: z.string({ error: AUTHORIZER_REQUIRED }).trim().min(1, AUTHORIZER_REQUIRED).max(200),
  /** The table the dialog showed, when the person asked it to look the hosts up (src/shared/pentest-addresses.ts). */
  addresses: addressTableSchema.optional(),
}).strict();
export type ChatConsentGiven = z.infer<typeof chatConsentGivenSchema>;

/** The person's answer to an action card. */
export const chatDecisionSchema = z.object({ decision: z.enum(["run", "cancel"]), consent: chatConsentGivenSchema.optional() }).strict();
export type ChatDecision = z.infer<typeof chatDecisionSchema>;

export interface ChatsResponse { chats: ChatSummary[] }
export interface ChatResponse { chat: Chat }
