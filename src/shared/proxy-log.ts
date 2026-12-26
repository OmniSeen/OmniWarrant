/*
 * The egress proxy's log lines, as the dashboard reads them. The proxy describes them itself
 * (src/harnesses/pentest/engine/docker/egress_proxy.py): every request it refuses, or cannot complete, carries a code
 * that says why. A log written before the codes existed says it in words (and says nothing at all for a host outside
 * the scope), so the code is read from the words when the line has none.
 *
 * The codes are what a person reads on the run page, so a refusal (the scope or an address rule: HTTP 403) is kept
 * apart from a failure of the network (a name that does not resolve, a host that does not answer: HTTP 502).
 */

import { msg } from "./i18n-mark";

export const PROXY_REASON_CODES = ["out_of_scope", "denied", "internal_address", "dns_failed", "upstream"] as const;
export type ProxyReasonCode = (typeof PROXY_REASON_CODES)[number];

export const isProxyReasonCode = (value: unknown): value is ProxyReasonCode =>
  typeof value === "string" && (PROXY_REASON_CODES as readonly string[]).includes(value);

/** The codes of a request the proxy refused (a 403), as opposed to one the network could not complete (a 502). */
export const isProxyRefusal = (code: ProxyReasonCode): boolean => code === "out_of_scope" || code === "denied" || code === "internal_address";

/** What each code says on the run page, which shows it in the page's language. */
export const PROXY_REASON_LABEL: Record<ProxyReasonCode, string> = {
  out_of_scope: msg("outside the scope"),
  denied: msg("the owner excluded it"),
  internal_address: msg("the name resolves to an address it may not reach"),
  dns_failed: msg("the name does not resolve"),
  upstream: msg("the host did not accept the connection"),
};

/** An IPv4 or IPv6 address, with the name of the interface after a % when it has a scope (fe80::1%eth0). Nothing else. */
const ADDRESS = /^[0-9a-fA-F:.]{2,45}(?:%[0-9A-Za-z_.-]{1,16})?$/;

/** An address as the proxy logs it, or undefined: addresses only are shown from the fields that hold one. */
export const proxyAddress = (value: unknown): string | undefined => (typeof value === "string" && ADDRESS.test(value) ? value : undefined);

/**
 * The code a proxy log line carries. A line from before the codes gives the one its decision and its words give: a
 * refusal with no reason is a host outside the scope, one that says "private or reserved address" is an address rule,
 * one that says it was "excluded by the owner" is an exclusion, one that says the name "does not resolve" is a name
 * without an address, and a failed connection is "upstream".
 * undefined for a line that is none of these (an allowed request, a closing line, words this reader does not know).
 */
export function proxyReasonCode(line: Record<string, unknown>): ProxyReasonCode | undefined {
  if (isProxyReasonCode(line.reason_code)) return line.reason_code;
  const decision = typeof line.decision === "string" ? line.decision : "";
  if (decision === "upstream_error") return "upstream";
  if (decision !== "blocked") return undefined;
  const reason = (typeof line.reason === "string" ? line.reason : "").trim().toLowerCase();
  if (!reason) return "out_of_scope";
  if (reason.includes("private or reserved")) return "internal_address";
  if (reason.includes("does not resolve")) return "dns_failed";
  if (reason.includes("excluded by the owner")) return "denied";
  return undefined;
}
