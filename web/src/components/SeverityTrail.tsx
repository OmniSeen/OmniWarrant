import type { PentestFindingRecord } from "../../../src/shared/pentest";
import { SEVERITY_NOT_VALIDATED, SEVERITY_UNRECORDED, severityNoteSentence, severitySteps, severityTraceOf } from "../../../src/shared/severity";
import { Severity } from "./ui";
import { t } from "../i18n";

/**
 * How a pentest finding's severity was settled: the three ratings in the order they were made (what the tester's report
 * amounts to, what the independent validator rated, what the report shows), and why the report's differs when a minimum
 * raised it. A run saved before the ratings were kept says so instead of guessing.
 */
export function SeverityTrail({ finding }: { finding: PentestFindingRecord }) {
  const trace = severityTraceOf(finding);
  const note = severityNoteSentence(finding.severity_note);
  return (
    <section className="fd-section">
      <h3>{t("Severity")}</h3>
      {trace ? (
        <ol className="fd-trail">
          {severitySteps(trace).map((step) => (
            <li key={step.key} className="fd-trail-step" title={step.hint}>
              <span className="fd-trail-label">{step.label}</span>
              {step.level ? <Severity value={step.level} /> : <span className="muted">{t(SEVERITY_NOT_VALIDATED)}</span>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">{t(SEVERITY_UNRECORDED)}</p>
      )}
      {note && <p className="fd-severity-note">{note}</p>}
    </section>
  );
}
