import { useEffect, useState } from "react";
import type { PentestFindingRecord, PentestResponse, PentestRun } from "../../../src/shared/pentest";
import {
  RETEST_CONSENT_NOTE, RETEST_INTRO, RETEST_VERDICT_HINT, fixDoubt, fixProposal, retestBlock,
  type RetestAttemptView, type RetestHistoryResponse,
} from "../../../src/shared/retests";
import { errorMessage, request } from "../api";
import { PentestConsentDialog, consentTargets } from "../pages/pentests/PentestConsent";
import { pentestHash } from "../pages/pentests/routes";
import { retestRequestBody, type ConsentAnswer } from "../pages/pentests/run-consent";
import { usePoll } from "../pages/pentests/use-poll";
import type { TriageForm } from "../use-triage-form";
import { Button } from "./controls/Button";
import { CodeSnippet } from "./FindingContent";
import { ChevronRight } from "./icons";
import { retestBadge } from "../status-badge";
import { StatusBadge } from "./StatusBadge";
import { Spinner, dateTime } from "./ui";
import "./exchange-viewer.css";
import "./retests.css";
import { msg, t, tServer } from "../i18n";

/** What the server writes when a run gave no reason (src/harnesses/pentest/retests.ts). */
export const NO_REASON_GIVEN = msg("The run did not say why.");

function AttemptRow({ attempt, engagementId }: { attempt: RetestAttemptView; engagementId: string }) {
  return (
    <details className="run-details">
      <summary className="run-row">
        <ChevronRight size={10} className="run-chevron" />
        <StatusBadge {...retestBadge(attempt.verdict)} />
        <span className="run-grow truncate" title={tServer(attempt.reason)}>{tServer(attempt.reason)}</span>
        <span className="retest-when">{dateTime(attempt.at)}</span>
      </summary>
      <div className="run-expanded">
        <p className="retest-hint">{t(RETEST_VERDICT_HINT[attempt.verdict])}</p>
        {attempt.output ? <CodeSnippet title={t("Script output")} source={attempt.output} /> : <p className="helper">{t("The script printed nothing.")}</p>}
        {attempt.controlOutput && <CodeSnippet title={t("Control run")} source={attempt.controlOutput} />}
        <p className="retest-run"><a href={pentestHash(engagementId, "runs", attempt.run)}>{t("View the run that made this attempt")}</a></p>
      </div>
    </details>
  );
}

/**
 * The Retest button of a pentest finding, and the History of its attempts. The button replays the issue's saved proof-of-concept script and
 * then its control run (no model, nothing else tested), and it starts only from the consent dialog: its box is unticked each time it
 * opens, and the server refuses a request that comes without its answer. Each attempt is kept: when, which run, the verdict, why, and what the
 * script and its control run printed. After an attempt that did not reproduce the flaw the card offers to mark the finding fixed: it
 * only sets the status in the form above, which the person saves themselves, and it never offers it after an attempt that could not conclude.
 */
export function RetestSection({ finding, form }: { finding: PentestFindingRecord; form: TriageForm }) {
  const issue = finding.issueId;
  const base = `/pentests/${encodeURIComponent(finding.engagementId)}`;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<PentestRun>();
  // The pentest gives the hosts the dialog lists and the runs that say whether one is working; both are read while this card is on screen.
  const pentest = usePoll<PentestResponse>(issue ? base : null, started ? 3000 : 10_000);
  const history = usePoll<RetestHistoryResponse>(issue ? `${base}/retests?issue=${encodeURIComponent(issue)}` : null, started ? 3000 : 20_000);
  const { reload } = history;
  const runs = pentest.data?.runs;

  // The retest that was just started ends: its verdict is read at once.
  useEffect(() => {
    if (!started || !runs) return;
    const mine = runs.find(run => run.id === started.id);
    if (mine && mine.state !== "running" && mine.state !== "queued") { setStarted(undefined); void reload(); }
  }, [started, runs, reload]);

  if (!issue) return null;
  const working = runs?.some(run => run.state === "running" || run.state === "queued") ?? false;
  const blocked = retestBlock(finding, working);
  const attempts = history.data?.history.attempts ?? [];
  // Only what was made after this finding counts for it: a run that found the flaw again since an earlier attempt has the last word.
  const proposal = fixProposal(attempts, finding.status, finding.foundAt);
  const doubt = fixDoubt(attempts, finding.status, finding.foundAt);
  const proposed = form.draft.status === "fixed" && finding.status !== "fixed";

  /** `answer` is the consent dialog's: a retest starts only with it, and the server keeps it on the run's record. */
  async function retest(answer: ConsentAnswer) {
    setAsking(false);
    setBusy(true);
    setError(null);
    try {
      const result = await request<{ run: PentestRun }>(`${base}/retests`, { method: "POST", body: retestRequestBody(issue!, answer), timeoutMs: 60_000 });
      setStarted(result.run);
      await pentest.reload();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="fd-section retest" aria-label={t("Retest")}>
      <div className="retest-head">
        <h3>{t("Retest")}</h3>
        <Button className="button" disabled={busy || !!started || blocked !== undefined || !pentest.data} title={blocked} onClick={() => setAsking(true)}>
          {busy || started ? <Spinner size={12} /> : null}
          {started ? t("Retesting…") : t("Retest")}
        </Button>
      </div>
      <p className="helper">{t(RETEST_INTRO)}</p>
      {blocked && <p className="helper" role="status">{blocked}</p>}
      {started && <p className="helper" role="status">{t("The retest is running.")} <a href={pentestHash(finding.engagementId, "runs", started.id)}>{t("View the run")}</a></p>}
      {error && <p className="error-text" role="alert">{error}</p>}
      <PentestConsentDialog
        open={asking}
        targets={pentest.data ? consentTargets(pentest.data.pentest.targetUrl, pentest.data.pentest.scope) : []}
        destructive={pentest.data?.pentest.rules.destructive}
        excluded={pentest.data?.pentest.deny}
        usesReceivers={false}
        action={msg("Retest")}
        authorizedBy={pentest.data?.pentest.authorization.authorizedBy}
        reference={pentest.data?.pentest.authorization.reference}
        note={RETEST_CONSENT_NOTE}
        onCancel={() => setAsking(false)}
        onConfirm={answer => { void retest(answer); }}
      />
      <h4 className="retest-history-title">{t("History")}</h4>
      {history.error && !history.data && <p className="helper" role="alert">{tServer(history.error)}</p>}
      {attempts.length === 0 && history.data && <p className="helper">{t("This issue has not been retested yet.")}</p>}
      {attempts.length > 0 && (
        <div className="linked-traffic-list">
          {attempts.map(attempt => <AttemptRow key={attempt.run} attempt={attempt} engagementId={finding.engagementId} />)}
        </div>
      )}
      {doubt && (
        <p className="retest-doubt" role="status">{doubt.text} <span className="retest-when">{t("Latest retest:")} {dateTime(doubt.at)}</span></p>
      )}
      {proposal && (
        <div className="retest-proposal" role="group" aria-label={t("Mark as fixed")}>
          {proposal.reason && <p className="helper">{t("Why this attempt did not reproduce it: {reason}.", { reason: tServer(proposal.reason) })}</p>}
          <p>{proposal.text}</p>
          {proposed
            ? <p className="helper" role="status">{t("Fixed is selected in the status above. Save the changes to record it.")}</p>
            : <Button className="button" onClick={() => form.edit({ status: "fixed" })}>{t("Mark as fixed…")}</Button>}
        </div>
      )}
    </section>
  );
}
