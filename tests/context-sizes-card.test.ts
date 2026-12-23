import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsView } from "../src/shared/contracts";
import { UsageRecordCard } from "../web/src/pages/SettingsPage";

/**
 * Settings > Workspace > Model usage record: the one place in the dashboard where the person turns the counting of each part of a
 * request off (and on again). It reads and saves the `contextSizes` setting; nothing else about a run is decided here.
 */

const ROOT = join(import.meta.dir, "..");
const page = readFileSync(join(ROOT, "web/src/pages/SettingsPage.tsx"), "utf8").replace(/\r\n?/g, "\n");

const view = (extra: Partial<SettingsView> = {}): SettingsView =>
  ({ provider: "openai", model: "gpt-test", workers: 32, steps: 20, context: "", port: 6969, home: "/data/.omniwarrant", apiKeyConfigured: false, providers: [], ...extra });
const render = (extra: Partial<SettingsView> = {}) => renderToStaticMarkup(createElement(UsageRecordCard, { settings: view(extra), onChange: () => {} }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

test("the box is ticked in a new workspace and when the setting is on, and empty only once it is turned off", () => {
  expect(render()).toContain('role="checkbox"');
  expect(render()).toContain('aria-checked="true"');
  expect(render({ contextSizes: true })).toContain('aria-checked="true"');
  expect(render({ contextSizes: false })).toContain('aria-checked="false"');
  expect(render({ contextSizes: false })).not.toContain('aria-checked="true"');
});

test("the box has a name a person can read, and the card says what the sizes are and what turning them off changes", () => {
  const html = render();
  expect(html).toContain('for="settings-context-sizes"');
  const words = text(html);
  expect(words).toContain("Model usage record");
  expect(words).toContain("Count the size of each part of a request");
  // What is counted, in the words of the Cost tab, and that it is only numbers.
  expect(words).toContain("the instructions, the tool definitions, the earlier turns and the command output");
  expect(words).toContain("They are numbers only, never the text.");
  // On unless turned off, and from when a change applies.
  expect(words).toContain("On unless you turn it off.");
  expect(words).toContain("applies to runs started or resumed from now on");
  expect(words).toContain("what a run has already recorded stays");
  // Where the record is, and that it goes nowhere.
  expect(words).toContain("a file in the run's folder on this machine");
  expect(words).toContain("OmniWarrant never sends it anywhere");
});

test("the card is on the Workspace tab and saves only this setting, through the settings route", () => {
  expect(page).toContain('{tab === "workspace" && <UsageRecordCard settings={settings} onChange={setSettings} />}');
  const card = page.slice(page.indexOf("export function UsageRecordCard"));
  expect(card).toContain('request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ contextSizes }) })');
  expect(card).toContain("checked={settings.contextSizes !== false}");
  // The card changes nothing but the switch: no other request, and no way to start or resume a run from it.
  expect(card.match(/\brequest<[A-Z]/g)).toHaveLength(1);
  expect(card).not.toMatch(/startRun|resumeRun|consent|authoriz|approval/i);
});

test("the card adds no icon of its own: it uses the shared checkbox", () => {
  const card = page.slice(page.indexOf("export function UsageRecordCard"));
  expect(card).toContain("<Checkbox ");
  expect(card).not.toMatch(/nucleo|lucide|<svg/i);
});
