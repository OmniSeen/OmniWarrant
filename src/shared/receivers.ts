import { z } from "zod";
import { msg } from "./i18n-mark";
import { isLoopbackHost, normalizeHost } from "./loopback";

/**
 * The mailbox for e-mail flows and the callback receiver for blind flaws, set in Settings > Tools. The mailbox is off until
 * the person sets it up; the receiver for labs is on until they switch it off (DECISIONS.md, 17). A lab (every target on this computer) uses the local ones: a mail trap with the MailHog API, and a
 * receiver OmniWarrant runs on loopback for the length of the run. A real target uses the person's own mailbox (IMAP) and a
 * receiver they run themselves (`omniwarrant receiver`). A run uses one only when the consent given for it named it.
 */

/** This computer, as the person or the sandbox names it. */
const isLabHost = (host: string) => isLoopbackHost(host) || normalizeHost(host) === "host.docker.internal";

const webUrl = (check: (url: URL) => boolean, problem: string) => z.string().trim().max(400).refine(value => {
  try { const url = new URL(value); return !url.username && !url.password && !url.search && !url.hash && check(url); } catch { return false; }
}, problem);

const imapName = z.object({
  host: z.string().trim().max(253).regex(/^[A-Za-z0-9.-]+$/, msg("Enter the IMAP server's name, such as imap.example.com.")),
  port: z.number().int().min(1).max(65535).default(993),
  user: z.string().trim().min(1).max(254),
  address: z.string().trim().max(254).regex(/^[^\s"\\@+]+@[^\s"\\@]+\.[^\s"\\@]+$/, msg("Enter your address without a + part, such as you@example.com.")),
}).strict();
/** What the Assistant may fill in: the mailbox form without its password, which only the person types. Never used by a run. */
export const mailboxDraftSchema = imapName;

export const mailboxConfigSchema = z.object({
  /** A mail trap on this computer, for lab targets. */
  trapUrl: webUrl(url => ["http:", "https:"].includes(url.protocol) && isLabHost(url.hostname), msg("The mail trap must be an address on this computer, such as http://localhost:8025.")).optional(),
  /** The person's own mailbox, for real targets. Only mail to a run's own tagged addresses is read. */
  imap: imapName.extend({ password: z.string().min(1).max(1024) }).optional(),
  draft: mailboxDraftSchema.optional(),
}).strict();
export type MailboxConfig = z.infer<typeof mailboxConfigSchema>;

export const callbackConfigSchema = z.object({
  /** The receiver OmniWarrant runs on loopback while a lab is tested. Absent means on. */
  lab: z.boolean().optional(),
  /** A temporary address (Cloudflare Quick Tunnel) for a real target, when there is no receiver of one's own. Absent means off. */
  tunnel: z.boolean().optional(),
  /** A receiver the person runs themselves, for real targets. */
  own: z.object({
    url: webUrl(url => url.protocol === "https:" && !isLabHost(url.hostname), msg("Your receiver must be an https address that the target can reach.")),
    token: z.string().trim().min(16).max(200).regex(/^[A-Za-z0-9_-]+$/),
  }).strict().optional(),
}).strict();
export type CallbackConfig = z.infer<typeof callbackConfigSchema>;

/** A change from Settings: a part left out is kept as saved (the dashboard never gets a password or a token back), null removes it. */
export const mailboxPatchSchema = z.object({ trapUrl: mailboxConfigSchema.shape.trapUrl.nullable(), imap: mailboxConfigSchema.shape.imap.nullable(), draft: z.null().optional() }).strict();
// A temporary address is only switched off here: switching it on goes with its program (src/core/receivers.ts, enableTunnel).
export const callbackPatchSchema = z.object({ lab: callbackConfigSchema.shape.lab, tunnel: z.literal(false).optional(), own: callbackConfigSchema.shape.own.nullable() }).strict();
export type ReceiverPatch = z.infer<typeof mailboxPatchSchema> | z.infer<typeof callbackPatchSchema>;

/** What is saved, without the password or the token: all the dashboard is ever told. */
export interface ReceiversView {
  mailbox: { trapUrl?: string; imap?: { host: string; port: number; user: string; address: string }; draft?: { host: string; port: number; user: string; address: string } };
  callback: { lab: boolean; tunnel?: true; own?: { url: string } };
}

/** The program a temporary address needs, as the confirmation before its download names it. */
export interface TunnelProgram { version: string; file: string; url: string; size: number; installed: boolean }
export interface TunnelProgramResponse { program: TunnelProgram | null }

/** The host of a scope entry or a target: without its port, path or brackets. */
const hostOf = (entry: string) => entry.replace(/^[a-z]+:\/\//i, "").split("/")[0]!.replace(/^\[([^\]]*)\].*$/, "$1").replace(/^([^:]*):\d+$/, "$1");

export const isLab = (targets: readonly string[]): boolean => targets.length > 0 && targets.every(target => isLabHost(hostOf(target)));

export interface UsedReceivers {
  mailbox?: "trap" | "imap";
  callback?: "lab" | "own" | "tunnel";
  /** What the consent names, and the record keeps: a changed setting is another name, which no earlier consent covers. */
  names: string[];
}

/** What a run on these targets would use. */
export function receiversFor(view: ReceiversView, targets: readonly string[]): UsedReceivers {
  const lab = isLab(targets), names: string[] = [];
  const used: UsedReceivers = { names };
  if (lab && view.mailbox.trapUrl) { used.mailbox = "trap"; names.push(`mailbox trap ${view.mailbox.trapUrl}`); }
  if (!lab && view.mailbox.imap) { used.mailbox = "imap"; names.push(`mailbox imap ${view.mailbox.imap.address} ${view.mailbox.imap.host}`); }
  if (lab && view.callback.lab) { used.callback = "lab"; names.push("callback lab"); }
  if (!lab && view.callback.own) { used.callback = "own"; names.push(`callback own ${view.callback.own.url}`); }
  // The person's own receiver comes first: nothing of theirs then passes through a third party.
  else if (!lab && view.callback.tunnel) { used.callback = "tunnel"; names.push("callback tunnel"); }
  return used;
}
