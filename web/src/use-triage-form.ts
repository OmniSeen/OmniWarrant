import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, request } from "./api";
import { draftChanged, draftOf, draftPatch, draftProblem, type TriageDraft, type TriagedFinding } from "./triage-view";
import { useRequestGate } from "./use-request-gate";

/**
 * The triage form of one finding, code or pentest: its status, the reason for it, its disclosure state and its note, saved
 * together. `url` is where the change goes (PATCH, relative to /api). The form follows what is saved while it is untouched, so
 * a change made elsewhere shows up; once the person edits, it keeps what they typed, and only what they changed is sent.
 */
export function useTriageForm<F extends TriagedFinding>(finding: F, url: string, onSaved: (finding: F) => Promise<void>) {
  const action = useRequestGate();
  const revision = useRef(0);
  const dirty = useRef(false);
  const saved = draftOf(finding);
  const [draft, setDraft] = useState<TriageDraft>(saved);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // Polling follows external triage changes only while this form is untouched.
    if (!dirty.current) setDraft(draftOf(finding));
    // The saved fields are what matters, not the finding object, which is new on every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finding.status, finding.note, finding.reason, finding.disclosure]);

  function edit(change: Partial<TriageDraft>) {
    revision.current++;
    dirty.current = true;
    setDraft((current) => ({ ...current, ...change }));
    setDone(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const problem = draftProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    const patch = draftPatch(saved, draft);
    if (!Object.keys(patch).length) return;
    const signal = action.begin();
    if (!signal) return;
    const submitted = revision.current;
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const result = await request<{ finding: F }>(url, { method: "PATCH", signal, body: JSON.stringify(patch) });
      if (!action.owns(signal)) return;
      await onSaved(result.finding);
      if (action.owns(signal) && revision.current === submitted) {
        dirty.current = false;
        setDraft(draftOf(result.finding));
        setDone(true);
      }
    } catch (failure) {
      if (action.owns(signal)) setError(errorMessage(failure));
    } finally {
      if (action.owns(signal)) setBusy(false);
      action.finish(signal);
    }
  }

  return { draft, saved, edit, save, busy, done, error, changed: draftChanged(saved, draft) };
}
export type TriageForm = ReturnType<typeof useTriageForm>;
