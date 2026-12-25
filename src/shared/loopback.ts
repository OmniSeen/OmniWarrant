/**
 * Which host names mean this machine. A module of its own, so that the address rules of a custom endpoint (providers.ts) and the
 * outbound policy (outbound.ts, which reads providers.ts) can share one answer without importing each other.
 */

/** A host as the policy compares it: lower case, without brackets or a trailing dot. */
export const normalizeHost = (host: string): string => host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");

/** This machine: nothing sent here leaves it. Only the names that always mean it; a ".localhost" name is left to the resolver. */
export function isLoopbackHost(host: string): boolean {
  const name = normalizeHost(host);
  return name === "localhost" || name === "::1" || /^127(?:\.\d{1,3}){3}$/.test(name)
    || /^::ffff:(?:127(?:\.\d{1,3}){3}|7f[0-9a-f]{2}:[0-9a-f]{1,4})$/.test(name);
}
