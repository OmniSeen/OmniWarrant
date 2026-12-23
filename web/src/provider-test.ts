import { useSyncExternalStore } from "react";
import type { ProviderTestResponse, ProviderTestResult } from "../../src/shared/provider-test";
import { errorMessage, request } from "./api";

/**
 * What the connection tests of this page session found, kept in memory so a result survives going from Settings to the new
 * pentest and back. Nothing is saved to disk and nothing is kept past a reload: a key or a model can change, and an old
 * "Connected" is not worth trusting. The server keeps nothing either.
 */

export type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "done"; result: ProviderTestResult }
  /** The test could not be made: the provider is not set up, strict offline mode refused it, or the dashboard did not answer. */
  | { status: "failed"; message: string };

const IDLE: TestState = { status: "idle" };
const states = new Map<string, TestState>();
const listeners = new Set<() => void>();

/** One state per provider and model: a result for one model says nothing about another. */
export const testKey = (provider: string, model: string): string => `${provider}\n${model}`;

function set(key: string, state: TestState | undefined): void {
  if (state) states.set(key, state); else states.delete(key);
  for (const listener of [...listeners]) listener();
}

export function currentTest(provider: string, model: string): TestState {
  return states.get(testKey(provider, model)) ?? IDLE;
}

/** Runs the test once at a time per provider and model. The result, or why it could not be made, is kept in `currentTest`. */
export async function runProviderTest(provider: string, model: string): Promise<void> {
  const key = testKey(provider, model);
  if (states.get(key)?.status === "testing") return;
  set(key, { status: "testing" });
  try {
    // The provider's reference goes in the path as it is: the server matches "custom:<id>" with its colon.
    const { test } = await request<ProviderTestResponse>(`/providers/${provider}/test`, { method: "POST", body: JSON.stringify({ model }), timeoutMs: 6 * 60_000 });
    set(key, { status: "done", result: test });
  } catch (failure) {
    set(key, { status: "failed", message: errorMessage(failure) });
  }
}

/** Forgets what was found for a provider, as when its key or its address changes. A test in progress is left to finish. */
export function forgetProviderTests(provider: string): void {
  let changed = false;
  for (const [key, state] of states) {
    if (key.startsWith(`${provider}\n`) && state.status !== "testing") { states.delete(key); changed = true; }
  }
  if (changed) for (const listener of [...listeners]) listener();
}

/** Calls `listener` whenever a state changes; returns what stops it. */
export function subscribeProviderTests(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useProviderTest(provider: string, model: string): TestState {
  const snapshot = () => currentTest(provider, model);
  return useSyncExternalStore(subscribeProviderTests, snapshot, snapshot);
}
