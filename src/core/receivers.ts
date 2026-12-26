import { callbackConfigSchema, mailboxConfigSchema, mailboxDraftSchema, type CallbackConfig, type MailboxConfig, type ReceiverPatch, type ReceiversView, type TunnelProgram } from "../shared/receivers";
import { cloudflaredAsset, installCloudflared, isInstalled, CLOUDFLARED_VERSION, type CloudflaredAsset } from "../harnesses/pentest/cloudflared";
import type { Fetcher } from "./outbound";
import { readToolSecret, removeToolSecret, saveToolSecret } from "./credentials";

/**
 * The mailbox and callback settings, password and token included, kept like the other secrets of the tools: in the
 * credentials file, sealed when encryption is on. Each is one token there (base64), so any password can be kept.
 */
export interface Receivers { mailbox: MailboxConfig; callback: CallbackConfig }

async function read<T>(home: string | undefined, slot: "mailbox" | "callback", schema: { safeParse(value: unknown): { success: boolean; data?: T } }): Promise<T | undefined> {
  const saved = await readToolSecret(home, slot);
  if (!saved) return undefined;
  try { return schema.safeParse(JSON.parse(Buffer.from(saved, "base64").toString("utf8"))).data; } catch { return undefined; }
}

/** For the run and this module only. Never put this result in an API response, report or log. */
export async function readReceivers(home?: string): Promise<Receivers> {
  return { mailbox: await read<MailboxConfig>(home, "mailbox", mailboxConfigSchema) ?? {}, callback: await read<CallbackConfig>(home, "callback", callbackConfigSchema) ?? {} };
}

export function viewOf({ mailbox, callback }: Receivers): ReceiversView {
  const { password: _password, ...imap } = mailbox.imap ?? { password: "" };
  return {
    mailbox: { ...(mailbox.trapUrl ? { trapUrl: mailbox.trapUrl } : {}), ...(mailbox.imap ? { imap: imap as NonNullable<ReceiversView["mailbox"]["imap"]> } : {}), ...(mailbox.draft ? { draft: mailbox.draft } : {}) },
    // The receiver for labs is on unless switched off (DECISIONS.md, 17): it listens on this computer only, in a consented run.
    callback: { lab: callback.lab !== false, ...(callback.tunnel ? { tunnel: true as const } : {}), ...(callback.own ? { own: { url: callback.own.url } } : {}) },
  };
}

export const receiversView = async (home?: string): Promise<ReceiversView> => viewOf(await readReceivers(home));

/** Changes one of the two; one with nothing left is removed. A receiver for labs switched off is kept, or it would be on again. */
export async function saveReceiver(home: string | undefined, kind: "mailbox" | "callback", patch: ReceiverPatch): Promise<ReceiversView> {
  // A mailbox saved or removed with its password ends what the Assistant had filled in.
  const done = "imap" in patch ? { draft: null } : {};
  return write(home, kind, { ...(await readReceivers(home))[kind], ...patch, ...done });
}

async function write(home: string | undefined, kind: "mailbox" | "callback", changed: object): Promise<ReceiversView> {
  const config = Object.fromEntries(Object.entries(changed).filter(([, value]) => value !== null && value !== undefined));
  if (Object.keys(config).length) await saveToolSecret(home, kind, Buffer.from(JSON.stringify(config)).toString("base64"));
  else await removeToolSecret(home, kind);
  return receiversView(home);
}

/**
 * Keeps what the Assistant filled in, for the card to show. It is kept apart from the saved mailbox, whose server never
 * changes without its password being typed again: a saved password is not sent to a server named by someone else.
 */
export async function draftMailbox(home: string | undefined, draft: unknown): Promise<ReceiversView> {
  return write(home, "mailbox", { ...(await readReceivers(home)).mailbox, draft: mailboxDraftSchema.parse(draft) });
}

/** The program a temporary address needs on this computer, or null where there is none for it. */
export async function tunnelProgram(home?: string, asset: CloudflaredAsset | undefined = cloudflaredAsset()): Promise<TunnelProgram | null> {
  return asset ? { version: CLOUDFLARED_VERSION, file: asset.file, url: asset.url, size: asset.size, installed: await isInstalled(home, asset) } : null;
}

/** Switches the temporary address on, on the person's confirmation of `file`: downloads and checks its program first. */
export async function enableTunnel(home: string | undefined, file: string, fetcher: Fetcher, asset: CloudflaredAsset | undefined = cloudflaredAsset()): Promise<ReceiversView> {
  if (!asset) throw new Error("A temporary address is not available on this computer.");
  if (file !== asset.file) throw new Error("The file to download is not the one that was confirmed. Try again.");
  if (!await isInstalled(home, asset)) await installCloudflared(home, fetcher, asset);
  return write(home, "callback", { ...(await readReceivers(home)).callback, tunnel: true });
}
