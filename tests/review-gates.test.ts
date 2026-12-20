import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ValidationReason } from "../web/src/components/FindingContent";
import { GATE_LABELS, GATE_ORDER, REVIEW_ROLES, citationLocation, gatePills } from "../web/src/review-gates";
import { gateNames } from "../src/harnesses/code-scanning/types";
import type { Finding } from "../src/shared/contracts";

/** What the view of one finding's reviews shows for the three gates and for the code a reviewer cited. */
const REASON = "Advocate: uncertain — It may be reachable.\nValidator: rejected — The guard on line 2 stops it.\nJudge: rejected — The skeptic is right.";
const cited = { gate: "capability", file: "src/orders.ts", line: 2, endLine: 2, code: '  if (!user) throw new Error("401");' } as const;
const verdicts: NonNullable<Finding["verdicts"]> = {
  advocate: { verdict: "uncertain", gates: { reachable: "pass", controlled: "unknown", capability: "unknown" } },
  validator: { verdict: "rejected", gates: { reachable: "pass", controlled: "pass", capability: "fail" }, citations: [cited] },
  judge: { verdict: "rejected", gates: { reachable: "pass", controlled: "pass", capability: "fail" }, citations: [cited] },
};
const render = (props: { reason?: string; verdicts?: Finding["verdicts"] }) =>
  renderToStaticMarkup(createElement(ValidationReason, { reason: props.reason ?? REASON, file: "src/orders.ts", verdicts: props.verdicts }));
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

describe("the three pills", () => {
  test("each gate is a pill in a fixed order, with the answer in words and not only in colour", () => {
    expect(gatePills({ reachable: "pass", controlled: "unknown", capability: "fail" })).toEqual([
      { gate: "reachable", label: "Reachable", state: "pass", text: "Reachable: yes", tone: "good" },
      { gate: "controlled", label: "Attacker-controlled", state: "unknown", text: "Attacker-controlled: unknown", tone: "warn" },
      { gate: "capability", label: "New capability", state: "fail", text: "New capability: no", tone: "muted" },
    ]);
  });

  test("a review recorded before the gates existed has no pills", () => {
    expect(gatePills(undefined)).toEqual([]);
  });

  test("the pills cover every gate the harness decides, and every reviewer the validation text names", () => {
    expect([...GATE_ORDER]).toEqual([...gateNames]);
    expect(Object.keys(GATE_LABELS).sort()).toEqual([...gateNames].sort());
    expect(REVIEW_ROLES).toEqual({ Advocate: "advocate", Validator: "validator", Judge: "judge" });
  });

  test("a cited place reads file:line, or file:line-line for a range", () => {
    expect(citationLocation({ file: "src/a.ts", line: 12, endLine: 12 })).toBe("src/a.ts:12");
    expect(citationLocation({ file: "src/a.ts", line: 12, endLine: 15 })).toBe("src/a.ts:12-15");
  });
});

describe("the view of the advocate, the skeptic and the judge", () => {
  test("shows each reviewer's three pills, and the code a rejection cites with where it is", () => {
    const html = render({ verdicts });
    const shown = text(html);
    expect(html.match(/class="fd-gates"/g)).toHaveLength(3);
    expect(shown).toContain("Reachable: yes");
    expect(shown).toContain("Attacker-controlled: unknown");
    expect(shown).toContain("New capability: no");
    // The two rejections each show the guard they cite, with its place and the gate it speaks to.
    expect(html.match(/class="fd-cites"/g)).toHaveLength(2);
    expect(shown).toContain("src/orders.ts:2");
    expect(shown).toContain("Cited code · New capability");
    expect(shown).toContain('if (!user) throw new Error("401");');
    // The reasons the reviewers gave are still there.
    expect(shown).toContain("The guard on line 2 stops it.");
  });

  test("puts each reviewer's pills under that reviewer's own heading", () => {
    const html = render({ verdicts });
    const sections = html.split('<div class="fd-review">').slice(1);
    expect(sections).toHaveLength(3);
    expect(text(sections[0]!)).toStartWith("Advocate uncertain");
    expect(text(sections[0]!)).toContain("Attacker-controlled: unknown");
    expect(text(sections[0]!)).not.toContain("Cited code");
    expect(text(sections[1]!)).toStartWith("Validator rejected");
    expect(text(sections[1]!)).toContain("New capability: no");
    expect(text(sections[2]!)).toStartWith("Judge rejected");
  });

  test("a finding judged before the gates existed shows its reviews as it always did", () => {
    const html = render({ verdicts: undefined });
    expect(html).not.toContain("fd-gates");
    expect(html).not.toContain("fd-cites");
    expect(text(html)).toContain("The guard on line 2 stops it.");
    // Some reviews with gates and some without: pills only where there are gates.
    const mixed = render({ verdicts: { advocate: { verdict: "uncertain" }, judge: verdicts.judge } });
    expect(mixed.match(/class="fd-gates"/g)).toHaveLength(1);
  });

  test("a validation text that is not the three reviews is shown as written, with no pills", () => {
    const html = render({ reason: "Queued for independent validation and judging.", verdicts });
    expect(html).not.toContain("fd-gates");
    expect(text(html)).toContain("Queued for independent validation and judging.");
  });
});
