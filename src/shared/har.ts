/*
 * What the dashboard and the server agree on for the HAR export of a run: the file's name, the address that serves it, the words
 * that stand for "unknown" and "hidden", and how much one file holds. The file itself is built by src/harnesses/pentest/har.ts.
 *
 * A HAR (HTTP Archive, version 1.2) is the format that Burp, Caido, ZAP and the developer tools of a browser read. Here it is made
 * from exchanges.jsonl, the file the egress proxy writes for each run (one line for each request and the answer to it, plain HTTP
 * and the HTTPS that the run could read), so a client can open the test in the tools it already uses. Nothing here sends anything.
 */

/** HAR 1.2, the only version this app writes. */
export const HAR_VERSION = "1.2";

/** A value the proxy did not measure (a size, a split of the time): the HAR format says -1 for it. */
export const HAR_UNKNOWN = -1;

/** What takes the place of a hidden credential, the same words as everywhere else OmniWarrant hides one (redaction.ts, the proxy). */
export const HAR_MASK = "[redacted]";

/**
 * How much one file holds. A run can record far more than a tool opens comfortably (the proxy's own limit is 256 MB of lines), so a file
 * stops at the first exchanges that fit, and says how many were left out (`_truncated`, `_truncatedReason` and `_totalMatched` in `log`).
 */
export const HAR_MAX_ENTRIES = 10_000;
export const HAR_MAX_BYTES = 64 * 1024 * 1024;

/** Why a file holds fewer exchanges than the run recorded. */
export type HarTruncation = "max_entries" | "max_bytes";

/** The file the browser saves. The first eight characters of the run's identifier tell two runs apart, as the report's name does. */
export function harFileName(runId: string): string {
  return `omniwarrant-run-${runId.replace(/[^A-Za-z0-9-]/g, "").slice(0, 8) || "export"}.har`;
}

/** The address that serves a run's HAR. `includeCredentials` is the box "Include credentials"; it is off unless the person ticked it. */
export function harPath(engagementId: string, runId: string, includeCredentials: boolean): string {
  return `/api/pentests/${encodeURIComponent(engagementId)}/runs/${encodeURIComponent(runId)}/har${includeCredentials ? "?credentials=1" : ""}`;
}
