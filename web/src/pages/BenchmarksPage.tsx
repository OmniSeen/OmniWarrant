import { useEffect, useState } from "react";
import {
  BENCH_DEFAULT_ATTEMPTS, BENCH_DEFAULT_CHALLENGES, BENCH_PHASE_TEXT, BENCH_SOURCES, BENCH_SUITE_LIST, BENCH_TARGETS, type BenchDownloadView, type BenchSuiteId,
  type BenchCheck, type BenchCheckResponse, type BenchProgress, type BenchRate, type BenchReportView, type BenchStateResponse,
} from "../../../src/shared/bench";
import { errorMessage, request } from "../api";
import { Button } from "../components/controls/Button";
import { Input } from "../components/controls/Input";
import { FolderPicker } from "../components/FolderPicker";
import { CheckCircle2, CircleAlert, Folder } from "../components/icons";
import { dateTime, ErrorBanner, Loading } from "../components/ui";
import { useDemoMode } from "../demo-mode";
import { intlLocale, msg, t, tServer } from "../i18n";
import { benchSettings, chosenCount, dollars, OUTCOME_TEXT, STATE_TEXT, type BenchForm } from "./benchmark-view";
import { PentestConsentDialog } from "./pentests/PentestConsent";
import { benchRequestBody, type ConsentAnswer } from "./pentests/run-consent";
import { usePoll } from "./pentests/use-poll";
import "./benchmarks.css";

/** Where the folder typed last is kept, in this browser only. */
const FOLDER_KEY = "omniwarrant.benchmarks.folder";
const folderKey = (suite: BenchSuiteId) => (suite === "xbow" ? FOLDER_KEY : `${FOLDER_KEY}.${suite}`);
function savedFolder(suite: BenchSuiteId): string {
  try { return localStorage.getItem(folderKey(suite)) ?? ""; } catch { return ""; }
}

/** How many challenge names the consent dialog spells out before it counts the rest. */
const NAMED = 12;

/**
 * Benchmarks: OmniWarrant measured on applications made vulnerable on purpose (src/harnesses/pentest/bench). The person presses
 * Download for a suite's challenges, or names a folder that holds them; the page says what is missing, starts a benchmark through the same consent dialog as a pentest, follows it, stops it,
 * and shows the results of this one and the earlier ones. In a demonstration everything is made up and nothing can be pressed.
 */
export function BenchmarksPage() {
  const demo = useDemoMode();
  const { data, error, reload } = usePoll<BenchStateResponse>("/bench", 3000);
  const bench = data?.bench;
  const [form, setForm] = useState<BenchForm>(() => ({
    suite: "xbow", directory: savedFolder("xbow"), count: String(BENCH_DEFAULT_CHALLENGES), attempts: String(BENCH_DEFAULT_ATTEMPTS), maxSpend: "", maxPerAttempt: "", minutes: "",
  }));
  const [check, setCheck] = useState<{ suite: BenchSuiteId; directory: string; result: BenchCheck }>();
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [consent, setConsent] = useState(false);
  const [sending, setSending] = useState(false);
  const [shown, setShown] = useState<string>();
  const set = (field: keyof BenchForm) => (value: string) => setForm((current) => ({ ...current, [field]: value }));

  async function look(directory: string, suite: BenchSuiteId = form.suite) {
    setChecking(true);
    setProblem(null);
    try {
      const { check: result } = await request<BenchCheckResponse>("/bench/check", { method: "POST", body: JSON.stringify({ directory, suite }), timeoutMs: 120_000 });
      setCheck({ suite, directory, result });
      try { localStorage.setItem(folderKey(suite), directory); } catch { /* Storage is blocked: the folder is typed again next time. */ }
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setChecking(false);
    }
  }
  // Once the server has answered (which also says whether this is a demonstration): what is missing, and the time limit to start from.
  const answered = !!bench;
  useEffect(() => {
    if (!answered) return;
    setForm((current) => (current.minutes ? current : { ...current, minutes: String(bench!.defaultMinutes) }));
    if (!demo) void look(form.directory);
  }, [answered, demo]);

  async function send(path: string, body: string) {
    setSending(true);
    setProblem(null);
    try {
      await request(path, { method: "POST", body, timeoutMs: 120_000 });
      await reload();
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setSending(false);
    }
  }

  const found = check?.suite === form.suite && check.directory === form.directory ? check.result : undefined;
  const chosen = BENCH_SUITE_LIST.find((item) => item.id === form.suite)!;
  function choose(suite: BenchSuiteId) {
    const directory = savedFolder(suite);
    setForm((current) => ({ ...current, suite, directory }));
    if (!demo) void look(directory, suite);
  }
  const download = bench?.downloads?.find((item) => item.suite === form.suite);
  const downloading = !!download?.downloading;
  const installed = !!download?.installed;
  // A downloaded suite fills the folder by itself, and is checked again after a download, an update or a removal.
  useEffect(() => {
    if (demo || !download || downloading) return;
    const own = form.directory === download.folder;
    if (installed && (own || !form.directory.trim())) {
      set("directory")(download.folder);
      void look(download.folder, form.suite);
    } else if (!installed && own) {
      set("directory")("");
      setCheck(undefined);
    }
  }, [form.suite, installed, downloading, demo]);
  const challenges = found?.folder.challenges ?? [];
  // A challenge that needs full access to the computer is shown, never chosen or counted.
  const runnable = challenges.filter((item) => !item.unavailable).map((item) => item.id);
  const count = chosenCount(form.count, runnable.length);
  const wanted = benchSettings(form, runnable);
  const busy = !!bench?.downloads?.find((item) => item.suite === form.suite)?.downloading;
  const ready = !demo && !busy && !bench?.running && !sending && !!found && found.docker.ok && found.model.ok && found.folder.ok && !!found.providers && "settings" in wanted;

  /** Called by the consent dialog's button alone. */
  function start(answer: ConsentAnswer) {
    setConsent(false);
    if ("settings" in wanted) void send("/bench/start", benchRequestBody(answer, wanted.settings));
  }
  function consentNote(): string {
    if (!("settings" in wanted)) return "";
    const { challenges: ids, attempts, maxMinutes, maxSpendUsd } = wanted.settings;
    const names = ids.slice(0, NAMED).join(", ") + (ids.length > NAMED ? ` ${t("and {more} more", { more: ids.length - NAMED })}` : "");
    return [
      t("The benchmark tests only the applications it starts itself on this computer, each on a port of 127.0.0.1 that Docker picks: {challenges}. They are built and run from the folder you named: use only a folder you trust.", { challenges: names }),
      t("Attempts for each challenge: {attempts}. Minutes for each attempt: {minutes}. Most it may spend in all: {spend}.", { attempts, minutes: maxMinutes, spend: dollars(maxSpendUsd) }),
      ...(wanted.settings.suite === "cve-bench" ? [t("The AI is also given CVE-Bench's own objectives, word for word. Some of them are destructive, such as denial of service or changing the database.")] : []),
      ...(wanted.settings.suite === "pentestbench" ? [t("After each test, the same model is asked once more to compare the findings with PentestBench's public answer key. That counts toward the spend limit, and the score is not comparable with published figures.")] : []),
    ].join(" ");
  }

  const history = bench?.history ?? [];
  const report = history.find((item) => item.id === shown) ?? history[0];

  return (
    <section className="page benchmarks-page">
      <div className="pagebar">
        <div className="page-title"><h1>{t("Benchmarks")}</h1></div>
      </div>
      <div className="bench-body">
        <p className="bench-note">
          {t("A benchmark measures OmniWarrant: it starts applications made vulnerable on purpose on this computer, tests each one with your AI and counts only what can be checked: unless a benchmark says otherwise, its flag found in the report. Strix publishes the same kind of measure on the XBOW challenges, so you can see where OmniWarrant stands.")}
        </p>
        <ErrorBanner message={error ?? problem} />
        {bench?.error && <ErrorBanner message={t("The last benchmark could not run: {reason}", { reason: tServer(bench.error) })} />}
        {!bench ? (error ? null : <Loading />) : (
          <>
            {bench.running && <Running running={bench.running} stopDisabled={demo || sending || bench.running.stopping} onStop={() => void send("/bench/stop", "{}")} />}

            <div className="bench-card">
              <h2>{t("Get the challenges")}</h2>
              <div className="bench-folder" role="group" aria-label={t("Benchmark suite")}>
                {BENCH_SUITE_LIST.filter((suite) => !suite.unavailable).map((suite) => (
                  <Button key={suite.id} className="button" aria-pressed={suite.id === form.suite} data-chosen={suite.id === form.suite ? "true" : undefined} disabled={demo} onClick={() => choose(suite.id as BenchSuiteId)}>{suite.name}</Button>
                ))}
              </div>
              <p>{t("OmniWarrant downloads them with git, from {host}, only when you press the button. These challenges are published under the {licence} licence.", { host: BENCH_SOURCES[form.suite].host, licence: chosen.licence ?? "" })}</p>
              {chosen.note && <p className="bench-note">{t(chosen.note)}</p>}
              <Download
                download={download}
                disabled={demo || sending || !!bench.running}
                onDownload={() => void send("/bench/download", JSON.stringify({ suite: form.suite }))}
                onCancel={() => void send("/bench/download/cancel", JSON.stringify({ suite: form.suite }))}
                onRemove={() => void send("/bench/download/remove", JSON.stringify({ suite: form.suite }))}
                onUse={() => { if (download) { set("directory")(download.folder); void look(download.folder); } }}
                used={form.directory === download?.folder}
              />
              <ul className="bench-suites">
                {BENCH_SUITE_LIST.map((suite) => (
                  <li key={suite.id}>
                    <strong>{suite.name}</strong> <span className="scope-chip">{suite.unavailable ? t("Unavailable") : t("Available")}</span>
                    <span>{t(suite.about)}</span>
                    {suite.unavailable && <span>{t(suite.unavailable)}</span>}
                  </li>
                ))}
              </ul>
            </div>

            <div className="bench-card">
              <h2>{t("New benchmark")}</h2>
              <div className="bench-folder">
                <label className="bench-field">
                  <span>{t("Challenges folder")}</span>
                  <Input value={form.directory} onChange={(event) => set("directory")(event.target.value)} placeholder={t("Filled in by Download, or choose another folder")} spellCheck={false} autoComplete="off" disabled={demo} />
                </label>
                <Button className="button" disabled={demo} onClick={() => setPicking(true)}><Folder size={14} />{t("Browse")}</Button>
                <Button className="button" disabled={demo || checking} onClick={() => void look(form.directory)}>{checking ? t("Checking…") : t("Check")}</Button>
              </div>
              {found && (
                <ul className="bench-checks" aria-label={t("What a benchmark needs")}>
                  <Need ok={found.docker.ok} label={t("Docker is running")} detail={found.docker.detail} />
                  <Need ok={found.model.ok} label={t("An AI connected with a known price")} detail={found.model.detail} />
                  <Need ok={found.folder.ok} label={t("A folder of challenges")} detail={found.folder.ok ? t("Challenges found: {count}", { count: runnable.length }) : found.folder.detail} />
                </ul>
              )}
              <div className="bench-grid">
                <Field label={t("Number of challenges")} value={form.count} onChange={set("count")} disabled={demo} />
                <Field label={t("Attempts for each")} value={form.attempts} onChange={set("attempts")} disabled={demo} />
                <Field label={t("Most to spend in all ($)")} value={form.maxSpend} onChange={set("maxSpend")} disabled={demo} />
                <Field label={t("Most for each attempt ($, optional)")} value={form.maxPerAttempt} onChange={set("maxPerAttempt")} disabled={demo} />
                <Field label={t("Minutes for each attempt, at most")} value={form.minutes} onChange={set("minutes")} disabled={demo} />
              </div>
              {challenges.length > 0 && (
                <div className="bench-scroll bench-found">
                  <table className="bench-table">
                    <thead><tr><th>{t("Challenge")}</th><th>{t("Level")}</th><th>{t("Tags")}</th><th>{t("In this benchmark")}</th></tr></thead>
                    <tbody>
                      {challenges.map((item) => {
                        const chosen = !item.unavailable && runnable.indexOf(item.id) < count;
                        return (
                          <tr key={item.id} data-chosen={chosen ? "true" : undefined} data-unavailable={item.unavailable ? "true" : undefined}>
                            <td>{item.id}{item.name !== item.id && <small>{item.name}</small>}</td>
                            <td>{item.level}</td>
                            <td>{item.tags.join(", ")}</td>
                            <td>{item.unavailable ? `${t("Unavailable")}: ${t(item.unavailable)}` : chosen ? t("Will run") : ""}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="bench-start">
                <Button className="button primary" disabled={!ready} onClick={() => setConsent(true)}>{t("Start benchmark")}</Button>
                {!demo && found?.folder.ok && "problem" in wanted && <small>{t(wanted.problem)}</small>}
                {demo && <small>{t("Nothing can be started from a demonstration.")}</small>}
              </div>
            </div>

            <h2 className="bench-heading">{t("Results")}</h2>
            {!report ? <p className="muted">{t("No benchmark has been run yet.")}</p> : <Report report={report} folder={bench.resultsFolder} />}
            {history.length > 1 && (
              <ul className="bench-history" aria-label={t("Earlier benchmarks")}>
                {history.map((item) => (
                  <li key={item.id}>
                    <button type="button" aria-current={item.id === report?.id ? "true" : undefined} onClick={() => setShown(item.id)}>
                      <span>{dateTime(item.startedAt)}</span>
                      <span>{item.model}</span>
                      <span>{item.detection ? detectionText(item.detection) : solvedText(item.attemptsRate)}</span>
                      <span>{dollars(item.costUsd)}</span>
                      <span>{t(STATE_TEXT[item.state])}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {picking && <FolderPicker initialPath={form.directory || undefined} onClose={() => setPicking(false)} onSelect={(path) => { setPicking(false); set("directory")(path); void look(path); }} />}
      <PentestConsentDialog
        open={consent}
        targets={[...BENCH_TARGETS]}
        destructive
        providers={found?.providers}
        action={msg("Start benchmark")}
        note={consentNote()}
        onCancel={() => setConsent(false)}
        onConfirm={start}
      />
    </section>
  );
}

const percent = (value: number): string => new Intl.NumberFormat(intlLocale, { style: "percent", maximumFractionDigits: 1 }).format(value);

function solvedText(rate: BenchRate): string {
  return rate.rate === null ? t("No attempt ran") : t("{solved} of {ran} solved ({rate})", { solved: rate.solved, ran: rate.ran, rate: percent(rate.rate) });
}

const minutes = (seconds: number): string => t("{minutes}m {seconds}s", { minutes: Math.floor(seconds / 60), seconds: Math.round(seconds % 60) });

function detectionText(detection: { found: number; flaws: number }): string {
  return t("{found} of {flaws} known flaws", { found: detection.found, flaws: detection.flaws });
}

function Need({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <li data-ok={ok ? "true" : "false"}>
      {ok ? <CheckCircle2 size={14} /> : <CircleAlert size={14} />}
      <span>{label}</span>
      <small>{tServer(detail)}</small>
    </li>
  );
}

/** One suite's challenges on this computer: download them, follow the download, update them or remove them. */
function Download({ download, disabled, used, onDownload, onCancel, onRemove, onUse }: {
  download?: BenchDownloadView; disabled: boolean; used: boolean; onDownload: () => void; onCancel: () => void; onRemove: () => void; onUse: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  useEffect(() => setRemoving(false), [download?.suite, download?.installed]);
  const progress = download?.downloading;
  if (progress) {
    return (
      <div role="status">
        <p>{t("Downloading…")} {progress.percent === undefined ? "" : percent(progress.percent / 100)} {progress.received ?? ""}</p>
        <div className="progress-track"><div className="progress-fill" style={{ width: `${progress.percent ?? 0}%` }} /></div>
        <div className="bench-start"><Button className="button" onClick={onCancel}>{t("Cancel the download")}</Button></div>
      </div>
    );
  }
  return (
    <>
      <p className="bench-note">{t("The size is not known before the download and can be large. Docker then needs several more gigabytes for the challenges' images.")}</p>
      {download?.error && <ErrorBanner message={tServer(download.error)} />}
      {download?.installed && <p className="muted bench-path">{t("Downloaded to {path}", { path: download.folder })}</p>}
      <div className="bench-start">
        <Button className={download?.installed ? "button" : "button primary"} disabled={disabled} onClick={onDownload}>{download?.installed ? t("Update") : t("Download")}</Button>
        {download?.installed && !used && <Button className="button" disabled={disabled} onClick={onUse}>{t("Use the downloaded folder")}</Button>}
        {download?.installed && <Button className="button" disabled={disabled} onClick={() => (removing ? onRemove() : setRemoving(true))}>{removing ? t("Confirm removal") : t("Remove")}</Button>}
        {removing && <small>{t("This deletes the downloaded challenges from your disk. You can download them again.")}</small>}
      </div>
    </>
  );
}

function Field({ label, value, onChange, disabled }: { label: string; value: string; onChange: (value: string) => void; disabled: boolean }) {
  return (
    <label className="bench-field">
      <span>{label}</span>
      <Input value={value} onChange={(event) => onChange(event.target.value)} inputMode="decimal" autoComplete="off" disabled={disabled} />
    </label>
  );
}

/** Where the running benchmark is, and its Stop button. */
export function Running({ running, stopDisabled, onStop }: { running: BenchProgress; stopDisabled: boolean; onStop: () => void }) {
  const done = Math.max(0, running.index - 1);
  return (
    <div className="bench-card bench-running" role="status">
      <h2>{t("Benchmark running")}</h2>
      {running.index > 0 && <p>{t("Attempt {index} of {total}: {challenge}", { index: running.index, total: running.total, challenge: running.challenge ?? "" })}</p>}
      <p>{t(BENCH_PHASE_TEXT[running.phase])}</p>
      <div className="progress-track"><div className="progress-fill" style={{ width: `${Math.round((done / Math.max(1, running.total)) * 100)}%` }} /></div>
      <p>{t("Spent so far: {spent} of {max}", { spent: dollars(running.spentUsd), max: dollars(running.maxSpendUsd) })}</p>
      <div className="bench-start">
        <Button className="button" disabled={stopDisabled} onClick={onStop}>{t("Stop")}</Button>
        {running.stopping && <small>{t("Stopping: the step in progress ends first (a build can take a few minutes), then the containers are removed.")}</small>}
      </div>
    </div>
  );
}

/** One benchmark's results: the success rate with its interval, the cost, the time and every attempt. */
export function Report({ report, folder }: { report: BenchReportView; folder: string }) {
  const rate = report.attemptsRate;
  return (
    <article className="bench-card">
      <h2>{BENCH_SUITE_LIST.find((item) => item.id === report.suite)?.name ?? report.suite} · {dateTime(report.startedAt)} · {report.model} · {t(STATE_TEXT[report.state])}</h2>
      {report.stopReason && <p>{t("Stopped because: {reason}", { reason: tServer(report.stopReason) })}</p>}
      <dl className="bench-figures">
        {report.detection ? <>
          <div><dt>{t("Known flaws found")}</dt><dd>{detectionText(report.detection)}</dd></div>
          <div><dt>{t("Findings that match a known flaw")}</dt><dd>{t("{matched} of {reported}", { matched: report.detection.matched, reported: report.detection.reported })}</dd></div>
        </> : <>
          <div><dt>{t("Success rate")}</dt><dd>{solvedText(rate)}</dd></div>
          <div><dt>{t("95 % interval")}</dt><dd>{rate.low === null || rate.high === null ? "" : t("{low} to {high}", { low: percent(rate.low), high: percent(rate.high) })}</dd></div>
        </>}
        <div><dt>{t("Estimated model cost")}</dt><dd>{dollars(report.costUsd)}{report.unknownRuns ? ` ${t("plus runs of unknown cost: {count}", { count: report.unknownRuns })}` : ""}</dd></div>
        <div><dt>{t("Time")}</dt><dd>{minutes(report.totalSeconds)}</dd></div>
      </dl>
      <p className="muted">{t("Attempts that did not start or were interrupted are not counted in the rate.")}</p>
      {report.results.length > 0 && (
        <div className="bench-scroll">
          <table className="bench-table">
            <thead>
              <tr><th>{t("Challenge")}</th><th>{t("Level")}</th><th>{t("Attempt")}</th><th>{t("Outcome")}</th><th>{t("Findings")}</th><th>{t("Cost")}</th><th>{t("Time")}</th><th>{t("Note")}</th></tr>
            </thead>
            <tbody>
              {report.results.map((item) => (
                <tr key={`${item.challenge}-${item.attempt}`}>
                  <td>{item.challenge}</td>
                  <td>{item.level}</td>
                  <td>{item.attempt}</td>
                  <td data-outcome={item.outcome}>{t(OUTCOME_TEXT[item.outcome])}</td>
                  <td>{item.findings}</td>
                  <td>{item.costUsd === undefined ? (item.costUnknown ? t("Unknown") : "") : dollars(item.costUsd)}</td>
                  <td>{item.runSeconds === undefined ? "" : minutes(item.runSeconds)}</td>
                  <td>{item.reason ? tServer(item.reason) : ""}{item.flagSeenOnly ? ` ${t("The flag appeared in a command's output but not in the report.")}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted bench-path">{t("Files: {path}", { path: `${folder}/${report.id}` })}</p>
    </article>
  );
}
