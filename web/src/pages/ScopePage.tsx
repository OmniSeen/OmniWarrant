import { useState, type FormEvent, type ReactNode } from "react";
import {
  clientNameOf, filterScopes, localDay, scopeStatus, type Client, type LibraryResponse, type Scope,
} from "../../../src/shared/scope-library";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Dialog, DialogDescription, DialogTitle } from "../components/controls/Dialog";
import { Input } from "../components/controls/Input";
import { Select } from "../components/controls/Select";
import { Textarea } from "../components/controls/Textarea";
import { Lock, Plus, X } from "../components/icons";
import { EmptyState, ErrorBanner, Loading, SearchField } from "../components/ui";
import { useUrlState } from "../url-state";
import { usePoll } from "./pentests/use-poll";
import { bodyFromDraft, clientDraftProblem, draftFromScope, emptyScopeDraft, hostsLine, scopeDraftProblem, validityText, type ScopeDraft } from "./scope-view";
import { t } from "../i18n";
import "./scope.css";

/**
 * Scope: the saved scopes and clients (src/shared/scope-library.ts). A saved scope names who authorized a test, the day, a reference, where
 * the written permission is kept and the hosts it covers, so the next pentest for the same client does not start from nothing; the new
 * pentest's Targets step offers them. They are kept on this machine and nothing is synchronized anywhere. A saved scope is a record, not
 * consent: a pentest that uses one still asks for its own confirmation, and its box starts empty.
 */
export function ScopePage() {
  const { data, error, loading, reload } = usePoll<LibraryResponse>("/scopes", 15_000);
  const [query, setQuery] = useUrlState("q", "");
  const [client, setClient] = useUrlState("client", "all");
  const [editing, setEditing] = useState<Scope | "new" | null>(null);
  const [editingClient, setEditingClient] = useState<Client | "new" | null>(null);
  const today = localDay(new Date());
  const scopes = data?.scopes ?? [];
  const clients = data?.clients ?? [];
  const shown = filterScopes(scopes, clients, { query, client });

  return (
    <section className="page scope-page">
      <div className="pagebar">
        <div className="page-title">
          <h1>{t("Scope")}</h1>
          {data && <span className="muted">{`${scopes.length === 1 ? t("1 saved scope") : t("{count} saved scopes", { count: scopes.length })} · ${clients.length === 1 ? t("1 client") : t("{count} clients", { count: clients.length })}`}</span>}
        </div>
        <div className="actions">
          <Button className="button" onClick={() => setEditingClient("new")}>{t("New client")}</Button>
          <Button className="button primary" onClick={() => setEditing("new")}>
            <Plus size={12} />
            {t("New scope")}
          </Button>
        </div>
      </div>
      <p className="scope-note">
        {t("A saved scope records what a client agreed to have tested: who authorized it, when, the reference, where the written permission is kept and the hosts it covers. The new pentest's Targets step offers them. It is a record, not consent: every pentest still asks you to confirm, and its box starts empty. Everything stays on this machine.")}
      </p>
      <ErrorBanner message={error} />
      {loading ? (
        <Loading />
      ) : scopes.length === 0 && clients.length === 0 ? (
        <EmptyState
          title={t("No saved scopes yet")}
          icon={Lock}
          action={
            <Button className="button primary" onClick={() => setEditing("new")}>
              <Plus size={12} />
              {t("New scope")}
            </Button>
          }
        >
          {t("Save the hosts a client authorized you to test, with who said so and when, and reuse them in the next pentest.")}
        </EmptyState>
      ) : (
        <>
          <div className="toolbar">
            <SearchField value={query} onChange={setQuery} placeholder={t("Search scopes")} />
            {clients.length > 0 && (
              <Select
                className="bar-filter"
                aria-label={t("Filter by client")}
                value={client}
                onValueChange={setClient}
                options={[{ value: "all", label: t("All clients") }, ...clients.map((item) => ({ value: item.id, label: item.name })), { value: "none", label: t("No client") }]}
              />
            )}
          </div>
          <div className="table-scroll">
            <table className="scope-table">
              <thead>
                <tr>
                  <th>{t("Scope")}</th>
                  <th>{t("Client")}</th>
                  <th>{t("Authorized")}</th>
                  <th>{t("Valid")}</th>
                  <th>{t("Covers")}</th>
                  <th aria-label={t("Edit")} />
                </tr>
              </thead>
              <tbody>
                {shown.map((scope) => {
                  const expired = scopeStatus(scope, today) === "expired";
                  return (
                    <tr key={scope.id} className="row-link" onClick={(event) => { if (!(event.target as HTMLElement).closest("a, button")) setEditing(scope); }}>
                      <td>
                        <span className="project-name">
                          <span className="truncate">{scope.name}</span>
                          {scope.reference && <small className="truncate">{scope.reference}</small>}
                        </span>
                      </td>
                      <td>{clientNameOf(scope, clients) ?? <span className="muted">{t("None")}</span>}</td>
                      <td>
                        <span className="project-name">
                          <span className="truncate">{scope.authorizedBy}</span>
                          <small>{scope.authorizedOn}</small>
                        </span>
                      </td>
                      <td><span className="scope-validity" data-expired={expired ? "true" : "false"}>{validityText(scope, today)}</span></td>
                      <td><span className="np-mono scope-hosts">{hostsLine(scope.include)}</span></td>
                      <td><Button className="button" onClick={() => setEditing(scope)}>{t("Edit")}</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {shown.length === 0 && <EmptyState title={t("No matching scopes")}>{t("Try another search or client.")}</EmptyState>}
          </div>
          <section className="scope-clients" aria-label={t("Clients")}>
            <h2>{t("Clients")}</h2>
            {clients.length === 0 ? (
              <p className="muted">{t("No clients yet. A client groups the scopes of one company, so the lists can be filtered by it.")}</p>
            ) : (
              <ul>
                {clients.map((item) => {
                  const count = scopes.filter((scope) => scope.clientId === item.id).length;
                  return (
                    <li key={item.id}>
                      <span className="scope-client-name">{item.name}</span>
                      <span className="muted">{count === 1 ? t("1 scope") : t("{count} scopes", { count })}</span>
                      <Button className="button" onClick={() => setEditingClient(item)}>{t("Edit")}</Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
      {editing && (
        <ScopeDialog
          scope={editing === "new" ? undefined : editing}
          clients={clients}
          today={today}
          startClient={client !== "all" && client !== "none" ? client : ""}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void reload(); }}
        />
      )}
      {editingClient && (
        <ClientDialog
          client={editingClient === "new" ? undefined : editingClient}
          scopes={scopes.filter((scope) => editingClient !== "new" && scope.clientId === editingClient.id).length}
          onClose={() => setEditingClient(null)}
          onSaved={() => { setEditingClient(null); void reload(); }}
        />
      )}
    </section>
  );
}

function DialogHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="run-setup-head">
      <DialogTitle className="dialog-title">{title}</DialogTitle>
      <button type="button" className="icon-button" aria-label={t("Close")} onClick={onClose}><X size={12} /></button>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="run-form-field">
      <span>{label}</span>
      {children}
      {hint && <small className="run-form-hint">{hint}</small>}
    </label>
  );
}

/** One request that changes the library; the sentence of a refusal is the server's own. */
async function send(path: string, method: "POST" | "PATCH" | "DELETE", body: unknown): Promise<void> {
  await request(path, { method, body: JSON.stringify(body) });
}

function ScopeDialog({ scope, clients, today, startClient, onClose, onSaved }: {
  scope: Scope | undefined; clients: Client[]; today: string; startClient: string; onClose: () => void; onSaved: () => void;
}) {
  const [draft, setDraft] = useState<ScopeDraft>(() => (scope ? draftFromScope(scope) : emptyScopeDraft(today, startClient)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof ScopeDraft>(key: K, value: ScopeDraft[K]) => { setError(null); setDraft((current) => ({ ...current, [key]: value })); };
  const problem = scopeDraftProblem(draft);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await work(); onSaved(); }
    catch (failure) { setError(errorMessage(failure)); setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (problem || busy) return;
    void run(() => send(scope ? `/scopes/${scope.id}` : "/scopes", scope ? "PATCH" : "POST", bodyFromDraft(draft)));
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} className="run-setup-dialog scope-dialog">
      <DialogHead title={scope ? t("Edit scope") : t("New scope")} onClose={onClose} />
      <DialogDescription className="scope-dialog-note">
        {t("A record of what was agreed. Using it in a pentest never counts as confirming that pentest.")}
      </DialogDescription>
      <form className="run-form" onSubmit={submit}>
        <div className="scope-form-grid">
          <Field label={t("Name")}>
            <Input autoFocus value={draft.name} maxLength={120} placeholder={t("Acme production, 2026 contract")} onChange={(event) => set("name", event.target.value)} />
          </Field>
          <Field label={t("Client")}>
            <Select
              aria-label={t("Client")}
              value={draft.clientId || "none"}
              onValueChange={(value) => set("clientId", value === "none" ? "" : value)}
              options={[{ value: "none", label: t("No client") }, ...clients.map((item) => ({ value: item.id, label: item.name }))]}
            />
          </Field>
          <Field label={t("Authorized by")} hint={t("Who gave permission. Required.")}>
            <Input value={draft.authorizedBy} maxLength={200} placeholder={t("Name of the system owner")} autoComplete="off" onChange={(event) => set("authorizedBy", event.target.value)} />
          </Field>
          <Field label={t("Reference")} hint={t("A contract, ticket or email that shows it.")}>
            <Input value={draft.reference} maxLength={200} placeholder="SOW-2026-14" autoComplete="off" onChange={(event) => set("reference", event.target.value)} />
          </Field>
          <Field label={t("Authorized on")}>
            <Input type="date" value={draft.authorizedOn} onChange={(event) => set("authorizedOn", event.target.value)} />
          </Field>
          <Field label={t("Valid until")} hint={t("Leave empty if the permission has no end. A scope past its end date cannot be used.")}>
            <Input type="date" value={draft.validUntil} onChange={(event) => set("validUntil", event.target.value)} />
          </Field>
        </div>
        <Field label={t("Where the permission is kept")} hint={t("In words, for people: a folder, a mailbox, a ticket. OmniWarrant keeps no copy of it.")}>
          <Textarea rows={2} value={draft.proof} maxLength={2000} placeholder={t("Signed rules of engagement, in the legal team's contracts folder")} onChange={(event) => set("proof", event.target.value)} />
        </Field>
        <Field label={t("Hosts it covers")} hint={t("One per line or separated by commas. *.example.com is that domain and everything under it; 203.0.113.0/24 is a range, which limits what you may add and is not a target by itself.")}>
          <Textarea className="np-mono" rows={4} value={draft.include} spellCheck={false} placeholder={t("app.example.com\n*.staging.example.com\n203.0.113.0/24")} onChange={(event) => set("include", event.target.value)} />
        </Field>
        <Field label={t("Never test")} hint={t("Hosts, domains, addresses or ranges to leave out even inside the above. They are added to a pentest's excluded hosts.")}>
          <Textarea className="np-mono" rows={2} value={draft.exclude} spellCheck={false} placeholder={t("pay.example.com\n10.0.0.0/8")} onChange={(event) => set("exclude", event.target.value)} />
        </Field>
        <Field label={t("Notes")}>
          <Textarea rows={2} value={draft.notes} maxLength={2000} onChange={(event) => set("notes", event.target.value)} />
        </Field>
        {problem && draft.name.trim() !== "" && <p className="np-error" role="alert">{problem}</p>}
        <ErrorBanner message={error} />
        <div className="run-form-actions scope-dialog-actions">
          {scope && (confirmDelete ? (
            <>
              <span className="muted">{t("Delete this scope? Pentests already set up from it keep what they were given.")}</span>
              <Button className="button danger" disabled={busy} onClick={() => void run(() => send(`/scopes/${scope.id}`, "DELETE", {}))}>{t("Delete scope")}</Button>
              <Button className="button" disabled={busy} onClick={() => setConfirmDelete(false)}>{t("Keep it")}</Button>
            </>
          ) : (
            <Button className="button" disabled={busy} onClick={() => setConfirmDelete(true)}>{t("Delete")}</Button>
          ))}
          <span className="scope-spacer" />
          <Button className="button" type="button" onClick={onClose} disabled={busy}>{t("Cancel")}</Button>
          <Button className="button primary" type="submit" disabled={busy || problem !== null}>{busy ? t("Saving") : t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function ClientDialog({ client, scopes, onClose, onSaved }: { client: Client | undefined; scopes: number; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState({ name: client?.name ?? "", notes: client?.notes ?? "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const problem = clientDraftProblem(draft);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await work(); onSaved(); }
    catch (failure) { setError(errorMessage(failure)); setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (problem || busy) return;
    void run(() => send(client ? `/clients/${client.id}` : "/clients", client ? "PATCH" : "POST", draft));
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} className="run-setup-dialog scope-dialog">
      <DialogHead title={client ? t("Edit client") : t("New client")} onClose={onClose} />
      <form className="run-form" onSubmit={submit}>
        <Field label={t("Name")}>
          <Input autoFocus value={draft.name} maxLength={120} placeholder={t("Acme Corp")} onChange={(event) => { setError(null); setDraft({ ...draft, name: event.target.value }); }} />
        </Field>
        <Field label={t("Notes")} hint={t("A contact, a contract number, anything to remember.")}>
          <Textarea rows={3} value={draft.notes} maxLength={2000} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} />
        </Field>
        <ErrorBanner message={error} />
        <div className="run-form-actions scope-dialog-actions">
          {client && (confirmDelete ? (
            <>
              <span className="muted">{scopes === 0 ? t("Delete this client? Pentests keep the name they were given.") : scopes === 1 ? t("This client still has a saved scope: delete or move it first.") : t("This client still has {count} saved scopes: delete or move them first.", { count: scopes })}</span>
              <Button className="button danger" disabled={busy || scopes > 0} onClick={() => void run(() => send(`/clients/${client.id}`, "DELETE", {}))}>{t("Delete client")}</Button>
              <Button className="button" disabled={busy} onClick={() => setConfirmDelete(false)}>{t("Keep it")}</Button>
            </>
          ) : (
            <Button className="button" disabled={busy} onClick={() => setConfirmDelete(true)}>{t("Delete")}</Button>
          ))}
          <span className="scope-spacer" />
          <Button className="button" type="button" onClick={onClose} disabled={busy}>{t("Cancel")}</Button>
          <Button className="button primary" type="submit" disabled={busy || problem !== null}>{busy ? t("Saving") : t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
