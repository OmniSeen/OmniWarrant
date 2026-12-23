import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { currentTest, forgetProviderTests, runProviderTest, subscribeProviderTests, testKey } from "../web/src/provider-test";
import type { ProviderTestResult } from "../src/shared/provider-test";

/** What the dashboard's page remembers about connection tests. The dashboard's answers are faked: no request leaves this process. */

afterEach(() => mock.restore());

const result = (patch: Partial<ProviderTestResult> = {}): ProviderTestResult => ({
  provider: "openai", model: "gpt-test", api: "responses", testedAt: "2026-12-20T10:00:00.000Z", verdict: "ready", reached: true, latencyMs: 320,
  toolCall: "recognized", structured: "accepted", problems: [], ...patch,
});
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

test("a test is asked of the dashboard with a POST, the provider as it is named, and the model, and its result is kept for that model", async () => {
  const fetching = spyOn(globalThis, "fetch").mockResolvedValue(answer({ test: result({ model: "gpt-a" }) }));
  const seen: string[] = [];
  const stop = subscribeProviderTests(() => seen.push(currentTest("openai-x", "gpt-a").status));
  expect(currentTest("openai-x", "gpt-a")).toEqual({ status: "idle" });
  await runProviderTest("openai-x", "gpt-a");
  stop();
  const [url, init] = fetching.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/api/providers/openai-x/test");
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).toEqual({ model: "gpt-a" });
  expect(new Headers(init.headers).get("X-OmniWarrant-Client")).toBe("dashboard");
  // It was "testing" while the request was out, then "done".
  expect(seen).toEqual(["testing", "done"]);
  expect(currentTest("openai-x", "gpt-a")).toEqual({ status: "done", result: result({ model: "gpt-a" }) });
  // Another model of the same provider has no result: a test says nothing about it.
  expect(currentTest("openai-x", "gpt-b")).toEqual({ status: "idle" });
  expect(testKey("openai-x", "gpt-a")).not.toBe(testKey("openai-x", "gpt-b"));
  forgetProviderTests("openai-x");
});

test("a custom endpoint's reference goes in the path with its colon, as the dashboard matches it", async () => {
  const fetching = spyOn(globalThis, "fetch").mockResolvedValue(answer({ test: result() }));
  const ref = "custom:11111111-1111-4111-8111-111111111111";
  await runProviderTest(ref, "m");
  expect((fetching.mock.calls[0] as [string])[0]).toBe(`/api/providers/${ref}/test`);
  forgetProviderTests(ref);
});

test("a second press while a test is running does not send a second test", async () => {
  let release: (response: Response) => void = () => {};
  const fetching = spyOn(globalThis, "fetch").mockImplementation((() => new Promise<Response>(resolve => { release = resolve; })) as unknown as typeof fetch);
  const first = runProviderTest("morph-x", "m");
  expect(currentTest("morph-x", "m")).toEqual({ status: "testing" });
  await runProviderTest("morph-x", "m");
  expect(fetching).toHaveBeenCalledTimes(1);
  release(answer({ test: result({ provider: "morph" }) }));
  await first;
  expect(currentTest("morph-x", "m").status).toBe("done");
  // Once it is over, it can be run again.
  fetching.mockResolvedValue(answer({ test: result({ provider: "morph", latencyMs: 500 }) }));
  await runProviderTest("morph-x", "m");
  expect(fetching).toHaveBeenCalledTimes(2);
  expect(currentTest("morph-x", "m")).toMatchObject({ status: "done", result: { latencyMs: 500 } });
  forgetProviderTests("morph-x");
});

test("a test that could not be made says why, in the dashboard's own words, and can be run again", async () => {
  spyOn(globalThis, "fetch").mockResolvedValue(answer({ error: "Strict offline mode is on, so OmniWarrant cannot contact api.openai.com." }, 409));
  await runProviderTest("failing-x", "m");
  expect(currentTest("failing-x", "m")).toEqual({ status: "failed", message: "Strict offline mode is on, so OmniWarrant cannot contact api.openai.com." });
  mock.restore();
  spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
  await runProviderTest("failing-x", "m");
  expect(currentTest("failing-x", "m")).toEqual({ status: "failed", message: "fetch failed" });
  mock.restore();
  spyOn(globalThis, "fetch").mockResolvedValue(answer({ test: result() }));
  await runProviderTest("failing-x", "m");
  expect(currentTest("failing-x", "m").status).toBe("done");
  forgetProviderTests("failing-x");
});

test("a changed key or address forgets the results of that provider, and only that provider's, but not a test in progress", async () => {
  // A new answer for each request: a body can be read once.
  spyOn(globalThis, "fetch").mockImplementation((async () => answer({ test: result() })) as unknown as typeof fetch);
  await runProviderTest("forget-a", "m1");
  await runProviderTest("forget-a", "m2");
  await runProviderTest("forget-b", "m1");
  let release: (response: Response) => void = () => {};
  mock.restore();
  spyOn(globalThis, "fetch").mockImplementation((() => new Promise<Response>(resolve => { release = resolve; })) as unknown as typeof fetch);
  const running = runProviderTest("forget-a", "m3");
  let notified = 0;
  const stop = subscribeProviderTests(() => { notified++; });
  forgetProviderTests("forget-a");
  expect(notified).toBe(1);
  expect(currentTest("forget-a", "m1")).toEqual({ status: "idle" });
  expect(currentTest("forget-a", "m2")).toEqual({ status: "idle" });
  expect(currentTest("forget-a", "m3")).toEqual({ status: "testing" });
  expect(currentTest("forget-b", "m1").status).toBe("done");
  // Forgetting what is not there tells nobody.
  forgetProviderTests("forget-c");
  expect(notified).toBe(1);
  stop();
  release(answer({ test: result() }));
  await running;
  forgetProviderTests("forget-a");
  forgetProviderTests("forget-b");
});
