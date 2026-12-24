import { describe, expect, test } from "bun:test";
import { reportSchema } from "../src/harnesses/code-scanning/types";
import { DEMO_SCANS, demoFindingRecords } from "../src/demo/scans";
import {
  DEMO_ENGAGEMENT, DEMO_ENGAGEMENTS, DEMO_RUN, DEMO_RUNS, demoPentestFindings, demoRunActivity, demoRunDetail, demoRunReport, demoSummaries,
} from "../src/demo/pentests";
import { DEMO_HOME, createDemoWorkspace } from "../src/demo/workspace";
import { broadWildcardError } from "../src/shared/scope";
import { scopeError } from "../src/shared/pentest";
import { graphFromEvents, layout } from "../web/src/pages/pentests/RunGraph";
import { missingRecords, postureOf } from "../web/src/pages/pentests/run-safeguards";

/**
 * The made-up data of the demonstration (src/demo/). What matters is not that it looks real but that it can never be taken for real:
 * it is valid for the screens that read it, it names only hosts that cannot exist, and nothing in it says that something was run.
 */

const CODE_KEY = /^[a-zA-Z0-9-]+:[a-zA-Z0-9-]+$/;
const PENTEST_KEY = /^[a-f0-9-]{36}:[a-f0-9-]{36}:[A-Za-z0-9_-]{1,40}$/;
const ID = /^[a-f0-9-]{36}$/;

/** Every piece of data the demonstration can serve, as one text: a host written anywhere in it is found by reading this. */
async function everything(): Promise<string> {
  const workspace = createDemoWorkspace();
  const pentests = workspace.pentests!;
  const parts: unknown[] = [DEMO_SCANS, demoFindingRecords(), DEMO_ENGAGEMENTS, DEMO_RUNS, demoSummaries(), demoPentestFindings(), await workspace.scopes!.list(), await workspace.privacy!()];
  for (const run of DEMO_RUNS) {
    parts.push(demoRunDetail(run.id), demoRunActivity(run.id), await pentests.runActivity(DEMO_ENGAGEMENT, run.id), demoRunReport(run.id));
  }
  return JSON.stringify(parts);
}

describe("the demonstration's code scans", () => {
  test("are valid saved scans, so every screen that reads one can read them", () => {
    expect(DEMO_SCANS.length).toBeGreaterThanOrEqual(3);
    for (const scan of DEMO_SCANS) expect(() => reportSchema.parse(scan), scan.id).not.toThrow();
    expect(new Set(DEMO_SCANS.map(scan => scan.id)).size).toBe(DEMO_SCANS.length);
    expect(new Set(DEMO_SCANS.map(scan => scan.state))).toEqual(new Set(["complete", "cancelled"]));
  });

  test("give each finding a key the dashboard's routes accept, and cover every severity", () => {
    const records = demoFindingRecords();
    expect(new Set(records.map(item => item.key)).size).toBe(records.length);
    for (const item of records) {
      expect(item.key, item.key).toMatch(CODE_KEY);
      expect(item.cweInfo?.id, item.key).toMatch(/^CWE-\d+$/);
    }
    expect(new Set(records.map(item => item.severity))).toEqual(new Set(["critical", "high", "medium", "low"]));
    // Some are decided and some are open, so the inbox shows both.
    expect(new Set(records.map(item => item.status)).size).toBeGreaterThan(1);
    for (const item of records.filter(entry => entry.status === "risk_accepted")) expect(item.reason).toBeTruthy();
  });

  test("never say a scan, a model or a proof of concept was run: usage is zero and every script is text with a warning", () => {
    for (const scan of DEMO_SCANS) {
      expect(scan.usage, scan.id).toEqual({ input: 0, output: 0, requests: 0 });
      expect(scan.events.map(event => event.message).join(" "), scan.id).toContain("Nothing was scanned");
      for (const item of scan.findings) {
        expect(item.poc?.status, item.id).toBe("written");
        expect(item.poc?.warnings?.join(" "), item.id).toContain("never run");
        expect(item.poc?.script, item.id).toBeTruthy();
      }
    }
  });
});

describe("the demonstration's pentests", () => {
  test("have ids and keys the dashboard's routes accept", () => {
    for (const id of [...DEMO_ENGAGEMENTS.map(item => item.id), ...DEMO_RUNS.map(run => run.id)]) expect(id).toMatch(ID);
    for (const item of demoPentestFindings()) expect(item.key).toMatch(PENTEST_KEY);
    const summaries = demoSummaries();
    expect(summaries.map(item => item.id)).toEqual(DEMO_ENGAGEMENTS.map(item => item.id));
    // One pentest has runs and findings, and one has none: the screens for both are filled.
    expect(summaries[0]!.runs).toBe(DEMO_RUNS.length);
    expect(summaries[1]!.runs).toBe(0);
    expect(summaries[0]!.lastRun?.id).toBe(DEMO_RUN);
  });

  test("keep every safeguard as the product has it: authorization confirmed and named, non-destructive, scope inside bounds", () => {
    for (const item of DEMO_ENGAGEMENTS) {
      expect(item.authorization.confirmed, item.name).toBe(true);
      expect(item.authorization.authorizedBy.trim(), item.name).not.toBe("");
      expect(item.rules.destructive, item.name).toBe(false);
      expect(item.rules.maxRequestsPerSecond, item.name).toBeLessThanOrEqual(20);
      expect(scopeError(item.targetUrl, item.scope), item.name).toBeUndefined();
      expect(broadWildcardError(item.scope), item.name).toBeUndefined();
      expect(item.scope.some(entry => entry.startsWith("*")), item.name).toBe(false);
    }
  });

  test("claim no proof: every finding is at level 0, unverified, with no script, no replay, no linked request and no retest", () => {
    const run = demoRunDetail(DEMO_RUN)!;
    const reported = [...run.report!.findings, ...run.report!.unproven, ...run.report!.rejected];
    expect(reported.length).toBeGreaterThan(3);
    for (const item of [...reported, ...demoPentestFindings()]) {
      expect(item.evidence_level, item.id).toBe(0);
      expect(item.verification, item.id).toBe("unverified");
      expect(item.proof, item.id).toBe("not-reproduced");
      expect(item.proof_basis, item.id).toBe("static");
      expect(item.validation, item.id).not.toBe("validated");
      expect(item.poc?.status, item.id).toBe("unavailable");
      expect(item.poc?.script, item.id).toBeUndefined();
      expect(item.poc?.attack_result, item.id).toBeUndefined();
      expect(item.linked_traffic, item.id).toBeUndefined();
      expect(item.retests, item.id).toBeUndefined();
      expect(item.request_evidence + item.response_evidence, item.id).toContain("never sent");
    }
  });

  test("show no cost, no usage, no traffic and no authorization record, and say in the first line that nothing was run", async () => {
    const run = demoRunDetail(DEMO_RUN)!;
    expect(run.costUnknown).toBe(true);
    expect(run.estimatedCostUsd).toBeUndefined();
    expect(run.approvals).toBeUndefined();
    expect(run.report?.traffic).toEqual({ requests_allowed: 0, requests_blocked_out_of_scope: 0 });
    expect(String(run.events[0]!.text)).toContain("Nothing below was run");
    const pentests = createDemoWorkspace().pentests!;
    expect(await pentests.runUsage(DEMO_ENGAGEMENT, DEMO_RUN)).toMatchObject({ available: false });
    expect(await pentests.runRecord(DEMO_ENGAGEMENT, DEMO_RUN)).toMatchObject({ status: "none", checks: [] });
    expect(await pentests.runTraffic(DEMO_ENGAGEMENT, DEMO_RUN)).toEqual({ exchanges: [], notes: [] });
    expect(demoRunReport(DEMO_RUN)).toMatch(/^# DEMONSTRATION/);
    expect(demoRunReport(DEMO_RUN)).toContain("must not be sent to anyone");
    // The trace holds notes only: no command is listed as run, and no refusal is made up.
    const activity = demoRunActivity(DEMO_RUN)!;
    expect(activity.trace.some(entry => entry.kind === "command")).toBe(false);
    expect(activity.safeguards.refusals).toEqual([]);
  });

  test("claim no proxy log and no transcript, because no run ever happened: the Safeguards tab shows no count as a real one", () => {
    const { safeguards } = demoRunActivity(DEMO_RUN)!;
    expect(safeguards.records).toEqual({ transcript: false, proxyLog: false });
    // A count of allowed requests is read from the proxy's own log; with no log there is none to show.
    expect(safeguards.allowedRequests).toBeUndefined();
    expect(safeguards.counts).toEqual({ scope: 0, command: 0, approval: 0 });
    // What the screen says about it: the missing records are named, and the proxy is not presented as having counted anything.
    expect(missingRecords(safeguards.records, false)).toEqual([
      "This run kept no trace, so blocked commands and refused approvals cannot be listed.",
      "This run kept no proxy log, so the requests the egress proxy refused cannot be listed.",
    ]);
    const posture = postureOf({ engagementId: DEMO_ENGAGEMENT, live: false, safeguards });
    const proxy = posture.facts.find(fact => fact.key === "proxy")!;
    expect(proxy.state).toBe("unknown");
    expect(proxy.text).toBe("No proxy log was kept for this run");
    expect(proxy.note).toBeUndefined();
  });

  test("draw a graph: the target, its routes, and the findings on them", () => {
    const graph = graphFromEvents(demoRunDetail(DEMO_RUN)!.events);
    const kinds = [...graph.nodes.values()].map(node => node.kind);
    expect(kinds.filter(kind => kind === "goal")).toHaveLength(1);
    expect(kinds.filter(kind => kind === "asset").length).toBeGreaterThanOrEqual(8);
    expect(kinds.filter(kind => kind === "finding")).toHaveLength(4);
    expect(graph.edges.filter(edge => edge.kind === "on").length).toBeGreaterThanOrEqual(4);
    const flow = layout(graph, false, new Set());
    expect(flow.nodes.filter(node => node.type === "finding")).toHaveLength(4);
    expect(flow.nodes.filter(node => node.type === "route").length).toBeGreaterThan(5);
    expect(flow.edges.length).toBeGreaterThan(8);
  });
});

describe("everything the demonstration holds", () => {
  test("names only hosts on the reserved .invalid name, which no resolver answers, and no address", async () => {
    const text = await everything();
    const hosts = [...text.matchAll(/https?:\/\/([A-Za-z0-9][A-Za-z0-9.-]*)/g)].map(match => match[1]!.toLowerCase());
    expect(hosts.length).toBeGreaterThan(5);
    for (const host of hosts) {
      // The links the catalogue gives a CWE and the privacy channels' own provider names are the product's, not the demonstration's.
      if (host === "cwe.mitre.org" || host === "api.anthropic.com") continue;
      expect(host.endsWith(".invalid"), host).toBe(true);
    }
    expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(text).toContain(".demo.invalid");
  });

  test("holds no key, token or password: only placeholders", async () => {
    const text = await everything();
    expect(text).not.toMatch(/sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY/);
    expect(text).not.toMatch(/"password"\s*:|"username"\s*:/);
  });

  test("the workspace reports a home that is not a folder, no provider that is ready and no key", async () => {
    const workspace = createDemoWorkspace();
    const settings = await workspace.getSettings();
    expect(settings.home).toBe(DEMO_HOME);
    expect(settings.apiKeyConfigured).toBe(false);
    expect(settings.providers.every(provider => !provider.ready)).toBe(true);
    // Nothing that leaves the machine is on in it: no update check, no strict-offline surprise, no fallback.
    expect(settings.updateCheck).toBe(false);
    expect(settings.pentestFallback ?? null).toBeNull();
    const privacy = await workspace.privacy!();
    expect(privacy.channels.filter(channel => channel.state === "on")).toEqual([]);
    expect(privacy.totals).toEqual([]);
    expect(privacy.recent).toEqual([]);
  });
});
