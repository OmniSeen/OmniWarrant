import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isNamedAuthorizer } from "../../../src/shared/authorizer";
import type { ScanResponse, SettingsResponse } from "../../../src/shared/contracts";
import { GITHUB_MESSAGES, appSlug, installUrl, repositoryLink, type GitHubRepositoriesResponse, type GitHubStatus, type GitHubStatusResponse } from "../../../src/shared/github";
import { providerLabel } from "../../../src/shared/providers";
import { errorMessage, request } from "../api";
import { routeHash } from "../App";
import { Button } from "../components/controls/Button";
import { Checkbox } from "../components/controls/Checkbox";
import { Input } from "../components/controls/Input";
import { CircleAlert, GitHub, Play, RefreshCw } from "../components/icons";
import { ErrorBanner, Loading, SearchField, Spinner, relative } from "../components/ui";
import { t } from "../i18n";
import { tRich } from "../i18n/rich";
import { hashParts } from "../url-state";
import "./pentests/authorization-notice.css";
import "./settings.css";
import "./github.css";

const NEW_APP = "https://github.com/settings/apps/new";
const YOUR_APPS = "https://github.com/settings/apps";
const NEW_REPOSITORY = "https://github.com/new";

type Started = (scan: ScanResponse["scan"]) => void;

/** "Run this scan again" of an audit: back to its form with the link filled in, where the confirmation is asked again. */
export const openPublicAudit = (link: string) => { window.location.hash = `/github/public?link=${encodeURIComponent(link)}`; };

/** A link that leaves for GitHub in a new tab; the dashboard itself never loads it. */
const Outside = ({ href, children, className }: { href: string; children: string; className?: string }) => (
  <a className={className} href={href} target="_blank" rel="noreferrer">{children}</a>
);

/**
 * GitHub, in two parts: "My repositories" (connect an account, then scan one of its repositories) and "Audit a public
 * repository" (scan one named by a link, after confirming being authorized to). Both only read code, on this machine
 * (src/core/github.ts). Opening the page reads this machine only; GitHub is reached once the person asks.
 */
export function GitHubPage({ tab, onStarted }: { tab?: string; onStarted: Started }) {
  const part = tab === "public" ? "public" : "mine";
  const [status, setStatus] = useState<GitHubStatus>();
  const [list, setList] = useState<GitHubRepositoriesResponse>();
  const [ai, setAi] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listing, setListing] = useState(false);
  const [analyzing, setAnalyzing] = useState<string>();
  const [query, setQuery] = useState("");
  const [clientId, setClientId] = useState("");
  const [appLink, setAppLink] = useState("");
  const setup = useRef<HTMLDetailsElement>(null);
  const clientIdInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void request<GitHubStatusResponse>("/github", { signal })
      .then((result) => { if (!signal.aborted) setStatus(result.github); })
      .catch((failure) => { if (!signal.aborted) setError(errorMessage(failure)); });
    void request<SettingsResponse>("/settings", { signal })
      .then(({ settings }) => { if (!signal.aborted) setAi(`${providerLabel(settings.provider, settings.customEndpoints)} · ${settings.model}`); })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  // What went wrong on one part is not said on the other.
  useEffect(() => setError(null), [part]);

  const loadRepositories = useCallback(async (signal?: AbortSignal) => {
    setListing(true);
    setError(null);
    try {
      const result = await request<GitHubRepositoriesResponse>("/github/repositories", { method: "POST", body: "{}", signal, timeoutMs: 120_000 });
      if (!signal?.aborted) setList(result);
    } catch (failure) {
      if (signal?.aborted) return;
      setError(errorMessage(failure));
      // A connection that expired is erased while listing: the page then offers to connect again.
      const result = await request<GitHubStatusResponse>("/github", { signal }).catch(() => undefined);
      if (result && !signal?.aborted) setStatus(result.github);
    } finally {
      if (!signal?.aborted) setListing(false);
    }
  }, []);
  // The list loads by itself when "My repositories" is shown and an account is connected.
  useEffect(() => {
    if (!status?.connected) { setList(undefined); return; }
    if (part !== "mine") return;
    const controller = new AbortController();
    void loadRepositories(controller.signal);
    return () => controller.abort();
  }, [status?.connected, part, loadRepositories]);

  // While a code waits to be approved, look again as often as GitHub allows. Leaving the page stops looking.
  const code = status?.pending?.userCode, interval = status?.pending?.intervalSeconds;
  useEffect(() => {
    if (!code || !interval) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void request<GitHubStatusResponse>("/github/connect/poll", { method: "POST", body: "{}", signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) { setStatus(result.github); setError(null); } })
        .catch((failure) => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    }, (interval + 1) * 1000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [code, interval]);

  async function change(path: string, method: "POST" | "DELETE", body: object) {
    setBusy(true);
    setError(null);
    try {
      setStatus((await request<GitHubStatusResponse>(path, { method, body: JSON.stringify(body) })).github);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  function connect(event?: FormEvent) {
    event?.preventDefault();
    if (!status || busy) return;
    if (!status.clientId && !clientId.trim()) {
      if (setup.current) setup.current.open = true;
      clientIdInput.current?.focus();
      return;
    }
    void change("/github/connect", "POST", { ...(clientId.trim() ? { clientId: clientId.trim() } : {}), ...(appLink.trim() ? { appLink: appLink.trim() } : {}) });
  }
  const disconnect = () => void change("/github/connection", "DELETE", {});

  async function analyze(repository: string) {
    setAnalyzing(repository);
    setError(null);
    try {
      const result = await request<ScanResponse>("/github/analyze", { method: "POST", body: JSON.stringify({ repository }), timeoutMs: 11 * 60_000 });
      onStarted(result.scan);
    } catch (failure) {
      setError(errorMessage(failure));
      setAnalyzing(undefined);
    }
  }

  const slug = appSlug(appLink);
  const install = slug ? installUrl(slug) : status?.installUrl;
  const shown = list?.repositories.filter((item) => item.fullName.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const problem = error ?? (part === "mine" ? status?.problem : undefined);

  const signIn = status && !status.connected && (
    <>
      <div className="github-banner">
        <GitHub size={16} />
        <span>{t("Connect your GitHub account")}</span>
        <Button className="button primary" onClick={() => connect()} disabled={busy || !!status.pending}>{t("Connect GitHub")}</Button>
      </div>
      {status.pending && (
        <section className="settings-card" role="status">
          <div className="settings-card-header">
            <div>
              <h2>{t("Enter this code on GitHub")}</h2>
              <p><Outside href={status.pending.verificationUri}>{t("Open github.com/login/device")}</Outside></p>
            </div>
          </div>
          <p className="github-code">{status.pending.userCode}</p>
          <p className="helper github-waiting"><Spinner size={12} /> {t("Waiting for you to approve on GitHub…")}</p>
          <Button className="button" onClick={disconnect} disabled={busy}>{t("Cancel")}</Button>
        </section>
      )}
      <section className="settings-card">
        <p className="helper">{t("No password and no token to paste. OmniWarrant can read the repositories you choose and cannot change them. Nothing is sent to GitHub until you press Connect GitHub.")}</p>
        <details className="github-setup" ref={setup} open={!status.clientId}>
          <summary>{t("One-time setup: your GitHub App")}</summary>
          <ol>
            <li>{tRich("Open {link} and give the app a name and any homepage address.", { link: <Outside href={NEW_APP}>github.com/settings/apps/new</Outside> })}</li>
            <li>{t("Tick “Enable Device Flow”. Under Webhook, untick “Active”.")}</li>
            <li>{t("Under Repository permissions, set Contents to Read-only and Metadata to Read-only, and nothing else.")}</li>
            <li>{t("Create the app, then copy its Client ID and its public link into the fields below.")}</li>
            <li>
              {t("Install the app on your account and choose the repositories it may read.")}{" "}
              {install && <Outside href={install}>{t("Install the app")}</Outside>}
            </li>
          </ol>
          <form className="github-form" onSubmit={connect} noValidate>
            <label className="field">
              <span className="field-label">{t("Client ID")}</span>
              <Input ref={clientIdInput} value={clientId} onChange={(event) => setClientId(event.target.value)} placeholder={status.clientId || "Iv23li…"} maxLength={80} autoComplete="off" spellCheck={false} />
            </label>
            <label className="field">
              <span className="field-label">{t("Public link of the app")}</span>
              <Input value={appLink} onChange={(event) => setAppLink(event.target.value)} placeholder="https://github.com/apps/…" maxLength={200} autoComplete="off" spellCheck={false} />
            </label>
            <Button type="submit" className="button" disabled={busy || !!status.pending || (!clientId.trim() && !status.clientId)}>{t("Save and connect")}</Button>
          </form>
        </details>
      </section>
    </>
  );

  const repositories = status?.connected && (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("My repositories")}</h2>
          <p>{t("Analyze copies the repository to this computer and scans it with {ai}: excerpts of its source go to that AI. The code is read, never run.", { ai })}</p>
        </div>
      </div>
      {!list ? (
        listing && <Loading />
      ) : list.repositories.length === 0 ? (
        <div className="github-empty">
          <p>{t("You have no repository here yet. We advise creating one:")}</p>
          <ol>
            <li>{tRich("Open {link}.", { link: <Outside href={NEW_REPOSITORY}>github.com/new</Outside> })}</li>
            <li>{t("Give it a name, choose Private or Public, then press Create repository.")}</li>
            <li>{t("Add your code to it: GitHub shows the commands to type on the next page, or press “uploading an existing file”.")}</li>
            <li>{t("Let your GitHub App read it, then press Refresh.")}</li>
          </ol>
          <p>
            {list.installed ? t("Already have repositories? Choose which ones your GitHub App may read.") : t("Your GitHub App is not installed on your account yet.")}{" "}
            {list.installUrl
              ? <Outside href={list.installUrl}>{list.installed ? t("Choose repositories") : t("Install the app")}</Outside>
              : <Outside href={YOUR_APPS}>{t("Open your GitHub Apps, then press Install App")}</Outside>}
          </p>
        </div>
      ) : (
        <>
          <div className="toolbar">
            <SearchField value={query} onChange={setQuery} placeholder={t("Search repositories")} />
          </div>
          <ul className="github-repositories">
            {shown.map((repository) => (
              <li key={repository.fullName}>
                <div className="github-repository">
                  <span className="github-repository-name">
                    {repository.fullName}
                    {repository.private && <span className="github-private">{t("Private")}</span>}
                  </span>
                  {repository.description && <span className="github-repository-note">{repository.description}</span>}
                </div>
                {repository.updatedAt && <span className="github-repository-note">{relative(repository.updatedAt)}</span>}
                <Button className="button" onClick={() => void analyze(repository.fullName)} disabled={!!analyzing} aria-label={t("Analyze {repository}", { repository: repository.fullName })}>
                  {analyzing === repository.fullName ? <Spinner size={12} /> : <Play size={12} />}
                  {analyzing === repository.fullName ? t("Copying…") : t("Analyze")}
                </Button>
              </li>
            ))}
          </ul>
          {shown.length === 0 && <p className="helper">{t("No repository matches.")}</p>}
          {list.truncated && <p className="helper">{t("Only the first repositories are listed.")}</p>}
        </>
      )}
    </section>
  );

  return (
    <section className="page settings-layout github-page">
      <div className="pagebar">
        <div className="page-title">
          <h1>GitHub</h1>
          {status?.connected && <span className="muted">{status.login ? t("Connected as {login}", { login: status.login }) : t("Connected")}</span>}
        </div>
        {status?.connected && (
          <div className="actions">
            {part === "mine" && (
              <Button className="button" onClick={() => void loadRepositories()} disabled={listing || !!analyzing}>
                {listing ? <Spinner size={12} /> : <RefreshCw size={12} />}
                {t("Refresh")}
              </Button>
            )}
            {status.installUrl && <Outside className="button" href={status.installUrl}>{t("Choose repositories")}</Outside>}
            <Button className="button" onClick={disconnect} disabled={busy || !!analyzing}>{t("Disconnect")}</Button>
          </div>
        )}
      </div>
      <nav className="view-tabs settings-tabs" aria-label={t("GitHub sections")}>
        <a href={routeHash("github")} aria-current={part === "mine" ? "page" : undefined}>{t("My repositories")}</a>
        <a href={routeHash("github", "public")} aria-current={part === "public" ? "page" : undefined}>{t("Audit a public repository")}</a>
      </nav>
      <ErrorBanner message={problem ? t(problem) : null} />
      <div className="settings-scroll">
        <div className="settings-cards github-cards">
          {part === "public"
            ? <PublicAudit ai={ai} onStarted={onStarted} onError={setError} />
            : !status ? !error && <Loading /> : status.connected ? repositories : signIn}
        </div>
      </div>
    </section>
  );
}

/**
 * Audit a public repository from its link. Nothing starts until the person says who authorized it and ticks the box, which
 * is empty every time: on arriving, after a change of link and after an attempt. The server refuses it without them and
 * keeps them with the scan.
 */
function PublicAudit({ ai, onStarted, onError }: { ai: string; onStarted: Started; onError: (message: string | null) => void }) {
  const [link, setLink] = useState(() => hashParts().params.get("link") ?? "");
  const [authorizedBy, setAuthorizedBy] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [running, setRunning] = useState(false);
  const known = !!repositoryLink(link);
  const ready = known && confirmed && isNamedAuthorizer(authorizedBy) && !running;

  async function audit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setRunning(true);
    setConfirmed(false);
    onError(null);
    try {
      const result = await request<ScanResponse>("/github/audit", {
        method: "POST",
        body: JSON.stringify({ link: link.trim(), authorization: { confirmed: true, authorizedBy: authorizedBy.trim() } }),
        timeoutMs: 11 * 60_000,
      });
      onStarted(result.scan);
    } catch (failure) {
      onError(errorMessage(failure));
      setRunning(false);
    }
  }

  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("Audit a public repository")}</h2>
          <p>{t("Paste the link of a public repository on github.com. No account is needed, and private repositories are not read here.")}</p>
        </div>
      </div>
      <form className="github-form" onSubmit={audit} noValidate>
        <label className="field">
          <span className="field-label">{t("Repository link")}</span>
          <Input value={link} onChange={(event) => { setLink(event.target.value); setConfirmed(false); }} placeholder="https://github.com/owner/repository" maxLength={500} autoComplete="off" spellCheck={false} />
        </label>
        {link.trim() && !known && <p className="helper" role="status">{t(GITHUB_MESSAGES.badLink)}</p>}
        <div className="authz-notice" role="note">
          <CircleAlert size={15} className="authz-notice-icon" aria-hidden />
          <div className="authz-notice-text">
            <p>{t("Reading public code is fine. Testing the running service needs its owner's permission, and report what you find privately to the maintainers.")}</p>
          </div>
        </div>
        <label className="field">
          <span className="field-label">{t("Authorized by")}</span>
          <Input value={authorizedBy} onChange={(event) => setAuthorizedBy(event.target.value)} maxLength={200} autoComplete="off" />
        </label>
        <label className="checkbox-label">
          <Checkbox checked={confirmed} disabled={running} onCheckedChange={setConfirmed} />
          {t("I am authorized to audit this repository")}
        </label>
        <Button type="submit" className="button primary" disabled={!ready}>
          {running ? <Spinner size={12} /> : <Play size={12} />}
          {running ? t("Copying…") : t("Audit")}
        </Button>
      </form>
      <p className="helper">{t("Only the code is analyzed, with {ai}: excerpts of its source go to that AI. Nothing is run or tested online.", { ai })}</p>
    </section>
  );
}
