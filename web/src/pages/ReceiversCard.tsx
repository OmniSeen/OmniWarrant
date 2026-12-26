import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ReceiversView } from "../../../src/shared/receivers";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Input } from "../components/controls/Input";
import { Switch } from "../components/controls/Switch";
import { ErrorBanner } from "../components/ui";
import { t } from "../i18n";
import { RECEIVERS_SETTINGS } from "./pentests/ReceiversStatus";

/**
 * Settings > Tools: the mailbox for e-mail flows and the callback receiver for blind flaws. The mailbox is off until set up
 * here and the receiver for labs is on until switched off here; the password and the token are saved and never shown again,
 * and the consent dialog names what every run would use.
 */
export function ReceiversCard() {
  const [view, setView] = useState<ReceiversView>();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [trap, setTrap] = useState("");
  const [imap, setImap] = useState({ host: "", port: "993", user: "", address: "", password: "" });
  const [own, setOwn] = useState({ url: "", token: "" });

  function show(next: ReceiversView) {
    setView(next);
    setTrap(next.mailbox.trapUrl ?? "");
    const saved = next.mailbox.imap;
    setImap({ host: saved?.host ?? "", port: String(saved?.port ?? 993), user: saved?.user ?? "", address: saved?.address ?? "", password: "" });
    setOwn({ url: next.callback.own?.url ?? "", token: "" });
  }
  useEffect(() => {
    let current = true;
    request<{ receivers: ReceiversView }>("/tools/receivers").then((result) => { if (current) show(result.receivers); }, (failure) => { if (current) setError(errorMessage(failure)); });
    return () => { current = false; };
  }, []);

  // A link from a pentest's status leads to this card, below the others of the page: once loaded, it is scrolled to.
  const element = useRef<HTMLElement>(null);
  const loaded = !!view;
  useEffect(() => { if (loaded && window.location.hash.startsWith(RECEIVERS_SETTINGS)) element.current?.scrollIntoView(); }, [loaded]);

  // A part that is not sent is kept as saved; null removes it.
  async function save(kind: "mailbox" | "callback", body: object) {
    setSaving(true);
    setError(null);
    try { show((await request<{ receivers: ReceiversView }>(`/tools/receivers/${kind}`, { method: "POST", body: JSON.stringify(body) })).receivers); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setSaving(false); }
  }

  const imapInput = imap.host && imap.user && imap.address && imap.password
    ? { host: imap.host, port: Number(imap.port), user: imap.user, address: imap.address, password: imap.password } : undefined;
  function saveMailbox(event: FormEvent) {
    event.preventDefault();
    void save("mailbox", { trapUrl: trap.trim() || null, ...(imapInput ? { imap: imapInput } : {}) });
  }

  return (
    <section className="settings-card" ref={element}>
      <ErrorBanner message={error} />
      <div className="settings-card-header">
        <div>
          <h2>{t("Mailbox and callbacks")}</h2>
          <p>{t("For pentests: a mailbox to follow password reset, confirmation and invitation messages, and a receiver for flaws that only show when the target calls out. The mailbox is off until you set it up. The receiver for labs is on unless you switch it off; a real target needs your own address. Without them the report says these were not tested.")}</p>
        </div>
      </div>
      <form className="settings-rows" onSubmit={saveMailbox}>
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-title" htmlFor="receivers-trap">{t("Mail trap for labs")}</label>
            <span className="settings-row-desc">{t("The address of a MailHog trap on this computer. Used only when every target is on this computer.")}</span>
          </div>
          <div className="settings-row-control"><Input id="receivers-trap" value={trap} placeholder="http://localhost:8025" onChange={(event) => setTrap(event.target.value)} /></div>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-title">{t("Your mailbox for real targets")}</span>
            <span className="settings-row-desc">{view?.mailbox.imap ? t("A password is saved. Type it again to change anything here.") : t("IMAP over TLS. Only mail sent to each run's own + addresses is read. Use an app password if your provider offers one.")}</span>
          </div>
          <div className="settings-row-control tools-key">
            <Input aria-label={t("IMAP server")} placeholder={t("IMAP server")} value={imap.host} onChange={(event) => setImap({ ...imap, host: event.target.value })} />
            <Input aria-label={t("Server port")} inputMode="numeric" value={imap.port} onChange={(event) => setImap({ ...imap, port: event.target.value })} />
            <Input aria-label={t("User name")} placeholder={t("User name")} autoComplete="off" value={imap.user} onChange={(event) => setImap({ ...imap, user: event.target.value })} />
            <Input aria-label={t("Email address")} placeholder={t("Email address")} value={imap.address} onChange={(event) => setImap({ ...imap, address: event.target.value })} />
            <Input aria-label={t("Password")} placeholder={t("Password")} type="password" autoComplete="new-password" value={imap.password} onChange={(event) => setImap({ ...imap, password: event.target.value })} />
          </div>
        </div>
        <div className="settings-row">
          <Button type="submit" className="button" disabled={saving || !view}>{t("Save")}</Button>
          {view?.mailbox.imap && <Button type="button" className="button" disabled={saving} onClick={() => void save("mailbox", { imap: null })}>{t("Remove your mailbox")}</Button>}
        </div>
      </form>
      <div className="settings-rows">
        <div className="settings-row">
          <div className="settings-row-text">
            <label className="settings-row-title" htmlFor="receivers-lab">{t("Callback receiver for labs")}</label>
            <span className="settings-row-desc">{t("Runs on this computer only, while a lab is tested. A lab in a container reaches it with Docker Desktop.")}</span>
          </div>
          <div className="settings-row-control">
            <Switch id="receivers-lab" checked={view?.callback.lab === true} disabled={saving || !view} onCheckedChange={(checked) => void save("callback", { lab: checked })} />
          </div>
        </div>
        <form className="settings-row" onSubmit={(event) => { event.preventDefault(); void save("callback", { own: { url: own.url.trim(), token: own.token.trim() } }); }}>
          <div className="settings-row-text">
            <span className="settings-row-title">{t("Your callback receiver for real targets")}</span>
            <span className="settings-row-desc">{t("Run omniwarrant receiver on a server of yours, publish it over https, then enter its address and token. No public service is used.")}</span>
          </div>
          <div className="settings-row-control tools-key">
            <Input aria-label={t("Receiver address")} placeholder="https://receiver.example.com" value={own.url} onChange={(event) => setOwn({ ...own, url: event.target.value })} />
            <Input aria-label={t("Token")} placeholder={t("Token")} type="password" autoComplete="off" value={own.token} onChange={(event) => setOwn({ ...own, token: event.target.value })} />
            <Button type="submit" className="button" disabled={saving || !view || !own.url.trim() || !own.token.trim()}>{t("Save")}</Button>
            {view?.callback.own && <Button type="button" className="button" disabled={saving} onClick={() => void save("callback", { own: null })}>{t("Remove")}</Button>}
          </div>
        </form>
      </div>
    </section>
  );
}
