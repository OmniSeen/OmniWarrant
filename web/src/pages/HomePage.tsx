import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { FindingRecord, Report, SettingsResponse } from "../../../src/shared/contracts";
import { EXPIRED_RESULT, type Chat, type ChatAction, type ChatConsentGiven, type ChatResponse, type ChatSummary, type ChatsResponse } from "../../../src/shared/chat";
import type { PentestFindingRecord, PentestsResponse } from "../../../src/shared/pentest";
import { acceptedEffort, effortsFor, type ReasoningEffort } from "../../../src/shared/efforts";
import { providerLabel, type ProviderModel, type ProviderModelsResponse, type ProviderRef } from "../../../src/shared/providers";
import { errorMessage, request } from "../api";
import { navigate, routeHash } from "../App";
import { Input } from "../components/controls/Input";
import { Select } from "../components/controls/Select";
import { ChatMarkdown, type ChatLinks } from "../components/ChatMarkdown";
import { CostNote, SummaryDivider } from "../components/ChatNotes";
import { ModelPicker, type ModelGroup } from "../components/ModelPicker";
import { EntitySheet, type SheetEntry } from "../components/EntitySheet";
import type { InboxFinding } from "../components/FindingsInbox";
import { ArrowUp, ArrowUpRight, ChevronRight, Clock, Compose, File, GitHub, Plug, Square, Trash, X } from "../components/icons";
import { OmniWarrantMark } from "../components/OmniWarrantMark";
import { relative, Spinner } from "../components/ui";
import { ProviderIcon } from "../components/provider-icons";
import { cardState, consentButton, consentGiven, decisionBody, runLabel, validUntil } from "../chat-consent";
import { costLine, summarySeparator } from "../chat-notes";
import { PentestConsentDialog } from "./pentests/PentestConsent";
import { ProviderQuota } from "../components/ProviderQuota";
import { projectOptions } from "../project-options";
import { currentQuery, useUrlState } from "../url-state";
import { dateLocale, msg, t, tServer } from "../i18n";
import { LOCALE_STORAGE_KEY } from "../i18n/translate";
import { THEME_STORAGE_KEY } from "../theme";
import "./home.css";

/**
 * The fixed lines the server writes about an answer (src/core/chats.ts and chat-tools.ts), shown here through tServer(): marked so that
 * the dictionaries hold them. A line this build does not know is shown as it is.
 */
const ASSISTANT_STATUS_LINES: readonly string[] = [
  msg("Checked the overview"), msg("Listed projects"), msg("Listed scans"), msg("Opened scan of {project}"), msg("Listed findings"), msg("Listed pentests"),
  msg("Opened pentest {name}"), msg("Opened a pentest run"), msg("Compared two recorded exchanges"), msg("Checked pentest setup"), msg("Checked the status"), msg("Read a price"), msg("Read a report"), msg("Opened a run's records"), msg("Read the pentest memory"), msg("Checked settings"),
  msg("Listed models for {provider}"), msg("Searched {source} for “{query}”"), msg("the CWE catalogue"), msg("the OWASP testing guide"),
  msg("Stopped the scan of {project}"), msg("Resumed the scan of {project}"), msg("Re-checked providers"), msg("Checked provider quotas"), msg("Started Docker"),
  msg("Started preparing the pentest sandbox"), msg("Stopped a pentest run"), msg("Searched for “{query}”"), msg("Listed files"), msg("Listed files matching “{filter}”"),
  msg("Followed imports of {path}"), msg("The request was longer than the model's context window: asking again with the older messages shortened."),
  msg("The dashboard stopped before this answer finished. Ask again to retry."), msg("Stopped by the user."),
];

// A suggestion is the person's own question: what the button says is what is sent, in the language of the page.
const SUGGESTIONS = [
  t("Summarize my security posture"),
  t("What are my critical findings right now?"),
  t("What should I fix first, and why?"),
  t("Check if I'm ready to run a pentest"),
];
/** A new install has nothing scanned yet: offer to get started. */
const FIRST_SUGGESTIONS = [
  t("What can you do?"),
  t("Find a project on this machine and scan it"),
  t("Set up a pentest of my local app"),
  t("Check if I'm ready to run a pentest"),
];

/** The model picked per provider, remembered in this browser. */
const MODELS_KEY = "omniwarrant-chat-models";
function readPicked(): Record<string, string> {
  try { const value = JSON.parse(localStorage.getItem(MODELS_KEY) ?? "{}"); return value && typeof value === "object" ? value as Record<string, string> : {}; }
  catch { return {}; }
}

/** Base providers in composer order; custom endpoints are appended at runtime. */
const BASE_ORDER: ProviderRef[] = ["claude-code", "codex", "anthropic", "openai", "morph"];

/**
 * Home (company/app v2 Home): ask about locally scanned projects. Answers use
 * the providers already set up for scans (Claude Code, Codex, or an API key)
 * and read the chosen project's source with the scan harness's read-only tools.
 * Chats are saved locally; "#/chat/<id>" is the open chat.
 */
export function HomePage({ scans, findings, chatId, loading, refresh }: { scans: Report[]; findings: InboxFinding[]; chatId?: string; loading: boolean; refresh: () => Promise<void> }) {
  const [project, setProject] = useUrlState("project", "all");
  const [modelParam, setModel] = useUrlState("model", "");
  const [settings, setSettings] = useState<SettingsResponse["settings"]>();
  const [sessions, setSessions] = useState<ChatSummary[]>();
  const [chat, setChat] = useState<Chat>();
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [models, setModels] = useState<Partial<Record<ProviderRef, ProviderModel[]>>>({});
  const [picked, setPicked] = useState(readPicked);
  const [pentests, setPentests] = useState<ChatLinks["pentests"]>([]);
  const [sheet, setSheet] = useState<SheetEntry[]>([]);
  const [deciding, setDeciding] = useState<string>();

  const loadPentests = useCallback(() => {
    void request<PentestsResponse>("/pentests").then((result) => setPentests(result.pentests)).catch(() => {});
  }, []);
  useEffect(loadPentests, [loadPentests]);

  const loadSettings = useCallback((signal?: AbortSignal) => request<SettingsResponse>("/settings", signal ? { signal } : {})
    .then((result) => setSettings(result.settings))
    .catch((failure) => { if (!signal?.aborted) setError(errorMessage(failure)); }), []);
  useEffect(() => {
    const controller = new AbortController();
    void loadSettings(controller.signal);
    return () => controller.abort();
  }, [loadSettings]);

  const refreshSessions = useCallback(() => {
    void request<ChatsResponse>("/chats").then((result) => setSessions(result.chats)).catch(() => {});
  }, []);
  useEffect(refreshSessions, [refreshSessions]);

  // The open chat: load it, and poll while an answer is on its way.
  const pending = chat?.messages.some((message) => message.state === "pending") ?? false;
  useEffect(() => {
    if (!chatId) { setChat(undefined); return; }
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const result = await request<ChatResponse>(`/chats/${encodeURIComponent(chatId)}`);
        if (!active) return;
        setChat(result.chat);
        if (result.chat.messages.some((message) => message.state === "pending")) timer = setTimeout(load, 1000);
        else refreshSessions();
      } catch (failure) {
        if (!active) return;
        setError(errorMessage(failure));
        navigate("home");
      }
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
    // Re-poll after sending (pending flips back on).
  }, [chatId, pending, refreshSessions]);

  // Reopening a chat restores the project its last question was limited to, so a
  // follow-up never silently widens to every project.
  const restoredFor = useRef<string | undefined>(undefined);
  // Every time a chat is opened (again), restore its project once.
  useEffect(() => { restoredFor.current = undefined; }, [chatId]);
  useEffect(() => {
    if (!chat || chat.id !== chatId || restoredFor.current === chat.id) return;
    restoredFor.current = chat.id;
    const last = [...chat.messages].reverse().find((message) => message.role === "user" && message.root !== undefined);
    if (last) setProject(last.root ?? "all");
  }, [chat, chatId, setProject]);

  // Projects scanned at least once (or scanning now), and the providers that are ready.
  const projects = projectOptions(scans);
  const root = projects.some((option) => option.value === project) ? project : "all";
  const order: ProviderRef[] = [...BASE_ORDER, ...(settings?.customEndpoints ?? []).map((e) => `custom:${e.id}` as ProviderRef)];
  const ready = order.filter((ref) => settings?.providers.find((p) => p.id === ref)?.ready);
  // The remembered pick, else the saved default, else the first ready provider.
  const provider = (ready.includes(modelParam as ProviderRef) ? (modelParam as ProviderRef)
    : ready.includes(settings?.provider as ProviderRef) ? (settings!.provider as ProviderRef)
    : ready[0]) as ProviderRef | undefined;

  // Every ready provider's models, listed live (an API, or the signed-in CLI), for the picker.
  const readyKey = ready.join(",");
  useEffect(() => {
    const controller = new AbortController();
    for (const ref of ready) {
      if (models[ref]) continue;
      void request<ProviderModelsResponse>(`/providers/${ref}/models`, { signal: controller.signal })
        .then((result) => setModels((current) => ({ ...current, [ref]: result.models })))
        .catch(() => { if (!controller.signal.aborted) setModels((current) => ({ ...current, [ref]: [] })); });
    }
    return () => controller.abort();
    // models is read only to skip lists already loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyKey]);
  // A provider's model: the one picked here, else its saved model, else the first it lists.
  const savedFor = (ref: ProviderRef) => settings?.models?.[ref] ?? (ref === settings?.provider ? settings?.model : undefined);
  const modelFor = (ref: ProviderRef) => {
    const listed = models[ref], pick = picked[ref];
    return pick && (!listed?.length || listed.some((item) => item.id === pick)) ? pick : savedFor(ref) ?? listed?.[0]?.id;
  };
  const model = provider ? modelFor(provider) : undefined;
  const groups: ModelGroup[] = ready.map((ref) => ({ ref, label: providerLabel(ref, settings?.customEndpoints), models: models[ref], current: modelFor(ref) }));
  function chooseModel(ref: ProviderRef, value: string) {
    setModel(ref);
    if (!value) return;
    const next = { ...picked, [ref]: value };
    setPicked(next);
    try { localStorage.setItem(MODELS_KEY, JSON.stringify(next)); } catch {}
  }

  // The effort is the one in Settings: choosing it here saves it there. It is shown, and sent, as far as the model takes it.
  const efforts = provider && model ? effortsFor(provider, model, settings?.customEndpoints) : [];
  const effort = provider && model ? acceptedEffort(provider, model, settings?.reasoning, settings?.customEndpoints) : undefined;
  // Saves go one after another, and a question waits for them, so it is asked with the effort on screen.
  const savingEffort = useRef<Promise<unknown>>(Promise.resolve());
  function chooseEffort(reasoning: ReasoningEffort | undefined) {
    setSettings((current) => current && { ...current, reasoning });
    setError(null);
    savingEffort.current = savingEffort.current
      .then(() => request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ reasoning: reasoning ?? null }) }))
      .catch(async (failure) => { await loadSettings(); setError(errorMessage(failure)); });
  }

  const links: ChatLinks = useMemo(() => ({ findings, scans, pentests, open: (entry: SheetEntry) => setSheet([entry]) }), [findings, scans, pentests]);

  async function decide(action: ChatAction, decision: "run" | "cancel", consent?: ChatConsentGiven, secrets?: Record<string, string>) {
    if (!chat || deciding) return;
    setDeciding(action.id);
    setError(null);
    try {
      const result = await request<ChatResponse>(`/chats/${encodeURIComponent(chat.id)}/actions/${encodeURIComponent(action.id)}`, { method: "POST", body: decisionBody(decision, consent, secrets) });
      if (result.chat.id === chatId) setChat(result.chat);
      // An approved change may have been to the settings, the effort among them.
      if (decision === "run") { loadPentests(); void refresh(); void loadSettings(); }
      // The theme and the language are kept in this browser, so the window that ran the card is the one that applies them.
      if (result.chat.messages.some((message) => message.actions?.some((item) => item.id === action.id && item.tool === "set_appearance" && item.state === "done"))) applyAppearance(action.payload);
    } catch (failure) {
      setError(errorMessage(failure));
      // A refusal can change the card (one that expired shows as expired): read the chat as the server has it now.
      const openChat = chat.id;
      void request<ChatResponse>(`/chats/${encodeURIComponent(openChat)}`).then((result) => { if (result.chat.id === chatId) setChat(result.chat); }).catch(() => {});
    } finally {
      setDeciding(undefined);
    }
  }

  // The open chat is still loading when the URL names a chat the loaded data
  // doesn't match yet. Sending during that gap would reach the previous chat.
  const loadingChat = !!chatId && chat?.id !== chatId;

  async function ask(text = input) {
    const message = text.trim();
    if (!message || sending || pending || loadingChat) return;
    if (!provider) { setError(t("Connect a provider in Settings to ask OmniWarrant.")); return; }
    // Bind this send to the chat open right now; a switch mid-request must not
    // let the answer land in, or replace, a different conversation.
    const targetId = chat?.id ?? null;
    setSending(true);
    setError(null);
    try {
      await savingEffort.current;
      const body = JSON.stringify({ message, provider, ...(model ? { model } : {}), root: root === "all" ? null : root });
      const result = targetId
        ? await request<ChatResponse>(`/chats/${encodeURIComponent(targetId)}/messages`, { method: "POST", body })
        : await request<ChatResponse>("/chats", { method: "POST", body });
      setInput("");
      refreshSessions();
      if (!targetId) {
        // The new chat keeps the chosen project and model in its URL.
        setChat(result.chat);
        window.location.hash = `${routeHash("home", result.chat.id)}${currentQuery()}`.slice(1);
      } else if (result.chat.id === targetId && (!chatId || chatId === targetId)) {
        // Only apply the answer if we're still on the chat we sent to.
        setChat(result.chat);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (!chat) return;
    try { setChat((await request<ChatResponse>(`/chats/${encodeURIComponent(chat.id)}/stop`, { method: "POST", body: "{}" })).chat); }
    catch (failure) { setError(errorMessage(failure)); }
  }

  async function remove(id: string) {
    setSessions((current) => current?.filter((session) => session.id !== id));
    try { await request(`/chats/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" }); }
    catch (failure) { setError(errorMessage(failure)); refreshSessions(); }
    if (id === chatId) navigate("home");
  }

  const composer = (variant: "home" | "chat") => (
    <Composer
      inputRef={inputRef}
      variant={variant}
      value={input}
      onChange={setInput}
      onSubmit={() => void ask()}
      onStop={() => void stop()}
      busy={pending}
      sending={sending || loadingChat}
      projects={projects}
      project={root}
      onProjectChange={setProject}
      provider={provider}
      picker={provider ? <ModelPicker groups={groups} provider={provider} model={model} onChange={chooseModel} efforts={efforts} effort={effort} onEffort={chooseEffort} /> : undefined}
    />
  );
  const sideSheet = (
    <EntitySheet
      stack={sheet}
      findings={findings}
      scans={scans}
      onPush={(entry) => setSheet((current) => [...current, entry])}
      onBack={() => setSheet((current) => current.slice(0, -1))}
      onClose={() => setSheet([])}
      onSaved={refresh}
    />
  );
  const history = (
    <ChatHistory sessions={sessions} currentId={chatId} onOpen={refreshSessions} onDelete={(id) => void remove(id)} />
  );

  if (chatId) {
    return (
      <section className="page home-chat">
        <header className="home-chat-header">
          <h1 className="truncate">{chat?.title ?? ""}</h1>
          <div className="actions">
            {history}
            <a className="button home-header-button" href={`${routeHash("home")}${currentQuery()}`}>
              <Compose size={14} />
              {t("New chat")}
            </a>
          </div>
        </header>
        <Transcript chat={chat} links={links} deciding={deciding} onDecide={(action, decision, consent, secrets) => void decide(action, decision, consent, secrets)} />
        <div className="home-chat-composer">
          {error && <p className="home-error" role="alert">{error}</p>}
          {composer("chat")}
        </div>
        {sideSheet}
      </section>
    );
  }


  return (
    <section className="page home-page">
      <div className="home-brand" aria-label="OmniWarrant">
        <OmniWarrantMark size={18} />
        <span>OmniWarrant</span>
      </div>
      <div className="home-history">{history}</div>
      <div className="home-center">
        <div className="home-heading">
          <h1>{t("What should we secure today?")}</h1>
          <p>{t("Ask about your projects, or tell OmniWarrant to scan code or pentest an app.")}</p>
        </div>
        {composer("home")}
        {error && <p className="home-error" role="alert">{error}</p>}
        {!loading && (
          <div className="home-suggestions" aria-label={t("Suggested questions")}>
            {(scans.length ? SUGGESTIONS : FIRST_SUGGESTIONS).map((suggestion) => (
              <button key={suggestion} type="button" disabled={sending || !provider} onClick={() => void ask(suggestion)}>
                {suggestion}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** A card's Run or Cancel. A run that needs the consent dialog carries the dialog's answer. */
type DecideAction = (action: ChatAction, decision: "run" | "cancel", consent?: ChatConsentGiven, secrets?: Record<string, string>) => void;

function applyAppearance({ theme, language }: ChatAction["payload"]) {
  try {
    if (typeof theme === "string") localStorage.setItem(THEME_STORAGE_KEY, theme);
    if (typeof language === "string") localStorage.setItem(LOCALE_STORAGE_KEY, language);
  } catch { return; }
  window.location.reload();
}

/** What a test account's card asks the person to type: sent with Run, and kept nowhere in the chat. */
const SECRET_FIELDS: Record<string, { label: string; type: string }> = {
  username: { label: msg("Username or email"), type: "text" },
  password: { label: msg("Password"), type: "password" },
  totpSecret: { label: msg("Authenticator secret"), type: "password" },
};

function Transcript({ chat, links, deciding, onDecide }: { chat?: Chat; links: ChatLinks; deciding?: string; onDecide: DecideAction }) {
  const end = useRef<HTMLDivElement>(null);
  const count = chat?.messages.length ?? 0;
  const latest = chat?.messages.at(-1);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [count, latest?.state, latest?.content, latest?.actions?.length]);
  // Where the Assistant stops reading the conversation word for word, and what it has used so far.
  const separator = chat ? summarySeparator(chat) : undefined;
  const cost = chat ? costLine(chat) : undefined;
  const chatProvider = chat?.messages.findLast(message => message.provider)?.provider as ProviderRef | undefined;
  return (
    <div className="home-transcript" aria-live="polite">
      <div className="home-messages">
        {chat?.messages.map((message, index) => (
          <Fragment key={message.id}>
            {message.role === "user" ? (
              <div className="home-user-message">{message.content}</div>
            ) : (
              <Answer message={message} links={links} deciding={deciding} onDecide={onDecide} />
            )}
            {separator?.after === index && <SummaryDivider separator={separator} />}
          </Fragment>
        ))}
        {cost && <CostNote line={cost} />}
        {chatProvider && <ProviderQuota provider={chatProvider} />}
        <div ref={end} />
      </div>
    </div>
  );
}

function Answer({ message, links, deciding, onDecide }: { message: Chat["messages"][number]; links: ChatLinks; deciding?: string; onDecide: DecideAction }) {
  const live = message.state === "pending";
  return (
    <div className="home-answer">
      <WorkLog
        steps={message.steps ?? []}
        live={live}
        startedAt={message.at}
        finishedAt={message.finishedAt}
      />
      {message.content && <ChatMarkdown text={message.content} links={links} />}
      {(message.actions ?? []).map((action) => (
        <ActionCard key={action.id} action={action} busy={deciding === action.id} blocked={live || (!!deciding && deciding !== action.id)} onDecide={onDecide} />
      ))}
      {message.state === "failed" && <p className="home-error">{message.error ? tServer(message.error) : t("The provider could not answer.")}</p>}
      {message.state === "stopped" && <p className="home-note">{message.error ? tServer(message.error) : t("Stopped.")}</p>}
    </div>
  );
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return t("{seconds}s", { seconds });
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return s ? t("{minutes}m {seconds}s", { minutes: m, seconds: s }) : t("{minutes}m", { minutes: m });
}

/** company/app Home work log: "Working for 12s · 3 steps", expandable to the steps. */
function WorkLog({ steps, live, startedAt, finishedAt }: { steps: string[]; live: boolean; startedAt: string; finishedAt?: string }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (!live && steps.length === 0) return null;
  const end = live ? now : finishedAt ? new Date(finishedAt).getTime() : NaN;
  const seconds = Math.max(0, Math.round((end - new Date(startedAt).getTime()) / 1000));
  const known = Number.isFinite(seconds);
  const label = live
    ? known && seconds > 0 ? t("Working for {duration}", { duration: formatDuration(seconds) }) : t("Working")
    : known ? t("Worked for {duration}", { duration: formatDuration(seconds) }) : t("Worked");
  return (
    <div className="work-log" role={live ? "status" : undefined} aria-live={live ? "polite" : undefined}>
      <button type="button" className="work-log-toggle" aria-expanded={open} disabled={!steps.length} onClick={() => setOpen(!open)}>
        {live ? <Spinner size={12} /> : <ChevronRight size={12} className="work-log-chevron" />}
        <span className="work-log-label">{label}</span>
        {steps.length > 0 && <span className="work-log-count">· {steps.length === 1 ? t("1 step") : t("{count} steps", { count: steps.length })}</span>}
      </button>
      {open && steps.map((step, index) => (
        <div key={index} className="work-log-step" data-tone={step.startsWith("Couldn't") ? "error" : undefined}>
          {step.startsWith("Couldn't") ? <X size={13} /> : <File size={13} />}
          <span>{tServer(step)}</span>
        </div>
      ))}
    </div>
  );
}


/**
 * A risky action the assistant prepared: it runs only when the person clicks Run. A card that creates or
 * starts a pentest, resumes a run or moves a target has no Run of its own: its button opens the consent
 * dialog the dashboard uses (box unticked each time), and the card runs only from that dialog.
 */
function ActionCard({ action, busy, blocked, onDecide }: { action: ChatAction; busy: boolean; blocked: boolean; onDecide: DecideAction }) {
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const fields = action.tool === "manage_test_account" && Array.isArray(action.payload.fields) ? (action.payload.fields as string[]).filter((field) => field in SECRET_FIELDS) : [];
  const unfilled = fields.some((field) => !typed[field]?.trim());
  const state = busy ? "running" : cardState(action, Date.now());
  const consent = action.consent;
  const until = validUntil(action, Date.now(), (date) => new Intl.DateTimeFormat(dateLocale, { hour: "numeric", minute: "2-digit" }).format(date));
  // A card's "field: value" lines show what will be saved, exactly: they are never put through the dictionary, which could translate a value that reads like a word of the interface.
  const written = (line: string) => (/^[A-Za-z][\w.]*: /.test(line) ? line : tServer(line));
  return (
    <div className="action-card" data-state={state}>
      <div className="action-card-head">
        <span className="action-card-title">{written(action.title)}</span>
        {state === "done" && <span className="action-card-status">{t("Ran")}</span>}
        {state === "cancelled" && <span className="action-card-status">{t("Cancelled")}</span>}
        {state === "expired" && <span className="action-card-status">{t("Expired")}</span>}
        {state === "failed" && <span className="action-card-status action-card-failed">{t("Failed")}</span>}
      </div>
      {action.detail.length > 0 && (
        <ul className="action-card-detail">
          {action.detail.map((line) => <li key={line}>{written(line)}</li>)}
        </ul>
      )}
      {state === "pending" && fields.map((field) => (
        <Input key={field} aria-label={t(SECRET_FIELDS[field]!.label)} placeholder={t(SECRET_FIELDS[field]!.label)} type={SECRET_FIELDS[field]!.type} autoComplete="off" spellCheck={false}
          value={typed[field] ?? ""} onChange={(event) => setTyped((current) => ({ ...current, [field]: event.target.value }))} />
      ))}
      {until && state === "pending" && <p className="action-card-note">{until}</p>}
      {(state === "done" || state === "failed" || state === "expired") && (action.result || state === "expired") && (
        <p className={state === "failed" ? "action-card-result action-card-failed" : "action-card-result"}>
          {tServer(action.result ?? EXPIRED_RESULT)}
          {action.link && state === "done" && (
            <a className="action-card-link" href={action.link}>{t("View")}<ArrowUpRight size={12} /></a>
          )}
        </p>
      )}
      {(state === "pending" || state === "running") && (
        <div className="action-card-actions">
          <button type="button" className="button primary" disabled={blocked || busy || unfilled} aria-busy={busy || undefined} onClick={() => (consent ? setAsking(true) : onDecide(action, "run", undefined, fields.length ? typed : undefined))}>
            {busy && <Spinner size={12} />}
            {t(runLabel(action))}
          </button>
          <button type="button" className="button" disabled={blocked || busy} onClick={() => onDecide(action, "cancel")}>{t("Cancel")}</button>
        </div>
      )}
      {consent && (
        <PentestConsentDialog
          open={asking}
          targets={consent.targets}
          destructive={consent.destructive}
          excluded={consent.excluded}
          providers={consent.providers}
          authorizedBy={consent.authorizedBy}
          reference={consent.reference}
          note={msg("The Assistant prepared this from your chat. Check the targets and who authorized the test: only you can confirm them.")}
          action={consentButton(consent.kind)}
          onCancel={() => setAsking(false)}
          onConfirm={(answer) => { setAsking(false); onDecide(action, "run", consentGiven(answer)); }}
        />
      )}
    </div>
  );
}

const LINE_HEIGHT = 20;
const MAX_HEIGHT = 200;

function Composer({
  inputRef, variant, value, onChange, onSubmit, onStop, busy, sending,
  projects, project, onProjectChange, provider, picker,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  variant: "home" | "chat";
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  busy: boolean;
  sending: boolean;
  projects: { value: string; label: string }[];
  project: string;
  onProjectChange: (value: string) => void;
  provider?: ProviderRef;
  /** The provider and model dropdown; absent when no provider is ready. */
  picker?: ReactNode;
}) {
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = `${LINE_HEIGHT}px`;
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [value, inputRef]);
  useEffect(() => { inputRef.current?.focus(); }, [inputRef]);
  return (
    <form
      className={`composer composer-${variant}`}
      onSubmit={(event) => { event.preventDefault(); if (!busy && !sending) onSubmit(); }}
      onMouseDown={(event) => {
        if ((event.target as HTMLElement).dataset.composerPad !== undefined) {
          event.preventDefault();
          inputRef.current?.focus();
        }
      }}
    >
      <div className="composer-input" data-composer-pad="">
        <textarea
          ref={inputRef}
          rows={1}
          value={value}
          aria-label={t("Ask OmniWarrant")}
          placeholder={variant === "home" ? t("Ask OmniWarrant, or tell it what to do") : t("Ask a follow-up")}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && busy) { event.preventDefault(); onStop(); return; }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!busy && !sending) onSubmit();
            }
          }}
          style={{ height: LINE_HEIGHT }}
        />
      </div>
      <div className="composer-bar" data-composer-pad="">
        <Select
          className="composer-pill"
          aria-label={t("Project")}
          value={project}
          onValueChange={onProjectChange}
          options={[{ value: "all", label: t("All projects"), icon: <GitHub size={14} /> }, ...projects.map((option) => ({ ...option, icon: <GitHub size={14} /> }))]}
        />
        <span className="composer-spacer" data-composer-pad="" />
        {picker ?? (
          <a className="composer-pill composer-configure" href={routeHash("settings")}>
            <Plug size={14} />
            {t("Configure provider")}
          </a>
        )}
        {busy ? (
          <button type="button" className="composer-send" aria-label={t("Stop answering")} title={t("Stop (Esc)")} onClick={onStop}>
            <Square size={10} fill="currentColor" />
          </button>
        ) : (
          <button type="submit" className="composer-send" aria-label={t("Send")} title={t("Send")} disabled={sending || !value.trim() || !provider}>
            <ArrowUp size={14} />
          </button>
        )}
      </div>
    </form>
  );
}

/** Chat history sheet: chats grouped by day, newest first; open or delete. */
function ChatHistory({
  sessions, currentId, onOpen, onDelete,
}: {
  sessions?: ChatSummary[];
  currentId?: string;
  onOpen: () => void;
  onDelete: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const groups = groupByDay(sessions ?? []);
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) onOpen(); }}>
      <BaseDialog.Trigger className="button home-header-button">
        <Clock size={14} />
        {t("History")}
      </BaseDialog.Trigger>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="dialog-backdrop sheet-backdrop" />
        <BaseDialog.Popup className="sheet">
          <div className="sheet-header">
            <BaseDialog.Title className="sheet-title">{t("Chat history")}</BaseDialog.Title>
            <BaseDialog.Close className="icon-button" aria-label={t("Close")}>
              <X size={16} />
            </BaseDialog.Close>
          </div>
          <BaseDialog.Description className="sr-only">{t("Open a chat to continue it, or delete it.")}</BaseDialog.Description>
          <div className="sheet-body">
            {!sessions && <p className="sheet-empty">{t("Loading chats")}</p>}
            {sessions && !groups.length && <p className="sheet-empty">{t("Your chats will show up here.")}</p>}
            {groups.map((group) => (
              <div key={group.label} role="group" aria-label={group.label} className="history-group">
                <div className="history-label">{group.label}</div>
                {group.items.map((session) => (
                  <div key={session.id} className="history-row" data-active={session.id === currentId ? "true" : undefined}>
                    <a
                      href={`${routeHash("home", session.id)}${currentQuery()}`}
                      className="history-open"
                      aria-current={session.id === currentId ? "true" : undefined}
                      onClick={() => setOpen(false)}
                    >
                      <span className="truncate">{session.title}</span>
                      <small>
                        {relative(session.updatedAt)} {session.messageCount === 1 ? t("· {messageCount} message", { messageCount: session.messageCount }) : t("· {messageCount} messages", { messageCount: session.messageCount })}
                        {session.pending ? ` ${t("· answering")}` : ""}
                      </small>
                    </a>
                    <button type="button" className="icon-button history-delete" aria-label={t("Delete chat: {title}", { title: session.title })} title={t("Delete chat")} onClick={() => onDelete(session.id)}>
                      <Trash size={13} />
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

function groupByDay(sessions: ChatSummary[]) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const label = (value: string) => {
    const time = new Date(value).getTime();
    if (time >= today.getTime()) return t("Today");
    if (time >= today.getTime() - day) return t("Yesterday");
    if (time >= today.getTime() - 7 * day) return t("Previous 7 days");
    if (time >= today.getTime() - 30 * day) return t("Previous 30 days");
    return t("Older");
  };
  const groups: { label: string; items: ChatSummary[] }[] = [];
  for (const session of sessions) {
    const name = label(session.updatedAt);
    const group = groups.find((item) => item.label === name);
    if (group) group.items.push(session);
    else groups.push({ label: name, items: [session] });
  }
  return groups;
}
