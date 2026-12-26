import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPicker } from "../../web/src/components/ModelPicker";

/** The Assistant's model button shows the reasoning effort, which is the one saved in Settings. */

const groups = [{ ref: "anthropic" as const, label: "Anthropic", models: [{ id: "claude-sonnet-5-6", label: "Sonnet 5.6" }] }];
const render = (props: Partial<Parameters<typeof ModelPicker>[0]>) => renderToStaticMarkup(createElement(ModelPicker, {
  groups, provider: "anthropic", model: "claude-sonnet-5-6", onChange: () => {}, efforts: ["low", "high"], onEffort: () => {}, ...props,
}));

test("the button shows the current effort, or the model default, and nothing for a model that takes none", () => {
  expect(render({ effort: "high" })).toContain('<span class="model-picker-effort">High</span>');
  expect(render({ effort: "high" })).toContain("reasoning effort: High");
  expect(render({})).toContain('<span class="model-picker-effort">Model default</span>');
  expect(render({ efforts: [] })).not.toContain("effort");
});

test("the Assistant saves the chosen effort to Settings and sends a question only after it is saved", () => {
  const page = readFileSync(join(import.meta.dir, "../../web/src/pages/HomePage.tsx"), "utf8");
  expect(page).toContain('request<SettingsResponse>("/settings", { method: "PATCH", body: JSON.stringify({ reasoning: reasoning ?? null }) })');
  expect(page.indexOf("await savingEffort.current")).toBeGreaterThan(-1);
  expect(page.indexOf("await savingEffort.current")).toBeLessThan(page.indexOf("const body = JSON.stringify({ message, provider"));
});
