import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import cases from "../src/harnesses/pentest/engine/tests/evidence_level_cases.json";
import type { PentestReportFinding } from "../src/shared/pentest";
import { EvidenceLevelChip, EvidenceLevelSection, EvidenceScale, VerificationBadge } from "../web/src/components/EvidenceLevel";

/**
 * What the proof level looks like on the finding's page and in the list: five notches, the level's number and name, the state, and what
 * the next level needs. The screen draws what the shared module works out (tests/shared/verification.test.ts); this checks it is drawn,
 * for every level, without throwing, and that nothing is shown as more than the record proves.
 */

const entry = (name: string) => cases.cases.find(item => item.name.startsWith(name))!.entry as unknown as PentestReportFinding;
const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);
const states = (markup: string) => [...markup.matchAll(/data-state="(\w+)"/g)].map(match => match[1]);

test("the scale has five notches, the ones below the level reached, its own the current one, and the rest ahead", () => {
  expect(states(html(createElement(EvidenceScale, { level: 0 })))).toEqual(["current", "ahead", "ahead", "ahead", "ahead"]);
  expect(states(html(createElement(EvidenceScale, { level: 2 })))).toEqual(["reached", "reached", "current", "ahead", "ahead"]);
  expect(states(html(createElement(EvidenceScale, { level: 4 })))).toEqual(["reached", "reached", "reached", "reached", "current"]);
  // A finding whose record does not place it has no notch lit, and says so to a screen reader.
  const unplaced = html(createElement(EvidenceScale, { level: undefined }));
  expect(states(unplaced)).toEqual(["none", "none", "none", "none", "none"]);
  expect(unplaced).toContain('aria-label="Proof level not recorded"');
  const second = html(createElement(EvidenceScale, { level: 2 }));
  expect(second).toContain('aria-label="Proof level 2 of 4: Proof of concept and control"');
  expect([...second.matchAll(/>(\d)<\/span>/g)].map(match => match[1])).toEqual(["0", "1", "2", "3", "4"]);
});

test("the colour of the current notch follows how much the harness itself proved, and the number is always written", () => {
  const tone = (level: 0 | 1 | 2 | 3 | 4) => html(createElement(EvidenceScale, { level })).match(/data-state="current" data-tone="(\w+)"/)?.[1];
  expect([0, 1, 2, 3, 4].map(level => tone(level as 0 | 1 | 2 | 3 | 4))).toEqual(["muted", "warn", "good", "good", "good"]);
});

test("a row of the list shows the level of a pentest finding and nothing for one that has none", () => {
  expect(html(createElement(EvidenceLevelChip, { level: undefined }))).toBe("");
  const chip = html(createElement(EvidenceLevelChip, { level: 3 }));
  expect(chip).toContain(">Level 3<");
  expect(chip).toContain("fd-badge-good");
  expect(chip).toContain("SHA-256");
  expect(html(createElement(EvidenceLevelChip, { level: 0 }))).toContain("fd-badge-muted");
});

test("the verification badge says the state in words, and a code scan's is never described as run", () => {
  const verified = html(createElement(VerificationBadge, { state: "verified" }));
  expect(verified).toContain(">Verified by proof of concept<");
  expect(verified).toContain("fd-badge-good");
  expect(html(createElement(VerificationBadge, { state: "verified", short: true }))).toContain(">Verified<");
  expect(html(createElement(VerificationBadge, { state: "blocked" }))).toContain("fd-badge-warn");
  expect(html(createElement(VerificationBadge, { state: "unverified" }))).toContain("fd-badge-muted");
  expect(html(createElement(VerificationBadge, { state: undefined }))).toContain(">Not recorded<");
  const scanned = html(createElement(VerificationBadge, { state: "validated", source: "code" }));
  expect(scanned).toContain("The code was read, never run.");
});

test("the section says the level, the name, the state and what the next level needs", () => {
  const proven = html(createElement(EvidenceLevelSection, { finding: { ...entry("the script and its control behaved as required, never replayed"), id: "F001" } }));
  expect(proven).toContain("Proof level");
  expect(proven).toContain("Level 2 of 4 · Proof of concept and control");
  expect(proven).toContain("Verified by proof of concept");
  expect(proven).toContain("What level 3 needs");
  expect(proven).toContain("The attack run&#x27;s decisive request linked to the finding with the SHA-256 of what was stored.");
  expect(proven).toContain("The quoted response to be found in what the run&#x27;s commands printed.");
  expect(states(proven)).toEqual(["reached", "reached", "current", "ahead", "ahead"]);

  const third = html(createElement(EvidenceLevelSection, { finding: entry("both runs linked with their hashes and the quotes found") }));
  expect(third).toContain("Level 3 of 4 · Proof of concept, control and linked traffic");
  expect(third).toContain("A later retest that reproduced the effect.");
  expect(third).toContain("opened under Linked traffic");

  const top = html(createElement(EvidenceLevelSection, { finding: entry("a later retest reproduced the effect") }));
  expect(top).toContain("Level 4 of 4 · Retested");
  expect(top).not.toContain("What level");
});

test("a finding the replay rejected, or that nothing placed, is not drawn as more than it is", () => {
  const rejected = html(createElement(EvidenceLevelSection, { finding: entry("a rejected finding stays at 0") }));
  expect(rejected).toContain("Level 0 of 4 · Not replayed");
  expect(rejected).toContain("Why it stays here");
  expect(rejected).toContain("The independent replay did not see the effect, so the finding stays at level 0.");
  expect(rejected).not.toContain("What level 1 needs");
  const unplaced = html(createElement(EvidenceLevelSection, { finding: { validation: "bogus" } as unknown as PentestReportFinding }));
  expect(unplaced).toContain("Not recorded");
  expect(states(unplaced)).toEqual(["none", "none", "none", "none", "none"]);
  expect(unplaced).not.toContain("What level");
});

test("every level the engine and the dashboard agree on can be drawn", () => {
  for (const item of [...cases.cases, ...cases.recorded]) {
    // A finding that carries its own moment is held to it, as the screens' records are.
    const foundAt = (item as { found_at?: string }).found_at;
    const markup = html(createElement(EvidenceLevelSection, { finding: { ...item.entry, ...(foundAt ? { foundAt } : {}) } as unknown as PentestReportFinding }));
    expect([item.name, markup.includes(`Level ${item.expected.level} of 4`)]).toEqual([item.name, true]);
  }
});
