import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  LIBRARY_ID, MAX_LIBRARY_ITEMS, clientInputSchema, clientPatchSchema, normalizeEntries, scopeInputSchema, scopePatchSchema,
  type Client, type ClientRef, type LibraryResponse, type Scope,
} from "../shared/scope-library";
import { atomicJson, isMissing, privateDirectory, readRegular, whileLocked } from "./files";
import { removeBackups, stamp } from "./migrations";

/**
 * Saved clients and scopes (src/shared/scope-library.ts), kept the way pentests are: one JSON file each, under
 * `<data folder>/library/clients/<id>.json` and `<data folder>/library/scopes/<id>.json`, written in one step, numbered by the data
 * version (src/core/migrations.ts) and included in backups (src/core/backup.ts). Nothing here reaches the network, and nothing in the
 * library is read by the engine or the sandbox: a pentest keeps its own copy of what it was set up from.
 */

export type LibraryProblem = "invalid" | "missing" | "conflict" | "limit";
/** A change the library refused, and why. The message is a sentence for the person and holds no file content. */
export class LibraryError extends Error {
  constructor(readonly problem: LibraryProblem, message: string) { super(message); this.name = "LibraryError"; }
}

export interface ScopeLibraryOptions {
  home: string;
  /** The clock; tests set it. */
  now?: () => Date;
  /** Asked before anything is written or deleted: it throws to refuse. The workspace refuses while a backup or a restore works on the data folder. */
  beforeWrite?: () => Promise<void> | void;
}

/** What is read back from a file: loose on purpose, so that a file written by an older build or edited by hand still shows. */
const storedClient = z.object({
  id: z.string().regex(LIBRARY_ID), name: z.string().min(1).max(120), notes: z.string().max(2000).default(""),
  createdAt: z.string().max(40), updatedAt: z.string().max(40),
});
const storedScope = z.object({
  id: z.string().regex(LIBRARY_ID), name: z.string().min(1).max(120), clientId: z.string().regex(LIBRARY_ID).nullable().default(null),
  authorizedBy: z.string().max(200), authorizedOn: z.string().max(10), validUntil: z.string().max(10).nullable().default(null),
  reference: z.string().max(200).default(""), proof: z.string().max(2000).default(""),
  include: z.array(z.string().max(300)).max(100).default([]), exclude: z.array(z.string().max(300)).max(100).default([]),
  notes: z.string().max(2000).default(""), createdAt: z.string().max(40), updatedAt: z.string().max(40),
});

const FILE = /^[a-f0-9-]{36}\.json$/;
const MAX_FILE_BYTES = 256 * 1024;

/** The first thing wrong with what was sent, as a sentence. A message of ours (it ends with a full stop) is said as it is. */
function firstProblem(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "That is not a valid entry.";
  const field = issue.path.join(".");
  return field && !issue.message.endsWith(".") ? `${field}: ${issue.message}` : issue.message;
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new LibraryError("invalid", firstProblem(parsed.error));
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class ScopeLibrary {
  private readonly home: string;
  private readonly directory: string;
  private readonly clientsDirectory: string;
  private readonly scopesDirectory: string;
  private readonly now: () => Date;
  private readonly beforeWrite: () => Promise<void> | void;

  constructor(options: ScopeLibraryOptions) {
    this.home = options.home;
    this.directory = join(options.home, "library");
    this.clientsDirectory = join(this.directory, "clients");
    this.scopesDirectory = join(this.directory, "scopes");
    this.now = options.now ?? (() => new Date());
    this.beforeWrite = options.beforeWrite ?? (() => {});
  }

  /**
   * Runs a change while holding the library's lock. A change reads the list, checks it (a name used once, a limit) and then writes, so
   * two that arrive together (two requests, or the dashboard and another process) must take turns, or both pass the check and a name
   * is saved twice. A second change waits its turn; a lock that is never let go fails as every other lock does.
   */
  private async locked<T>(work: () => Promise<T>): Promise<T> {
    await privateDirectory(this.home);
    return whileLocked(join(this.home, "library.lock"), work);
  }

  private fileOf(kind: "client" | "scope", id: string): string {
    // An id names a file: only the shape a UUID has gets that far, so nothing can point outside the folder.
    if (!LIBRARY_ID.test(id)) throw new LibraryError("missing", kind === "client" ? "That client was not found." : "That scope was not found.");
    return join(kind === "client" ? this.clientsDirectory : this.scopesDirectory, `${id}.json`);
  }

  private async readAll<T extends { id: string }>(directory: string, schema: z.ZodType<T>): Promise<T[]> {
    let names: string[];
    try { names = (await readdir(directory)).filter(name => FILE.test(name)); }
    catch (error) { if (isMissing(error)) return []; throw error; }
    const read = await Promise.all(names.map(async (name): Promise<T | undefined> => {
      try {
        const parsed = schema.safeParse(JSON.parse(await readRegular(join(directory, name), MAX_FILE_BYTES)));
        // A file is the item its own name says it is: a copy under another name is not read twice.
        return parsed.success && `${parsed.data.id}.json` === name ? parsed.data : undefined;
      } catch { return undefined; }
    }));
    const found: T[] = [];
    for (const item of read) if (item) found.push(item);
    return found;
  }

  /** Every client, by name. A file that cannot be read is left out, not an error: the rest of the library stays usable. */
  async clients(): Promise<Client[]> {
    return (await this.readAll<Client>(this.clientsDirectory, storedClient)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  async scopes(): Promise<Scope[]> {
    return (await this.readAll<Scope>(this.scopesDirectory, storedScope)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  async list(): Promise<LibraryResponse> {
    const [clients, scopes] = await Promise.all([this.clients(), this.scopes()]);
    return { clients, scopes };
  }

  async getClient(id: string): Promise<Client> {
    const found = (await this.clients()).find(client => client.id === id);
    if (!found || !LIBRARY_ID.test(id)) throw new LibraryError("missing", "That client was not found.");
    return found;
  }
  async getScope(id: string): Promise<Scope> {
    const found = (await this.scopes()).find(scope => scope.id === id);
    if (!found || !LIBRARY_ID.test(id)) throw new LibraryError("missing", "That scope was not found.");
    return found;
  }

  /* ── Clients ── */

  async createClient(input: unknown): Promise<Client> {
    const valid = parse(clientInputSchema, input);
    return this.locked(async () => {
      const existing = await this.clients();
      if (existing.length >= MAX_LIBRARY_ITEMS) throw new LibraryError("limit", `The library holds at most ${MAX_LIBRARY_ITEMS} clients. Delete one you no longer need first.`);
      if (existing.some(client => same(client.name, valid.name))) throw new LibraryError("conflict", `There is already a client named "${valid.name}".`);
      const at = this.now().toISOString();
      const client: Client = { id: crypto.randomUUID(), name: valid.name, notes: valid.notes, createdAt: at, updatedAt: at };
      await this.write("client", client);
      return client;
    });
  }

  async updateClient(id: string, patch: unknown): Promise<Client> {
    const changes = parse(clientPatchSchema, patch);
    return this.locked(async () => {
      const current = await this.getClient(id);
      const valid = parse(clientInputSchema, { name: changes.name ?? current.name, notes: changes.notes ?? current.notes });
      if ((await this.clients()).some(client => client.id !== id && same(client.name, valid.name))) throw new LibraryError("conflict", `There is already a client named "${valid.name}".`);
      const next: Client = { ...current, name: valid.name, notes: valid.notes, updatedAt: this.now().toISOString() };
      await this.write("client", next);
      return next;
    });
  }

  /** Refused while scopes still belong to the client: nothing is deleted behind the person's back. Pentests keep the name they were given. */
  async removeClient(id: string): Promise<void> {
    await this.locked(async () => {
      await this.getClient(id);
      const owned = (await this.scopes()).filter(scope => scope.clientId === id).length;
      if (owned) throw new LibraryError("conflict", `This client still has ${owned} saved ${owned === 1 ? "scope" : "scopes"}. Delete ${owned === 1 ? "it" : "them"}, or move ${owned === 1 ? "it" : "them"} to another client, then delete the client.`);
      await this.erase("client", id);
    });
  }

  /* ── Scopes ── */

  async createScope(input: unknown): Promise<Scope> {
    const valid = parse(scopeInputSchema, input);
    return this.locked(async () => {
      const existing = await this.scopes();
      if (existing.length >= MAX_LIBRARY_ITEMS) throw new LibraryError("limit", `The library holds at most ${MAX_LIBRARY_ITEMS} scopes. Delete one you no longer need first.`);
      await this.checkPlace(valid, existing);
      const at = this.now().toISOString();
      const scope: Scope = { ...this.normalized(valid), id: crypto.randomUUID(), createdAt: at, updatedAt: at };
      await this.write("scope", scope);
      return scope;
    });
  }

  async updateScope(id: string, patch: unknown): Promise<Scope> {
    const changes = parse(scopePatchSchema, patch);
    return this.locked(async () => {
      const current = await this.getScope(id);
      const { id: _id, createdAt, updatedAt: _updatedAt, ...kept } = current;
      // What the patch leaves out stays as it is, and the result is checked as a whole, as a new scope is.
      const valid = parse(scopeInputSchema, { ...kept, ...changes });
      await this.checkPlace(valid, (await this.scopes()).filter(scope => scope.id !== id));
      const next: Scope = { ...this.normalized(valid), id, createdAt, updatedAt: this.now().toISOString() };
      await this.write("scope", next);
      return next;
    });
  }

  async removeScope(id: string): Promise<void> {
    await this.locked(async () => {
      await this.getScope(id);
      await this.erase("scope", id);
    });
  }

  /** The client has to exist, and a name is used once among the scopes of one client (or among those with none). */
  private async checkPlace(valid: z.output<typeof scopeInputSchema>, others: readonly Scope[]): Promise<void> {
    if (valid.clientId !== null && !(await this.clients()).some(client => client.id === valid.clientId)) throw new LibraryError("invalid", "That client no longer exists. Choose another, or none.");
    if (others.some(scope => scope.clientId === valid.clientId && same(scope.name, valid.name))) {
      throw new LibraryError("conflict", `There is already a scope named "${valid.name}"${valid.clientId === null ? " with no client" : " for this client"}.`);
    }
  }

  private normalized(valid: z.output<typeof scopeInputSchema>): Omit<Scope, "id" | "createdAt" | "updatedAt"> {
    return {
      name: valid.name, clientId: valid.clientId, authorizedBy: valid.authorizedBy, authorizedOn: valid.authorizedOn, validUntil: valid.validUntil,
      reference: valid.reference, proof: valid.proof, include: normalizeEntries(valid.include), exclude: normalizeEntries(valid.exclude), notes: valid.notes,
    };
  }

  /* ── What a pentest is set up from ── */

  /**
   * The client and the saved scope a new pentest names, by id. The names come from the library, never from the request, so what a pentest
   * records about them is what the library held. A scope that belongs to a client brings that client; naming another one is refused.
   */
  async resolve(refs: { clientId?: string | null | undefined; scopeId?: string | null | undefined }): Promise<{ client?: ClientRef; scope?: Scope }> {
    const scope = refs.scopeId ? await this.getScope(refs.scopeId) : undefined;
    if (scope && refs.clientId && scope.clientId !== null && scope.clientId !== refs.clientId) {
      throw new LibraryError("invalid", `The saved scope "${scope.name}" belongs to another client, so it can't be used for this one.`);
    }
    const clientId = scope?.clientId ?? refs.clientId ?? undefined;
    const client = clientId ? await this.getClient(clientId) : undefined;
    return { ...(client ? { client: { id: client.id, name: client.name } } : {}), ...(scope ? { scope } : {}) };
  }

  /** The client alone, as a pentest keeps it: for changing the client of a pentest that exists. */
  async clientRef(id: string): Promise<ClientRef> {
    const client = await this.getClient(id);
    return { id: client.id, name: client.name };
  }

  /* ── Files ── */

  private async write(kind: "client" | "scope", item: Client | Scope): Promise<void> {
    await this.beforeWrite();
    await privateDirectory(this.directory);
    await privateDirectory(kind === "client" ? this.clientsDirectory : this.scopesDirectory);
    await atomicJson(this.fileOf(kind, item.id), stamp(item), { durable: true });
  }

  private async erase(kind: "client" | "scope", id: string): Promise<void> {
    await this.beforeWrite();
    const path = this.fileOf(kind, id);
    try { await unlink(path); } catch (error) { if (!isMissing(error)) throw error; }
    // The copies a data update kept beside it go too: what the person deleted must not live on in them.
    await removeBackups(path);
  }
}

