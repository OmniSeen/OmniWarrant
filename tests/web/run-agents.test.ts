import { describe, expect, test } from "bun:test";
import { buildTrace } from "../../src/harnesses/pentest/activity";
import { agentLanes } from "../../web/src/pages/pentests/run-agents";

const browser = (args: object) => `python3 /opt/browser/daemon.py call '${JSON.stringify(args).replaceAll("'", `'"'"'`)}'`;

describe("the agents at work", () => {
  const lines = [
    { event: "swarm_started", elapsed_seconds: 0, workers: 2, intents: 2 },
    { event: "intent_claimed", elapsed_seconds: 1, worker: "w1", label: "Sign-in flow" },
    { event: "intent_claimed", elapsed_seconds: 1, worker: "w2", label: "Components" },
    { event: "tool_started", elapsed_seconds: 2, worker: "w1", call_id: "1", command: browser({ action: "fill", label: "Pass word's", value: "hunter2-typed", url: "https://app.test/login?token=abc#x" }) },
    { event: "tool_finished", elapsed_seconds: 3, worker: "w1", call_id: "1", command: "x", returncode: 0, stdout: "url: https://app.test/home?session=zzz\ntitle: Home" },
    { event: "lookup_started", elapsed_seconds: 4, worker: "w2", call_id: "1", tool: "vuln_lookup", arguments: JSON.stringify({ kind: "product", name: "nginx", version: "1.2", ecosystem: "" }) },
  ];

  test("one lane per worker, with its assignment and what it is doing", () => {
    const lanes = agentLanes(buildTrace(lines, text => text));
    expect(lanes.map(lane => [lane.key, lane.assignment])).toEqual([["w1", "Sign-in flow"], ["w2", "Components"]]);
    expect(lanes[0]!.now!.use).toEqual({ tool: "browser", action: "fill", on: "Pass word's", page: "https://app.test/home" });
    expect(lanes[1]!.now!.use).toEqual({ tool: "cve", on: "nginx 1.2" });
    expect(lanes[1]!.now!.status).toBe("running");
  });

  test("what was typed and a page's query are never part of what a step used", () => {
    const uses = JSON.stringify(buildTrace(lines, text => text).map(entry => entry.use));
    for (const secret of ["hunter2-typed", "token=abc", "session=zzz"]) expect(uses).not.toContain(secret);
  });

  test("a finished lookup closes its step, and a closed assignment its lane", () => {
    const lanes = agentLanes(buildTrace([...lines,
      { event: "vuln_lookup", elapsed_seconds: 6, worker: "w2", call_id: "1", kind: "product", name: "nginx", version: "1.2", results: 3 },
      { event: "intent_closed", elapsed_seconds: 7, worker: "w2", intent: "intent:x", outcome: "done", findings: 1 },
    ], text => text));
    expect(lanes[1]!.uses.map(entry => [entry.use!.tool, entry.status])).toEqual([["cve", "ok"], ["finding", "ok"]]);
    expect(lanes[1]!.done).toBe(true);
  });
});
