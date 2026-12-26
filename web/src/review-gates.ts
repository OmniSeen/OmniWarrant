import type { Finding } from "../../src/shared/contracts";
import { t } from "./i18n";

/**
 * What the view of one finding's reviews shows for the three gates: a pill per gate, and where the
 * cited code is. Kept apart from the component so the wording and the order are tested without
 * rendering. A review recorded before the gates existed has none of this, and shows none.
 */
type Verdicts = NonNullable<Finding["verdicts"]>;
export type ReviewRole = keyof Verdicts;
export type ReviewSummary = NonNullable<Verdicts[ReviewRole]>;
type Gates = NonNullable<ReviewSummary["gates"]>;
export type GateName = keyof Gates;
export type GateState = Gates[GateName];
type Tone = "good" | "warn" | "muted";

/** The headings of the validation text, and the reviewer each one belongs to. */
export const REVIEW_ROLES = { Advocate: "advocate", Validator: "validator", Judge: "judge" } as const satisfies Record<string, ReviewRole>;
export const GATE_ORDER = ["reachable", "controlled", "capability"] as const satisfies readonly GateName[];
export const GATE_LABELS = { reachable: t("Reachable"), controlled: t("Attacker-controlled"), capability: t("New capability") } as const satisfies Record<GateName, string>;
const ANSWERS = { pass: t("yes@@gate"), fail: t("no@@gate"), unknown: t("unknown@@gate") } as const satisfies Record<GateState, string>;
// Like the verdicts beside them: what holds is green, what is unsettled is amber, what fails is muted.
const TONES = { pass: "good", unknown: "warn", fail: "muted" } as const satisfies Record<GateState, Tone>;

export interface GatePill { gate: GateName; label: string; state: GateState; text: string; tone: Tone }
export function gatePills(gates: Gates | undefined): GatePill[] {
  if (!gates) return [];
  return GATE_ORDER.map(gate => ({ gate, label: GATE_LABELS[gate], state: gates[gate], text: t("{gate}: {answer}", { gate: GATE_LABELS[gate], answer: ANSWERS[gates[gate]] }), tone: TONES[gates[gate]] }));
}

/** `file:line`, or `file:line-endLine` for a range. */
export function citationLocation(cited: { file: string; line: number; endLine: number }): string {
  return `${cited.file}:${cited.line}${cited.endLine > cited.line ? `-${cited.endLine}` : ""}`;
}
