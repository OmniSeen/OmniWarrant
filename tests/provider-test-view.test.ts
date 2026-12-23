import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderTest, ProviderTestBadge } from "../web/src/components/ProviderTest";
import { forgetProviderTests, runProviderTest } from "../web/src/provider-test";
import type { ProviderTestResult } from "../src/shared/provider-test";

/** The button, the badge and the lines as the page draws them, from what the page remembers. The dashboard's answers are faked. */

afterEach(() => mock.restore());

const result = (patch: Partial<ProviderTestResult> = {}): ProviderTestResult => ({
  provider: "openai", model: "gpt-test", api: "responses", testedAt: new Date().toISOString(), verdict: "ready", reached: true, latencyMs: 320,
  toolCall: "recognized", structured: "accepted", problems: [], ...patch,
});
const draw = (provider: string, model = "gpt-test", extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(ProviderTest, { provider, model, ...extra }));
const off = /<button[^>]*(?:\sdisabled|aria-disabled="true"|data-disabled)/;
/** A new answer for each request: a body can be read once. */
const replying = (make: () => Response) => (async () => make()) as unknown as typeof fetch;
async function tested(provider: string, found: ProviderTestResult) {
  spyOn(globalThis, "fetch").mockImplementation(replying(() => new Response(JSON.stringify({ test: found }), { headers: { "Content-Type": "application/json" } })));
  await runProviderTest(provider, found.model);
  mock.restore();
}

test("before a test there is a button, one line on what it sends, and no badge, since nothing has been found out", () => {
  const html = draw("view-fresh");
  expect(html).toContain("Test connection");
  expect(html).toContain("short made-up requests");
  expect(html).toContain("No source code and no target data.");
  expect(html).not.toContain("provider-test-badge");
  expect(html).not.toMatch(off);
  expect(renderToStaticMarkup(createElement(ProviderTestBadge, { provider: "view-fresh", model: "gpt-test" }))).toBe("");
});

test("with no model to test, or while the form is busy, the button is off", () => {
  expect(renderToStaticMarkup(createElement(ProviderTest, { provider: "view-fresh", model: undefined }))).toMatch(off);
  expect(draw("view-fresh", "gpt-test", { disabled: true })).toMatch(off);
});

test("a finished test shows the badge with its speed, a line for each thing checked, and when and with what it was done", async () => {
  await tested("view-ready", result({ window: 131072, tokens: { input: 200, output: 40 } }));
  const html = draw("view-ready");
  expect(html).toContain("provider-test-badge provider-test-good");
  expect(html).toContain("Connected · 320 ms");
  for (const title of ["Connection", "Tool call", "Structured output", "Context window", "Cost of the test"]) expect(html, title).toContain(title);
  expect(html).toContain("131,072 tokens, as the endpoint reports it.");
  expect(html).toContain("Tested just now with gpt-test. Only made-up text was sent, and nothing was run.");
  // The same badge is on the collapsed row, without the lines.
  const badge = renderToStaticMarkup(createElement(ProviderTestBadge, { provider: "view-ready", model: "gpt-test" }));
  expect(badge).toBe('<span class="provider-test-badge provider-test-good">Connected · 320 ms</span>');
  // Another model of the same provider has not been tested.
  expect(draw("view-ready", "other-model")).not.toContain("provider-test-badge");
  forgetProviderTests("view-ready");
});

test("a caveat and a failure are told apart by colour and by words, and the reasons are listed in OmniWarrant's own sentences", async () => {
  await tested("view-limited", result({ verdict: "limited", structured: "unclean", problems: ["The reply held the JSON with a code fence."] }));
  const limited = draw("view-limited");
  expect(limited).toContain("provider-test-badge provider-test-warn");
  expect(limited).toContain("Connected · 320 ms · limited");
  expect(limited).toContain("The reply held the JSON with a code fence.");
  await tested("view-failed", result({ verdict: "failed", reached: false, toolCall: "unchecked", structured: "unchecked", problems: ["OpenAI API could not be reached. <b>Check</b> it."] }));
  const failed = draw("view-failed");
  expect(failed).toContain("provider-test-badge provider-test-bad");
  expect(failed).toContain("Not reachable");
  // Text is shown as text, never as markup.
  expect(failed).toContain("&lt;b&gt;Check&lt;/b&gt; it.");
  expect(failed).not.toContain("<b>Check</b>");
  forgetProviderTests("view-limited");
  forgetProviderTests("view-failed");
});

test("a test that could not be made is an alert with the reason, and the button stays", async () => {
  spyOn(globalThis, "fetch").mockImplementation(replying(() => new Response(JSON.stringify({ error: "Add the API key for OpenAI API in Settings." }), { status: 400, headers: { "Content-Type": "application/json" } })));
  await runProviderTest("view-error", "gpt-test");
  mock.restore();
  const html = draw("view-error");
  expect(html).toContain('role="alert"');
  expect(html).toContain("Add the API key for OpenAI API in Settings.");
  expect(html).toContain("Test connection");
  expect(html).not.toContain("short made-up requests");
  forgetProviderTests("view-error");
});

test("while a test is running the button says so and is off", async () => {
  let release: (response: Response) => void = () => {};
  spyOn(globalThis, "fetch").mockImplementation((() => new Promise<Response>(resolve => { release = resolve; })) as unknown as typeof fetch);
  const running = runProviderTest("view-busy", "gpt-test");
  const html = draw("view-busy");
  expect(html).toContain("Testing…");
  expect(html).toMatch(off);
  expect(html).not.toContain("Test connection");
  release(new Response(JSON.stringify({ test: result() }), { headers: { "Content-Type": "application/json" } }));
  await running;
  forgetProviderTests("view-busy");
});
