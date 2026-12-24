import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PentestFindingRecord } from "../../src/shared/pentest";
import { PentestFindingDetail } from "../../web/src/components/PentestFindingDetail";

/**
 * A pentest finding's page, drawn whole: the trust section, the Formatted / Raw switch on the Request and the Response, and everything
 * that was there before them (Copy, Copy for Agent, the proof of concept with its control run, the validator's evidence).
 */

const HTTP_REQUEST = "GET /api/orders/41 HTTP/1.1\nHost: shop.example\nAuthorization: Bearer [redacted]";
const HTTP_RESPONSE = "HTTP/1.1 200 OK\nContent-Type: application/json\n\n{\"id\":41,\"owner\":\"alice\"}";

function record(overrides: Record<string, unknown> = {}): PentestFindingRecord {
  return {
    id: "F-1", title: "Order ids can be read by any user", vulnerability_class: "IDOR", endpoint: "GET /api/orders/{id}",
    steps: "1. Sign in as Bob.\n2. Request Alice's order.", request_evidence: HTTP_REQUEST, response_evidence: HTTP_RESPONSE,
    impact: "Any user reads any order.", confidence: "high", validation: "validated",
    validation_reason: "I signed in as Bob and read Alice's order.",
    severity: "high", cwe: "CWE-639", validator_evidence: "# replay\ncurl -s https://shop.example/api/orders/41", remediation: "Check ownership.",
    poc: { status: "proven", reason: "the script showed the effect and its control run did not", script: "#!/bin/sh\ncurl x", output: "EFFECT", control_output: "NO EFFECT", attack_result: "effect", control_result: "no-effect" },
    key: "e1:r1:F-1", source: "pentest", engagementId: "e1", engagementName: "Staging shop", runId: "r1", targetUrl: "https://shop.example",
    status: "open", note: "", foundAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as unknown as PentestFindingRecord;
}

const page = (item: PentestFindingRecord) => renderToStaticMarkup(createElement(PentestFindingDetail, { finding: item, onSaved: async () => {} }));
const at = (html: string, text: string) => html.indexOf(text);
/** The words on the page: once the highlighter has loaded (another test may load it first), code is wrapped in token spans. */
const words = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

describe("a pentest finding's page", () => {
  test("shows why the finding is reliable before the proof level, the impact and the evidence", () => {
    const html = page(record());
    const trust = at(html, "Why this finding is reliable");
    expect(trust).toBeGreaterThan(-1);
    expect(trust).toBeLessThan(at(html, "Proof level"));
    expect(trust).toBeLessThan(at(html, "<h3>Impact</h3>"));
    expect(trust).toBeLessThan(at(html, "<h3>Request</h3>"));
  });

  test("gives the Request and the Response a switch each, on Formatted", () => {
    const html = page(record());
    expect(html).toContain('aria-label="Request view"');
    expect(html).toContain('aria-label="Response view"');
    expect([...html.matchAll(/aria-pressed="true"[^>]*>Formatted</g)]).toHaveLength(2);
    expect([...html.matchAll(/aria-pressed="false"[^>]*>Raw</g)]).toHaveLength(2);
  });

  test("keeps what was there: the coloured code, Copy, Copy for Agent, the proof of concept and its control run, the lineage and run links", () => {
    const html = page(record());
    expect(html).toContain("fd-code-scroll");
    expect(html).toContain(">Copy<");
    expect(html).toContain("Copy for Agent");
    expect(html).toContain("<h3>Proof of concept</h3>");
    expect(html).toContain("Control run");
    expect(html).toContain("View lineage");
    expect(html).toContain("View run");
    expect(html).toContain("<h3>Recommended fix</h3>");
  });

  test("says the finding is not confirmed, and still shows the evidence, when the replay rejected it", () => {
    const html = page(record({ validation: "rejected", poc: undefined }));
    expect(html).toContain("Why this finding is not confirmed");
    expect(html).not.toContain("Why this finding is reliable");
    expect(html).toContain("<h3>Request</h3>");
  });

  test("shows the validator's reasoning once: in the trust section, with its evidence folded below", () => {
    const html = page(record());
    expect(words(html).split("I signed in as Bob and read Alice's order.")).toHaveLength(2);
    expect(words(html)).toContain("Validator's evidence");
    expect(words(html)).toContain("curl -s https://shop.example/api/orders/41");
  });

  test("has no folded evidence when the validator wrote none, and says nobody validated a finding with no reasoning", () => {
    const html = page(record({ validator_evidence: "", validation_reason: "" }));
    expect(html).not.toContain("Validator&#x27;s evidence");
    expect(html).toContain("This finding has not been validated independently.");
  });

  test("shows no Request or Response block, and so no switch, for a finding that has none", () => {
    const html = page(record({ request_evidence: "", response_evidence: "" }));
    expect(html).not.toContain("<h3>Request</h3>");
    expect(html).not.toContain('aria-label="Request view"');
  });
});
