import { createHash } from "node:crypto";
import type { FindingRecord } from "../src/shared/contracts";
import type { PentestExchangeDetail, PentestLinkedExchange } from "../src/shared/exchanges";
import type { PentestFindingRecord } from "../src/shared/pentest";

/** Findings as the dashboard lists them, for the tests of what an export holds. Nothing here reads a file or starts anything. */

export const SCAN_ID = "1766400000000-abc123";
export const PENTEST_ID = "0b8f3c1e-5d2a-4f6b-9a3e-7c1d2e4f5a6b";
export const RUN_ID = "9a8b7c6d-1111-4222-8333-444455556666";
export const ROOT = "/home/ana/projects/shop";

/** What a person would write by hand in a project: a hard-coded secret in the quoted code, and a token in a URL. */
export const BEARER = "abcdefghijklmnopqrstuvwxyz012345";
export const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWJ5dGVzLWhlcmU";
export const QUERY_TOKEN = "tok-in-the-query";
export const LINK_PASSWORD = "pw-in-the-link";

export function codeFinding(over: Partial<FindingRecord> = {}): FindingRecord {
  const id = over.id ?? "f1";
  return {
    key: `${SCAN_ID}:${id}`, id, scanId: SCAN_ID, project: "shop", root: ROOT,
    title: "Orders are read without checking their owner", severity: "high", cwe: "CWE-639", file: "src/orders.ts", line: 12, endLine: 14,
    summary: "The order is loaded by id alone.", evidence: "const order = await db.orders.find(req.params.id);\nreturn order;",
    dataFlow: "req.params.id reaches db.orders.find.", impact: "Any signed-in user reads any order.", remediation: "Filter by the signed-in user.",
    validation: "validated", validationReason: "Advocate: validated. Validator: validated. Judge: validated.",
    status: "open", note: "", updatedAt: "",
    ...over,
  };
}

export function pentestFinding(over: Partial<PentestFindingRecord> = {}): PentestFindingRecord {
  const id = over.id ?? "F001";
  return {
    key: `${PENTEST_ID}:${RUN_ID}:${id}`, source: "pentest", engagementId: PENTEST_ID, engagementName: "Staging shop", runId: RUN_ID, targetUrl: "https://staging.example.com",
    id, title: "Any user can read another user's invoices", vulnerability_class: "idor", endpoint: "GET /api/invoices/2",
    steps: "1. Sign in as user A\n2. Request invoice 2", request_evidence: "GET /api/invoices/2 HTTP/1.1\nHost: staging.example.com\nAuthorization: Bearer [redacted]",
    response_evidence: 'HTTP/1.1 200 OK\nContent-Type: application/json\n\n{"owner": "user b"}', impact: "Reads another user's invoice", confidence: "high",
    validation: "validated", validation_reason: "Replayed and saw user b's invoice", severity: "critical", cwe: "CWE-639", validator_evidence: "curl -s https://staging.example.com/api/invoices/2",
    remediation: "Check ownership",
    poc: { status: "proven", seconds: 1.5, script: "#!/bin/sh\ncurl -s \"$T/api/invoices/2\"", output: "user b\nPOC-CONFIRMED", control_output: "403" },
    status: "open", note: "", foundAt: "2026-12-20T12:10:00.000Z",
    ...over,
  };
}

/** A proof of concept a model wrote from the source: text, never run. */
export const writtenPoc = { status: "written" as const, language: "bash" as const, script: "curl -s http://localhost:3000/orders/1", prerequisites: "Sign in as user A", expected: "User B's order" };

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export const REQUEST = "GET /api/invoices/2 HTTP/1.1\r\nHost: staging.example.com\r\nAuthorization: Bearer [redacted]\r\n\r\n";
export const RESPONSE = 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"owner": "user b"}';

/** An exchange a run kept, as the pentests read it back (masked): its two messages and the SHA-256 the engine recorded of each. */
export function exchangeDetail(id: string, over: { request?: string; response?: string; verified?: boolean } = {}): PentestExchangeDetail {
  const request = over.request ?? REQUEST, response = over.response ?? RESPONSE;
  const message = (text: string) => ({ text, sha256: sha256(text), bytes: Buffer.byteLength(text), bodyBytes: 0, truncated: false, masked: 0, notes: [] });
  return {
    id, at: "2026-12-20T12:05:00.000Z", run: "attack", method: "GET", host: "staging.example.com", path: "/api/invoices/2", url: "http://staging.example.com/api/invoices/2",
    status: 200, contentType: "application/json", requestBytes: 0, responseBytes: 20, identity: "Bearer", identityKind: "unknown", verified: over.verified ?? true,
    links: [], request: message(request), response: message(response), problems: over.verified === false ? ["request.http is not what was recorded (its SHA-256 or its size differs)"] : [], curl: "curl http://staging.example.com/api/invoices/2",
  };
}

/** The link a finding carries for an exchange. */
export const linkTo = (exchange: string, role: PentestLinkedExchange["role"] = "proof"): PentestLinkedExchange => ({
  exchange, role, run: "attack", method: "GET", url: "http://staging.example.com/api/invoices/2", status: 200, request_sha256: sha256(REQUEST), response_sha256: sha256(RESPONSE),
});

/** A reader for the CSV files an export writes (RFC 4180: quoted fields, doubled quotes, line breaks inside quotes), so that tests read back what was written. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  for (let at = 0; at < body.length; at++) {
    const char = body[at]!;
    if (quoted) {
      if (char === '"') { if (body[at + 1] === '"') { field += '"'; at++; } else quoted = false; }
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\r" && body[at + 1] === "\n") { row.push(field); rows.push(row); row = []; field = ""; at++; }
    else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}
