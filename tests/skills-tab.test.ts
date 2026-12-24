import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsView } from "../src/shared/contracts";
import type { SkillDetail, SkillEntry, SkillUsage } from "../src/shared/skills";
import { SETTINGS_TABS } from "../web/src/pages/SettingsPage";
import { Calls, OwnerFolder, SkillList, SkillTextView, SkillsTab } from "../web/src/pages/SkillsTab";
import {
  callWords, callsLine, countLabel, filesLine, groupSkills, isOn, licenseBadge, neverAsked, offered, originBadge, plural, runHref, runLabel, stateWord,
  unreadableNote, usageSummary,
} from "../web/src/pages/skills-view";

/**
 * Settings > Skills: what the list, the text and the count of calls say, worked out from what the server sends. The page's requests are the
 * list, one skill's text, and the setting that holds the switches; nothing here can start, resume or change a run.
 */

const ROOT = join(import.meta.dir, "..");
const source = readFileSync(join(ROOT, "web/src/pages/SkillsTab.tsx"), "utf8").replace(/\r\n?/g, "\n");
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const injection: SkillEntry = { name: "injection", origin: "shipped", description: "Tests for injection in every parameter.", license: "AGPL-3.0-only", enabled: true, files: [], characters: 2700 };
const access: SkillEntry = { ...injection, name: "access-control", description: "Tests for broken access control." };
const notes: SkillEntry = { name: "customer-notes", origin: "owner", description: "What this customer's application does.", license: "", enabled: true, files: ["references/routes.md", "notes.txt"], characters: 300 };
const broken: SkillEntry = { name: "broken-skill", origin: "owner", description: "", license: "", enabled: true, problem: "the file does not start with a '---' line that opens the front matter", files: [], characters: 0 };

const usage = (extra: Partial<SkillUsage> = {}): SkillUsage => ({ skills: [], missing: [], recent: [], calls: 0, notFound: 0, runs: 0, unreadable: 0, ...extra });
const pentestId = "11111111-1111-4111-8111-111111111111", runId = "22222222-2222-4222-8222-222222222222";
const busy = usage({
  skills: [{ name: "injection", calls: 3, runs: 2, last: { at: "2026-12-21T10:00:30.000Z", pentestId, runId } }],
  missing: [{ name: "sqli", calls: 2, runs: 1, last: { at: "2026-12-21T10:00:40.000Z", pentestId, runId } }],
  recent: [
    { at: "2026-12-21T10:00:40.000Z", skill: "sqli", found: false, pentestId, runId },
    { at: "2026-12-21T10:00:30.000Z", skill: "injection", found: true, pentestId, runId },
  ],
  calls: 3, notFound: 2, runs: 2,
});

const list = (skills: SkillEntry[], off: string[] | undefined, used = busy, disabled = false) =>
  renderToStaticMarkup(createElement(SkillList, { skills, off, usage: used, disabled, onSwitch: () => {}, empty: "No shipped skills were found." }));

describe("the words", () => {
  test("counts are written as a person would, once or many times", () => {
    expect(plural(1, "run")).toBe("1 run");
    expect(plural(3, "run")).toBe("3 runs");
    // Thousands are grouped the way the person's own language groups them.
    expect(plural(1234, "call")).toBe(`${(1234).toLocaleString()} calls`);
    expect(callsLine(undefined)).toBe("Not asked for yet");
    expect(callsLine({ name: "x", calls: 1, runs: 1 })).toBe("Asked for once in 1 run");
    expect(callsLine({ name: "x", calls: 3, runs: 2 })).toBe("Asked for 3 times in 2 runs");
    expect(filesLine({ files: [] })).toBe("");
    expect(filesLine({ files: ["a.md"] })).toBe("1 file beside it");
    expect(filesLine({ files: ["a.md", "b.txt"] })).toBe("2 files beside it");
    expect(countLabel("Your folder", 0)).toBe("Your folder (0)");
  });

  test("the skills are told apart by where they came from, and a skill is on unless the setting names it", () => {
    expect(groupSkills([injection, notes, access, broken])).toEqual({ shipped: [injection, access], owner: [notes, broken] });
    expect(isOn(undefined, "injection")).toBe(true);
    expect(isOn([], "injection")).toBe(true);
    expect(isOn(["injection"], "injection")).toBe(false);
    expect(isOn(["injection"], "access-control")).toBe(true);
    expect(offered(injection, ["injection"])).toBe(false);
    expect(offered(injection, [])).toBe(true);
    expect(offered(broken, [])).toBe(false);
    expect([stateWord(injection, []), stateWord(injection, ["injection"]), stateWord(broken, []), stateWord(broken, ["broken-skill"])]).toEqual(["On", "Off", "Not usable", "Not usable"]);
    expect(licenseBadge(injection)).toBe("AGPL-3.0-only");
    expect(licenseBadge(notes)).toBe("No license stated");
    expect([originBadge(injection), originBadge(notes)]).toEqual(["Shipped", "Yours, not reviewed"]);
  });

  test("the summary of the count says what was counted, and how many runs could not be read", () => {
    expect(usageSummary(usage())).toBe("No pentest run is on this machine yet.");
    expect(usageSummary(busy)).toBe("3 calls that found a skill, 2 calls for a name no skill had, in 2 runs read.");
    expect(usageSummary(usage({ runs: 1, calls: 1 }))).toBe("1 call that found a skill, 0 calls for a name no skill had, in 1 run read.");
    expect(unreadableNote(usage())).toBe("");
    expect(unreadableNote(usage({ unreadable: 1 }))).toContain("1 run could not be read, so its calls are not counted");
    expect(unreadableNote(usage({ unreadable: 2 }))).toContain("2 runs could not be read, so their calls are not counted");
    expect(neverAsked([injection, access, broken], busy)).toEqual(["access-control"]);
    expect(runHref(pentestId, runId)).toBe(`#/pentests/${pentestId}/runs/${runId}`);
    expect(runLabel(runId)).toBe("Run 22222222");
    expect([callWords({ at: "", skill: "x", found: true, pentestId, runId }), callWords({ at: "", skill: "x", found: false, pentestId, runId })]).toEqual(["Loaded", "No such skill"]);
  });
});

describe("the list", () => {
  test("shows each skill with its name, description, license, where it came from, its switch and how often it was asked for", () => {
    const html = list([injection, access], undefined);
    const words = text(html);
    for (const expected of ["injection", "Tests for injection in every parameter.", "AGPL-3.0-only", "Shipped", "Asked for 3 times in 2 runs", "access-control", "Not asked for yet", "Read text"]) {
      expect(words, expected).toContain(expected);
    }
    // One switch for each skill, named for what it does, on unless the setting names the skill.
    expect(html.match(/role="switch"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Offer injection to the tester"');
    expect(html).toContain('aria-label="Offer access-control to the tester"');
    expect(html.match(/aria-checked="true"/g)).toHaveLength(2);
    expect(words).toContain("On");
  });

  test("a skill turned off shows its switch off and says Off", () => {
    const html = list([injection, access], ["injection"]);
    expect(html.match(/aria-checked="false"/g)).toHaveLength(1);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toContain('data-on="false"');
    expect(text(html)).toContain("Off");
  });

  test("a skill of the owner's says the platform has not reviewed it, and what its license is, or that it has none", () => {
    const words = text(list([notes], []));
    expect(words).toContain("Yours, not reviewed");
    expect(words).toContain("No license stated");
    expect(words).toContain("2 files beside it");
    expect(words).toContain("What this customer's application does.");
  });

  test("a skill the engine would leave out gives the engine's reason, has no switch to turn on, and is not offered", () => {
    const html = list([broken], []);
    const words = text(html);
    expect(words).toContain("The engine will not load this skill: the file does not start with a '---' line that opens the front matter.");
    expect(words).toContain("Not usable");
    expect(words).not.toContain("No license stated");
    // The switch is there but cannot be moved, and it does not read as on: the skill is not offered.
    const toggle = /<span[^>]*role="switch"[^>]*>/.exec(html)?.[0] ?? "";
    expect(toggle).toContain("data-disabled");
    expect(toggle).toContain('aria-disabled="true"');
    expect(toggle).toContain('aria-checked="false"');
  });

  test("every switch waits while one is being saved", () => {
    const html = list([injection, access], undefined, busy, true);
    expect(html.match(/data-disabled/g)?.length).toBeGreaterThanOrEqual(2);
  });

  test("an empty tab says so, and the owner's tab has the note about its folder instead", () => {
    expect(text(list([], undefined))).toBe("No shipped skills were found.");
    expect(renderToStaticMarkup(createElement(SkillList, { skills: [], off: [], usage: usage(), disabled: false, onSwitch: () => {}, empty: "" }))).toBe("");
  });
});

describe("the owner's folder", () => {
  const render = (exists: boolean, count: number) => text(renderToStaticMarkup(createElement(OwnerFolder, { folder: { path: "/home/me/.omniwarrant/skills", exists }, count })));

  test("says where it is, what goes in it, that it is only read, and what is sent to the model provider", () => {
    const words = render(true, 2);
    expect(words).toContain("/home/me/.omniwarrant/skills");
    expect(words).toContain("SKILL.md");
    expect(words).toContain("${SKILL_DIR}/references/notes.md");
    expect(words).toContain("OmniWarrant reads the folder when a run starts and never changes it: edit the files with your own editor.");
    expect(words).toContain("A link in it is never followed.");
    expect(words).toContain("The platform has not reviewed a skill of yours.");
    expect(words).toContain("The name of each skill is sent to the model provider you chose with every run; a skill's description and text are sent only when the tester loads it.");
    expect(words).not.toContain("No skills of your own yet.");
    expect(words).not.toContain("does not exist yet");
  });

  test("says that it does not exist yet, and that there are none, when that is so", () => {
    const words = render(false, 0);
    expect(words).toContain(", which does not exist yet");
    expect(words).toContain("No skills of your own yet.");
  });
});

describe("the count of calls", () => {
  const render = (used: SkillUsage, skills: SkillEntry[] = [injection, access, broken]) => renderToStaticMarkup(createElement(Calls, { skills, usage: used }));

  test("says what is counted and what is not, in a table by skill, a table of names no skill had and the latest calls", () => {
    const html = render(busy);
    const words = text(html);
    expect(words).toContain("What the tester wrote in the call is never kept, and nothing is sent anywhere.");
    expect(words).toContain("3 calls that found a skill, 2 calls for a name no skill had, in 2 runs read.");
    for (const heading of ["By skill", "Asked for, but no skill has that name", "Latest calls"]) expect(words, heading).toContain(heading);
    // The rows: the skill and its numbers, the name no skill had, and each call with its result and the run it is in.
    expect(words).toContain("injection 3 2");
    expect(words).toContain("sqli 2 1");
    expect(words).toContain("Loaded");
    expect(words).toContain("No such skill");
    expect(html).toContain(`href="#/pentests/${pentestId}/runs/${runId}"`);
    expect(words).toContain("Run 22222222");
    // The skills that no run asked for are named.
    expect(words).toMatch(/Not asked for yet in these runs: access-control\s*\./);
    expect(words).not.toContain("broken-skill");
  });

  test("with no runs it says so, and with runs but no call it says that no run has asked for a skill yet", () => {
    expect(text(render(usage()))).toContain("No pentest run is on this machine yet.");
    expect(text(render(usage()))).not.toContain("By skill");
    const quiet = text(render(usage({ runs: 3 })));
    expect(quiet).toContain("No run has asked for a skill yet. When a tester loads one, it is counted here.");
    expect(quiet).not.toContain("Latest calls");
  });

  test("a run that could not be read is said, not hidden", () => {
    expect(text(render(usage({ runs: 1, unreadable: 2 })))).toContain("2 runs could not be read, so their calls are not counted.");
  });
});

describe("a skill's text", () => {
  const detail = (extra: Partial<SkillDetail> = {}): SkillDetail => ({
    name: "customer-notes", origin: "owner", description: "What it does.", license: "MIT", enabled: true,
    body: "# customer notes\n\n- the checkout lives under `/shop`\n", files: [{ path: "references/routes.md", text: "# routes\n\n/shop and /cart\n" }], ...extra,
  });
  const render = (view: SkillDetail, mode: "preview" | "raw") => renderToStaticMarkup(createElement(SkillTextView, { detail: view, mode, onMode: () => {} }));

  test("is shown as Markdown in the preview, and exactly as written in the raw view, with the files beside it", () => {
    const preview = render(detail(), "preview");
    expect(preview).toContain("<h3>customer notes</h3>");
    expect(preview).toContain("<code>/shop</code>");
    const raw = render(detail(), "raw");
    expect(raw).toContain("# customer notes");
    expect(raw).toContain("- the checkout lives under `/shop`");
    expect(raw).toContain("<pre");
    expect(preview).toContain("references/routes.md");
    expect(text(preview)).toContain("This is what the tester reads when it loads the skill, under the rules of engagement. Its description is read with it.");
  });

  test("a skill the engine would refuse is the file as it is, which the tester never reads", () => {
    const words = text(render(detail({ problem: "has no instructions below the front matter", body: "---\nname: x\n---\n" }), "raw"));
    expect(words).toContain("This is the file as it is on your disk. The tester never reads it.");
    expect(words).not.toContain("This is what the tester reads");
  });

  test("a text cannot put markup in the page", () => {
    const hostile = render(detail({ body: "<script>alert(1)</script>\n\n[a link](javascript:alert(1))\n\n![pixel](https://tracker.example/p.png)\n" }), "preview");
    expect(hostile).not.toMatch(/<script|<img|<iframe|<object|<embed|<style|\ssrc=|\son\w+=/i);
    expect(hostile).not.toContain('href="javascript:');
    // Written as text, the script is shown and does not run; the image is a link that does nothing until it is followed, never a request.
    expect(hostile).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(hostile).toContain('rel="noopener noreferrer"');
  });
});

describe("the page", () => {
  test("is a tab of Settings, a route like the others, between the instructions and the limits", () => {
    expect(SETTINGS_TABS.map(([key]) => key)).toEqual(["provider", "instructions", "skills", "limits", "workspace", "data", "privacy", "health"]);
    expect(SETTINGS_TABS.find(([key]) => key === "skills")![1]).toBe("Skills");
    const page = readFileSync(join(ROOT, "web/src/pages/SettingsPage.tsx"), "utf8");
    expect(page).toContain('{tab === "skills" && <SkillsTab settings={settings} onChange={setSettings} />}');
  });

  test("shows loading until the server has answered", () => {
    const settings = { provider: "openai", model: "gpt-test", workers: 32, steps: 20, context: "", port: 6969, home: "/data/.omniwarrant", apiKeyConfigured: false, providers: [] } as SettingsView;
    expect(text(renderToStaticMarkup(createElement(SkillsTab, { settings, onChange: () => {} })))).toBe("Loading…");
  });

  test("asks for the list, one skill's text and the setting, and for nothing else: no run can be started, resumed or changed from it", () => {
    const requests = [...source.matchAll(/request<\w+>\(("[^"]*"|`[^`]*`)/g)].map(match => match[1]!);
    expect([...requests].sort()).toEqual(['"/settings"', '"/skills"', "`/skills/${encodeURIComponent(name)}`"].sort());
    expect(source).toContain('{ method: "PATCH", body: JSON.stringify({ skillsOff }) }');
    // The words of its own description aside (it says what a skill cannot change), nothing in it reaches for a pentest, a consent or the network.
    expect(source).not.toMatch(/startRun|resumeRun|PentestConsent|consentFor|\/pentests|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|window\.open/);
    expect(source).not.toMatch(/https?:\/\//);
  });

  test("adds no icon of its own: it uses the icons the dashboard has, and no other icon library", () => {
    const icons = (/import \{([^}]*)\} from "\.\.\/components\/nucleo-icons"/.exec(source)?.[1] ?? "").split(",").map(name => name.trim()).filter(Boolean);
    expect(icons.sort()).toEqual(["CircleAlert", "ChevronDown", "ChevronRight", "File", "RefreshCw"].sort());
    const known = readFileSync(join(ROOT, "web/src/components/nucleo-icons.tsx"), "utf8");
    for (const icon of icons) expect(known, icon).toMatch(new RegExp(`export (?:function|const) ${icon}\\b`));
    expect(source).not.toMatch(/lucide|nucleo-icons\.manifest|<svg/i);
  });
});
