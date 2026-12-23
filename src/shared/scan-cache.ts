import type { Report } from "./contracts";

/**
 * What a scan's model provider served from its prompt cache instead of reading again. The scan counts it as it goes
 * (`execution.cached`, from the provider's own usage report); the scan's detail and `omniwarrant show` say it in words.
 * Claude's cache is the one the scan asks for (`src/providers/anthropic-cache.ts`); OpenAI caches long prompts by
 * itself, and the command-line providers report what they read.
 */
export interface CacheReads {
  /** Input tokens read from the cache. They are part of the scan's input, not on top of it. */
  tokens: number;
  /** The part of the scan's input that was, from 0 to 1. Absent when no input was counted. */
  share?: number;
}

/**
 * The count to show for a scan, or nothing where a number would mislead. A scan saved before its execution was recorded
 * has no count. Claude always reports what it read from its cache, so for Claude a zero is an answer (nothing was
 * cached); for a provider that may simply not report it, a zero says nothing and is left out.
 */
export function cacheReads(scan: Pick<Report, "provider" | "usage" | "execution">): CacheReads | undefined {
  const tokens = scan.execution?.cached;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return undefined;
  if (tokens === 0 && scan.provider !== "anthropic") return undefined;
  const input = scan.usage.input;
  return { tokens, ...(input > 0 ? { share: Math.min(1, tokens / input) } : {}) };
}

/** A share of the input as a whole percentage; under one percent it says so. */
export const cacheShare = (share: number): string => share > 0 && share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`;

/** The sentence that explains the count, for its tooltip. */
export function cacheReadsNote(reads: CacheReads): string {
  if (reads.tokens === 0) return "The provider read none of this scan's input from its prompt cache. A prompt shorter than the model's minimum is not cached, and a cache entry lasts five minutes.";
  const share = reads.share === undefined ? "" : `, ${cacheShare(reads.share)} of this scan's input`;
  return `Input tokens the provider read from its prompt cache instead of processing again${share}. Cached input is cheaper than input that is processed again.`;
}
