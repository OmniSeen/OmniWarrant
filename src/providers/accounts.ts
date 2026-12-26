/**
 * Several accounts of the person's own Claude Code or Codex, and going on to the next one when a usage limit is reached.
 *
 * "current" is the login the program already has on this computer; its environment is left as it is. An added account is a private
 * folder of the data folder that the program is pointed at (CLAUDE_CONFIG_DIR, CODEX_HOME): the program keeps its own credentials
 * there, and nothing here reads them. The list holds the order, the address and plan each program reported, and until when an account
 * is at its limit. The folders and the list are not part of backups (core/backup.ts names what goes in).
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { atomicText, isMissing, privateDirectory, readRegular, whileLocked } from "../core/files";
import { fill } from "../shared/i18n-mark";
import { ACCOUNT_SENTENCES } from "../shared/providers";
import { subscriptionEnvironment } from "./cli-process";

export type AccountProgram = "codex" | "claude";
export const CURRENT_ACCOUNT = "current";
/** How long an account is left aside when the program did not say when its limit ends. */
const UNKNOWN_RESET_MS = 15 * 60_000;

const entrySchema = z.object({
  id: z.string().regex(/^(current|[a-f0-9-]{36})$/),
  email: z.string().max(320).optional(),
  plan: z.string().max(60).optional(),
  /** An added account is used only once its sign-in was seen and its address was not already listed. */
  signedIn: z.boolean().optional(),
  limitedUntil: z.number().optional(),
  resetKnown: z.boolean().optional(),
});
export type AccountEntry = z.infer<typeof entrySchema>;
const fileSchema = z.object({ version: z.literal(1), codex: z.array(entrySchema).max(50), claude: z.array(entrySchema).max(50) });
type AccountsFile = z.infer<typeof fileSchema>;

/** The program said this account reached its usage limit. */
export class UsageLimited extends Error {
  constructor(readonly resetsAt?: number) { super("The account reached its usage limit."); this.name = "UsageLimited"; }
}
/** This account cannot be used now (signed out, say); `reason` is what to report when no other can. */
export class AccountUnavailable extends Error {
  constructor(readonly reason: unknown) { super("The account cannot be used."); this.name = "AccountUnavailable"; }
}
/** No account is left. `until` is when the first one comes back, when the program said. */
export class AllAccountsLimited extends Error {
  constructor(readonly program: AccountProgram, readonly count: number, readonly until?: number) {
    const sentence = count > 1
      ? (until ? ACCOUNT_SENTENCES.allLimitedUntil : ACCOUNT_SENTENCES.allLimited)
      : (until ? ACCOUNT_SENTENCES.limitedUntil : ACCOUNT_SENTENCES.limited);
    super(fill(sentence, { program: program === "codex" ? "Codex" : "Claude Code", ...(until ? { time: new Date(until).toISOString().slice(0, 16).replace("T", " ") } : {}) }));
    this.name = "AllAccountsLimited";
  }
}

export const USAGE_LIMIT = /usage limit|hit your .{0,60}limit|spend limit|out of (?:usage )?credits|insufficient_quota|quota exceeded/i;

/** When a limit ends, from the words of the program: "resets|<seconds>" (Claude) or "try again in 2 days 3 hours" (Codex). */
function resetFromWords(text: string, now: number): number | undefined {
  const stamp = /limit reached\|(\d{9,11})/i.exec(text)?.[1];
  if (stamp) return Number(stamp) * 1000;
  const wait = /try again in\s+(?:(\d+)\s*d(?:ays?)?[,\s]*)?(?:(\d+)\s*h(?:ours?|rs?)?[,\s]*(?:and\s+)?)?(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/i.exec(text);
  const [days, hours, minutes] = [wait?.[1], wait?.[2], wait?.[3]].map(value => Number(value ?? 0));
  const ms = ((days! * 24 + hours!) * 60 + minutes!) * 60_000;
  return ms ? now + ms : undefined;
}

/** Reads a turn's lines for a usage limit. Only ask it about a turn that failed: a turn that extra usage pays for says "rejected" too. */
export function limitWatch(now: () => number = Date.now) {
  let said = "", rejected = false, at: number | undefined;
  const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    line(line: string): void {
      let event: Record<string, unknown>;
      try { event = record(JSON.parse(line)); } catch { return; }
      const info = record(event.rate_limit_info);
      if (event.type === "rate_limit_event" && info.status === "rejected") {
        rejected = true;
        if (typeof info.resetsAt === "number") at = info.resetsAt * 1000;
      }
      if (event.type === "result" && (event.is_error === true || event.subtype !== "success")) said += ` ${String(event.result ?? "")}`;
      if (event.type === "turn.failed" || event.type === "error") said += ` ${String(record(event.error).message ?? event.message ?? "")}`;
    },
    resetsAt: (extra = ""): number | undefined => at ?? resetFromWords(`${said} ${extra}`, now()),
    limited(extra = ""): UsageLimited | undefined {
      const text = `${rejected ? "usage limit" : ""} ${said} ${extra}`;
      return USAGE_LIMIT.test(text) ? new UsageLimited(this.resetsAt(extra)) : undefined;
    },
  };
}

export class Accounts {
  constructor(readonly home: string, private readonly now: () => number = Date.now) {}

  private get root(): string { return join(this.home, "accounts"); }
  private get file(): string { return join(this.root, "accounts.json"); }
  /** Where an added account's program keeps its settings and credentials. */
  folder(program: AccountProgram, id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Unknown account.");
    return join(this.root, program, id);
  }

  private async read(): Promise<AccountsFile> {
    try { return fileSchema.parse(JSON.parse(await readRegular(this.file, 256 * 1024))); }
    catch (error) { if (isMissing(error)) return { version: 1, codex: [], claude: [] }; throw error; }
  }
  private async change<T>(work: (data: AccountsFile) => T | Promise<T>): Promise<T> {
    await privateDirectory(this.home);
    await privateDirectory(this.root);
    return whileLocked(`${this.file}.lock`, async () => {
      const data = await this.read();
      const result = await work(data);
      await atomicText(this.file, `${JSON.stringify(data, null, 2)}\n`);
      return result;
    });
  }
  private static withCurrent(entries: AccountEntry[]): AccountEntry[] {
    return entries.some(entry => entry.id === CURRENT_ACCOUNT) ? entries : [{ id: CURRENT_ACCOUNT }, ...entries];
  }

  /** In the order they are tried. The computer's own login is always one of them. */
  async list(program: AccountProgram): Promise<AccountEntry[]> {
    return Accounts.withCurrent((await this.read())[program]);
  }
  /** Those a request may go to: the computer's own login and the added ones whose sign-in was confirmed. */
  async usable(program: AccountProgram): Promise<AccountEntry[]> {
    return (await this.list(program)).filter(entry => entry.id === CURRENT_ACCOUNT || entry.signedIn === true);
  }

  environment(program: AccountProgram, id: string): NodeJS.ProcessEnv {
    const env = subscriptionEnvironment();
    if (id !== CURRENT_ACCOUNT) env[program === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] = this.folder(program, id);
    return env;
  }

  async add(program: AccountProgram): Promise<string> {
    const id = crypto.randomUUID();
    await this.change(async data => {
      await privateDirectory(join(this.root, program));
      await privateDirectory(this.folder(program, id));
      data[program] = [...Accounts.withCurrent(data[program]), { id }];
    });
    return id;
  }
  /** Removes an added account and the folder made for it. The computer's own login is never touched. */
  async remove(program: AccountProgram, id: string): Promise<void> {
    await this.change(async data => {
      if (id === CURRENT_ACCOUNT || !data[program].some(entry => entry.id === id)) throw new Error("Unknown account.");
      await rm(this.folder(program, id), { recursive: true, force: true });
      data[program] = data[program].filter(entry => entry.id !== id);
    });
  }
  async move(program: AccountProgram, id: string, by: -1 | 1): Promise<void> {
    await this.change(data => {
      const entries = Accounts.withCurrent(data[program]);
      const from = entries.findIndex(entry => entry.id === id), to = from + by;
      if (from >= 0 && to >= 0 && to < entries.length) [entries[from], entries[to]] = [entries[to]!, entries[from]!];
      data[program] = entries;
    });
  }
  /** What the program said of an account. `signedIn` false keeps the last address, so the list still names it. */
  async note(program: AccountProgram, id: string, seen: { email?: string; plan?: string; signedIn: boolean }): Promise<void> {
    await this.change(data => {
      data[program] = Accounts.withCurrent(data[program]).map(entry => entry.id !== id ? entry : {
        ...entry, signedIn: seen.signedIn, ...(seen.signedIn ? { email: seen.email, plan: seen.plan } : {}),
      });
    });
  }
  private async mark(program: AccountProgram, id: string, limit: { until: number; known: boolean } | undefined): Promise<void> {
    await this.change(data => {
      data[program] = Accounts.withCurrent(data[program]).map(entry => {
        if (entry.id !== id) return entry;
        const { limitedUntil: _until, resetKnown: _known, ...rest } = entry;
        return limit ? { ...rest, limitedUntil: limit.until, resetKnown: limit.known } : rest;
      });
    });
  }
  isLimited(entry: AccountEntry): boolean { return (entry.limitedUntil ?? 0) > this.now(); }

  /**
   * Runs `attempt` with the first account that is not at its limit, and with the next when it reports one (UsageLimited) or cannot
   * be used (AccountUnavailable). With a single account it is always tried. `only` keeps a run to the accounts it started with.
   */
  async run<T>(program: AccountProgram, attempt: (account: { id: string; env: NodeJS.ProcessEnv }) => Promise<T>, only?: ReadonlySet<string>): Promise<T> {
    const listed = (await this.usable(program)).filter(entry => !only || only.has(entry.id));
    const candidates = listed.length === 1 ? listed : listed.filter(entry => !this.isLimited(entry));
    let unavailable: AccountUnavailable | undefined;
    for (const entry of candidates) {
      try {
        const value = await attempt({ id: entry.id, env: this.environment(program, entry.id) });
        if (entry.limitedUntil) await this.mark(program, entry.id, undefined);
        return value;
      } catch (error) {
        if (error instanceof AccountUnavailable) { unavailable = error; continue; }
        if (!(error instanceof UsageLimited)) throw error;
        const known = !!error.resetsAt && error.resetsAt > this.now();
        await this.mark(program, entry.id, { until: known ? error.resetsAt! : this.now() + UNKNOWN_RESET_MS, known });
      }
    }
    const limited = (await this.usable(program)).filter(entry => listed.some(one => one.id === entry.id) && this.isLimited(entry));
    if (!limited.length && unavailable) throw unavailable.reason;
    const times = limited.filter(entry => entry.resetKnown).map(entry => entry.limitedUntil!);
    throw new AllAccountsLimited(program, listed.length, times.length ? Math.min(...times) : undefined);
  }
}
