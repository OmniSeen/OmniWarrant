import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HAR_MAX_BYTES, HAR_MAX_ENTRIES, harPath } from "../src/shared/har";
import type { PentestTraffic } from "../src/shared/pentest";
import {
  BINARY_NOTE, CREDENTIALS_LABEL, HAR_BUTTON, HAR_INTRO, LIMITS_NOTE, MARKER_NOTE, SECRET_NOTE, credentialsHint, harExportView,
} from "../web/src/pages/pentests/run-har";

/**
 * What the run's "Export HAR" button and its dialog decide, apart from drawing them. The file is built by the server from the run's exchanges.jsonl
 * (tests/harnesses/pentest/har.test.ts); the screen only says whether it can be had, what it holds, and what the box "Include credentials" does.
 */

const traffic = (capture: PentestTraffic["https_capture"]): PentestTraffic => ({ requests_allowed: 10, requests_blocked_out_of_scope: 0, https_capture: capture });

test("the button is there for a run that recorded exchanges, with how many, and what the file will not hold", () => {
  expect(harExportView({ live: false, traffic: traffic({ mode: "recorded", exchanges: 1204, tunnels: 0 }) })).toEqual({ ready: true, summary: "1,204 exchanges recorded", notes: [] });
  expect(harExportView({ live: false, traffic: traffic({ mode: "recorded", exchanges: 1, tunnels: 1, exchanges_not_written: 1 }) })).toEqual({
    ready: true, summary: "1 exchange recorded",
    notes: ["1 HTTPS connection could not be read and is not in the file.", "1 exchange was not recorded: the log reached its size limit."],
  });
  expect(harExportView({ live: false, traffic: traffic({ mode: "recorded", exchanges: 50, tunnels: 3, exchanges_not_written: 12 }) }).notes).toEqual([
    "3 HTTPS connections could not be read and are not in the file.", "12 exchanges were not recorded: the log reached its size limit.",
  ]);
  // A run that recorded more than one file holds says so before the download.
  expect(harExportView({ live: false, traffic: traffic({ mode: "recorded", exchanges: HAR_MAX_ENTRIES + 1, tunnels: 0 }) })).toEqual({
    ready: true, summary: "10,001 exchanges recorded", notes: ["The file holds the first 10,000 of them."],
  });
  expect(harExportView({ live: false, traffic: traffic({ mode: "recorded", exchanges: HAR_MAX_ENTRIES, tunnels: 0 }) }).notes).toEqual([]);
  // HTTPS was left as a tunnel: what is in the file is the plain HTTP, and the screen says so instead of counting the tunnels.
  expect(harExportView({ live: false, traffic: traffic({ mode: "metadata", exchanges: 7, tunnels: 40, reason: "the sandbox could not install the certificate" }) })).toEqual({
    ready: true, summary: "7 exchanges recorded", notes: ["HTTPS was not recorded in this run, so only plain HTTP is in the file."],
  });
});

test("the button waits for a run that is working, and says why a run has nothing to export", () => {
  expect(harExportView({ live: true, traffic: traffic({ mode: "recorded", exchanges: 5, tunnels: 0 }) })).toMatchObject({ ready: false, reason: "The export is available when the run ends." });
  // A run from before the proxy recorded exchanges, or one whose sandbox has no proxy of its own, has no account of it in its report.
  for (const input of [undefined, { requests_allowed: 3 }, traffic(undefined), traffic({ mode: "other" as never })]) {
    expect(harExportView({ live: false, traffic: input })).toMatchObject({ ready: false, reason: expect.stringContaining("did not record its exchanges") });
  }
  for (const exchanges of [0, undefined, -4, Number.NaN, "5" as never]) {
    expect(harExportView({ live: false, traffic: traffic({ mode: "recorded", exchanges }) })).toMatchObject({ ready: false, reason: "No exchange was recorded in this run." });
  }
});

test("the box says what it does, and says that it cannot bring a secret back", () => {
  expect(CREDENTIALS_LABEL).toBe("Include credentials");
  expect(HAR_BUTTON).toBe("Export HAR");
  expect(credentialsHint(false)).toBe("Authorization, Cookie, Set-Cookie and API-key headers are replaced by [redacted].");
  expect(credentialsHint(true)).toContain("keep what the proxy recorded");
  expect(credentialsHint(true)).toContain("scheme");
  expect(credentialsHint(true)).toContain("names of the cookies");
  expect(credentialsHint(true)).toContain("flags");
  // Whatever the box says, the screen says the same two things: no secret value is in the file, and the traffic marker is.
  expect(SECRET_NOTE).toContain("no session or password is meant to be in the file");
  expect(SECRET_NOTE).toContain("Check it before you share it");
  // The proxy hides credentials in the text of an exchange only: the screen does not say it hides them in every body, and says what becomes of a binary one.
  expect(SECRET_NOTE).toContain("in the text of an exchange");
  expect(BINARY_NOTE).toContain("binary body");
  expect(BINARY_NOTE).toContain("left out of the file");
  expect(BINARY_NOTE).toContain("Ticking the box");
  expect(BINARY_NOTE).toContain("looks like a credential");
  expect(MARKER_NOTE).toContain("X-OmniWarrant-Engagement");
  expect(HAR_INTRO).toContain("Burp, Caido, ZAP");
  expect(HAR_INTRO).toContain("-1");
});

test("the limits the screen quotes are the server's, and the link carries the box only when it is ticked", () => {
  expect(LIMITS_NOTE).toContain(HAR_MAX_ENTRIES.toLocaleString("en-US"));
  expect(LIMITS_NOTE).toContain(`${HAR_MAX_BYTES / (1024 * 1024)} MB`);
  expect(harPath("e-1", "r-1", false)).toBe("/api/pentests/e-1/runs/r-1/har");
  expect(harPath("e-1", "r-1", true)).toBe("/api/pentests/e-1/runs/r-1/har?credentials=1");
});

test("the dialog starts with the box unticked each time it opens, and the button stays disabled until the run can be exported", () => {
  const dialog = readFileSync(resolve(import.meta.dir, "../web/src/pages/pentests/RunHar.tsx"), "utf8");
  expect(dialog).toContain("useState(false)");
  expect(dialog).toContain("if (open) setCredentials(false)");
  expect(dialog).toContain("harPath(engagementId, runId, credentials)");
  expect(dialog).toContain("{BINARY_NOTE}");
  const page = readFileSync(resolve(import.meta.dir, "../web/src/pages/pentests/PentestRunPage.tsx"), "utf8");
  expect(page).toContain("<HarExportDialog open={harOpen && har.ready}");
  expect(page).toContain("disabled={!har.ready}");
});
