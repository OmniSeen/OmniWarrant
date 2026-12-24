import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  STOP_CAUSES, STOP_EXPLANATIONS, STOP_LABELS, capOfCause, causeOfPause, isStopCause, readStopCause, stopBadge, stopCauseOf, stopCauseOfReason,
  stopCauseOfRun,
} from "../../src/shared/stop-cause";

const ENGINE_DIR = join(import.meta.dir, "../../src/harnesses/pentest/engine/src/ph4");
const ENGINE = readFileSync(join(ENGINE_DIR, "stop_cause.py"), "utf8");

/** The engine's StopCause: `NAME = "value"` lines of the class, in the order written. */
function engineCauses(): { name: string; value: string }[] {
  const block = /class StopCause\(StrEnum\):[\s\S]*?\n\n\n/.exec(ENGINE)?.[0] ?? "";
  return [...block.matchAll(/^ {4}([A-Z_]+) = "([a-z_]+)"$/gm)].map(match => ({ name: match[1]!, value: match[2]! }));
}

/** The engine's sentences: `StopCause.NAME: "sentence",` lines of EXPLANATIONS. */
function engineExplanations(): Record<string, string> {
  const block = /EXPLANATIONS: dict[\s\S]*?\n}\n/.exec(ENGINE)?.[0] ?? "";
  return Object.fromEntries([...block.matchAll(/^ {4}StopCause\.([A-Z_]+): "(.*)",$/gm)].map(match => [match[1]!, match[2]!]));
}

describe("the list is the engine's", () => {
  test("the codes, in the same order", () => {
    expect(engineCauses().map(cause => cause.value)).toEqual([...STOP_CAUSES]);
    // The engine's names are the codes in capitals: one place spells each, and a typo in either fails here.
    for (const { name, value } of engineCauses()) expect(name.toLowerCase()).toBe(value);
  });

  test("the sentences, word for word", () => {
    const explanations = engineExplanations();
    for (const { name, value } of engineCauses()) expect({ cause: value, sentence: explanations[name] }).toEqual({ cause: value, sentence: STOP_EXPLANATIONS[value as keyof typeof STOP_EXPLANATIONS] });
    expect(Object.keys(explanations)).toHaveLength(STOP_CAUSES.length);
  });

  test("every cause has a sentence and a short label, and they are plain words", () => {
    for (const cause of STOP_CAUSES) {
      expect(STOP_EXPLANATIONS[cause]).toMatch(/^[A-Z].*\.$/);
      expect(STOP_EXPLANATIONS[cause]).not.toContain("_");
      expect(STOP_LABELS[cause]).toMatch(/^[A-Z][^_.]*$/);
    }
    expect(new Set(STOP_CAUSES.map(cause => STOP_EXPLANATIONS[cause])).size).toBe(STOP_CAUSES.length);
    expect(new Set(STOP_CAUSES.map(cause => STOP_LABELS[cause])).size).toBe(STOP_CAUSES.length);
  });

  test("the drifts say that nobody was asked, because nobody ever is", () => {
    for (const cause of ["stalled_failure", "stalled_poll", "constant_gate"] as const) expect(STOP_EXPLANATIONS[cause]).toContain("Nobody was asked");
  });
});

describe("a recorded value is a cause only when it is on the list", () => {
  test("every code is read as itself", () => {
    for (const cause of STOP_CAUSES) {
      expect(readStopCause(cause)).toBe(cause);
      expect(isStopCause(cause)).toBe(true);
    }
  });

  test("anything else is not a cause", () => {
    for (const other of ["", "Deadline", "stalled", "spend cap reached", "spend", "__proto__", "constructor", "toString", null, undefined, 7, ["deadline"], { stop_cause: "deadline" }]) {
      expect({ other, read: readStopCause(other) }).toEqual({ other, read: undefined });
    }
  });
});

describe("a run from before the cause was recorded reads from its words", () => {
  test("every sentence the engine has written as a stop reason stands for a cause", () => {
    for (const [words, cause] of [
      ["spend cap reached", "spend_cap"], ["token cap reached", "token_cap"], ["turn cap reached", "turn_cap"],
      ["time budget reached", "deadline"], ["time budget reached with 3 intents left", "deadline"], ["time budget reached with 1 intents left", "deadline"],
      ["all intents done", "completed"], ["completed", "completed"], ["deadline", "deadline"],
      ["the same command failed the same way 5 times", "stalled_failure"],
      ["the same read gave the same answer 5 times, with a pause between", "stalled_poll"],
      ["refused", "refused"], ["invalid_output", "model_error"], ["failed", "model_error"],
      ["testing stopped early: RuntimeError: the shell went away", "error"],
      ["cancelled by the owner", "cancelled"],
    ] as const) {
      expect({ words, cause: stopCauseOfReason(words) }).toEqual({ words, cause });
    }
  });

  test("a sentence that is not exactly one of them is not guessed at", () => {
    for (const words of ["", " ", "done", "stalled", "token cap", "tokens cap reached", "the token cap reached", "spend cap reached early", "time budget", "time budget reached with intents left", "Refused", null, undefined, 7, {}]) {
      expect({ words, cause: stopCauseOfReason(words) }).toEqual({ words, cause: undefined });
    }
  });

  test("every sentence the engine's code writes as a stop reason is one this knows", () => {
    // Read from the engine's own source: a new stop reason that nobody taught this module fails here, not in front of a user.
    const written: string[] = [];
    for (const file of ["loop.py", "swarm.py", "pentest.py"]) {
      for (const line of readFileSync(join(ENGINE_DIR, file), "utf8").split("\n")) {
        if (!/\bstop_reason\b[^=\n]*=[^=]/.test(line) || /"stop_reason":/.test(line)) continue;
        for (const literal of line.matchAll(/f?"([^"\n]*)"/g)) written.push(literal[1]!.replace(/\{left_open\}/g, "3").replace(/\{[^}]*\}/g, "x"));
      }
    }
    const sentences = written.filter(text => text.includes(" "));
    expect(sentences).toEqual(expect.arrayContaining(["time budget reached", "all intents done", "time budget reached with 3 intents left"]));
    for (const text of sentences) expect({ text, known: stopCauseOfReason(text) !== undefined }).toEqual({ text, known: true });
  });
});

describe("what a report says of why testing ended", () => {
  test("the recorded cause wins over the words", () => {
    expect(stopCauseOf({ stop_cause: "token_cap", stop_reason: "all intents done" })).toBe("token_cap");
    expect(stopCauseOf({ stop_cause: "model_error", stop_reason: "time budget reached" })).toBe("model_error");
  });

  test("without one, or with one that is not on the list, the words are read", () => {
    expect(stopCauseOf({ stop_reason: "spend cap reached" })).toBe("spend_cap");
    expect(stopCauseOf({ stop_cause: "because", stop_reason: "spend cap reached" })).toBe("spend_cap");
    expect(stopCauseOf({ stop_cause: 7, stop_reason: "refused" })).toBe("refused");
  });

  test("a report that says nothing known says nothing", () => {
    expect(stopCauseOf({ stop_reason: "something new" })).toBeUndefined();
    expect(stopCauseOf({})).toBeUndefined();
    expect(stopCauseOf(undefined)).toBeUndefined();
  });
});

describe("a run paused at a limit was stopped by that limit", () => {
  test("whatever its report says when it says the work was done: the limit cut the checks short after testing ended", () => {
    for (const [paused, cause] of [["spend", "spend_cap"], ["time", "deadline"], ["token", "token_cap"], ["turn", "turn_cap"]] as const) {
      expect(causeOfPause(paused)).toBe(cause);
      expect(stopCauseOfRun({ paused, report: { stop_reason: "all intents done" } })).toBe(cause);
      expect(stopCauseOfRun({ paused, report: { stop_cause: "completed" } })).toBe(cause);
      expect(stopCauseOfRun({ paused })).toBe(cause);
    }
  });

  test("but a more exact cause is kept, and a run that is not paused is what its report says", () => {
    expect(stopCauseOfRun({ paused: "token", report: { stop_cause: "token_cap" } })).toBe("token_cap");
    expect(stopCauseOfRun({ paused: "time", report: { stop_cause: "stalled_failure" } })).toBe("stalled_failure");
    expect(stopCauseOfRun({ report: { stop_cause: "stalled_poll" } })).toBe("stalled_poll");
    expect(stopCauseOfRun({ report: { stop_reason: "all intents done" } })).toBe("completed");
    expect(stopCauseOfRun({})).toBeUndefined();
  });

  test("only the three caps on use are caps; time is not", () => {
    expect(capOfCause("spend_cap")).toBe("spend");
    expect(capOfCause("token_cap")).toBe("token");
    expect(capOfCause("turn_cap")).toBe("turn");
    for (const cause of STOP_CAUSES.filter(cause => !cause.endsWith("_cap"))) expect(capOfCause(cause)).toBeUndefined();
    expect(capOfCause(undefined)).toBeUndefined();
  });
});

describe("the pill on an assignment closed before it finished", () => {
  test("a tester that repeated itself keeps the pill it always had", () => {
    expect(stopBadge({ status: "blocked", stalled: "failure", stalled_after: 5, stop_cause: "stalled_failure" })).toBe("Blocked: same error 5 times");
    expect(stopBadge({ status: "found", stalled: "poll", stalled_after: 5, stop_cause: "stalled_poll" })).toBe("Stopped early: same read 5 times");
  });

  test("a blocked assignment says which cause blocked it", () => {
    expect(stopBadge({ status: "blocked", stop_cause: "token_cap", reason: "token limit reached" })).toBe("Blocked: Token limit reached");
    expect(stopBadge({ status: "blocked", stop_cause: "refused" })).toBe("Blocked: Refused by the model");
    expect(stopBadge({ status: "blocked", stop_cause: "model_error" })).toBe("Blocked: The model kept failing");
    expect(stopBadge({ status: "blocked", stop_cause: "constant_gate" })).toBe("Blocked: Same answer every time");
  });

  test("an assignment that ended normally, or that records nothing known, has no pill", () => {
    expect(stopBadge({ status: "found", findings: 2 })).toBeUndefined();
    expect(stopBadge({ status: "found", stop_cause: "deadline" })).toBeUndefined();
    expect(stopBadge({ status: "clean", stop_cause: "spend_cap" })).toBeUndefined();
    expect(stopBadge({ status: "blocked", stop_cause: "completed" })).toBeUndefined();
    expect(stopBadge({ status: "blocked", stop_cause: "because" })).toBeUndefined();
    expect(stopBadge({ status: "blocked", reason: "spend limit reached" })).toBeUndefined();
    expect(stopBadge({})).toBeUndefined();
  });
});
