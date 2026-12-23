import type { StaticRisk } from "../../src/shared/contracts";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const matches = (hits: number) => `${Math.round(hits * 10) / 10} weighted ${hits === 1 ? "match" : "matches"}`;

/**
 * What the scan page shows in an assignment's "Static risk" column: the family its most exposed file ranks
 * best in, with that file's place among the files that match the family (1 is the most exposed), and the
 * detail for the hover text. The scan read this assignment where it did because of that rank; the column
 * says why, and is not a finding. A scan saved before the column existed has nothing recorded.
 */
export function staticRiskCell(risk: StaticRisk | undefined): { text: string; detail: string } {
  const files = risk?.files ?? [];
  const first = files[0];
  if (!first) return { text: "—", detail: "No attack-family pattern is recorded for these files. Files that match one are read first." };
  const listed = files.map(file => `${file.path} (${file.family} #${file.rank}, ${matches(file.hits)})`).join(" · ");
  return {
    text: `${capital(first.family)} #${first.rank}`,
    detail: `Most exposed files in this assignment: ${listed}. The patterns only set the reading order; they are not findings.`,
  };
}

/** The column appears once an assignment carries a static risk; scans saved before it existed do not show an empty one. */
export const hasStaticRisk = (tasks: readonly { risk?: StaticRisk }[]) => tasks.some(task => (task.risk?.files.length ?? 0) > 0);
