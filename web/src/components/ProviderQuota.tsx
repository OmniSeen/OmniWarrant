import { useCallback, useEffect, useState } from "react";
import type { ProviderRef } from "../../../src/shared/providers";
import type { ProviderQuota as Quota, QuotaBalance, QuotaResponse } from "../../../src/shared/quota";
import { request } from "../api";
import { intlLocale, t, tServer } from "../i18n";
import { Button } from "./controls/Button";
import { ProviderIcon } from "./provider-icons";
import { dateTime, Spinner } from "./ui";
import "./provider-quota.css";

/** Set by the first press of "Show my quota", removed by Hide: until then no provider is asked anything. */
export const QUOTA_STORAGE_KEY = "omniwarrant-quota";
export const quotaShown = (): boolean => { try { return localStorage.getItem(QUOTA_STORAGE_KEY) === "on"; } catch { return false; } };
function remember(on: boolean) {
  try { if (on) localStorage.setItem(QUOTA_STORAGE_KEY, "on"); else localStorage.removeItem(QUOTA_STORAGE_KEY); }
  catch { /* Storage is blocked: the button is pressed again next time. */ }
}

function money(value: number, currency: string): string {
  if (currency === "credits") return t("{amount} credits", { amount: value.toLocaleString(intlLocale) });
  return new Intl.NumberFormat(intlLocale, { style: "currency", currency }).format(value);
}

function balanceText(balance: QuotaBalance): string {
  const amount = money(balance.amount, balance.currency);
  if (balance.kind === "spent") return t("{amount} spent", { amount });
  return balance.limit === undefined ? t("{amount} left", { amount }) : t("{amount} left of {limit}", { amount, limit: money(balance.limit, balance.currency) });
}

/** What one provider reported. */
export function QuotaEntry({ quota }: { quota: Quota }) {
  return (
    <div className="quota-entry">
      <p className="quota-provider">
        <ProviderIcon provider={quota.provider} size={13} />
        {quota.name}
        {quota.plan && <span className="quota-note">{quota.plan}</span>}
      </p>
      {quota.windows.map((limit, index) => {
        const label = tServer(limit.label), percent = Math.round(limit.usedPercent * 10) / 10, width = Math.min(100, percent);
        return (
          <div key={index} className="quota-window">
            <span>{label}</span>
            <span className="quota-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={width}>
              <span className="quota-fill" data-high={percent >= 90 || undefined} style={{ width: `${width}%` }} />
            </span>
            <span>{t("{percent}% used", { percent: percent.toLocaleString(intlLocale) })}</span>
            {limit.resetsAt && <span className="quota-note">{t("Resets {time}", { time: dateTime(limit.resetsAt) })}</span>}
          </div>
        );
      })}
      {quota.balances.map((balance, index) => <p key={index}>{balanceText(balance)}</p>)}
      {quota.reason && (
        <p className="quota-note">
          {tServer(quota.reason)}
          {quota.billingUrl && <> <a href={quota.billingUrl} target="_blank" rel="noreferrer">{t("Billing page")}</a></>}
        </p>
      )}
      <p className="quota-note">{t("Checked {time}", { time: dateTime(quota.checkedAt) })}</p>
    </div>
  );
}

/** What the providers say is left of the account: of one provider, or of every connected one. Asked only once the person has pressed the button. */
export function ProviderQuota({ provider, className = "" }: { provider?: ProviderRef; className?: string }) {
  const [shown, setShown] = useState(quotaShown);
  const [quotas, setQuotas] = useState<Quota[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);
    setError(undefined);
    try {
      const data = await request<QuotaResponse>("/quota", { method: "POST", body: JSON.stringify(provider ? { provider } : {}), timeoutMs: 90_000, signal });
      if (!signal?.aborted) setQuotas(data.quotas);
    } catch (failure) {
      if (!signal?.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    }
    if (!signal?.aborted) setBusy(false);
  }, [provider]);
  useEffect(() => {
    if (!shown) return;
    const abort = new AbortController();
    setQuotas(undefined);
    void load(abort.signal);
    return () => abort.abort();
  }, [shown, load]);

  if (!shown) {
    return (
      <div className={`quota ${className}`}>
        <div className="quota-head">
          <Button className="button" onClick={() => { remember(true); setShown(true); }}>{t("Show my quota")}</Button>
        </div>
      </div>
    );
  }
  return (
    <div className={`quota ${className}`} aria-live="polite" aria-busy={busy}>
      <div className="quota-head">
        <span className="quota-title">{t("Provider quota")}</span>
        <Button className="button" disabled={busy} onClick={() => void load()}>{t("Refresh")}</Button>
        <Button className="button" onClick={() => { remember(false); setShown(false); }}>{t("Hide")}</Button>
      </div>
      {error && <p className="quota-note" role="alert">{tServer(error)}</p>}
      {busy && !quotas && <p className="quota-note"><Spinner /> {t("Asking your providers…")}</p>}
      {quotas?.length === 0 && <p className="quota-note">{t("No provider is connected.")}</p>}
      {quotas?.map(quota => <QuotaEntry key={quota.provider} quota={quota} />)}
    </div>
  );
}
