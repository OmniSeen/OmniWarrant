import { attackFamily } from "../../src/shared/attack-plan";
import type { StaticRisk } from "../../src/shared/contracts";
import { intlLocale, t } from "./i18n";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A family's name in the page's language ("Injection"), or the name as recorded, capitalized, when this build does not know it. */
const familyName = (key: string) => { const label = attackFamily(key)?.label; return label === undefined ? capital(key) : t(label); };
const inSentence = (key: string) => (attackFamily(key) ? familyName(key).toLowerCase() : key);
const matches = (hits: number) => {
  const count = (Math.round(hits * 10) / 10).toLocaleString(intlLocale, { useGrouping: false });
  return hits === 1 ? t("{count} weighted match", { count }) : t("{count} weighted matches", { count });
};

/**
 * What the scan page shows in an assignment's "Static risk" column: the family its most exposed file ranks
 * best in, with that file's place among the files that match the family (1 is the most exposed), and the
 * detail for the hover text. The scan read this assignment where it did because of that rank; the column
 * says why, and is not a finding. A scan saved before the column existed has nothing recorded.
 */
export function staticRiskCell(risk: StaticRisk | undefined): { text: string; detail: string } {
  const files = risk?.files ?? [];
  const first = files[0];
  if (!first) return { text: "—", detail: t("No attack-family pattern is recorded for these files. Files that match one are read first.") };
  const listed = files.map(file => `${file.path} (${inSentence(file.family)} #${file.rank}, ${matches(file.hits)})`).join(" · ");
  return {
    text: `${familyName(first.family)} #${first.rank}`,
    detail: t("Most exposed files in this assignment: {files}. The patterns only set the reading order; they are not findings.", { files: listed }),
  };
}

/** The column appears once an assignment carries a static risk; scans saved before it existed do not show an empty one. */
export const hasStaticRisk = (tasks: readonly { risk?: StaticRisk }[]) => tasks.some(task => (task.risk?.files.length ?? 0) > 0);
