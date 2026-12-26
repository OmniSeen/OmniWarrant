import { useSyncExternalStore } from "react";
import { errorMessage, request } from "./api";
import { t, tServer } from "./i18n";
import type { UpdateResponse, UpdateView } from "../../src/shared/updates";

/**
 * One copy of the update state for the whole tab, shared by the notice and Settings.
 * `target` is set while this tab is updating: the dashboard restarts on the new version,
 * so the tab keeps asking until the new version answers, then reloads.
 */
export interface UpdateState { view?: UpdateView; target?: string; error?: string; checking?: boolean }
let state: UpdateState = {};
const listeners = new Set<() => void>();
function set(next: Partial<UpdateState>) { state = { ...state, ...next }; for (const listener of listeners) listener(); }

export function useUpdate(): UpdateState {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => state);
}

/** Reads the update state; `check` asks the update source now instead of using the last answer (it asks nobody when there is none). */
export async function loadUpdate(check = false): Promise<void> {
  if (state.target) return;
  if (check) set({ checking: true, error: undefined });
  try {
    const { update } = check
      ? await request<UpdateResponse>("/update/check", { method: "POST", body: "{}" })
      : await request<UpdateResponse>("/update");
    set({ view: update, checking: false });
  } catch (failure) {
    // A dashboard without an updater (404) simply has no notice.
    set({ checking: false, ...(check ? { error: errorMessage(failure) } : {}) });
  }
}

async function follow(from: string): Promise<void> {
  const deadline = Date.now() + 20 * 60_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    try {
      const health = await request<{ version?: string }>("/health", { timeoutMs: 4000 });
      // The update installs the newest release at that moment, which can be later than the one this tab knew of.
      if (health.version && health.version !== from) { window.location.reload(); return; }
      const { update } = await request<UpdateResponse>("/update", { timeoutMs: 4000 });
      set({ view: update });
      if (update.state === "failed") { set({ target: undefined, error: update.error === undefined ? t("The update failed.") : tServer(update.error) }); return; }
    } catch { /* the dashboard is restarting; keep asking */ }
  }
  set({ target: undefined, error: t("The dashboard did not come back after updating. Run omniwarrant in a terminal to start it.") });
}

/** Starts the update and follows it until the new version is running. */
export async function installUpdate(): Promise<void> {
  const target = state.view?.latest;
  if (!target || state.target) return;
  set({ target, error: undefined });
  try {
    const { update } = await request<UpdateResponse>("/update/install", { method: "POST", body: "{}" });
    set({ view: update });
    void follow(update.current);
  } catch (failure) { set({ target: undefined, error: errorMessage(failure) }); }
}
