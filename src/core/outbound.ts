import { lookup as lookupName } from "node:dns/promises";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { CliRunner } from "../providers/cli-process";
import {
  OutboundRefusedError, hostLabel, hostnameOf, isLoopbackHost, outboundEntrySchema, refusal, summarize,
  type Destination, type NewOutboundEntry, type OutboundEntry, type OutboundPolicy, type OutboundReason, type OutboundTotal,
} from "../shared/outbound";
import { atomicText, isMissing, privateDirectory, readRegular, whileLocked } from "./files";

/**
 * The record of the connections OmniWarrant makes out of this machine, and the gate strict offline mode closes.
 *
 * Every connection OmniWarrant itself makes goes through `fetch` here: the destination is checked against the policy, then one
 * line is written to <home>/outbound.jsonl with the host, why, when, and how many bytes of body went each way. Never a path, a
 * query string, a header, a key or any content. A program OmniWarrant starts and that connects on its own (the Codex and Claude
 * Code command lines, the pentest engine, Docker) cannot be measured: `handOver` checks the policy and records that the work was
 * handed over. A failure to write the record never stops any work.
 *
 * tests/outbound-inventory.test.ts lists every place the code can reach the network, so a connection added outside this gate is
 * noticed.
 */

export type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** The addresses a name has, as this computer's resolver gives them; none when no such name exists. */
export type NameLookup = (host: string) => Promise<string[]>;

/** Asks this computer's own resolver (the one every program here uses) for a name. A name that does not exist has no addresses. */
const systemLookup: NameLookup = async host => {
  try { return [...new Set((await lookupName(host, { all: true, verbatim: true })).map(item => item.address))]; }
  catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA") return [];
    throw error;
  }
};

export interface OutboundOptions {
  home: string;
  /** What decides whether a connection may be made. Read for every connection, so a change in Settings applies at once. */
  policy: () => Promise<OutboundPolicy>;
  /** What connects for real; the runtime's own fetch, looked up at each call, when absent. */
  fetch?: Fetcher;
  /** What looks a name up for real; this computer's resolver when absent. Tests give it a fake, so nothing real is asked. */
  lookup?: NameLookup;
  now?: () => Date;
  /** The record is cut to its newest `keep` lines once it is larger than `maxBytes`. */
  maxBytes?: number;
  keep?: number;
  /** A response whose body nobody has touched this long after its headers arrived is recorded as it is. */
  abandonedMs?: number;
}

/** The record's file, inside the data folder. */
export const OUTBOUND_FILE = "outbound.jsonl";
/**
 * The lock that every writer of the record takes, so that the command line and the dashboard, which share the file, never write while the
 * other one is cutting it (a line written between the cut's reading and its writing would be lost).
 */
export const OUTBOUND_LOCK = "outbound.lock";
/**
 * How long a line waits for the lock before it is written without it. A holder lets go in milliseconds, but a busy machine (a full
 * test run, an antivirus) can take seconds: with 1s the wait ran out under load, the record stopped locking for good and lines could
 * be lost while another process cut the file.
 */
const LOCK_WAIT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;
const KEEP_ENTRIES = 3000;
/** The live check of the practice sites writes a line per address per minute: only its newest ones outlive a cut, so that it never pushes the rest of the record out. */
const KEEP_CHECKS = 200;
/** The most that is read back, a few times what the file is allowed to grow to. */
const MAX_READ_BYTES = 4 * 1024 * 1024;
const RECENT = 100;
const MAX_REDIRECTS = 10;
const ABANDONED_MS = 30_000;
/** Written first in a record that was cut, so the screen can say older connections are gone. */
const TRIMMED = "trimmedAt";

/** The bytes of a request's body, or undefined when they cannot be known without reading it (a stream, form data). */
function bodyBytes(body: RequestInit["body"]): number | undefined {
  if (body === undefined || body === null) return 0;
  if (typeof body === "string") return Buffer.byteLength(body);
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  if (body instanceof URLSearchParams) return Buffer.byteLength(body.toString());
  if (typeof Blob !== "undefined" && body instanceof Blob) return body.size;
  return undefined;
}

/** Where a redirect leads, or undefined when the answer is not one. */
function redirectTarget(response: Response, from: URL): URL | undefined {
  if (![301, 302, 303, 307, 308].includes(response.status)) return undefined;
  const location = response.headers.get("location");
  if (!location) return undefined;
  try { return new URL(location, from); } catch { return undefined; }
}

/** The request that follows a redirect, as fetch makes it: a login does not cross to another origin, a POST may become a GET. */
function redirected(options: RequestInit, status: number, from: URL, to: URL): RequestInit {
  const method = (options.method ?? "GET").toUpperCase();
  const toGet = status === 303 ? method !== "GET" && method !== "HEAD" : (status === 301 || status === 302) && method === "POST";
  const headers = new Headers(options.headers);
  if (toGet) for (const name of ["content-type", "content-length", "content-encoding", "content-language", "content-location"]) headers.delete(name);
  if (from.origin !== to.origin) for (const name of ["authorization", "cookie", "proxy-authorization"]) headers.delete(name);
  const next: RequestInit = { ...options, headers };
  if (toGet) { next.method = "GET"; delete next.body; }
  return next;
}

export class Outbound {
  /** The record's file. */
  readonly path: string;
  private queue: Promise<void> = Promise.resolve();
  private ready?: Promise<void>;
  /** Set when the lock could not be taken once: from then on lines are written without it, as before the lock existed. */
  private unlocked = false;
  private readonly maxBytes: number;
  private readonly keep: number;
  private readonly abandonedMs: number;

  constructor(private readonly options: OutboundOptions) {
    this.path = join(options.home, OUTBOUND_FILE);
    this.maxBytes = options.maxBytes ?? MAX_BYTES;
    this.keep = options.keep ?? KEEP_ENTRIES;
    this.abandonedMs = options.abandonedMs ?? ABANDONED_MS;
  }

  private now(): Date { return (this.options.now ?? (() => new Date()))(); }

  /**
   * A fetch that checks each connection against the policy and records it. Redirects are followed here, one hop at a time, so a
   * host the mode would refuse is never reached by way of one that it allows, and every host reached is on the record.
   * A refused connection throws OutboundRefusedError before anything is sent.
   */
  fetch(reason: OutboundReason, base?: Fetcher): Fetcher {
    return async (input, init = {}) => {
      const send: Fetcher = base ?? this.options.fetch ?? ((url, options) => globalThis.fetch(url, options));
      let url: URL;
      try { url = new URL(typeof input === "string" ? input : input.href); } catch { return send(input, init); }
      // Not an http(s) address: nothing is connected to, and fetch itself decides what to do with it.
      if (!hostnameOf(url)) return send(input, init);
      const follow = init.redirect === undefined || init.redirect === "follow";
      let options: RequestInit = init;
      for (let hop = 0; ; hop++) {
        const name = hostnameOf(url);
        if (!name) throw new TypeError("A redirect led to an address that is not http or https.");
        const host = hostLabel(url);
        const sent = bodyBytes(options.body);
        const entry = {
          at: this.now().toISOString(), host, reason, via: "app" as const,
          ...(isLoopbackHost(name) ? { local: true as const } : {}), ...(sent !== undefined ? { sent } : {}),
        };
        const why = refusal(await this.options.policy(), { host: name, via: "app" });
        if (why) { this.record({ ...entry, outcome: "refused" }); throw new OutboundRefusedError(why, host); }
        let response: Response;
        try { response = await send(hop === 0 ? input : url.href, follow ? { ...options, redirect: "manual" } : options); }
        catch (error) { this.record({ ...entry, outcome: "failed" }); throw error; }
        const next = follow ? redirectTarget(response, url) : undefined;
        if (!next) return this.measured(response, entry);
        await response.body?.cancel().catch(() => {});
        this.record({ ...entry, outcome: "done", status: response.status, received: 0 });
        if (hop >= MAX_REDIRECTS) throw new TypeError("Too many redirects.");
        options = redirected(options, response.status, url, next);
        url = next;
      }
    };
  }

  /**
   * The same response, counted as it is read, and recorded when the body ends, fails or is cancelled. A body nobody ever reads or
   * cancels would leave no line at all, so one that is left alone is recorded as it stands, without a size, after a while.
   */
  private measured(response: Response, entry: Omit<NewOutboundEntry, "outcome">): Response {
    const body = response.body;
    if (!body || response.status === 204 || response.status === 205 || response.status === 304) {
      this.record({ ...entry, outcome: "done", status: response.status, received: 0 });
      return response;
    }
    let received = 0, finished = false, touched = false;
    const abandoned = setTimeout(() => {
      if (finished || touched) return;
      finished = true;
      this.record({ ...entry, outcome: "done", status: response.status });
    }, this.abandonedMs);
    abandoned.unref?.();
    const end = (outcome: "done" | "failed") => {
      clearTimeout(abandoned);
      if (finished) return;
      finished = true;
      this.record({ ...entry, outcome, status: response.status, received });
    };
    const reader = body.getReader();
    const counted = new ReadableStream<Uint8Array>({
      async pull(controller) {
        touched = true;
        try {
          const { done, value } = await reader.read();
          if (done) { end("done"); controller.close(); return; }
          received += value.byteLength;
          controller.enqueue(value);
        } catch (error) { end("failed"); controller.error(error); }
      },
      async cancel(reason) { end("done"); await reader.cancel(reason).catch(() => {}); },
      // Nothing is read ahead: the body is pulled only when the caller reads it, which is how "left alone" is told from "being read".
    }, { highWaterMark: 0 });
    return new Response(counted, { status: response.status, statusText: response.statusText, headers: response.headers });
  }

  /**
   * Checks the policy for work a program will do by itself and writes that it was handed over. The size cannot be measured.
   * Throws OutboundRefusedError, after recording the refusal, when strict offline mode forbids it.
   */
  async handOver(reason: OutboundReason, destination: Destination): Promise<void> {
    await this.decide(reason, destination, "started");
  }

  /** Checks the policy for connections a client is about to make, and records only a refusal; the connections record themselves. */
  async require(reason: OutboundReason, destination: Destination): Promise<void> {
    await this.decide(reason, destination, undefined);
  }

  /**
   * Looks one name up with this computer's resolver: the name leaves this machine, so it is held to the policy and recorded like
   * any other connection. Strict offline mode refuses it before anything is asked (OutboundRefusedError, recorded as refused).
   * The record keeps the name and how it ended, never what it answered. A name with no addresses is an answer, not a failure;
   * any other trouble (a resolver that does not answer) throws after it is recorded as failed.
   */
  async lookup(reason: OutboundReason, host: string): Promise<string[]> {
    const entry = { host, reason, via: "app" as const };
    const why = refusal(await this.options.policy(), { host, via: "app" });
    if (why) { this.record({ ...entry, outcome: "refused" }); throw new OutboundRefusedError(why, host); }
    try {
      const addresses = await (this.options.lookup ?? systemLookup)(host);
      this.record({ ...entry, outcome: "done" });
      return addresses;
    } catch (error) {
      this.record({ ...entry, outcome: "failed" });
      throw error;
    }
  }

  /** Whether the policy lets this connection be made. Nothing is recorded: this is a question, not a connection. */
  async permits(destination: Destination): Promise<boolean> {
    return refusal(await this.options.policy(), destination) === undefined;
  }

  private async decide(reason: OutboundReason, destination: Destination, allowed: "started" | undefined): Promise<void> {
    const why = refusal(await this.options.policy(), destination);
    const entry = {
      host: destination.host, reason, via: destination.via,
      ...(destination.via !== "cli" && destination.via !== "docker" && isLoopbackHost(destination.host) ? { local: true as const } : {}),
    };
    if (why) { this.record({ ...entry, outcome: "refused" }); throw new OutboundRefusedError(why, destination.host); }
    if (allowed) this.record({ ...entry, outcome: allowed });
  }

  /** A command-line runner that checks the policy and records the hand-over before it starts the program. */
  cliRunner(reason: OutboundReason, runner: CliRunner): CliRunner {
    return async request => {
      await this.handOver(reason, { host: request.command, via: "cli", cli: request.command === "codex" ? "codex" : "claude-code" });
      return runner(request);
    };
  }

  /** Writes one line. Queued, so lines never mix and keep their order; a failure to write is dropped, never raised. */
  record(entry: NewOutboundEntry): void {
    const parsed = outboundEntrySchema.safeParse({ ...entry, at: entry.at ?? this.now().toISOString() });
    if (!parsed.success) return;
    this.queue = this.queue.then(() => this.append(parsed.data)).catch(() => {});
  }

  /** Resolves when every line recorded so far is on disk. */
  flush(): Promise<void> { return this.queue; }

  private async append(entry: OutboundEntry): Promise<void> {
    this.ready ??= privateDirectory(this.options.home).catch(error => { this.ready = undefined; throw error; });
    await this.ready;
    await this.exclusive(async () => {
      const handle = await open(this.path, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      let size: number;
      try {
        await handle.write(`${JSON.stringify(entry)}\n`);
        size = (await handle.stat()).size;
      } finally { await handle.close(); }
      if (size > this.maxBytes) await this.trim();
    });
  }

  /**
   * Runs `work` while this process holds the record's lock. When the lock cannot be taken (a holder that never lets go, a folder
   * that refuses it) the work is done without it, and without asking again: a line written is better than a line lost, and the
   * record never stops other work.
   */
  private async exclusive(work: () => Promise<void>): Promise<void> {
    if (this.unlocked) return work();
    let started = false;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        await whileLocked(join(this.options.home, OUTBOUND_LOCK), () => { started = true; return work(); }, { waitMs: Math.max(0, deadline - Date.now()) });
        return;
      } catch (error) {
        if (started) throw error;
        // Windows answers EPERM, EACCES or EBUSY for a moment while a lock file is being removed or scanned: that is not a lock that cannot
        // be taken, and giving up on it would write without the lock for good.
        if (["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "") && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 20));
          continue;
        }
        this.unlocked = true;
        await work();
        return;
      }
    }
  }

  /**
   * Keeps the newest lines, so the file stays small. The first line then says older connections were dropped. Written to a temporary
   * file and moved over the record, so that a program that stops half way leaves the old record, never an empty one.
   */
  private async trim(): Promise<void> {
    const lines = (await readRegular(this.path, MAX_READ_BYTES)).split("\n").filter(line => line.trim() && !line.startsWith(`{"${TRIMMED}"`));
    let checks = 0;
    const kept = lines.reverse().filter(line => !line.includes('"reason":"practice-check"') || ++checks <= KEEP_CHECKS).reverse();
    const text = `${JSON.stringify({ [TRIMMED]: this.now().toISOString() })}\n${kept.slice(-this.keep).join("\n")}\n`;
    // Only ever a regular file of ours: a link something put there is refused, never written through.
    await atomicText(this.path, text);
  }

  /** What the record holds: the connections summed per destination, the newest ones, and whether older ones were dropped. */
  async log(): Promise<{ totals: OutboundTotal[]; recent: OutboundEntry[]; trimmed: boolean; problem?: string }> {
    await this.flush();
    let text: string;
    try { text = await readRegular(this.path, MAX_READ_BYTES); }
    catch (error) {
      if (isMissing(error)) return { totals: [], recent: [], trimmed: false };
      return { totals: [], recent: [], trimmed: false, problem: "The record of connections could not be read." };
    }
    const entries: OutboundEntry[] = [];
    let trimmed = false;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let value: unknown;
      try { value = JSON.parse(line); } catch { continue; }
      if (value && typeof value === "object" && TRIMMED in value) { trimmed = true; continue; }
      const parsed = outboundEntrySchema.safeParse(value);
      if (parsed.success) entries.push(parsed.data);
    }
    return { totals: summarize(entries), recent: entries.slice(-RECENT).reverse(), trimmed };
  }
}
