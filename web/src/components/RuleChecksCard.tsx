import type { ReactNode } from "react";
import type { Report } from "../../../src/shared/contracts";
import { ruleSentence } from "../../../src/shared/code-tools";
import { ciSentence, coverageStatement, gapSentence, secretSentence } from "../../../src/shared/local-checks";
import { t, tServer } from "../i18n";

/** The leads a code scan found by rule, and what the scan did and did not look at. */
export function RuleChecksCard({ scan }: { scan: Report }) {
  const local = scan.local;
  const { checked, notChecked } = coverageStatement(scan);
  return (
    <section className="card rule-checks" aria-label={t("Checks by rule and coverage")}>
      <header className="card-header">
        <h3>{t("Checks by rule and coverage")}</h3>
      </header>
      {local && local.components.vulnerable.length > 0 && (
        <Leads title={t("Components with known vulnerabilities")} note={t("Matched by exact version. Whether the project uses the affected code was not checked.")}>
          {local.components.vulnerable.map((item) => (
            <li key={`${item.ecosystem} ${item.name} ${item.version}`}>
              <code>{item.name} {item.version}</code> <code>{item.file}:{item.line}</code>
              <ul>
                {item.vulnerabilities.map((v) => (
                  <li key={v.id}>
                    <code>{v.id}</code> {v.exploited && <strong>{t("Exploited in the wild (CISA KEV)")}</strong>} {v.summary}
                    {v.fixed.length > 0 && <> {t("Fixed in {versions}.", { versions: v.fixed.slice(0, 4).join(", ") })}</>}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </Leads>
      )}
      {local && local.secrets.leads.length > 0 && (
        <Leads title={t("Committed secrets")} note={t("Found by their shape. No value is shown, saved or sent to the model.")}>
          {local.secrets.leads.map((lead) => (
            <li key={`${lead.file}:${lead.line}:${lead.kind}:${lead.name ?? ""}`}>
              <code>{lead.file}:{lead.line}</code> {secretSentence(lead.kind)}
            </li>
          ))}
          {local.secrets.more > 0 && <li>{t("{count} more are not listed.", { count: local.secrets.more })}</li>}
        </Leads>
      )}
      {local && local.ci.leads.length > 0 && (
        <Leads title={t("CI workflows")}>
          {local.ci.leads.map((lead, index) => (
            <li key={index}>
              <code>{lead.file}:{lead.line}</code> {ciSentence(lead.rule)} {lead.detail && <code>{lead.detail}</code>}
            </li>
          ))}
          {local.ci.more > 0 && <li>{t("{count} more are not listed.", { count: local.ci.more })}</li>}
        </Leads>
      )}
      {local?.tools?.static && local.tools.static.leads.length > 0 && (
        <Leads title={t("Leads from the static analyser")} note={t("Reported by a tool and not verified. The reviewers were given them to check.")}>
          {local.tools.static.leads.map((lead, index) => (
            <li key={index}>
              <code>{lead.file}:{lead.line}</code> {tServer(ruleSentence(lead.rule))}
            </li>
          ))}
          {local.tools.static.more > 0 && <li>{t("{count} more are not listed.", { count: local.tools.static.more })}</li>}
        </Leads>
      )}
      {local?.tools?.binaries && local.tools.binaries.files.length > 0 && (
        <Leads title={t("Compiled binaries read by Ghidra")} note={t("Reported by a tool and not verified. The reviewers were given them to check.")}>
          {local.tools.binaries.files.map((item) => (
            <li key={item.file}>
              <code>{item.file}</code> {item.format}
              {item.calls.length > 0 && <> <code>{[...new Set(item.calls.map((call) => call.name))].join(", ")}</code></>}
            </li>
          ))}
        </Leads>
      )}
      {local && local.components.gaps.length + local.components.notes.length > 0 && (
        <Leads title={t("Dependencies not checked")}>
          {local.components.gaps.map((gap, index) => (
            <li key={index}>
              <code>{gap.file}</code> {gapSentence(gap.gap, gap.count)}
            </li>
          ))}
          {local.components.notes.map((note) => <li key={note}>{tServer(note)}</li>)}
        </Leads>
      )}
      <Leads title={t("Checked")}>
        {checked.map((line) => <li key={line}>{line}</li>)}
      </Leads>
      <Leads title={t("Not checked")} note={t("No finding does not mean there is no weakness.")}>
        {notChecked.map((line) => <li key={line}>{line}</li>)}
      </Leads>
    </section>
  );
}

function Leads({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="card-note">
      <h4>{title}</h4>
      {note && <p>{note}</p>}
      <ul>{children}</ul>
    </div>
  );
}
