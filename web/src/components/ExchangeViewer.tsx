import { useState } from "react";
import { formatBytes, type PentestExchangeDetail, type PentestExchangeMessage } from "../../../src/shared/exchanges";
import { intlLocale, t } from "../i18n";
import { identityShown, identityTitle, messageFacts, messagePreview, verificationText } from "../pages/pentests/run-traffic";
import { CopyForAgent } from "./CopyForAgent";
import { CodeSnippet } from "./FindingContent";
import "./exchange-viewer.css";

/*
 * One exchange the run kept as evidence: the request the script sent and the answer the target gave, as the egress proxy saw them,
 * with the credentials masked and the SHA-256 of each stored file. Read only. "Copy as curl" copies text; nothing here runs it.
 */

function Message({ title, message }: { title: string; message: PentestExchangeMessage }) {
  const [all, setAll] = useState(false);
  const { shown, cut, hidden } = messagePreview(message.text, all);
  return (
    <div className="exchange-message">
      <CodeSnippet title={title} language="http" source={shown} />
      {cut && (
        <button type="button" className="run-more" onClick={() => setAll(true)}>
          {t("Show the other {count} characters", { count: hidden.toLocaleString(intlLocale) })}
        </button>
      )}
      <p className="exchange-facts muted">
        {messageFacts(message).join(" · ")}
        {message.truncated && ` · ${t("The body was cut when it was stored")}`}
      </p>
      <p className="exchange-hash muted">SHA-256 <code>{message.sha256 || t("not recorded")}</code></p>
    </div>
  );
}

/** The request and the response of one exchange, with what is known of each and a curl text of the request. */
export function ExchangeViewer({ detail }: { detail: PentestExchangeDetail }) {
  return (
    <div className="exchange-viewer">
      <div className="exchange-bar">
        <span className={`fd-badge fd-badge-${detail.verified ? "good" : "warn"}`}>{detail.verified ? t("Verified") : t("Not verified")}</span>
        <span className="muted">{detail.run === "attack" ? t("Attack run") : t("Control run")} · <span className="exchange-who" data-kind={detail.identityKind} title={identityTitle(detail)}>{identityShown(detail)}</span> · {t("{size} answered", { size: formatBytes(detail.responseBytes) })}</span>
        <CopyForAgent markdown={() => detail.curl} label={t("Copy as curl")} className="exchange-curl" />
      </div>
      {!detail.verified && <p className="exchange-warning" role="status">{verificationText(detail)}</p>}
      <Message title={t("Request")} message={detail.request} />
      <Message title={t("Response")} message={detail.response} />
      <p className="muted exchange-footnote">
        {t("Captured by the egress proxy while OmniWarrant ran the proof of concept. Credentials are masked, a body is cut at 32 KB, and a compressed body is shown decoded. The curl text is only text: nothing here sends the request again.")}
      </p>
    </div>
  );
}
