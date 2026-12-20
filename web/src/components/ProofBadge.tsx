import { proofBasisHint, proofBasisLabel, proofBasisShort, type ProofBasis } from "../../../src/shared/proof";

/** Live is the strongest proof (green); a lab run or a reading is weaker and says so (amber, grey). */
const TONE: Record<ProofBasis, string> = { "executed-live": "good", "executed-lab": "warn", static: "muted" };

/**
 * How a finding was proven, as a badge. `short` is one word for a crowded list row, where a finding whose
 * run did not record it shows nothing; everywhere else it says "Not recorded".
 */
export function ProofBadge({ basis, short = false }: { basis: ProofBasis | undefined; short?: boolean }) {
  if (!basis && short) return null;
  return (
    <span className={`fd-badge fd-badge-${basis ? TONE[basis] : "muted"}`} title={proofBasisHint(basis)}>
      {short ? proofBasisShort(basis) : proofBasisLabel(basis)}
    </span>
  );
}

/** The measured impact as one labelled line: the number with its denominator, or a plain "not measured". */
export function MeasuredImpact({ text, recorded = true }: { text: string | undefined; recorded?: boolean }) {
  return (
    <p className="fd-measured">
      <span className="fd-measured-label">Measured impact</span>
      {text ? <span className="fd-measured-text">{text}</span> : <span className="muted">{recorded ? "Not measured: the tester gave no number." : "Not recorded for this run."}</span>}
    </p>
  );
}
