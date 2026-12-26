import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import type { SettingsResponse, SettingsView } from "../../../src/shared/contracts";
import {
  withSkillSwitched,
  type SkillDetail, type SkillEntry, type SkillResponse, type SkillsResponse, type SkillsView, type SkillUsage,
} from "../../../src/shared/skills";
import { errorMessage, request } from "../api";
import { Markdown } from "../components/Markdown";
import { Button } from "../components/controls/Button";
import { Switch } from "../components/controls/Switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "../components/controls/Tabs";
import { ChevronDown, ChevronRight, CircleAlert, File, RefreshCw } from "../components/icons";
import { ErrorBanner, Loading, Spinner, dateTime } from "../components/ui";
import "./skills.css";
import {
  callWords, calls, callsLine, countLabel, filesLine, groupSkills, isOn, licenseBadge, neverAsked, originBadge, runHref, runLabel, stateWord,
  unreadableNote, usageSummary,
} from "./skills-view";
import { dateLocale, t, tServer } from "../i18n";
import { tRich } from "../i18n/rich";

/**
 * Settings > Skills. A skill is a short written procedure the pentest tester can load by name. This lists them (the platform's own and the
 * ones in the owner's folder), shows the text of each, turns each on or off, and says how often the testers asked for each, counted from
 * the runs on this machine. It starts nothing and sends nothing; the switches are a saved setting (`skillsOff`) and change no rule of a
 * pentest: a skill that is off is only text the tester is not offered.
 */

/** The tab the person is on, and the skill whose text is open. */
type View = "shipped" | "owner" | "calls";

export function SkillsTab({ settings, onChange }: { settings: SettingsView; onChange: (next: SettingsView) => void }) {
  const [view, setView] = useState<SkillsView>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tab, setTab] = useState<View>("shipped");

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const result = await request<SkillsResponse>("/skills", { signal });
      if (signal?.aborted) return;
      setView(result.skills);
      setError(null);
    } catch (failure) {
      if (!signal?.aborted) setError(errorMessage(failure));
    } finally { if (!signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  /** Saves the list of skills turned off. Every switch waits while one is being saved, so two quick clicks never save an old list. */
  async function switchSkill(name: string, enabled: boolean) {
    setSaving(true);
    setSaveError(null);
    try {
      const skillsOff = withSkillSwitched(settings.skillsOff ?? [], name, enabled);
      const result = await request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ skillsOff }) });
      onChange(result.settings);
    } catch (failure) {
      setSaveError(errorMessage(failure));
    } finally { setSaving(false); }
  }

  if (!view) return error ? <ErrorBanner message={error} /> : <Loading />;
  const { shipped, owner } = groupSkills(view.skills);
  return (
    <section className="settings-card skills-card">
      <div className="settings-card-header">
        <div>
          <h2>{t("Skills")}</h2>
          <p>
            {t("A skill is a short written procedure the pentest tester can load by name. It is text only: it adds no tool and no command, and it cannot change the scope, the pace, the traffic marker, the consent or the command guard, which the sandbox and its proxy enforce. Turn one off and the tester is not told it exists, in runs started or resumed from now on. A run that is working keeps the skills it started with.")}
          </p>
        </div>
        <Button className="button" onClick={() => void load()} disabled={loading}>
          {loading ? <Spinner size={12} /> : <RefreshCw size={12} />}
          {t("Refresh")}
        </Button>
      </div>
      <ErrorBanner message={saveError ?? error} />
      <Tabs value={tab} onValueChange={next => setTab(next as View)}>
        <TabsList aria-label={t("Skills")}>
          <TabsTab value="shipped">{countLabel(t("Shipped with OmniWarrant"), shipped.length)}</TabsTab>
          <TabsTab value="owner">{countLabel(t("Your folder"), owner.length)}</TabsTab>
          <TabsTab value="calls">{countLabel(t("Calls"), view.usage.calls + view.usage.notFound)}</TabsTab>
        </TabsList>
        <TabsPanel value="shipped">
          {!view.shippedFound && (
            <p className="skills-note" role="status">
              {t("The pentest engine's files were not found, so the platform's own skills cannot be listed here. A pentest still uses them where the engine is installed.")}
            </p>
          )}
          <SkillList skills={shipped} off={settings.skillsOff} usage={view.usage} disabled={saving} onSwitch={switchSkill} empty={t("No shipped skills were found.")} />
        </TabsPanel>
        <TabsPanel value="owner">
          <OwnerFolder folder={view.folder} count={owner.length} />
          <SkillList skills={owner} off={settings.skillsOff} usage={view.usage} disabled={saving} onSwitch={switchSkill} empty="" />
        </TabsPanel>
        <TabsPanel value="calls">
          <Calls skills={view.skills} usage={view.usage} />
        </TabsPanel>
      </Tabs>
    </section>
  );
}

/** What the owner's folder is, where it is, and how to add a skill to it. OmniWarrant reads it and never changes it: there is no editor here. */
export function OwnerFolder({ folder, count }: { folder: SkillsView["folder"]; count: number }) {
  const path = <code className="settings-path-inline">{folder.path}</code>;
  return (
    <div className="skills-owner">
      <p className="skills-note">
        {folder.exists ? tRich("Skills of your own are folders in {path}.", { path }) : tRich("Skills of your own are folders in {path}, which does not exist yet.", { path })}{" "}
        {tRich("Each holds a file named {file}: a few lines between two {rule} lines that give its {name} (the folder's name, in lower-case letters, digits and hyphens), a {description} and, if it has one, a {license}, then the instructions in Markdown.", {
          file: <code>SKILL.md</code>, rule: <code>---</code>, name: <code>name</code>, description: <code>description</code>, license: <code>license</code>,
        })}{" "}
        {tRich("Text files ending in {markdown} or {text} beside it can be pointed at as {path}.", { markdown: <code>.md</code>, text: <code>.txt</code>, path: <code>${"{SKILL_DIR}"}/references/notes.md</code> })}{" "}
        {t("OmniWarrant reads the folder when a run starts and never changes it: edit the files with your own editor. A link in it is never followed.")}
      </p>
      <p className="skills-note">
        {t("The platform has not reviewed a skill of yours. The tester reads its text only when it loads that skill, beneath the rules of engagement, which no skill can change. The name of each skill is sent to the model provider you chose with every run; a skill's description and text are sent only when the tester loads it.")}
      </p>
      {count === 0 && <p className="skills-empty" role="status">{t("No skills of your own yet.")}</p>}
    </div>
  );
}

/** The skills of one tab, each with its switch, its badges and a button that opens its text. */
export function SkillList({ skills, off, usage, disabled, onSwitch, empty }: {
  skills: readonly SkillEntry[];
  off: readonly string[] | undefined;
  usage: SkillUsage;
  disabled: boolean;
  onSwitch: (name: string, enabled: boolean) => void;
  empty: string;
}) {
  const [open, setOpen] = useState<string>();
  if (!skills.length) return empty ? <p className="skills-empty" role="status">{empty}</p> : null;
  return (
    <ul className="skills-list">
      {skills.map(skill => (
        <SkillRow
          key={`${skill.origin}:${skill.name}`} skill={skill} off={off} usage={usage} disabled={disabled} onSwitch={onSwitch}
          open={open === skill.name} onToggle={() => setOpen(open === skill.name ? undefined : skill.name)}
        />
      ))}
    </ul>
  );
}

function SkillRow({ skill, off, usage, disabled, onSwitch, open, onToggle }: {
  skill: SkillEntry; off: readonly string[] | undefined; usage: SkillUsage; disabled: boolean; open: boolean;
  onSwitch: (name: string, enabled: boolean) => void; onToggle: () => void;
}) {
  const panel = useId();
  const on = isOn(off, skill.name);
  const asked = callsLine(calls(usage, skill.name));
  const files = filesLine(skill);
  return (
    <li className="skill-row" data-on={on && !skill.problem ? "true" : "false"}>
      <div className="skill-main">
        <div className="skill-text">
          <div className="skill-title">
            <code className="skill-name">{skill.name}</code>
            {!skill.problem && <span className="skill-badge" title={t("The license named in the skill's front matter")}>{licenseBadge(skill)}</span>}
            <span className="skill-badge" data-origin={skill.origin}>{originBadge(skill)}</span>
          </div>
          {skill.description && <p className="skill-description">{skill.description}</p>}
          <p className="skill-meta">{[asked, files].filter(Boolean).join(" · ")}</p>
          {skill.problem && (
            <p className="skill-problem" role="note">
              <CircleAlert size={13} /> {t("The engine will not load this skill: {problem}. It is not offered to the tester until that is fixed.", { problem: tServer(skill.problem) })}
            </p>
          )}
        </div>
        <div className="skill-control">
          <Button className="button" aria-expanded={open} aria-controls={panel} onClick={onToggle}>
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {open ? t("Hide text") : t("Read text")}
          </Button>
          <label className="skill-switch">
            <Switch checked={on && !skill.problem} disabled={disabled || !!skill.problem} aria-label={t("Offer {name} to the tester", { name: skill.name })} onCheckedChange={checked => onSwitch(skill.name, checked)} />
            <span className="skill-state">{stateWord(skill, off)}</span>
          </label>
        </div>
      </div>
      {open && <div id={panel} className="skill-detail"><SkillText name={skill.name} /></div>}
    </li>
  );
}

/** One skill's text, fetched when it is opened: rendered as Markdown, or exactly as written. */
function SkillText({ name }: { name: string }) {
  const [detail, setDetail] = useState<SkillDetail>();
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"preview" | "raw">("preview");
  useEffect(() => {
    const controller = new AbortController();
    void request<SkillResponse>(`/skills/${encodeURIComponent(name)}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDetail(result.skill); })
      .catch(failure => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [name]);
  if (error) return <ErrorBanner message={error} />;
  if (!detail) return <Loading />;
  // A skill the engine would refuse is shown as the file is, since there is no text of it that a tester would read.
  const raw = detail.problem ? "raw" : mode;
  return <SkillTextView detail={detail} mode={raw} onMode={setMode} />;
}

/** The text of a skill: what the tester reads when it loads the skill, and the files that sit beside it. */
export function SkillTextView({ detail, mode, onMode }: { detail: SkillDetail; mode: "preview" | "raw"; onMode: (mode: "preview" | "raw") => void }) {
  const text = detail.body || t("(nothing to show)");
  return (
    <div className="skill-text-view">
      {detail.problem ? (
        <p className="skills-note">{t("This is the file as it is on your disk. The tester never reads it.")}</p>
      ) : (
        <p className="skills-note">{t("This is what the tester reads when it loads the skill, under the rules of engagement.")} {detail.origin === "owner" ? t("Its description is read with it.") : ""}</p>
      )}
      <Tabs value={mode} onValueChange={next => onMode(next as "preview" | "raw")}>
        <TabsList aria-label={t("{name} text", { name: detail.name })}>
          <TabsTab value="preview">{t("Preview")}</TabsTab>
          <TabsTab value="raw">{t("Raw text")}</TabsTab>
        </TabsList>
        <TabsPanel value="preview"><div className="skill-preview"><Markdown text={text} /></div></TabsPanel>
        <TabsPanel value="raw"><pre className="skill-raw">{text}</pre></TabsPanel>
      </Tabs>
      {detail.files.map(file => (
        <details key={file.path} className="skill-file">
          <summary><File size={12} /> <code>{file.path}</code></summary>
          <pre className="skill-raw">{file.text}</pre>
        </details>
      ))}
    </div>
  );
}

/** A table with its heads; a head marked `num` is a column of numbers. */
function Table({ head, children }: { head: { label: string; num?: true }[]; children: ReactNode }) {
  return (
    <div className="skills-table-wrap">
      <table className="skills-table">
        <thead><tr>{head.map(({ label, num }) => <th key={label} className={num ? "num" : undefined}>{label}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const SKILL_COLUMNS = (first: string) => [{ label: first }, { label: t("Calls"), num: true as const }, { label: t("Runs"), num: true as const }, { label: t("Last asked for") }];

/** How often the testers asked for each skill, over the runs on this machine: names, counts and times, and never what was asked. */
export function Calls({ skills, usage }: { skills: readonly SkillEntry[]; usage: SkillUsage }) {
  const unused = neverAsked(skills, usage);
  const note = unreadableNote(usage);
  return (
    <div className="skills-calls">
      <p className="skills-note">
        {t("Counted from the records of the runs on this machine each time you open this tab: which skill the tester asked for, whether a skill had that name, and in which run. What the tester wrote in the call is never kept, and nothing is sent anywhere.")}
      </p>
      <p className="skills-summary" role="status">{usageSummary(usage)}</p>
      {note && <p className="skills-note" role="note">{note}</p>}

      {usage.skills.length > 0 && (
        <section aria-label={t("Calls by skill")}>
          <h3 className="skills-heading">{t("By skill")}</h3>
          <Table head={SKILL_COLUMNS(t("Skill"))}>
            {usage.skills.map(item => (
              <tr key={item.name}>
                <td><code className="skill-name">{item.name}</code></td>
                <td className="num">{item.calls.toLocaleString(dateLocale)}</td>
                <td className="num">{item.runs.toLocaleString(dateLocale)}</td>
                <td>{item.last ? <>{dateTime(item.last.at)} · <a href={runHref(item.last.pentestId, item.last.runId)}>{runLabel(item.last.runId)}</a></> : "—"}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}
      {unused.length > 0 && usage.runs > 0 && (
        <p className="skills-note">{tRich("Not asked for yet in these runs: {skills}.", { skills: <>{unused.map((name, index) => <span key={name}>{index ? ", " : ""}<code>{name}</code></span>)}</> })}</p>
      )}

      {usage.missing.length > 0 && (
        <section aria-label={t("Names no skill had")}>
          <h3 className="skills-heading">{t("Asked for, but no skill has that name")}</h3>
          <Table head={SKILL_COLUMNS(t("Name asked for"))}>
            {usage.missing.map(item => (
              <tr key={item.name}>
                <td><code className="skill-name">{item.name}</code></td>
                <td className="num">{item.calls.toLocaleString(dateLocale)}</td>
                <td className="num">{item.runs.toLocaleString(dateLocale)}</td>
                <td>{item.last ? <>{dateTime(item.last.at)} · <a href={runHref(item.last.pentestId, item.last.runId)}>{runLabel(item.last.runId)}</a></> : "—"}</td>
              </tr>
            ))}
          </Table>
          <p className="skills-note">{t("A name here is what a model wrote, shown with anything but plain characters replaced. It may be a skill you turned off, or one you could write.")}</p>
        </section>
      )}

      {usage.recent.length > 0 && (
        <section aria-label={t("Latest calls")}>
          <h3 className="skills-heading">{t("Latest calls")}</h3>
          <Table head={[{ label: t("When") }, { label: t("Skill") }, { label: t("Result") }, { label: t("Run@@noun") }]}>
            {usage.recent.map((call, index) => (
              <tr key={`${call.runId}-${call.at}-${index}`}>
                <td title={call.at}>{dateTime(call.at)}</td>
                <td><code className="skill-name">{call.skill}</code></td>
                <td>{callWords(call)}</td>
                <td><a href={runHref(call.pentestId, call.runId)}>{runLabel(call.runId)}</a></td>
              </tr>
            ))}
          </Table>
          <p className="skills-note">{usage.recent.length === 1 ? t("1 call shown, newest first.") : t("{count} calls shown, newest first.", { count: usage.recent.length.toLocaleString(dateLocale) })}</p>
        </section>
      )}
      {usage.calls + usage.notFound === 0 && usage.runs > 0 && <p className="skills-empty" role="status">{t("No run has asked for a skill yet. When a tester loads one, it is counted here.")}</p>}
    </div>
  );
}
