import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { atomicJson, dataHome, isMissing, privateDirectory, regularDirectory, whileLocked } from "./files";
import { isSealed, openVault, type Vault } from "./secrets";
import { aadCredential } from "./secrets-files";
import { LEGACY_CUSTOM_ID } from "../shared/providers";

export const credentialProviders = ["openai", "anthropic", "morph"] as const;
/** A key slot: one of the fixed API providers, or `custom:<endpoint id>`. */
export type CredentialProvider = typeof credentialProviders[number] | `custom:${string}`;
/** Saved keys, keyed by slot. Custom endpoints appear as `custom:<id>`. */
export type ApiCredentials = { openai?: string; anthropic?: string; morph?: string } & Record<string, string | undefined>;
/** The environment variable that overrides each saved key. Custom endpoints have none. */
export const credentialVariables: Record<string, string> = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", morph: "MORPH_API_KEY" };
/** The GitHub connection's tokens (src/core/github.ts): saved like provider keys, and never handed to a model provider. */
const GITHUB_SLOTS: readonly string[] = ["github", "github-refresh"];
/** What the tools keep: the mailbox and callback settings (src/core/receivers.ts), the optional NVD key (src/core/intel.ts) and each MCP server's secrets (src/core/mcp/registry.ts). Never handed to a model provider. */
export type ToolSlot = "nvd" | "mailbox" | "callback" | `mcp:${string}`;
const toolSlot = (key: string) => key === "nvd" || key === "mailbox" || key === "callback" || /^mcp:[a-f0-9-]{36}$/.test(key);
const slotName = (key: string) => (credentialProviders as readonly string[]).includes(key) || GITHUB_SLOTS.includes(key) || toolSlot(key) || /^custom:[a-f0-9-]{36}$/.test(key);
const slotSchema = z.string().refine(slotName, "Unknown credential slot.");
const keySchema = z.string().trim().min(1).max(8192).regex(/^[^\s\u0000-\u001f\u007f]+$/);
/** What is in the file: a key, or the same key sealed (src/core/secrets.ts), which is longer. */
const storedSchema = z.record(z.string(), z.string().max(16_384));
const invalid = () => new Error("Saved credentials file is invalid. Reconfigure your API connections.");
const legacySlot = `custom:${LEGACY_CUSTOM_ID}`;

/** The file as it is stored: each slot's key, readable or sealed. A missing file is an empty one. */
async function readStored(directory: string): Promise<Record<string, string>> {
  try {
    await regularDirectory(directory);
    const file = await open(join(directory, "credentials.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error("Saved credentials must be a regular file.");
      if (process.platform !== "win32" && (info.mode & 0o077) !== 0) throw new Error("Saved credentials must have owner-only permissions (chmod 600).");
      if (info.size > 64_000) throw invalid();
      const text = await file.readFile("utf8");
      try { return storedSchema.parse(JSON.parse(text)); }
      catch { throw invalid(); }
    } finally { await file.close(); }
  } catch (error) { if (isMissing(error)) return {}; throw error; }
}

/**
 * For internal provider setup only. Never put this result in an API response, report, or log.
 *
 * A key that is sealed and cannot be opened (the key to it is missing or is not the right one) is not returned, as if it
 * were not saved: `omniwarrant secrets` and Settings say that it is there and why it cannot be read, and saving or removing
 * a key leaves it as it is.
 */
export async function readCredentials(home?: string): Promise<ApiCredentials> {
  return Object.fromEntries(Object.entries(await readSlots(home)).filter(([slot]) => !GITHUB_SLOTS.includes(slot) && !toolSlot(slot)));
}

/** For the tool that owns the slot only. Never put this result in an API response, report, or log. */
export async function readToolSecret(home: string | undefined, slot: ToolSlot): Promise<string | undefined> {
  return (await readSlots(home))[slot];
}

/** A secret of a tool: any text, kept as one token so the file's rules for keys hold for it too. */
export async function saveToolSecret(home: string | undefined, slot: ToolSlot, value: string): Promise<void> {
  if (!toolSlot(slot)) throw new Error("Unknown credential slot.");
  const parsed = keySchema.safeParse(value);
  if (!parsed.success) throw new Error("That secret is empty, too long, or holds spaces or control characters.");
  await rewrite(home, (kept, vault) => {
    if (vault.on) for (const [name, saved] of Object.entries(kept)) if (!isSealed(saved)) kept[name] = vault.seal(aadCredential(name), saved);
    kept[slot] = vault.seal(aadCredential(slot), parsed.data);
  });
}

export async function removeToolSecret(home: string | undefined, slot: ToolSlot): Promise<void> {
  if (!toolSlot(slot)) throw new Error("Unknown credential slot.");
  await rewrite(home, kept => { delete kept[slot]; });
}

async function readSlots(home?: string): Promise<Record<string, string>> {
  const directory = dataHome(home);
  const stored = await readStored(directory);
  if (!Object.keys(stored).length) return {};
  const vault = await openVault(directory);
  const all: Record<string, string> = {};
  for (const [slot, value] of Object.entries(stored)) {
    // Keep only recognised slots; an orphaned key is dropped, not fatal.
    if (!slotName(slot) && slot !== "custom") continue;
    const plain = vault.tryOpen(aadCredential(slot), value);
    if (plain === undefined) continue;
    const checked = keySchema.safeParse(plain);
    if (!checked.success) throw invalid();
    all[slot] = checked.data;
  }
  // The key of the early single custom endpoint moves to that endpoint's slot.
  if (all.custom && !all[legacySlot]) all[legacySlot] = all.custom;
  return Object.fromEntries(Object.entries(all).filter(([key]) => slotName(key)));
}

/** A nonempty environment key wins without mutating either source. */
export function effectiveCredentials(saved: ApiCredentials = {}, env: NodeJS.ProcessEnv = process.env): ApiCredentials {
  return {
    ...saved,
    openai: env.OPENAI_API_KEY?.trim() || saved.openai,
    anthropic: env.ANTHROPIC_API_KEY?.trim() || saved.anthropic,
    morph: env.MORPH_API_KEY?.trim() || saved.morph,
  };
}

/** The slots as they are stored, ready to change: orphans dropped, the early custom key moved. A key that cannot be opened is carried over untouched. */
function carryOver(stored: Record<string, string>, vault: Vault): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [slot, value] of Object.entries(stored)) if (slotName(slot) || slot === "custom") kept[slot] = value;
  if (kept.custom !== undefined) {
    if (kept[legacySlot] === undefined) {
      const plain = vault.tryOpen(aadCredential("custom"), kept.custom);
      if (plain !== undefined) kept[legacySlot] = isSealed(kept.custom) ? vault.sealAlways(aadCredential(legacySlot), plain) : vault.seal(aadCredential(legacySlot), plain);
    }
    if (kept[legacySlot] !== undefined) delete kept.custom;
  }
  return kept;
}

async function rewrite(home: string | undefined, change: (kept: Record<string, string>, vault: Vault) => void): Promise<void> {
  const directory = dataHome(home);
  await privateDirectory(directory);
  // Saves that arrive together take turns, and each reads the file inside the lock, so none of them loses another's key.
  await whileLocked(join(directory, "credentials.lock"), async () => {
    // Read inside the lock, so the marker and the key are the ones in force while this writes.
    const stored = await readStored(directory);
    const vault = await openVault(directory);
    const kept = carryOver(stored, vault);
    change(kept, vault);
    await atomicJson(join(directory, "credentials.json"), kept, { durable: true });
  });
}

export async function saveCredential(home: string | undefined, provider: CredentialProvider, key: string): Promise<void> {
  slotSchema.parse(provider);
  const parsed = keySchema.safeParse(key);
  if (!parsed.success) throw new Error("Enter a nonempty API key without whitespace or control characters.");
  await rewrite(home, (kept, vault) => {
    // With encryption on, a key saved earlier as readable text is sealed now, as is the new one; without the key this refuses.
    if (vault.on) for (const [slot, value] of Object.entries(kept)) if (!isSealed(value)) kept[slot] = vault.seal(aadCredential(slot), value);
    if (provider === legacySlot) delete kept.custom;
    kept[provider] = vault.seal(aadCredential(provider), parsed.data);
  });
}

export interface GitHubTokens { access?: string; refresh?: string }

/** For src/core/github.ts only. Never put this result in an API response, report, or log. */
export async function readGitHubTokens(home?: string): Promise<GitHubTokens> {
  const slots = await readSlots(home);
  return { ...(slots.github ? { access: slots.github } : {}), ...(slots["github-refresh"] ? { refresh: slots["github-refresh"] } : {}) };
}

/** Replaces what was saved: a connection without a refresh token keeps none from an earlier one. */
export async function saveGitHubTokens(home: string | undefined, tokens: { access: string; refresh?: string }): Promise<void> {
  const access = keySchema.parse(tokens.access), refresh = tokens.refresh === undefined ? undefined : keySchema.parse(tokens.refresh);
  await rewrite(home, (kept, vault) => {
    kept.github = vault.seal(aadCredential("github"), access);
    if (refresh) kept["github-refresh"] = vault.seal(aadCredential("github-refresh"), refresh);
    else delete kept["github-refresh"];
  });
}

export async function removeGitHubTokens(home?: string): Promise<void> {
  await rewrite(home, kept => { for (const slot of GITHUB_SLOTS) delete kept[slot]; });
}

export async function removeCredential(home: string | undefined, provider: CredentialProvider): Promise<void> {
  slotSchema.parse(provider);
  await rewrite(home, kept => {
    delete kept[provider];
    if (provider === legacySlot) delete kept.custom;
  });
}
