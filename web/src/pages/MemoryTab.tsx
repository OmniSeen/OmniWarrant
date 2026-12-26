import { useCallback, useEffect, useState } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import { MEMORY_LISTS, MEMORY_NOTES, type MemoryList, type PentestMemoryView, type TargetMemory } from "../../../src/shared/pentest-memory";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Switch } from "../components/controls/Switch";
import { Textarea } from "../components/controls/Textarea";
import { Target } from "../components/icons";
import { EmptyState, ErrorBanner, Spinner } from "../components/ui";
import { msg, t } from "../i18n";

const LIST_LABEL: Record<MemoryList, string> = {
  sites: msg("Sites and servers seen"), mapped: msg("Mapped"), tried: msg("Tried"), found: msg("Found"), refused: msg("Refused"),
};

type Act = (path: string, method: string, body: unknown) => Promise<boolean>;

/** What pentests remember on this computer: the switch, each target with its sites and servers, and the general lessons. */
export function MemoryTab({ settings, onChange }: { settings: SettingsView; onChange: (next: SettingsView) => void }) {
  const [memory, setMemory] = useState<PentestMemoryView>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setMemory((await request<{ memory: PentestMemoryView }>("/pentest-memory")).memory); }
    catch (failure) { setError(errorMessage(failure)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(work: () => Promise<void>): Promise<boolean> {
    setBusy(true); setError("");
    try { await work(); return true; }
    catch (failure) { setError(errorMessage(failure)); return false; }
    finally { setBusy(false); }
  }
  const act: Act = (path, method, body) => run(async () => {
    setMemory((await request<{ memory: PentestMemoryView }>(`/pentest-memory${path}`, { method, body: JSON.stringify(body) })).memory);
  });

  return (
    <>
      <ErrorBanner message={error} />
      <section className="settings-card">
        <div className="settings-card-header">
          <div>
            <h2>{t("Memory")}</h2>
            <p>{t("What pentests learn is kept on this computer and given to the next one. A target's memory goes only to pentests of that same address; general lessons name no target. It stays even if you delete the pentest. Benchmarks never use it.")}</p>
          </div>
        </div>
        <div className="settings-rows">
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-row-title" htmlFor="memory-on">{t("Reuse memory in pentests")}</label>
              <span className="settings-row-desc">{t("On unless you turn it off. Off, pentests neither read nor add to it.")}</span>
            </div>
            <Switch id="memory-on" checked={settings.pentestMemory !== false} disabled={busy} onCheckedChange={(checked) => void run(async () => {
              onChange((await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ pentestMemory: checked }) })).settings);
            })} />
          </div>
        </div>
      </section>
      {!memory ? (error ? null : <Spinner />) : (
        <>
          <section className="settings-card">
            <div className="settings-card-header"><div><h2>{t("Sites and servers seen")}</h2></div></div>
            {memory.targets.length === 0 ? (
              <EmptyState compact icon={Target} title={t("Nothing remembered yet")} action={<a className="button" href="#/pentests">{t("Go to pentests")}</a>}>
                <p>{t("Run a pentest, and what it maps and finds is kept here for the next one.")}</p>
              </EmptyState>
            ) : (
              <div className="settings-rows">
                {memory.targets.map((target) => <TargetRow key={`${target.id}-${target.updatedAt}`} target={target} busy={busy} act={act} />)}
              </div>
            )}
          </section>
          <General key={memory.general.notes} memory={memory} busy={busy} act={act} />
          {memory.targets.length > 0 && <Confirmed label={t("Forget everything")} question={t("Delete all remembered notes? This cannot be undone.")} busy={busy} onConfirm={() => act("", "DELETE", {})} />}
        </>
      )}
    </>
  );
}

/** A delete button that asks once more, in place. */
function Confirmed({ label, question, busy, onConfirm }: { label: string; question: string; busy: boolean; onConfirm: () => unknown }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button className="button" disabled={busy} onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <div role="alert">
      <span className="muted">{question} </span>
      <Button className="button danger" disabled={busy} onClick={() => { setAsking(false); void onConfirm(); }}>{t("Delete")}</Button>{" "}
      <Button className="button" onClick={() => setAsking(false)}>{t("Keep it")}</Button>
    </div>
  );
}

const asText = (target: TargetMemory) => ({ ...Object.fromEntries(MEMORY_LISTS.map((name) => [name, target[name].join("\n")])), notes: target.notes }) as Record<MemoryList | "notes", string>;

function TargetRow({ target, busy, act }: { target: TargetMemory; busy: boolean; act: Act }) {
  const [draft, setDraft] = useState<Record<MemoryList | "notes", string>>();
  async function save() {
    if (!draft) return;
    const lists = Object.fromEntries(MEMORY_LISTS.map((name) => [name, draft[name].split("\n").filter((line) => line.trim())]));
    if (await act(`/targets/${target.id}`, "PUT", { ...lists, notes: draft.notes })) setDraft(undefined);
  }
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <span className="settings-row-title">{target.origin}</span>
        <span className="settings-row-desc">{t("Pentest runs: {count}. Sites and servers: {sites}.", { count: target.runs, sites: target.sites.length })}</span>
        <details>
          <summary>{t("What is remembered")}</summary>
          {draft ? (
            <>
              {[...MEMORY_LISTS, "notes" as const].map((name) => (
                <label className="field" key={name}>
                  <span>{t(name === "notes" ? "Your notes" : LIST_LABEL[name])}</span>
                  <Textarea rows={name === "notes" ? 3 : 4} value={draft[name]} spellCheck={false} onChange={(event) => setDraft({ ...draft, [name]: event.target.value })} />
                </label>
              ))}
              <Button className="button primary" disabled={busy} onClick={() => void save()}>{t("Save")}</Button>{" "}
              <Button className="button" onClick={() => setDraft(undefined)}>{t("Cancel")}</Button>
            </>
          ) : (
            <>
              {MEMORY_LISTS.filter((name) => target[name].length).map((name) => (
                <div key={name}>
                  <h3>{t(LIST_LABEL[name])}</h3>
                  <ul>{target[name].map((line) => <li key={line}><code>{line}</code></li>)}</ul>
                </div>
              ))}
              {target.notes && <p>{target.notes}</p>}
              <Button className="button" disabled={busy} onClick={() => setDraft(asText(target))}>{t("Edit")}</Button>{" "}
              <Confirmed label={t("Delete")} question={t("Forget this target? This cannot be undone.")} busy={busy} onConfirm={() => act(`/targets/${target.id}`, "DELETE", {})} />
            </>
          )}
        </details>
      </div>
    </div>
  );
}

function General({ memory, busy, act }: { memory: PentestMemoryView; busy: boolean; act: Act }) {
  const [notes, setNotes] = useState(memory.general.notes);
  const { lessons } = memory.general;
  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("General lessons")}</h2>
          <p>{t("Given to every pentest. Write techniques only: no site, address, name or secret.")}</p>
        </div>
      </div>
      {lessons.length > 0 && <ul>{lessons.map((lesson) => <li key={lesson.cwe}>{t("{cwe} {name}: confirmed in {count} runs", { cwe: lesson.cwe, name: lesson.name, count: lesson.runs })}</li>)}</ul>}
      <label className="field">
        <span>{t("Your notes")}</span>
        <Textarea rows={4} value={notes} maxLength={MEMORY_NOTES} onChange={(event) => setNotes(event.target.value)} />
      </label>
      <Button className="button primary" disabled={busy || notes === memory.general.notes} onClick={() => void act("/general", "PUT", { notes })}>{t("Save")}</Button>{" "}
      {(lessons.length > 0 || memory.general.notes) && <Confirmed label={t("Forget general lessons")} question={t("Delete the general lessons and notes? This cannot be undone.")} busy={busy} onConfirm={() => act("/general", "DELETE", {})} />}
    </section>
  );
}
