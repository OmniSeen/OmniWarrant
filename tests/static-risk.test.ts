import { expect, test } from "bun:test";
import { hasStaticRisk, staticRiskCell } from "../web/src/static-risk";

const file = (path: string, family: string, rank: number, hits: number) => ({ path, family, rank, hits });

test("the column names the family the most exposed file ranks best in, and its place", () => {
  const cell = staticRiskCell({ files: [file("src/lib/db.ts", "injection", 1, 14)] });
  expect(cell.text).toBe("Injection #1");
  expect(cell.detail).toBe("Most exposed files in this assignment: src/lib/db.ts (injection #1, 14 weighted matches). The patterns only set the reading order; they are not findings.");
});

test("the hover text lists up to three files, each with its family, place and matches", () => {
  const cell = staticRiskCell({ files: [
    file("src/api/users.ts", "access control", 2, 9),
    file("src/auth.ts", "authentication and sessions", 1, 1),
    file("src/components/Panel.tsx", "server-side requests and files", 12, 0.9),
  ] });
  // The cell shows the first file, which is the one read first.
  expect(cell.text).toBe("Access control #2");
  expect(cell.detail).toContain("src/api/users.ts (access control #2, 9 weighted matches) · src/auth.ts (authentication and sessions #1, 1 weighted match) · src/components/Panel.tsx (server-side requests and files #12, 0.9 weighted matches)");
});

test("a family written in several words is capitalised once, and matches are rounded to a tenth", () => {
  expect(staticRiskCell({ files: [file("a.ts", "server-side requests and files", 3, 0.8999999999999999)] }).text).toBe("Server-side requests and files #3");
  expect(staticRiskCell({ files: [file("a.ts", "client-side", 1, 0.8999999999999999)] }).detail).toContain("0.9 weighted matches");
  expect(staticRiskCell({ files: [file("a.ts", "client-side", 1, 2.04)] }).detail).toContain("2 weighted matches");
});

test("an assignment with nothing recorded shows a dash and says no pattern is recorded, not that the code is safe", () => {
  for (const risk of [undefined, { files: [] }]) {
    const cell = staticRiskCell(risk);
    expect(cell.text).toBe("—");
    expect(cell.detail).toContain("No attack-family pattern is recorded");
    expect(cell.detail).not.toMatch(/safe|secure|clean/i);
  }
});

test("the column appears only once an assignment carries a static risk, so older scans do not show an empty one", () => {
  expect(hasStaticRisk([])).toBe(false);
  expect(hasStaticRisk([{}, { risk: undefined }, { risk: { files: [] } }])).toBe(false);
  expect(hasStaticRisk([{}, { risk: { files: [file("a.ts", "injection", 1, 3)] } }])).toBe(true);
});
