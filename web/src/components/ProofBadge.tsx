import { proofBasisHint, proofBasisLabel, proofBasisShort, type ProofBasis } from "../../../src/shared/proof";
import { t } from "../i18n";

/** Live is the strongest proof (green); a lab run or a reading is weaker and says so (amber, grey). */
const TONE: Record<ProofBasis, string> = { "executed-live": "good", "executed-lab": "warn", static: "muted" };

/**
 * How a finding was proven, as a badge. `short` is one word for a crowded list row, where a finding whose
 * run did not record it shows nothing; everywhere else it says "Not recorded".
 */
export function ProofBadge({ basis, short = false }: { basis: ProofBasis | undefined; short?: boolean }) {
  if (!basis && short) return null;
  return (
    <span className={`fd-badge fd-badge-${basis ? TONE[basis] : "muted"}`} title={t(proofBasisHint(basis))}>
      {t(short ? proofBasisShort(basis) : proofBasisLabel(basis))}
    </span>
  );
}

/**
 * The measured impact as one labelled line: the number with its denominator, or a plain statement that
 * there is none. `recorded` is false for a run saved before the field existed; `emptyText` is for a
 * finding that can never have one (a code scan measures nothing).
 */
export function MeasuredImpact({ text, recorded = true, emptyText }: { text: string | undefined; recorded?: boolean; emptyText?: string }) {
  const none = emptyText ?? (recorded ? t("Not measured: the tester gave no number.") : t("Not recorded for this run."));
  return (
    <p className="fd-measured">
      <span className="fd-measured-label">{t("Measured impact")}</span>
      {text ? <span className="fd-measured-text">{text}</span> : <span className="muted">{none}</span>}
    </p>
  );
}
