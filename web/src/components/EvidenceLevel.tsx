import type { PentestReportFinding } from "../../../src/shared/pentest";
import {
  TOP_LEVEL, assessEvidence, evidenceLevelHint, evidenceLevelName, evidenceLevelShort, evidenceLevels, needsList, verificationHint,
  verificationLabel, verificationShort, type EvidenceLevel, type Verification,
} from "../../../src/shared/verification";
import { t } from "../i18n";

/**
 * A proof of concept that passed with its control run (level 2 and above) is the harness's own proof (green); a replay alone is
 * weaker (amber); nothing but the tester's word is grey. Colour is never the only sign: the number and the name are always written.
 */
const LEVEL_TONE: Record<EvidenceLevel, "good" | "warn" | "muted"> = { 0: "muted", 1: "warn", 2: "good", 3: "good", 4: "good" };
const STATE_TONE: Record<Verification, "good" | "warn" | "muted"> = { verified: "good", validated: "warn", blocked: "warn", unverified: "muted" };

/** The five notches, 0 to 4: the ones below the level are filled, the level's own is marked, the ones above are empty. */
export function EvidenceScale({ level }: { level: EvidenceLevel | undefined }) {
  return (
    <span className="fd-scale" role="img" aria-label={level === undefined ? t("Proof level not recorded") : t("Proof level {level} of {top}: {name}", { level, top: TOP_LEVEL, name: t(evidenceLevelName(level)) })}>
      {evidenceLevels.map(step => (
        <span
          key={step}
          className="fd-scale-notch"
          data-state={level === undefined ? "none" : step < level ? "reached" : step === level ? "current" : "ahead"}
          data-tone={level === undefined ? "muted" : LEVEL_TONE[level]}
          aria-hidden="true"
        >
          {step}
        </span>
      ))}
    </span>
  );
}

/** "Level 2" for a crowded list row, where a finding with no level (a code scan's, or one whose record does not say) shows nothing. */
export function EvidenceLevelChip({ level }: { level: EvidenceLevel | undefined }) {
  if (level === undefined) return null;
  return <span className={`fd-badge fd-badge-${LEVEL_TONE[level]}`} title={evidenceLevelHint(level)}>{evidenceLevelShort(level)}</span>;
}

/** Whether a finding counts as verified, validated, blocked or unverified; `short` is one word for a list row. */
export function VerificationBadge({ state, source = "pentest", short = false }: { state: Verification | undefined; source?: "pentest" | "code"; short?: boolean }) {
  return (
    <span className={`fd-badge fd-badge-${state ? STATE_TONE[state] : "muted"}`} title={t(verificationHint(state, source))}>
      {t(short ? verificationShort(state) : verificationLabel(state))}
    </span>
  );
}

/**
 * A pentest finding's place on the scale of 0 to 4, worked out by code from the run's own records, with what its next level still
 * needs: said, so that a level is never read as more than it shows.
 */
export function EvidenceLevelSection({ finding }: { finding: PentestReportFinding }) {
  const found = assessEvidence(finding);
  const needs = needsList(found);
  return (
    <section className="fd-section fd-level" aria-label={t("Proof level")}>
      <h3>{t("Proof level")}</h3>
      <div className="fd-level-head">
        <EvidenceScale level={found?.level} />
        <span className="fd-level-name">{found ? t("Level {level} of {top} · {name}", { level: found.level, top: TOP_LEVEL, name: t(evidenceLevelName(found.level)) }) : t(evidenceLevelName(undefined))}</span>
        <VerificationBadge state={found?.verification} />
      </div>
      <p className="fd-level-note">{evidenceLevelHint(found?.level)}</p>
      {needs.length > 0 && (
        <>
          <p className="fd-notes-label">{found && found.missing.includes("rejected") ? t("Why it stays here") : t("What level {level} needs", { level: (found?.level ?? 0) + 1 })}</p>
          <ul className="fd-notes">{needs.map(need => <li key={need}>{need}</li>)}</ul>
        </>
      )}
    </section>
  );
}
