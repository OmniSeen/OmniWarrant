import { describeProviderTest, testedAgo } from "../../../src/shared/provider-test";
import { runProviderTest, useProviderTest } from "../provider-test";
import { Button } from "./controls/Button";
import { ErrorBanner, Spinner } from "./ui";
import { t, tServer } from "../i18n";
import "./provider-test.css";

/**
 * The badge a finished test leaves on a provider: "Connected · 320 ms", or why not. Nothing before a test is run, because
 * nothing has been found out yet. Used on the collapsed row in Settings, where there is no room for the lines.
 */
export function ProviderTestBadge({ provider, model }: { provider: string; model: string | undefined }) {
  const state = useProviderTest(provider, model ?? "");
  if (state.status !== "done") return null;
  const summary = describeProviderTest(state.result);
  return <span className={`provider-test-badge provider-test-${summary.tone}`}>{summary.badge}</span>;
}

/**
 * A button that asks the provider, with made-up text, what a pentest needs to know: does it answer, call the bash tool the
 * way the engine reads a call, and take the JSON schema of the final report. The lines say what was found; nothing the
 * provider wrote is shown, only OmniWarrant's own words.
 */
export function ProviderTest({ provider, model, disabled }: { provider: string; model: string | undefined; disabled?: boolean }) {
  const state = useProviderTest(provider, model ?? "");
  const testing = state.status === "testing";
  const summary = state.status === "done" ? describeProviderTest(state.result) : undefined;
  return (
    <div className="provider-test">
      <div className="provider-test-head">
        <Button className="button" disabled={disabled || testing || !model} onClick={() => { if (model) void runProviderTest(provider, model); }}>
          {testing && <Spinner size={12} />}
          {testing ? t("Testing…") : t("Test connection")}
        </Button>
        {summary && !testing && <span className={`provider-test-badge provider-test-${summary.tone}`}>{summary.badge}</span>}
        {!summary && !testing && state.status !== "failed" && (
          <span className="provider-test-hint">{t("Sends a few short made-up requests with your key. No source code and no target data.")}</span>
        )}
      </div>
      <div aria-live="polite">
        {state.status === "failed" && <ErrorBanner message={state.message} />}
        {state.status === "done" && summary && (
          <div className="provider-test-body">
            <ul className="provider-test-checks">
              {summary.checks.map((check) => (
                <li key={check.id} data-tone={check.tone}>
                  <span className="provider-test-check-title">{check.title}</span>
                  <span>{check.text}</span>
                </li>
              ))}
            </ul>
            {summary.problems.length > 0 && (
              <ul className="provider-test-problems">
                {summary.problems.map((problem) => (
                  <li key={problem}>{tServer(problem)}</li>
                ))}
              </ul>
            )}
            <p className="provider-test-foot">
              {t("Tested {when} with {model}. Only made-up text was sent, and nothing was run.", { when: testedAgo(state.result.testedAt), model: summary.model })}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
