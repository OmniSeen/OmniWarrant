import { callbackConfigSchema, mailboxConfigSchema, type CallbackConfig, type MailboxConfig, type ReceiverPatch, type ReceiversView } from "../shared/receivers";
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
    mailbox: { ...(mailbox.trapUrl ? { trapUrl: mailbox.trapUrl } : {}), ...(mailbox.imap ? { imap: imap as NonNullable<ReceiversView["mailbox"]["imap"]> } : {}) },
    // The receiver for labs is on unless switched off (DECISIONS.md, 17): it listens on this computer only, in a consented run.
    callback: { lab: callback.lab !== false, ...(callback.own ? { own: { url: callback.own.url } } : {}) },
  };
}

export const receiversView = async (home?: string): Promise<ReceiversView> => viewOf(await readReceivers(home));

/** Changes one of the two; one with nothing left is removed. A receiver for labs switched off is kept, or it would be on again. */
export async function saveReceiver(home: string | undefined, kind: "mailbox" | "callback", patch: ReceiverPatch): Promise<ReceiversView> {
  const config = Object.fromEntries(Object.entries({ ...(await readReceivers(home))[kind], ...patch }).filter(([, value]) => value !== null && value !== undefined));
  if (Object.keys(config).length) await saveToolSecret(home, kind, Buffer.from(JSON.stringify(config)).toString("base64"));
  else await removeToolSecret(home, kind);
  return receiversView(home);
}
