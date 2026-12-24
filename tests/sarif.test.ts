import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { SARIF_MEDIA_TYPE, SARIF_VERSION, artifactUri, codeFindingsSarif, isConfirmed, pentestFindingsSarif, sarifText, type SarifLog } from "../src/core/sarif";
import { fingerprint } from "../src/harnesses/code-scanning/scanner";
import type { FindingRecord } from "../src/shared/contracts";
import type { PentestFindingRecord } from "../src/shared/pentest";
import { version } from "../package.json";

/**
 * The SARIF 2.1.0 converter (src/core/sarif.ts). The first block says what shape a log must have, strictly: it holds the members
 * this converter writes and nothing else, and the rules of the format that the shape alone cannot say (a rule index that points at
 * its rule, a relative file address). The rest says what the file holds and, above all, what it never holds.
 */

/* ── The shape, from the SARIF 2.1.0 specification, limited to what is written ── */

const message = z.object({ text: z.string().min(1) }).strict();
const location = z.object({
  physicalLocation: z.object({
    artifactLocation: z.object({ uri: z.string().min(1), uriBaseId: z.string().optional() }).strict(),
    region: z.object({ startLine: z.number().int().min(1), endLine: z.number().int().min(1) }).strict().refine(region => region.endLine >= region.startLine, "a region ends where or after it starts").optional(),
  }).strict().optional(),
  logicalLocations: z.array(z.object({ name: z.string().min(1), fullyQualifiedName: z.string().min(1).optional(), kind: z.string().min(1) }).strict()).min(1).optional(),
}).strict().refine(value => value.physicalLocation || value.logicalLocations, "a location says where");
const rule = z.object({
  id: z.string().min(1), name: z.string().regex(/^[A-Za-z0-9]+$/), shortDescription: message, fullDescription: message, help: message,
  helpUri: z.string().startsWith("https://").optional(), properties: z.object({ tags: z.array(z.string()) }).strict(),
}).strict();
const result = z.object({
  ruleId: z.string().min(1), ruleIndex: z.number().int().min(0), level: z.enum(["error", "warning", "note"]), message, locations: z.array(location).min(1),
  partialFingerprints: z.record(z.string(), z.string().min(1)).optional(),
  suppressions: z.array(z.object({ kind: z.literal("external"), status: z.literal("accepted"), justification: z.string().min(1) }).strict()).min(1).optional(),
  properties: z.record(z.string(), z.unknown()),
}).strict();
const run = z.object({
  tool: z.object({ driver: z.object({ name: z.literal("OmniWarrant"), version: z.string().min(1), semanticVersion: z.string().min(1), informationUri: z.string().startsWith("https://").optional(), rules: z.array(rule) }).strict() }).strict(),
  automationDetails: z.object({ id: z.string().min(1) }).strict().optional(),
  results: z.array(result), properties: z.record(z.string(), z.unknown()),
}).strict();
const logShape = z.object({ version: z.literal("2.1.0"), runs: z.array(run).min(1) }).strict();

/** Fails with what is wrong, so that a broken log is read in the test's own report. */
function expectValid(log: SarifLog): SarifLog {
  const parsed = logShape.safeParse(JSON.parse(sarifText(log)));
  expect(parsed.success ? [] : parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`)).toEqual([]);
  for (const one of log.runs) {
    const ids = one.tool.driver.rules.map(item => item.id);
    expect(new Set(ids).size, "rule ids are unique").toBe(ids.length);
    for (const item of one.results) expect(one.tool.driver.rules[item.ruleIndex]?.id, "a result's rule index points at its rule").toBe(item.ruleId);
    for (const id of one.results.flatMap(item => (item.partialFingerprints ? Object.values(item.partialFingerprints) : []))) expect(id).toBeTruthy();
    const prints = one.results.map(item => item.partialFingerprints?.["omniwarrantFinding/v1"]).filter(Boolean);
    expect(new Set(prints).size, "fingerprints are unique in a run").toBe(prints.length);
  }
  if (log.runs.length > 1) {
    const names = log.runs.map(one => one.automationDetails?.id);
    expect(names.every(Boolean) && new Set(names).size === names.length, "several runs are told apart").toBe(true);
  }
  return log;
}

/* ── Findings ───────────────────────────────────────────────────────────── */

const code = (change: Partial<FindingRecord> = {}): FindingRecord => ({
  key: "scan-1:f1", id: "f1", scanId: "scan-1", project: "fixture", root: "/fixture",
  title: "Unscoped lookup", severity: "high", cwe: "CWE-862", file: "src/app.ts", line: 2, endLine: 3,
  summary: "Missing ownership scope", evidence: "return db.find(id);", dataFlow: "id to database", impact: "Cross-tenant access", remediation: "Scope to tenant",
  validation: "validated", validationReason: "Read the source", status: "open", note: "", updatedAt: "", ...change,
});

const pentest = (change: Partial<PentestFindingRecord> = {}): PentestFindingRecord => ({
  id: "F001", title: "Any user can read another user's invoices", vulnerability_class: "idor", endpoint: "GET /api/invoices/{id}",
  steps: "1. Sign in as A", request_evidence: "GET /api/invoices/2 HTTP/1.1", response_evidence: "HTTP/1.1 200 OK", impact: "Reads another customer's invoice",
  confidence: "high", validation: "validated", validation_reason: "Replayed", severity: "high", cwe: "CWE-639", validator_evidence: "replayed", remediation: "Check ownership",
  poc: { status: "proven", script: "#!/bin/sh\ncurl http://shop.example.com/x", output: "ok", attack_result: "effect", control_result: "no-effect" },
  key: "e1:r1:F001", source: "pentest", engagementId: "e1", engagementName: "Shop", runId: "r1", targetUrl: "https://shop.example.com",
  status: "open", note: "", foundAt: "2026-12-20T12:00:00.000Z", ...change,
});

const resultsOf = (log: SarifLog) => log.runs.flatMap(one => one.results);
const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

describe("the log of a code scan", () => {
  test("is a valid SARIF 2.1.0 log of the tool, with the file, the lines, the CWE and the rating of each confirmed finding", () => {
    const log = expectValid(codeFindingsSarif([code()]));
    expect(log.version).toBe(SARIF_VERSION);
    expect(log.runs).toHaveLength(1);
    expect(log.runs[0]!.tool.driver).toMatchObject({ name: "OmniWarrant", version, semanticVersion: version });
    const [first] = log.runs[0]!.results;
    expect(first).toMatchObject({
      ruleId: "CWE-862", ruleIndex: 0, level: "error",
      locations: [{ physicalLocation: { artifactLocation: { uri: "src/app.ts", uriBaseId: "%SRCROOT%" }, region: { startLine: 2, endLine: 3 } } }],
    });
    expect(first!.message.text).toBe("Unscoped lookup. Missing ownership scope");
    expect(first!.properties).toMatchObject({ "security-severity": "8.0", severity: "high", cwe: "CWE-862", validation: "validated", triageStatus: "open", proofBasis: "static", scanId: "scan-1", findingId: "f1" });
    // The rule is the CWE, named and linked from the embedded catalogue, with GitHub's tag for it.
    expect(log.runs[0]!.tool.driver.rules[0]).toMatchObject({
      id: "CWE-862", name: "MissingAuthorization", helpUri: "https://cwe.mitre.org/data/definitions/862.html",
      properties: { tags: ["security", "external/cwe/cwe-862"] },
    });
    expect(log.runs[0]!.properties).toMatchObject({ kind: "code-scan", project: "fixture", scanId: "scan-1", results: 1, notConfirmed: 0 });
  });

  test("names the severities as SARIF levels and as GitHub's numeric scale, from the finding's own rating", () => {
    const rated = (severity: FindingRecord["severity"]) => resultsOf(codeFindingsSarif([code({ severity })]))[0]!;
    expect([rated("critical").level, rated("high").level, rated("medium").level, rated("low").level]).toEqual(["error", "error", "warning", "note"]);
    expect(["critical", "high", "medium", "low"].map(severity => rated(severity as FindingRecord["severity"]).properties["security-severity"])).toEqual(["9.5", "8.0", "5.5", "2.0"]);
    // The owner's rating is the finding's severity; the model's stays beside it.
    expect(rated("low").properties).toMatchObject({ severity: "low" });
    const rerated = resultsOf(codeFindingsSarif([code({ severity: "low", originalSeverity: "high" })]))[0]!;
    expect(rerated).toMatchObject({ level: "note", properties: { severity: "low", originalSeverity: "high", "security-severity": "2.0" } });
  });

  test("reports only the findings the review confirmed, and says how many it left out", () => {
    const log = expectValid(codeFindingsSarif([
      code({ id: "a", evidence: "a" }), code({ id: "b", validation: "rejected", evidence: "b" }),
      code({ id: "c", validation: "uncertain", evidence: "c" }), code({ id: "d", validation: "pending", evidence: "d" }),
    ]));
    expect(resultsOf(log).map(item => item.properties.findingId)).toEqual(["a"]);
    expect(log.runs[0]!.properties).toMatchObject({ results: 1, notConfirmed: 3 });
    expect(isConfirmed({ validation: "validated" })).toBe(true);
    for (const state of ["rejected", "uncertain", "pending", ""]) expect(isConfirmed({ validation: state })).toBe(false);
    // A scan with nothing confirmed is still a run, with no results: that is how GitHub learns that the alerts it holds are gone.
    const none = expectValid(codeFindingsSarif([code({ validation: "rejected" })]));
    expect(none.runs).toHaveLength(1);
    expect(none.runs[0]!.results).toEqual([]);
    expect(none.runs[0]!.properties).toMatchObject({ results: 0, notConfirmed: 1 });
    const empty = expectValid(codeFindingsSarif([]));
    expect(empty.runs).toHaveLength(1);
    expect(empty.runs[0]!.results).toEqual([]);
  });

  test("marks a finding that a person closed with a suppression, and a finding nobody closed with none", () => {
    const closed = (status: FindingRecord["status"], reason?: string) => resultsOf(expectValid(codeFindingsSarif([code({ status, ...(reason ? { reason } : {}) })])))[0]!;
    expect(closed("open").suppressions).toBeUndefined();
    expect(closed("fixed").suppressions).toEqual([{ kind: "external", status: "accepted", justification: "Fixed in OmniWarrant" }]);
    expect(closed("risk_accepted", "Internal tool, behind the VPN").suppressions![0]!.justification).toBe("Risk accepted in OmniWarrant: Internal tool, behind the VPN");
    for (const status of ["false_positive", "duplicate", "resolved", "dismissed"] as const) expect(closed(status).suppressions, status).toHaveLength(1);
    expect(closed("fixed").properties.triageStatus).toBe("fixed");
    // The reason is the owner's own text, and passes the same masking as everything else.
    expect(closed("false_positive", "The token Bearer abcdefghijklmnopqrstuvwxyz012345 is a test one").suppressions![0]!.justification).toBe("False positive in OmniWarrant: The token Bearer [redacted] is a test one");
    // Where a report of the finding stands is a property, and "none" is no state.
    expect(resultsOf(codeFindingsSarif([code({ disclosure: "submitted" })]))[0]!.properties.disclosure).toBe("submitted");
    expect("disclosure" in resultsOf(codeFindingsSarif([code({ disclosure: "none" })]))[0]!.properties).toBe(false);
  });

  test("files a finding with no usable CWE as unclassified, and keeps the number that was not a CWE", () => {
    const log = expectValid(codeFindingsSarif([
      code({ id: "a", cwe: "CWE-0", evidence: "a" }),
      code({ id: "b", cwe: "CWE-0", cweClaimed: "CWE-999999", evidence: "b" }),
      code({ id: "c", cwe: "CWE-999999", evidence: "c" }),
    ]));
    const rules = log.runs[0]!.tool.driver.rules;
    expect(rules.map(item => item.id)).toEqual(["unclassified"]);
    expect(rules[0]!.helpUri).toBeUndefined();
    expect(rules[0]!.properties.tags).toEqual(["security"]);
    const byId = Object.fromEntries(resultsOf(log).map(item => [item.properties.findingId, item.properties]));
    expect(byId.a).toMatchObject({ cwe: "CWE-0" });
    expect("cweClaimed" in byId.a!).toBe(false);
    expect(byId.b).toMatchObject({ cwe: "CWE-0", cweClaimed: "CWE-999999" });
    // A finding saved before the check holds the invented number as its CWE: it is claimed, not written as a CWE.
    expect(byId.c).toMatchObject({ cwe: "CWE-0", cweClaimed: "CWE-999999" });
  });

  test("names a real CWE the catalogue has no name for by its number, and links it", () => {
    const log = expectValid(codeFindingsSarif([code({ cwe: "CWE-264" })]));
    expect(log.runs[0]!.tool.driver.rules[0]).toMatchObject({ id: "CWE-264", name: "CWE264", shortDescription: { text: "CWE-264" }, helpUri: "https://cwe.mitre.org/data/definitions/264.html" });
  });

  test("lists a rule once, in the order its first result comes, and points each result at it", () => {
    const log = expectValid(codeFindingsSarif([
      code({ id: "a", severity: "low", cwe: "CWE-79", file: "z.ts", evidence: "a" }),
      code({ id: "b", severity: "critical", cwe: "CWE-89", file: "y.ts", evidence: "b" }),
      code({ id: "c", severity: "high", cwe: "CWE-79", file: "x.ts", evidence: "c" }),
      code({ id: "d", severity: "high", cwe: "CWE-89", file: "a.ts", evidence: "d" }),
    ]));
    // The most severe first, then by file: so rule indexes follow the same order.
    expect(resultsOf(log).map(item => [item.properties.findingId, item.ruleId, item.ruleIndex])).toEqual([["b", "CWE-89", 0], ["d", "CWE-89", 0], ["c", "CWE-79", 1], ["a", "CWE-79", 1]]);
    expect(log.runs[0]!.tool.driver.rules.map(item => item.id)).toEqual(["CWE-89", "CWE-79"]);
  });

  test("gives the same log whatever the order of the findings", () => {
    const findings = [1, 2, 3, 4, 5].map(number => code({ id: `f${number}`, evidence: `line ${number}`, file: `src/${number % 3}.ts`, line: number, endLine: number, severity: number % 2 ? "high" : "medium" }));
    const first = sarifText(codeFindingsSarif(findings));
    expect(sarifText(codeFindingsSarif([...findings].reverse()))).toBe(first);
    expect(sarifText(codeFindingsSarif([findings[2]!, findings[0]!, findings[4]!, findings[1]!, findings[3]!]))).toBe(first);
  });

  test("makes a relative address of the file, with nothing of this machine and nothing that changes its meaning", () => {
    expect(artifactUri("src/app.ts")).toBe("src/app.ts");
    expect(artifactUri("src\\app dir\\a#b.ts")).toBe("src/app%20dir/a%23b.ts");
    expect(artifactUri("./src//app.ts")).toBe("src/app.ts");
    expect(artifactUri("/etc/passwd")).toBe("etc/passwd");
    expect(artifactUri("../../outside.ts")).toBe("outside.ts");
    expect(artifactUri("src/ünï.ts")).toBe("src/%C3%BCn%C3%AF.ts");
    expect(artifactUri("a?b=c&d.ts")).toBe("a%3Fb%3Dc%26d.ts");
    expect(artifactUri("")).toBe("unknown");
    const log = codeFindingsSarif([code({ root: "C:\\Users\\someone\\proj", file: ".\\src\\app.ts" })]);
    expect(text(log)).not.toContain("someone");
    expect(resultsOf(log)[0]!.locations[0]!.physicalLocation!.artifactLocation.uri).toBe("src/app.ts");
  });

  test("keeps a region that SARIF accepts, whatever the finding says", () => {
    const region = (change: Partial<FindingRecord>) => resultsOf(expectValid(codeFindingsSarif([code(change)])))[0]!.locations[0]!.physicalLocation!.region;
    expect(region({ line: 5, endLine: 9 })).toEqual({ startLine: 5, endLine: 9 });
    expect(region({ line: 5, endLine: 5 })).toEqual({ startLine: 5, endLine: 5 });
    expect(region({ line: 5, endLine: 2 })).toEqual({ startLine: 5, endLine: 5 });
    expect(region({ line: 0, endLine: 0 })).toEqual({ startLine: 1, endLine: 1 });
    expect(region({ line: 2.5, endLine: 7 })).toEqual({ startLine: 1, endLine: 7 });
  });

  test("gives a finding the identity its own id has, in full, and tells two findings with the same lines apart", () => {
    const one = code({ evidence: "return db.find(id);\n  // more", cwe: "CWE-862", file: "src/app.ts" });
    const [print] = Object.values(resultsOf(codeFindingsSarif([one]))[0]!.partialFingerprints!);
    // The scanner's id is the first 12 characters of the same hash, so a finding keeps its identity across scans.
    expect(print).toHaveLength(32);
    expect(print!.startsWith(fingerprint(one))).toBe(true);
    // Whitespace in the evidence does not change it; the lines and the wording of the title do not either.
    expect(Object.values(resultsOf(codeFindingsSarif([code({ ...one, evidence: "return   db.find(id);\n// more", line: 90, endLine: 91, title: "Another wording" })]))[0]!.partialFingerprints!)[0]).toBe(print);
    expect(Object.values(resultsOf(codeFindingsSarif([code({ ...one, file: "src/other.ts" })]))[0]!.partialFingerprints!)[0]).not.toBe(print);
    const twins = expectValid(codeFindingsSarif([code({ id: "a", line: 2, endLine: 2 }), code({ id: "b", line: 40, endLine: 40 })]));
    const prints = resultsOf(twins).map(item => item.partialFingerprints!["omniwarrantFinding/v1"]!);
    expect(prints[1]).toBe(`${prints[0]}:2`);
  });

  test("makes one run for each scan, and names the runs only when there are several", () => {
    const one = expectValid(codeFindingsSarif([code(), code({ id: "f2", evidence: "x" })]));
    expect(one.runs).toHaveLength(1);
    expect(one.runs[0]!.automationDetails).toBeUndefined();
    const two = expectValid(codeFindingsSarif([code({ scanId: "scan-2", project: "other", key: "scan-2:f1" }), code(), code({ id: "f2", evidence: "x" })]));
    expect(two.runs.map(item => item.properties.scanId)).toEqual(["scan-1", "scan-2"]);
    expect(two.runs.map(item => item.results.length)).toEqual([2, 1]);
    expect(two.runs.map(item => item.automationDetails!.id)).toEqual(["omniwarrant/fixture-scan-1/", "omniwarrant/other-scan-2/"]);
  });

  test("writes the address of the tool's page only when it is an https address", () => {
    expect(codeFindingsSarif([code()]).runs[0]!.tool.driver.informationUri).toBeUndefined();
    expect(expectValid(codeFindingsSarif([code()], { informationUri: "https://docs.example.com/omniwarrant" })).runs[0]!.tool.driver.informationUri).toBe("https://docs.example.com/omniwarrant");
    expect(codeFindingsSarif([code()], { informationUri: "http://docs.example.com/omniwarrant" }).runs[0]!.tool.driver.informationUri).toBeUndefined();
    expect(codeFindingsSarif([code()], { informationUri: "javascript:alert(1)" }).runs[0]!.tool.driver.informationUri).toBeUndefined();
    expect(codeFindingsSarif([code()], { version: "9.9.9" }).runs[0]!.tool.driver).toMatchObject({ version: "9.9.9", semanticVersion: "9.9.9" });
  });
});

describe("what the file of a code scan never holds", () => {
  const SECRET_KEY = "sk-live-NEVER-IN-THE-FILE-0123456789";
  const SCRIPT = "POC-SCRIPT-THAT-MUST-STAY-OUT";
  const BEARER = "abcdefghijklmnopqrstuvwxyz012345";
  const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLWJ5dGVzLWhlcmU";
  const PASSWORD = "hunter2-in-a-link";
  const risky = code({
    root: "C:\\Users\\someone\\private-project",
    evidence: `const key = "${SECRET_KEY}";\nreturn db.find(id);`,
    summary: `The key is read from a header: Authorization: Bearer ${BEARER}`,
    dataFlow: `The request carries ${JWT} to the query`, impact: `Reaches https://admin:${PASSWORD}@db.example.com/ with ?access_token=${BEARER}`,
    remediation: "Scope the query to the tenant", note: "A private note of the owner that nobody asked to share",
    poc: { status: "written", language: "bash", script: `curl -s -H 'Authorization: Bearer xyz' "$TARGET/x" # ${SCRIPT}`, prerequisites: "A user account", expected: "HTTP 200", warnings: ["contacts a host of its own"] },
    status: "risk_accepted", reason: `Behind the VPN, see https://ops:${PASSWORD}@wiki.example.com/page`,
  });

  test("holds no source code, no proof of concept, no note, no path of this machine and no credential", () => {
    const file = sarifText(expectValid(codeFindingsSarif([risky])));
    for (const forbidden of [SECRET_KEY, "return db.find(id)", SCRIPT, "curl -s", "A user account", "contacts a host", BEARER, PASSWORD, "someone", "private-project", "A private note", "c2lnbmF0dXJl", "eyJzdWIi"]) {
      expect(file.includes(forbidden), forbidden).toBe(false);
    }
    // What stays of the credentials is the mask, and the sentences around it.
    expect(file).toContain("Authorization: Bearer [redacted]");
    expect(file).toContain("https://[redacted]@db.example.com/");
    expect(file).toContain("?access_token=[redacted]");
  });

  test("says that the proof of concept was written and was not run, and never says the opposite", () => {
    const written = resultsOf(codeFindingsSarif([risky]))[0]!.properties.proofOfConcept;
    expect(written).toEqual({ status: "written", language: "bash", executed: false, note: "Written from the source by a model. OmniWarrant reads code and never runs it." });
    expect(resultsOf(codeFindingsSarif([code({ poc: { status: "unavailable", reason: "no target to aim at" } })]))[0]!.properties.proofOfConcept).toEqual({ status: "unavailable", executed: false });
    expect(resultsOf(codeFindingsSarif([code()]))[0]!.properties.proofOfConcept).toEqual({ status: "none", executed: false });
    // A scan reads code: whatever the record says, the way it was proven is static, and the rule says it was never run.
    expect(resultsOf(codeFindingsSarif([risky]))[0]!.properties.proofBasis).toBe("static");
    const file = sarifText(codeFindingsSarif([risky]));
    expect(file).toContain("never ran it");
    expect(file).not.toMatch(/"executed": true|executed live|proven/i);
  });

  test("holds no credential shape in any string, whichever field a credential comes in by", () => {
    const stuffed = code({
      title: `Title with Bearer ${BEARER}`, summary: `Cookie: session=${BEARER}`, impact: `Set-Cookie: sid=${PASSWORD}; HttpOnly`,
      remediation: `curl -H "X-Api-Key: ${PASSWORD}" https://x.example.com/?token=${PASSWORD}`, dataFlow: `${JWT}`, reason: `see ${JWT}`, status: "fixed",
    });
    const file = sarifText(codeFindingsSarif([stuffed]));
    for (const forbidden of [BEARER, PASSWORD, "c2lnbmF0dXJl", "eyJzdWIi"]) expect(file.includes(forbidden), forbidden).toBe(false);
  });

  test("keeps a long text short, whatever a finding says, and never cuts a character in half", () => {
    const long = `${"word ".repeat(2000)}end`;
    const log = expectValid(codeFindingsSarif([code({ summary: long, impact: long, remediation: long, dataFlow: long, title: long })]));
    const [first] = resultsOf(log);
    expect(first!.message.text.length).toBeLessThanOrEqual(1000);
    for (const field of ["impact", "remediation"]) expect((first!.properties[field] as string).length, field).toBeLessThanOrEqual(2000);
    // The message is cut right where a pair of surrogates starts: the pair goes whole, never half.
    const astral = resultsOf(codeFindingsSarif([code({ summary: `${"a".repeat(981)}😀 and after` })]))[0]!.message.text;
    expect(astral).toBe(`Unscoped lookup. ${"a".repeat(981)}…`);
    expect(() => encodeURIComponent(astral)).not.toThrow();
  });
});

describe("what the words of a finding cannot bring into the file", () => {
  const AWS = "AKIAIOSFODNN7EXAMPLE";
  const GITHUB = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const OPENAI = "sk-proj-abcdefghijklmnopqrstuvwxyz";
  const PASSWORD = "hunter2hunter2";
  const PEM = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun\n-----END RSA PRIVATE KEY-----";
  const talk = (lead: string) => `${lead} ${AWS}, ${GITHUB}, ${OPENAI}, password = "${PASSWORD}", Authorization: Bearer abc.def.ghi and then the end.`;
  const masked = (lead: string) => `${lead} [redacted], [redacted], [redacted], password = "[redacted]", Authorization: Bearer [redacted] and then the end.`;
  const SECRETS = [AWS, GITHUB, OPENAI, PASSWORD, "abc.def.ghi", "MIIEowIBAAKC"];

  test("masks the keys of well-known services, a password that is set and a header written in the middle of a sentence, in every text of a finding", () => {
    const log = expectValid(codeFindingsSarif([code({
      summary: talk("The summary has"), impact: talk("The impact has"), remediation: `${talk("The remediation has")}\n${PEM}`,
      dataFlow: talk("The flow has"), status: "fixed", reason: talk("Closed with"),
    })]));
    const file = sarifText(log);
    for (const secret of SECRETS) expect(file.includes(secret), secret).toBe(false);
    const [result] = resultsOf(log);
    expect(result!.message.text).toBe(`Unscoped lookup. ${masked("The summary has")}`);
    expect(result!.properties.impact).toBe(masked("The impact has"));
    expect(result!.properties.remediation).toBe(`${masked("The remediation has")}\n[redacted]`);
    expect(result!.suppressions![0]!.justification).toBe(`Fixed in OmniWarrant: ${masked("Closed with")}`);
  });

  test("masks the same things in the texts of a pentest finding", () => {
    const log = expectValid(pentestFindingsSarif([pentest({ title: "Keys in a response", impact: talk("The page has"), remediation: talk("Rotate"), reason: talk("Closed with"), status: "risk_accepted" })]));
    const file = sarifText(log);
    for (const secret of SECRETS) expect(file.includes(secret), secret).toBe(false);
    expect(resultsOf(log)[0]!.properties.remediation).toBe(masked("Rotate"));
  });

  test("a finding about a secret keeps its title and its place and not its summary, whichever CWE it was filed under", () => {
    const message = (change: Partial<FindingRecord>) => resultsOf(codeFindingsSarif([code(change)]))[0]!.message.text;
    const summary = `The key is ${AWS} and nobody rotates it.`;
    expect(message({ cwe: "CWE-798", title: "Hard-coded AWS key", summary })).toBe("Hard-coded AWS key.");
    // The CWE the model claimed counts as well as the one the finding was filed under.
    expect(message({ cwe: "CWE-0", cweClaimed: "CWE-798", title: "Credentials in the repository", summary })).toBe("Credentials in the repository.");
    // So does a title that names a secret and says where it sits.
    expect(message({ cwe: "CWE-200", title: "API key committed to the repository", summary })).toBe("API key committed to the repository.");
    expect(message({ cwe: "CWE-200", title: "Hard-coded value", summary })).toBe("Hard-coded value.");
    // A finding that only mentions a token or a password does not lose its summary.
    expect(message({ cwe: "CWE-352", title: "Missing CSRF token on the transfer form", summary: "The form has no token." })).toBe("Missing CSRF token on the transfer form. The form has no token.");
    expect(message({ cwe: "CWE-521", title: "Weak password policy", summary: "Passwords of four characters are accepted." })).toBe("Weak password policy. Passwords of four characters are accepted.");
  });

  test("a hard-coded key written into the title and the summary of a finding is in none of the file's texts (CWE-798)", () => {
    const KEY = "AKIAIOSFODNN7EXAMPLE", ANTHROPIC = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123";
    const log = expectValid(codeFindingsSarif([code({
      cwe: "CWE-798", title: `Hard-coded key ${KEY}`, summary: `key is ${ANTHROPIC}`,
      impact: `Whoever reads the repository has ${KEY}`, remediation: `Rotate ${ANTHROPIC} and ${KEY}`, status: "false_positive", reason: `The key ${KEY} is a documented example`,
    })]));
    const file = sarifText(log);
    for (const secret of [KEY, ANTHROPIC]) expect(file.includes(secret), secret).toBe(false);
    // The title is what the file keeps of a finding about a secret, with the key masked; the summary is dropped.
    expect(resultsOf(log)[0]!.message.text).toBe("Hard-coded key [redacted].");
  });

  test("a finding about a secret loses every literal its evidence holds, from the texts that stay", () => {
    const [result] = resultsOf(expectValid(codeFindingsSarif([code({
      cwe: "CWE-798", title: "Hard-coded signing key", evidence: 'const signer = new Signer("zz-literal-value-xyz", "second literal");',
      summary: "ignored", impact: "Anyone who reads the repository can sign with zz-literal-value-xyz or with second literal.",
      // A key that sits on another line of the file than the evidence is not in the evidence: its shape, or the finding being about a secret, is what finds it.
      remediation: `Remove ${AWS} from the code and rotate it, and the key 9f8a7b6c5d4e3f2a1b0c9f8a7b6c5d4e that is read elsewhere.`,
    })])));
    expect(result!.message.text).toBe("Hard-coded signing key.");
    expect(result!.properties.impact).toBe("Anyone who reads the repository can sign with [redacted] or with [redacted].");
    expect(result!.properties.remediation).toBe("Remove [redacted] from the code and rotate it, and the key [redacted] that is read elsewhere.");
  });

  test("takes out of every text what the evidence of the finding quotes: a line that is copied whole, and the secrets it sets", () => {
    const evidence = ['const dbPassword = "correct-horse-9";', 'client.connect("0f1e2d3c4b5a69788796a5b4c3d2e1f0", { retries: 3 });', "return db.find(tenantId, id);"].join("\n");
    const [result] = resultsOf(expectValid(codeFindingsSarif([code({
      evidence,
      summary: "The line `return db.find(tenantId, id);` has no owner check, and the pool signs in with correct-horse-9 and the key 0f1e2d3c4b5a69788796a5b4c3d2e1f0.",
      impact: "Every tenant's rows come back from db.find(tenantId, id) with no check.", remediation: "Scope the query: `db.find(tenantId, id, ownerId)`.",
      dataFlow: 'id -> db.find(tenantId, id) with password = "correct-horse-9"',
    })])));
    expect(result!.message.text).toBe("Unscoped lookup. The line `[code omitted]` has no owner check, and the pool signs in with [redacted] and the key [redacted].");
    // A fragment of a line is a description of it, and stays; only a whole copy of the line goes.
    expect(result!.properties.impact).toBe("Every tenant's rows come back from db.find(tenantId, id) with no check.");
    expect(result!.properties.remediation).toBe("Scope the query: `db.find(tenantId, id, ownerId)`.");
  });

  test("takes a short secret out where it is quoted and leaves the same word alone where it is prose", () => {
    const [result] = resultsOf(codeFindingsSarif([code({
      evidence: 'const token = "dev";', summary: 'The code sets the token to "dev" and to \'dev\'; a dev server and the word dev stay.',
    })]));
    expect(result!.message.text).toBe('Unscoped lookup. The code sets the token to "[redacted]" and to \'[redacted]\'; a dev server and the word dev stay.');
  });

  test("leaves the words of an ordinary description as they are: identifiers, routes, addresses, header names, algorithms and numbers", () => {
    const evidence = [
      'const algorithm = "aes-256-cbc";', 'res.setHeader("Content-Type", "text/html");', 'const url = "https://api.example.com/v1/users";',
      'app.get("/api/v1/orders/:id", handler);', "const user = await findByEmail(email);",
    ].join("\n");
    const summary = [
      "The route /api/v1/orders/:id returns the record that findByEmail finds, over https://api.example.com/v1/users with aes-256-cbc,",
      "and the Content-Type header is text/html. The token-based session lasts 3600 seconds, the bypass flag is off and the Authorization: header is read",
      "with TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA by a dbPassword field of 12 characters.",
    ].join(" ");
    const [result] = resultsOf(codeFindingsSarif([code({ evidence, summary })]));
    expect(result!.message.text).toBe(`Unscoped lookup. ${summary}`);
  });

  test("keeps the data flow out of the file: it is the field that holds the most of the project's code", () => {
    const log = expectValid(codeFindingsSarif([code({ dataFlow: "user -> `exec(req.body.cmd)` -> shell\nconst x = readFile(p)" })]));
    expect("dataFlow" in resultsOf(log)[0]!.properties).toBe(false);
    const file = sarifText(log);
    for (const forbidden of ["exec(req.body.cmd)", "readFile(p)", "dataFlow", "id to database"]) expect(file.includes(forbidden), forbidden).toBe(false);
  });

  test("leaves a block of code that a description carries out of the file, and the end of a block that is never closed", () => {
    const [result] = resultsOf(codeFindingsSarif([code({
      summary: 'The query is built like this:\n```ts\nconst q = "SELECT * FROM t WHERE id = " + id;\n```\nso the id is injected.', impact: "A block that never ends:\n```\nrm -rf /",
    })]));
    expect(result!.message.text).toBe("Unscoped lookup. The query is built like this: [code omitted] so the id is injected.");
    expect(result!.properties.impact).toBe("A block that never ends:\n[code omitted]");
  });
});

describe("the log of a pentest run", () => {
  test("is a valid SARIF 2.1.0 log whose results are placed at their endpoint, as a logical location and as an address", () => {
    const log = expectValid(pentestFindingsSarif([pentest()]));
    expect(log.runs).toHaveLength(1);
    const [first] = log.runs[0]!.results;
    expect(first).toMatchObject({
      ruleId: "CWE-639", ruleIndex: 0, level: "error",
      locations: [{
        physicalLocation: { artifactLocation: { uri: "https://shop.example.com/api/invoices/%7Bid%7D" } },
        logicalLocations: [{ name: "GET /api/invoices/{id}", fullyQualifiedName: "GET https://shop.example.com/api/invoices/{id}", kind: "resource" }],
      }],
    });
    expect(first!.message.text).toBe("Any user can read another user's invoices. Reads another customer's invoice");
    expect(log.runs[0]!.properties).toMatchObject({ kind: "pentest", engagementId: "e1", engagement: "Shop", runId: "r1", target: "https://shop.example.com/", results: 1, notConfirmed: 0 });
    expect(log.runs[0]!.tool.driver.rules[0]!.fullDescription.text).toContain("authorized to be tested");
  });

  test("says how far the proof went and what the harness's own runs of the proof of concept saw, and holds neither the script nor the evidence", () => {
    const [first] = resultsOf(expectValid(pentestFindingsSarif([pentest({
      proof_basis: "executed-live", proof: "poc-with-control", measured_impact: "4 of 25 ids returned another user's order",
    })])));
    expect(first!.properties).toMatchObject({
      validation: "validated", confidence: "high", proofBasis: "executed-live", proofLevel: "poc-with-control",
      proofOfConcept: { status: "proven", attackResult: "effect", controlResult: "no-effect" }, vulnerabilityClass: "idor",
      endpoint: "GET /api/invoices/{id}", target: "https://shop.example.com/", engagementId: "e1", runId: "r1", findingId: "F001",
    });
    const file = sarifText(pentestFindingsSarif([pentest()]));
    for (const forbidden of ["curl http", "#!/bin/sh", "GET /api/invoices/2 HTTP/1.1", "HTTP/1.1 200 OK", "Sign in as A", "replayed"]) expect(file.includes(forbidden), forbidden).toBe(false);
    // A finding with no proof of concept has no such property, and the level a run did not record is worked out from its own record.
    const bare = resultsOf(pentestFindingsSarif([pentest({ poc: undefined })]))[0]!;
    expect("proofOfConcept" in bare.properties).toBe(false);
    expect(bare.properties.proofLevel).toBe("replayed");
  });

  test("reads the endpoint as a request when it is written as one, and keeps it as it was written when it is not", () => {
    const place = (endpoint: string, targetUrl = "https://shop.example.com/app/") => resultsOf(expectValid(pentestFindingsSarif([pentest({ endpoint, targetUrl })])))[0]!.locations[0]!;
    expect(place("POST /login")).toEqual({
      physicalLocation: { artifactLocation: { uri: "https://shop.example.com/login" } },
      logicalLocations: [{ name: "POST /login", fullyQualifiedName: "POST https://shop.example.com/login", kind: "resource" }],
    });
    expect(place("`DELETE https://api.example.com:8443/v2/items/7`, authenticated as admin").logicalLocations![0]).toMatchObject({ name: "DELETE /v2/items/7", fullyQualifiedName: "DELETE https://api.example.com:8443/v2/items/7" });
    // Without a request in it: the endpoint is the name, and the place is the target.
    expect(place("the login form")).toEqual({
      physicalLocation: { artifactLocation: { uri: "https://shop.example.com/app/" } },
      logicalLocations: [{ name: "the login form", kind: "resource" }],
    });
    expect(place("GET ftp://files.example.com/a").physicalLocation!.artifactLocation.uri).toBe("https://shop.example.com/app/");
    expect(place("", "not a url")).toEqual({ logicalLocations: [{ name: "unknown endpoint", kind: "resource" }] });
  });

  test("leaves credentials, query values and fragments out of the places it writes, and the target's own", () => {
    const secret = "tok-in-the-query", password = "pw-in-the-link";
    const log = expectValid(pentestFindingsSarif([pentest({
      endpoint: `GET https://tester:${password}@shop.example.com/api/invoices/2;session=${secret}?access_token=${secret}#frag`,
      targetUrl: `https://tester:${password}@shop.example.com/?token=${secret}#top`,
    })]));
    const file = sarifText(log);
    for (const forbidden of [secret, password, "tester"]) expect(file.includes(forbidden), forbidden).toBe(false);
    // The address, both names of the logical location and the endpoint property are made of the same route: the host and the path alone.
    const place = resultsOf(log)[0]!.locations[0]!;
    expect(place.physicalLocation!.artifactLocation.uri).toBe("https://shop.example.com/api/invoices/2");
    expect(place.logicalLocations![0]!.name).toBe("GET /api/invoices/2");
    expect(place.logicalLocations![0]!.fullyQualifiedName).toBe("GET https://shop.example.com/api/invoices/2");
    expect(resultsOf(log)[0]!.properties.endpoint).toBe("GET https://shop.example.com/api/invoices/2");
    expect(log.runs[0]!.properties.target).toBe("https://shop.example.com/");
    expect(resultsOf(log)[0]!.properties.target).toBe("https://shop.example.com/");
  });

  describe("the session id of a path parameter", () => {
    const ID = "ABCDEF123";
    const place = (endpoint: string, targetUrl = "https://shop.example.com") => {
      const log = expectValid(pentestFindingsSarif([pentest({ endpoint, targetUrl })]));
      return { log, result: resultsOf(log)[0]!, file: sarifText(log), location: resultsOf(log)[0]!.locations[0]! };
    };

    test("is in none of the places a request is written to: not the address, not the two names of the logical location, not the endpoint property", () => {
      const { result, file, location } = place(`POST /login;jsessionid=${ID}`);
      expect(location).toEqual({
        physicalLocation: { artifactLocation: { uri: "https://shop.example.com/login" } },
        logicalLocations: [{ name: "POST /login", fullyQualifiedName: "POST https://shop.example.com/login", kind: "resource" }],
      });
      expect(result.properties.endpoint).toBe("POST /login");
      for (const forbidden of [ID, "jsessionid"]) expect(file.includes(forbidden), forbidden).toBe(false);
    });

    test("is left out whatever the parameter is called: a servlet's jsessionid and a name nobody knows are in no member of the file", () => {
      for (const [endpoint, value] of [["GET /app;jsessionid=0123456789ABCDEF0123/x", "0123456789ABCDEF0123"], ["GET /a;foo=barbazquux1234567/x", "barbazquux1234567"]] as const) {
        const { result, file, location } = place(endpoint);
        expect(file.includes(value), endpoint).toBe(false);
        expect(location.logicalLocations![0]!.name, endpoint).not.toContain(";");
        expect(location.logicalLocations![0]!.fullyQualifiedName, endpoint).not.toContain(";");
        expect(String(result.properties.endpoint), endpoint).not.toContain(";");
      }
    });

    test("is left out of an address that is complete, of a path with parameters in the middle, of one that is written with an escaped semicolon, and of one with a query", () => {
      // The endpoint as written, then what the file says of it: the name, the qualified name and the endpoint property.
      const cases: [string, string, string, string][] = [
        [`GET https://api.example.com:8443/v2/items;jsessionid=${ID}/7`, "GET /v2/items/7", "GET https://api.example.com:8443/v2/items/7", "GET https://api.example.com:8443/v2/items/7"],
        [`PUT /orders;v=1;jsessionid=${ID}/items/9`, "PUT /orders/items/9", "PUT https://shop.example.com/orders/items/9", "PUT /orders/items/9"],
        [`GET /account%3Bjsessionid=${ID}`, "GET /account", "GET https://shop.example.com/account", "GET /account"],
        [`GET /cart;jsessionid=${ID}?sid=${ID}&page=2#top`, "GET /cart", "GET https://shop.example.com/cart", "GET /cart"],
        [`DELETE /a/b;x=${ID}`, "DELETE /a/b", "DELETE https://shop.example.com/a/b", "DELETE /a/b"],
      ];
      for (const [endpoint, name, qualified, property] of cases) {
        const { result, file, location } = place(endpoint);
        expect(location.logicalLocations![0], endpoint).toMatchObject({ name, fullyQualifiedName: qualified });
        expect(result.properties.endpoint, endpoint).toBe(property);
        expect(file.includes(ID), endpoint).toBe(false);
        expect(location.physicalLocation!.artifactLocation.uri, endpoint).not.toMatch(/[;?#]/);
      }
    });

    test("is left out when the endpoint reaches the converter already masked, as it does from a run, and from an address with an IPv6 host", () => {
      // A run's findings are read through its masking first: the credentials of the address are `[redacted]` by the time they get here.
      const fromARun = place(`GET https://[redacted]@shop.example.com/api/invoices/2;jsessionid=[redacted]?access_token=[redacted]`);
      expect(fromARun.result.properties.endpoint).toBe("GET https://shop.example.com/api/invoices/2");
      expect(fromARun.location.logicalLocations![0]).toMatchObject({ name: "GET /api/invoices/2", fullyQualifiedName: "GET https://shop.example.com/api/invoices/2" });
      const v6 = place(`GET https://[::1]:8443/a;jsessionid=${ID}?x=1`);
      expect(v6.result.properties.endpoint).toBe("GET https://[::1]:8443/a");
      expect(v6.location.logicalLocations![0]).toMatchObject({ name: "GET /a", fullyQualifiedName: "GET https://[::1]:8443/a" });
      for (const { file } of [fromARun, v6]) expect(file.includes(ID)).toBe(false);
    });

    test("is left out of an endpoint that names no request, and of the text around the addresses it holds", () => {
      const { result, file, location } = place(`the login form at /login;jsessionid=${ID}?next=/home (admin only)`);
      expect(location.logicalLocations![0]!.name).toBe("the login form at /login (admin only)");
      expect(result.properties.endpoint).toBe("the login form at /login (admin only)");
      expect(file.includes(ID)).toBe(false);
      // Words that are not an address are left as they were written, and so is a slash inside a word.
      expect(place("the read/write API, 1/2 of the users").result.properties.endpoint).toBe("the read/write API, 1/2 of the users");
    });

    test("does not change the order of the results, which depends on the route and not on the session id", () => {
      // The same route, and session ids that sort the other way round than the findings' own ids.
      const first = pentest({ id: "F001", endpoint: "GET /a;jsessionid=ZZZ" }), second = pentest({ id: "F002", endpoint: "GET /a;jsessionid=AAA" });
      expect(resultsOf(pentestFindingsSarif([second, first])).map(item => item.properties.findingId)).toEqual(["F001", "F002"]);
    });
  });

  test("reports only the confirmed findings, files them by CWE or by class, and carries the engine's own fingerprint", () => {
    const print = `fp1-${"ab".repeat(16)}`;
    const log = expectValid(pentestFindingsSarif([
      pentest({ id: "F001", fingerprint: print }), pentest({ id: "F002", validation: "uncertain" }),
      pentest({ id: "F003", cwe: "CWE-0", vulnerability_class: "Mass Assignment!", endpoint: "PUT /api/users/{id}" }),
      pentest({ id: "F004", cwe: "CWE-0", vulnerability_class: "", endpoint: "GET /x" }),
      pentest({ id: "F005", fingerprint: "not-a-fingerprint", endpoint: "GET /y" }),
    ]));
    const byId = Object.fromEntries(resultsOf(log).map(item => [item.properties.findingId, item]));
    expect(Object.keys(byId).sort()).toEqual(["F001", "F003", "F004", "F005"]);
    expect(log.runs[0]!.properties).toMatchObject({ results: 4, notConfirmed: 1 });
    expect(byId.F001!.partialFingerprints).toEqual({ "omniwarrantFinding/v1": print });
    expect(byId.F005!.partialFingerprints).toBeUndefined();
    expect(byId.F003!.ruleId).toBe("class/mass-assignment");
    expect(byId.F004!.ruleId).toBe("unclassified");
    expect(log.runs[0]!.tool.driver.rules.find(item => item.id === "class/mass-assignment")).toMatchObject({ name: "MassAssignment", properties: { tags: ["security"] } });
  });

  test("marks a finding the owner closed, rates it as the owner did, and makes a run of each pentest run", () => {
    const [closed] = resultsOf(pentestFindingsSarif([pentest({ status: "false_positive", reason: "A test account", severity: "low", originalSeverity: "high", disclosure: "rejected" })]));
    expect(closed).toMatchObject({
      level: "note", suppressions: [{ kind: "external", status: "accepted", justification: "False positive in OmniWarrant: A test account" }],
      properties: { severity: "low", originalSeverity: "high", disclosure: "rejected", triageStatus: "false_positive" },
    });
    const log = expectValid(pentestFindingsSarif([pentest({ runId: "r2", key: "e1:r2:F001" }), pentest(), pentest({ engagementId: "e2", engagementName: "Admin", runId: "r3" })]));
    expect(log.runs.map(item => item.properties.runId)).toEqual(["r1", "r2", "r3"]);
    expect(new Set(log.runs.map(item => item.automationDetails!.id)).size).toBe(3);
    expect(expectValid(pentestFindingsSarif([])).runs[0]!.results).toEqual([]);
  });

  test("holds no credential in any string, whichever field one comes in by", () => {
    const secret = "deadbeefdeadbeef";
    const file = sarifText(pentestFindingsSarif([pentest({
      title: `Session ${secret} reused`, impact: `Cookie: session=${secret}`, remediation: `Rotate Authorization: Bearer ${secret}${secret}`,
      engagementName: `Shop ?token=${secret}`, vulnerability_class: `idor?key=${secret}`, host: `shop.example.com?sig=${secret}`,
    })]));
    expect(file.includes(`Bearer ${secret}`)).toBe(false);
    expect(file.includes(`session=${secret}`)).toBe(false);
    expect(file.includes(`token=${secret}`)).toBe(false);
    expect(file.includes(`key=${secret}`)).toBe(false);
    expect(file.includes(`sig=${secret}`)).toBe(false);
  });

  test("takes out of the tester's words the secrets that its own traffic quotes, and says nothing more of a finding about a secret than its title", () => {
    const KEY = "9f8a7b6c5d4e3f2a1b0c9f8a7b6c5d4e";
    const quoting = { response_evidence: `HTTP/1.1 200 OK\n\n{"api_key": "${KEY}", "owner": "bob"}`, impact: `The page leaks the key ${KEY} of the tenant bob.`, remediation: `Rotate ${KEY} now.` };
    const [plain] = resultsOf(expectValid(pentestFindingsSarif([pentest(quoting)])));
    expect(plain!.message.text).toBe("Any user can read another user's invoices. The page leaks the key [redacted] of the tenant bob.");
    expect(plain!.properties.remediation).toBe("Rotate [redacted] now.");
    const [secret] = resultsOf(pentestFindingsSarif([pentest({ ...quoting, cwe: "CWE-798", title: "API key exposed in the JavaScript bundle" })]));
    expect(secret!.message.text).toBe("API key exposed in the JavaScript bundle.");
    expect(sarifText(pentestFindingsSarif([pentest(quoting)])).includes(KEY)).toBe(false);
  });
});

test("the media type is the one SARIF files are served as", () => {
  expect(SARIF_MEDIA_TYPE).toBe("application/sarif+json");
  const log = codeFindingsSarif([code()]);
  expect(sarifText(log).endsWith("}\n")).toBe(true);
  expect(JSON.parse(sarifText(log))).toEqual(JSON.parse(JSON.stringify(log)));
  // No schema address is written: it would put a host into the code, and the member is optional.
  expect(sarifText(log)).not.toContain("$schema");
  expect(sarifText(log)).not.toMatch(/https?:\/\/(?!cwe\.mitre\.org\/)/);
});
