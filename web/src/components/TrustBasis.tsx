import type { PentestReportFinding } from "../../../src/shared/pentest";
import { trustBasisOf } from "../trust-basis";
import { FindingMarkdown } from "./FindingContent";
import "./trust-basis.css";
import { t } from "../i18n";

/**
 * "Why this finding is reliable" on a pentest finding's page: what this tool saw for itself (the independent replay, its own two runs of
 * the proof-of-concept script with the control run, the quoted lines it looked up), what the tester only claims (its confidence, said
 * to be an estimate), why the severity is what it is, what is left open, and the validator's own words. When the finding is not
 * confirmed the section says that instead, with the same facts. It adds no claim of its own: see web/src/trust-basis.ts.
 */
export function TrustBasisSection({ finding }: { finding: PentestReportFinding }) {
  const basis = trustBasisOf(finding);
  return (
    <section className="fd-section fd-trust" aria-label={basis.heading} data-reliable={basis.reliable ? "true" : "false"}>
      <h3>{basis.heading}</h3>
      <p className="fd-trust-lead">{basis.lead}</p>
      <dl className="fd-trust-rows">
        {basis.rows.map(row => (
          <div key={row.key} className="fd-trust-row" data-key={row.key} data-tone={row.tone}>
            <dt>{row.label}</dt>
            <dd>{row.text}</dd>
          </div>
        ))}
      </dl>
      <p className="fd-notes-label">{t("What the validator wrote")}</p>
      {basis.reasonRecorded ? <FindingMarkdown>{basis.reason}</FindingMarkdown> : <p className="muted fd-trust-none">{basis.reason}</p>}
    </section>
  );
}
