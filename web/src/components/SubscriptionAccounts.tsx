import { useEffect, useState } from "react";
import type { SubscriptionAccountView, SubscriptionActionInput, SubscriptionActionResponse, SubscriptionId, SubscriptionsResponse, SubscriptionView } from "../../../src/shared/providers";
import { providerLabel } from "../../../src/shared/providers";
import { errorMessage, request } from "../api";
import { msg, t, tServer } from "../i18n";
import { Button } from "./controls/Button";
import { Dialog, DialogDescription, DialogTitle } from "./controls/Dialog";
import { dateTime, ErrorBanner, Spinner } from "./ui";

/** Said once on each card. */
export const ACCOUNTS_TERMS = msg("Using several accounts to get past usage limits may breach Anthropic's or OpenAI's terms and get your accounts suspended. Check their terms.");
/** Said before every sign-in: the browser may already hold a session. */
export const CHECK_ADDRESS = msg("The program's own sign-in opens in a terminal and your browser. Your browser may already be signed in: check the e-mail address it shows before you approve. To use another account, copy the address the terminal shows into a private window.");
const COMPUTER_LOGIN = msg("The account signed in on this computer");

/** The accounts the consent dialog names, read from what is stored: no program is started for it. */
export function useSubscriptionAccounts(enabled: boolean): SubscriptionView[] {
  const [programs, setPrograms] = useState<SubscriptionView[]>([]);
  useEffect(() => {
    if (!enabled) { setPrograms([]); return; }
    let current = true;
    void request<SubscriptionsResponse>("/providers/subscriptions?stored=1").then(found => { if (current) setPrograms(found.programs ?? []); }, () => {});
    return () => { current = false; };
  }, [enabled]);
  return programs;
}

const name = (account: SubscriptionAccountView) => account.email ?? (account.added ? (account.apiKey ? t("Key saved") : t("Waiting for sign-in")) : t(COMPUTER_LOGIN));

/** In the consent dialog: every account the target's data may go through. */
export function ConsentAccounts({ program }: { program: SubscriptionView }) {
  const listed = program.accounts.filter(account => account.signedIn || !account.added);
  return (
    <div className="pentest-consent-providers" role="group" aria-label={t("{name} accounts", { name: providerLabel(program.id) })}>
      <p>{t("{name} accounts: at a usage limit the next one is used, and the target's data may go through any of them", { name: providerLabel(program.id) })}</p>
      <ul>{listed.map(account => <li key={account.id}>{name(account)}</li>)}</ul>
    </div>
  );
}

type Pending = { input: SubscriptionActionInput; title: string; text: string; action: string };

/** On the Claude Code and Codex cards of Settings: install, sign in, and the accounts in the order they are used. */
export function SubscriptionAccounts({ id, disabled, ready, onSignedIn }: { id: SubscriptionId; disabled: boolean; ready: boolean; onSignedIn?: () => void }) {
  // null: this dashboard has no accounts to show (a demonstration).
  const [view, setView] = useState<SubscriptionView | null>();
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<string>();
  const [command, setCommand] = useState<string>();
  const [asked, setAsked] = useState<Pending>();
  const [round, setRound] = useState(0);
  const label = providerLabel(id);

  const show = (found: SubscriptionsResponse) => {
    const next = found.programs?.find(program => program.id === id);
    setView(next ?? null);
    if (found.refused) { setRefused(found.refused); setWaiting(false); }
    const signedIn = !!next?.accounts.some(account => account.signedIn);
    if (signedIn && !ready) onSignedIn?.();
    if (next && next.accounts.every(account => account.signedIn)) setWaiting(false);
  };
  useEffect(() => {
    let current = true;
    void request<SubscriptionsResponse>("/providers/subscriptions", { timeoutMs: 60_000 })
      .then(found => { if (current) show(found); }, failure => { if (current) setError(errorMessage(failure)); });
    return () => { current = false; };
  }, [id, round]);
  // A sign-in happens in another window: look again while one is awaited.
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setRound(value => value + 1), 5000);
    return () => clearTimeout(timer);
  }, [waiting, view]);

  async function act(input: SubscriptionActionInput) {
    setBusy(true); setError(null); setRefused(undefined); setCommand(undefined);
    try {
      const found = await request<SubscriptionActionResponse>(`/providers/subscriptions/${id}`, { method: "POST", body: JSON.stringify(input), timeoutMs: 25 * 60_000 });
      show(found);
      if (found.login) { setWaiting(true); if (!found.login.opened) setCommand(found.login.command); }
      if (input.action === "install") onSignedIn?.();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally { setBusy(false); }
  }

  const signIn = (account?: string): Pending => ({ input: { action: "signin", ...(account ? { account } : {}) }, title: t("Sign in to {name}", { name: label }), text: t(CHECK_ADDRESS), action: t("Sign in") });
  const off = disabled || busy;
  if (view === null) return null;
  if (!view) return error ? <ErrorBanner message={error} /> : <p className="provider-field-hint" role="status">{t("Checking…")}</p>;
  const current = view.accounts.find(account => !account.added);
  return (
    <div className="subscription-accounts">
      {!view.installed ? (
        <div className="provider-row-actions">
          <Button className="button primary" disabled={off} onClick={() => setAsked({
            input: { action: "install" }, title: t("Install {name}?", { name: label }), action: t("Install"),
            text: t("This downloads the official package {package} {version} from npm (registry.npmjs.org) into OmniWarrant's data folder. It takes about {size} MB on disk.", { package: view.package.name, version: view.package.version, size: view.package.sizeMb }),
          })}>{busy ? <><Spinner size={12} /> {t("Installing…")}</> : t("Install")}</Button>
        </div>
      ) : (
        <>
          <span className="provider-field-label">{t("Accounts, in the order they are used")}</span>
          <ul className="subscription-account-list">
            {view.accounts.map((account, index) => (
              <li key={account.id}>
                <span className="subscription-account-name">
                  {name(account)}
                  <small>
                    {[account.plan && t("{plan} plan", { plan: account.plan.charAt(0).toUpperCase() + account.plan.slice(1) }),
                      account.added ? undefined : t("This computer"),
                      !account.signedIn ? t("Not signed in") : undefined,
                      account.limited ? (account.limitedUntil ? t("Usage limit reached. Available again: {time}", { time: dateTime(account.limitedUntil) }) : t("Usage limit reached")) : undefined,
                    ].filter(Boolean).join(" · ")}
                  </small>
                </span>
                {!account.signedIn && <Button className="button" disabled={off} onClick={() => setAsked(signIn(account.added ? account.id : undefined))}>{t("Sign in")}</Button>}
                {view.accounts.length > 1 && (
                  <>
                    <Button className="button" disabled={off || index === 0} aria-label={t("Use {account} earlier", { account: name(account) })} onClick={() => void act({ action: "move", account: account.id, by: -1 })}>↑</Button>
                    <Button className="button" disabled={off || index === view.accounts.length - 1} aria-label={t("Use {account} later", { account: name(account) })} onClick={() => void act({ action: "move", account: account.id, by: 1 })}>↓</Button>
                  </>
                )}
                {account.added && <Button className="button" disabled={off} onClick={() => setAsked({
                  input: { action: "remove", account: account.id }, title: t("Remove this account?"), action: t("Remove"),
                  text: t("{account} is removed, with the folder OmniWarrant made for it and the sign-in kept there.", { account: name(account) }),
                })}>{t("Remove")}</Button>}
              </li>
            ))}
          </ul>
          <div className="provider-row-actions">
            {current?.signedIn && <Button className="button" disabled={off} onClick={() => setAsked({ input: { action: "add" }, title: t("Add an account"), text: t(CHECK_ADDRESS), action: t("Add an account") })}>{t("Add an account")}</Button>}
          </div>
          <p className="provider-field-hint subscription-terms">{t(ACCOUNTS_TERMS)}</p>
        </>
      )}
      {waiting && <p className="provider-field-hint" role="status">{t("Finish the sign-in in the terminal that opened.")}</p>}
      {command && <p className="provider-field-hint" role="alert">{t("No terminal could be opened. Run this yourself:")} <code>{command}</code></p>}
      {refused && <p className="provider-field-error" role="alert">{t("{email} is already in the list, so the account just added was removed.", { email: refused })}</p>}
      <ErrorBanner message={error && tServer(error)} />
      <Dialog open={!!asked} onOpenChange={next => { if (!next) setAsked(undefined); }}>
        {asked && (
          <>
            <div className="dialog-header"><DialogTitle>{asked.title}</DialogTitle></div>
            <div className="dialog-body"><DialogDescription>{asked.text}</DialogDescription></div>
            <div className="dialog-footer">
              <Button className="button" onClick={() => setAsked(undefined)}>{t("Cancel")}</Button>
              <Button className="button primary" onClick={() => { const { input } = asked; setAsked(undefined); void act(input); }}>{asked.action}</Button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}
