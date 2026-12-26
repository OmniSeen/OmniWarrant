import { t } from "../i18n";
import type { PentestReportFinding } from "../../../src/shared/pentest";
import { proofChangeText, proofLevelHint, proofLevelLabel, proofLevelShort, type ProofLevel } from "../../../src/shared/proof-level";

/** A proof of concept and its control run is the strongest (green); a replay alone, or a script whose control did not finish, is weaker (amber); the tester's word alone is grey. */
const TONE: Record<ProofLevel, string> = { "poc-with-control": "good", "poc-executed": "warn", replayed: "warn", "not-reproduced": "muted" };

/**
 * How far a pentest finding was proven, as a badge. `short` is a few words for a crowded list row, where a finding whose
 * run did not record it (and whose record does not say) shows nothing; everywhere else it says "Not recorded".
 */
export function ProofLevelBadge({ level, short = false }: { level: ProofLevel | undefined; short?: boolean }) {
  if (!level && short) return null;
  return (
    <span className={`fd-badge fd-badge-${level ? TONE[level] : "muted"}`} title={t(proofLevelHint(level))}>
      {t(short ? proofLevelShort(level) : proofLevelLabel(level))}
    </span>
  );
}

/**
 * What a pentest finding's proof does not show: what is missing from it, what was tried without success and, for a finding a
 * resumed run checked again, how its proof changed. Nothing is drawn for a finding whose run recorded none of this.
 */
export function EvidenceNotes({ finding }: { finding: PentestReportFinding }) {
  const gaps = finding.gaps ?? [];
  const counter = finding.counterevidence ?? [];
  const change = finding.supersedes;
  if (!gaps.length && !counter.length && !change) return null;
  return (
    <section className="fd-section">
      <h3>{t("What the proof does not show")}</h3>
      {change && <p className="fd-resume-note" role="note">{proofChangeText(change, t)} {t("This finding replaces {id}; anything written about {id} refers to the earlier check.", { id: change.id })}</p>}
      {gaps.length > 0 && (
        <>
          <p className="fd-notes-label">{t("Missing")}</p>
          <ul className="fd-notes">{gaps.map((gap, index) => <li key={`${gap.what}-${index}`}>{gap.text}</li>)}</ul>
        </>
      )}
      {counter.length > 0 && (
        <>
          <p className="fd-notes-label">{t("Tried without success")}</p>
          <ul className="fd-notes">{counter.map((note, index) => <li key={`${note.source}-${index}`}>{note.text}</li>)}</ul>
        </>
      )}
    </section>
  );
}
