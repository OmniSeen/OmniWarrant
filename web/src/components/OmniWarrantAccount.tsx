import { useCallback, useEffect, useState } from "react";
import type { AccountResponse, AccountView } from "../../../src/shared/account";
import { ApiError, errorMessage, request } from "../api";
import { Button } from "./controls/Button";
import { ErrorBanner, Loading } from "./ui";

/** Loads the OmniWarrant account, and checks again every two seconds while a sign-in waits for approval. */
export function useOmniWarrantAccount() {
  const [account, setAccount] = useState<AccountView>();
  const [error, setError] = useState<string | null>(null);
  /** False when this install has the account turned off (the server answers 404). */
  const [available, setAvailable] = useState(true);
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setAccount((await request<AccountResponse>("/account", { signal })).account);
      setError(null);
    } catch (failure) {
      if (signal?.aborted) return;
      if (failure instanceof ApiError && failure.status === 404) setAvailable(false);
      else setError(errorMessage(failure));
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const waiting = !!account?.pending;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [waiting, load]);
  return { account, setAccount, error, setError, available };
}

/** Settings → OmniWarrant account: the optional sign-in that lets pentests receive email. */
export function OmniWarrantAccountSettings() {
  const { account, setAccount, error, setError } = useOmniWarrantAccount();
  const [busy, setBusy] = useState(false);

  async function act(path: "/account/sign-in" | "/account/sign-out") {
    setBusy(true);
    setError(null);
    try {
      setAccount((await request<AccountResponse>(path, { method: "POST", body: "{}" })).account);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>OmniWarrant account</h2>
          <p>
            Optional. OmniWarrant scans and pentests without an account. Signing in gives each pentest its own inbox addresses, so it can
            finish sign-ups and logins that send a code or a link by email.
          </p>
        </div>
      </div>
      <ErrorBanner message={error ?? account?.error ?? null} />
      {!account ? (
        !error && <Loading />
      ) : (
        <div className="settings-rows">
          {account.signedIn ? (
            <div className="settings-row">
              <div className="settings-row-text">
                <span className="settings-row-title">Signed in{account.email ? ` as ${account.email}` : ""}</span>
                <span className="settings-row-desc">
                  {account.organization ? `Organization: ${account.organization}. ` : ""}New pentests get inbox addresses from OmniWarrant.
                </span>
              </div>
              <div className="settings-row-control account-actions">
                <Button className="button" disabled={busy} onClick={() => void act("/account/sign-out")}>
                  Sign out
                </Button>
              </div>
            </div>
          ) : account.pending ? (
            <div className="settings-row">
              <div className="settings-row-text">
                <span className="settings-row-title">
                  Approve the code <code className="account-code">{account.pending.userCode}</code> in your browser
                </span>
                <span className="settings-row-desc">Open OmniWarrant, check the code matches, and choose an organization. This page updates when you are signed in.</span>
              </div>
              <div className="settings-row-control account-actions">
                <a className="button primary" href={account.pending.verificationUrl} target="_blank" rel="noreferrer">
                  Open OmniWarrant
                </a>
                <Button className="button" disabled={busy} onClick={() => void act("/account/sign-out")}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="settings-row">
              <div className="settings-row-text">
                <span className="settings-row-title">Not signed in</span>
                <span className="settings-row-desc">Pentests run without inbox addresses, so they cannot complete email verification.</span>
              </div>
              <div className="settings-row-control account-actions">
                <Button className="button primary" disabled={busy} onClick={() => void act("/account/sign-in")}>
                  {busy ? "Starting…" : "Sign in with OmniWarrant"}
                </Button>
              </div>
            </div>
          )}
          <div className="settings-row">
            <div className="settings-row-text">
              <span className="settings-row-title">What is shared</span>
              <span className="settings-row-desc">
                Only mail sent to those addresses reaches OmniWarrant, and it is deleted after seven days. Your code, targets, findings and model keys stay on this
                machine.
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
