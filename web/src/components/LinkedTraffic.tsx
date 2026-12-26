import { useState } from "react";
import type { PentestExchangeDetail, PentestLinkedExchange } from "../../../src/shared/exchanges";
import type { PentestFindingRecord } from "../../../src/shared/pentest";
import { errorMessage, request } from "../api";
import { t, tServer } from "../i18n";
import { identityText } from "../../../src/shared/exchange-compare";
import { ROLE_LABEL, cardState, linkLine, roleMeaning, shortHash } from "../pages/pentests/run-traffic";
import { ExchangeViewer } from "./ExchangeViewer";
import { ChevronRight } from "./icons";
import { Loading } from "./ui";
import "./exchange-viewer.css";

/** One link of a finding: its role and what was sent, and, when opened, the request and the answer as the proxy saw them. */
function LinkRow({ link, engagementId, runId }: { link: PentestLinkedExchange; engagementId: string; runId: string }) {
  const [detail, setDetail] = useState<PentestExchangeDetail>();
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);

  function opened() {
    if (asked) return;
    setAsked(true);
    request<{ exchange: PentestExchangeDetail }>(`/pentests/${encodeURIComponent(engagementId)}/runs/${encodeURIComponent(runId)}/traffic/${encodeURIComponent(link.exchange)}`)
      .then(result => setDetail(result.exchange))
      .catch(failure => {
        // A run still working keeps its files in its sandbox until it ends, so they are not out yet; for a run that has ended, they are not in its folder.
        const missing = failure instanceof Error && /not found/i.test(failure.message);
        setError(missing ? t("The files of this exchange are not in the run's evidence folder. A run that is still working copies them out of its sandbox when it ends.") : tServer(errorMessage(failure)));
        setAsked(false);
      });
  }

  return (
    <details className="run-details" onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) opened(); }}>
      <summary className="run-row">
        <ChevronRight size={10} className="run-chevron" />
        <span className="linked-role" data-role={link.role} title={roleMeaning(link.role)}>{ROLE_LABEL[link.role]}</span>
        <code className="run-grow truncate" title={linkLine(link)}>{linkLine(link)}</code>
        {link.identity && link.identity_kind && <span className="linked-who truncate" data-kind={link.identity_kind} title={t("Whose request it was, from the credentials it carried")}>{identityText(link.identity, link.identity_kind)}</span>}
        <code className="linked-hash" title={t("SHA-256 of the stored response: {hash}", { hash: link.response_sha256 })}>{shortHash(link.response_sha256)}</code>
      </summary>
      <div className="run-expanded">
        {error && <p className="exchange-warning" role="status">{error}</p>}
        {!detail && !error && <Loading />}
        {detail && <ExchangeViewer detail={detail} />}
      </div>
    </details>
  );
}

/**
 * The "Linked traffic" card of a pentest finding: the requests of its proof of concept's two runs that the run kept as evidence,
 * each with its role. A finding that carries no record of linked traffic (made before this existed) shows nothing; one that has a
 * reason for having none says it.
 */
export function LinkedTraffic({ finding }: { finding: PentestFindingRecord }) {
  const state = cardState(finding);
  if (state.kind === "hidden") return null;
  return (
    <section className="fd-section" aria-label={t("Linked traffic")}>
      <h3>{t("Linked traffic")}</h3>
      {state.kind === "links" && (
        <>
          <p className="helper">
            {t("The requests this finding's proof of concept really sent, and what the target answered, as the egress proxy saw them while OmniWarrant ran the script. The proof is the request the script judged and the control is the request that must not show the effect. Each file is stored with its SHA-256.")}
          </p>
          <div className="linked-traffic-list">
            {state.links.map(link => <LinkRow key={link.exchange} link={link} engagementId={finding.engagementId} runId={finding.runId} />)}
          </div>
        </>
      )}
      {state.note && <p className="linked-note">{state.kind === "note" ? t("No request was linked: {note}.", { note: tServer(state.note) }) : t("Not every request was linked: {note}.", { note: tServer(state.note) })}</p>}
    </section>
  );
}
