import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formatFingerprint, signatureSummary, type UpdateView } from "../src/shared/updates";
import { UpdateSignature } from "../web/src/pages/SettingsPage";

/**
 * Settings > Workspace > Updates says whether this version's signature was checked (X5), and says only what OmniWarrant knows:
 * a signature is checked when an update is installed, not each time OmniWarrant starts, so "Signed version" appears only for a copy
 * that has a record of that check. Anything else is told plainly instead of being passed off as signed.
 */

const ROOT = resolve(import.meta.dir, "..");
const KEY = "ab".repeat(32);
const checked = { version: "2.2.0", key: KEY, at: "2026-12-20T10:30:00.000Z" };
const view: UpdateView = { current: "2.2.0", latest: "2.2.0", available: false, configured: true, repository: "example-owner/example-repo", keys: [KEY], canInstall: true, automatic: false, state: "idle" };

test("a copy that came from an update whose signature was checked says so, with the day and the key", () => {
  const line = signatureSummary({ ...view, verified: checked });
  expect(line?.title).toBe("Signed version");
  expect(line?.detail).toBe("A signature is checked once, when an update is installed, not each time OmniWarrant starts. Version 2.2.0 came from an update whose signature was checked on 2026-12-20, against this key:");
  expect(line?.key).toBe(formatFingerprint(KEY));
});

test("a copy with no record of a check says that, and never calls itself signed", () => {
  const line = signatureSummary(view);
  expect(line?.title).toBe("Signature check");
  expect(line?.detail).toBe("A signature is checked once, when an update is installed, not each time OmniWarrant starts. OmniWarrant has no record of that check for this copy, which is normal for one installed by the install script, downloaded by hand or built from source.");
  expect(line?.key).toBeUndefined();
  expect(JSON.stringify(line)).not.toMatch(/signed version/i);
});

test("while updates are off, or before the answer has come, there is nothing to say", () => {
  expect(signatureSummary(undefined)).toBeUndefined();
  const off: UpdateView = { ...view, configured: false, keys: [], reason: "Updates are off: this copy of OmniWarrant has no signing key yet." };
  expect(signatureSummary(off)).toBeUndefined();
  // A leftover note cannot make a copy that checks nothing claim a signature.
  expect(signatureSummary({ ...off, verified: checked })).toBeUndefined();
});

test("the Updates card draws the line as a row of its own: the title, what is known and the key, with nothing to click", () => {
  const html = renderToStaticMarkup(createElement(UpdateSignature, { view: { ...view, verified: checked } }));
  expect(html).toContain('<span class="settings-row-title">Signed version</span>');
  expect(html).toContain("came from an update whose signature was checked on 2026-12-20");
  expect(html).toContain(`<code class="settings-fingerprint">${formatFingerprint(KEY)}</code>`);
  expect(html).not.toMatch(/<(button|a|input|select|svg)\b/);
  const unknown = renderToStaticMarkup(createElement(UpdateSignature, { view }));
  expect(unknown).toContain('<span class="settings-row-title">Signature check</span>');
  expect(unknown).not.toContain("Signed version");
  expect(unknown).not.toContain("settings-fingerprint");
  expect(renderToStaticMarkup(createElement(UpdateSignature, { view: undefined }))).toBe("");
  expect(renderToStaticMarkup(createElement(UpdateSignature, { view: { ...view, configured: false, keys: [] } }))).toBe("");
});

test("Settings puts that row in the Updates card", () => {
  const page = readFileSync(join(ROOT, "web/src/pages/SettingsPage.tsx"), "utf8");
  const card = page.slice(page.indexOf("function UpdatesCard"), page.indexOf("function WorkspaceTab"));
  expect(card).toMatch(/<UpdateSignature view=\{view\} \/>/);
});
