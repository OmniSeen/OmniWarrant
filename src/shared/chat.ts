import { z } from "zod";
import { providerIds, isCustomRef } from "./providers";
import { isNamedAuthorizer } from "./authorizer";
import { AUTHORIZER_REQUIRED } from "./pentest-consent";
import { addressTableSchema } from "./pentest-addresses";
import { chatUsageSchema, chatUsageTotalsSchema } from "./chat-usage";
import { msg } from "./i18n-mark";

/** What a card says once its time is up (a card that needs the consent dialog is valid for a short while). */
export const EXPIRED_RESULT = msg("This card expired. Ask the Assistant again for a new one.");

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
  /** The pentest allows destructive actions, which the dialog says in red; absent when it does not. */
  destructive: z.literal(true).optional(),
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
  /**
   * Assistant answers: what the answer's tools read that someone outside OmniWarrant may have written ("findings", "project files", ...). Answers
   * after it start marked with it, since the conversation the model reads again may quote that text (src/core/chat-approvals.ts). A value that
   * cannot be read counts as a read, never as none.
   */
  outsideReads: z.array(z.string().max(60)).max(16).optional().catch(["an earlier read"]),
  /** Assistant answers: what the answer's model requests used, as the provider reported it (src/shared/chat-usage.ts). A value that cannot be read is dropped, never the chat. */
  usage: chatUsageSchema.optional().catch(undefined),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/**
 * What the Assistant is given in place of the oldest messages once a conversation outgrows what its model should read each
 * turn (src/core/chat-history.ts). The messages themselves stay in the file and on screen, word for word; only the model's view
 * of them is shortened. It holds what was discussed and nothing else: the state of an action card is never kept here, because
 * it changes when the person answers the card, so it is read from the cards themselves each time.
 */
export const chatDigestSchema = z.object({
  /** The first `count` messages are covered; the last of them has the id `through`. A digest that does not match the chat is ignored. */
  count: z.number().int().min(1).max(1_000_000),
  through: z.string().max(200),
  /** One line for each exchange still listed, oldest first. */
  lines: z.array(z.string().max(4000)).max(200),
  /** Exchanges that were covered and then dropped from `lines` to keep the digest short. The Assistant is told how many, nothing more. */
  dropped: z.number().int().min(0).max(1_000_000),
  /** When the digest last took in more messages. */
  at: z.string().max(40),
});
export type ChatDigest = z.infer<typeof chatDigestSchema>;

export const chatSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messages: z.array(chatMessageSchema),
  /** Present once older messages are shortened for the model. A digest that cannot be read is dropped, never the chat. */
  digest: chatDigestSchema.optional().catch(undefined),
  /** What the whole conversation has used: its answers' usage added up, rewritten at every save. Absent until an answer has made a request. */
  usage: chatUsageTotalsSchema.optional().catch(undefined),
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
  /** The mailbox and callback receiver the dialog named (src/shared/receivers.ts). */
  receivers: z.array(z.string().max(700)).max(2).optional(),
  /** Who the person named as the authorizer in the dialog (it opens with the card's own name); never empty. */
  authorizedBy: z.string({ error: AUTHORIZER_REQUIRED }).trim().max(200).refine(isNamedAuthorizer, AUTHORIZER_REQUIRED),
  /** The table the dialog showed, when the person asked it to look the hosts up (src/shared/pentest-addresses.ts). */
  addresses: addressTableSchema.optional(),
}).strict();
export type ChatConsentGiven = z.infer<typeof chatConsentGivenSchema>;

/** The person's answer to an action card. */
export const chatDecisionSchema = z.object({
  decision: z.enum(["run", "cancel"]), consent: chatConsentGivenSchema.optional(),
  /** What the person typed on a test account's card. Used once to run it: never kept with the chat and never given to the model. */
  secrets: z.object({ username: z.string().max(320), password: z.string().max(1000), totpSecret: z.string().max(2000) }).partial().strict().optional(),
}).strict();
export type ChatDecision = z.infer<typeof chatDecisionSchema>;

export interface ChatsResponse { chats: ChatSummary[] }
export interface ChatResponse { chat: Chat }
