import { createHash } from "node:crypto";
import { version as appVersion } from "../../package.json";
import { redactStrings, type Redact } from "../harnesses/pentest/redaction";
import type { FindingRecord } from "../shared/contracts";
import { DOCS_URL, SOURCE_URL } from "../shared/identity";
import type { CweInfo } from "../shared/knowledge";
import type { PentestFindingRecord } from "../shared/pentest";
import { proofBasisOf } from "../shared/proof";
import { proofLevelOf } from "../shared/proof-level";
import { isSeverityLevel, severityLevels, type SeverityLevel } from "../shared/severity";
import { isClosedStatus, statusLabel } from "../shared/triage";
import { cweInfo } from "./knowledge";
import { holdsSecrets, quotedBy, redactShareable, scrubber } from "./sarif-redaction";

/*
 * SARIF 2.1.0 for the findings of a scan and of a pentest run.
 *
 * SARIF is the format that GitHub code scanning and most CI systems read. This module only converts: findings go in, a SARIF
 * log comes out. It reads no file, runs nothing and sends nothing, so the one converter serves the command line
 * (src/cli/export.ts) and the dashboard's download routes (src/server/index.ts), and they cannot disagree.
 *
 * What the file holds:
 *  - Confirmed findings only. A candidate that is still pending, was rejected or stayed uncertain is not a finding to
 *    report: GitHub would show it as an alert. The run says how many were left out.
 *  - For a code scan: the rule (the CWE), the severity, the file and the lines, the model's description (its summary, impact and
 *    remediation), and the state of the finding (validation, triage, disclosure, how far it was proven) as properties. A finding a
 *    person closed carries a suppression, which is how SARIF says "closed here".
 *  - For a pentest: the same, with the endpoint as a logical location and as an address (the host and the route: no credentials,
 *    no path parameter such as `;jsessionid=`, no query and no fragment, in the address, in the names and in the properties),
 *    and the proof of concept's result (its status, what its attack run saw and what its control run saw) as properties.
 *
 * What it never holds, whoever calls it:
 *  - Quoted code. A finding's evidence is a quotation of the project, and may be a hard-coded key. GitHub shows the code from
 *    the repository itself, so nothing is lost there. (The evidence is hashed into the result's fingerprint: that is all.) The
 *    data flow, which is mostly code, stays out too, and so does a fenced block of code in a description, and a line of the
 *    evidence that a description copies whole. What stays is the model's own words, which may name an identifier in a few
 *    characters of inline code: this is a description, not a copy of the source.
 *  - A proof of concept's script, or a request or response. A code scan's proof of concept is written from the source and has
 *    not been run: its properties say `executed: false`, and no property claims the opposite.
 *  - A credential that can be recognised. Every string of the log passes through the credential patterns of
 *    src/harnesses/pentest/redaction.ts and the stricter shapes of src/core/sarif-redaction.ts (the keys of well-known services, a
 *    private key, a header or a password written in the middle of a sentence, a session id in a path), twice: when the text is
 *    made and, at the end, over the whole log. The texts of one finding also lose every secret that its own evidence quotes,
 *    wherever they come back, and a finding about a secret keeps its title and not its summary. A secret that looks like any
 *    other word, and that the finding never quoted, cannot be seen: docs/EXPORT.md says so, and the file is read before it is shared.
 *  - A path of this machine. The files are relative to the scanned folder; the log has no base address of its own.
 *
 * There is no `$schema` member: it is optional, and writing the address of the schema would write a host into the code.
 */

export const SARIF_VERSION = "2.1.0";
export const SARIF_MEDIA_TYPE = "application/sarif+json";

const TOOL_NAME = "OmniWarrant";
/** The name of the result fingerprint. Raising the number is how a change in the way it is made is announced. */
const FINGERPRINT_NAME = "omniwarrantFinding/v1";
/** The symbolic base of the file addresses: the folder that was scanned. The log does not say where that is. */
const SOURCE_ROOT = "%SRCROOT%";

/** How much text one field keeps. A message is a title in a list; the properties may say more. */
const MESSAGE_MAX = 1000;
const FIELD_MAX = 2000;
const NAME_MAX = 300;

/* ── The shape of what is written ───────────────────────────────────────── */

export interface SarifMessage { text: string }
export interface SarifRule {
  id: string;
  name: string;
  shortDescription: SarifMessage;
  fullDescription: SarifMessage;
  help: SarifMessage;
  helpUri?: string;
  properties: { tags: string[] };
}
export interface SarifLogicalLocation { name: string; fullyQualifiedName?: string; kind: string }
export interface SarifLocation {
  physicalLocation?: {
    artifactLocation: { uri: string; uriBaseId?: string };
    region?: { startLine: number; endLine: number };
  };
  logicalLocations?: SarifLogicalLocation[];
}
export interface SarifSuppression { kind: "external"; status: "accepted"; justification: string }
export type SarifLevel = "error" | "warning" | "note";
export interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: SarifLevel;
  message: SarifMessage;
  locations: SarifLocation[];
  partialFingerprints?: Record<string, string>;
  suppressions?: SarifSuppression[];
  properties: Record<string, unknown>;
}
export interface SarifRun {
  tool: { driver: { name: string; version: string; semanticVersion: string; informationUri?: string; rules: SarifRule[] } };
  automationDetails?: { id: string };
  results: SarifResult[];
  properties: Record<string, unknown>;
}
export interface SarifLog { version: typeof SARIF_VERSION; runs: SarifRun[] }

export interface SarifOptions {
  /** The version written as the tool's. Defaults to this program's. */
  version?: string;
  /** Where the tool is described. Written only when it is an https address; defaults to the project's own (src/shared/identity.ts), which is empty until the owner sets one. */
  informationUri?: string;
}

/* ── Small helpers ──────────────────────────────────────────────────────── */

/** Controls other than a tab and a line break: nothing a person reads needs them, and a viewer may choke on them. */
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Cuts a text to `max` characters (the last is an ellipsis) without splitting a surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

/**
 * One line: credentials masked, controls dropped, whitespace made single, cut at `max`. Masking comes first so that a cut cannot leave
 * half a token. `scrub` is what a finding's text passes through (`scrubber` in src/core/sarif-redaction.ts: what that finding's own
 * evidence quotes, and then the shapes of every credential); a text with no finding behind it passes the shapes alone.
 */
const line = (value: unknown, max = NAME_MAX, scrub: Redact = redactShareable): string =>
  typeof value === "string" ? clip(scrub(value.replace(CONTROLS, "")).replace(/\s+/g, " ").trim(), max) : "";

/** A paragraph: the same, with its line breaks kept. */
const paragraph = (value: unknown, max = FIELD_MAX, scrub: Redact = redactShareable): string =>
  typeof value === "string" ? clip(scrub(value.replace(/\r\n?/g, "\n").replace(CONTROLS, "")).trim(), max) : "";

/** A title and what follows it, as one message. The title is the first sentence, which is all GitHub shows when the room is short. */
function messageOf(title: string, rest: string, scrub: Redact): SarifMessage {
  const first = line(title, 200, scrub) || "Finding";
  const sentence = /[.!?]$/.test(first) ? first : `${first}.`;
  const more = line(rest, MESSAGE_MAX, scrub);
  return { text: clip(more ? `${sentence} ${more}` : sentence, MESSAGE_MAX) };
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const levelOf = (severity: unknown): SeverityLevel => (isSeverityLevel(severity) ? severity : "low");

/** SARIF's three levels. Critical and high are both errors; the finding's own rating stays in its properties. */
const LEVEL: Record<SeverityLevel, SarifLevel> = { critical: "error", high: "error", medium: "warning", low: "note" };
/**
 * GitHub's scale (0 to 10): above 9 is critical, 7 to 8.9 high, 4 to 6.9 medium, under 4 low. It reads this from a rule,
 * and one rule here (a CWE) holds findings of every rating, so it is written on each result and not on the rule.
 */
const SECURITY_SEVERITY: Record<SeverityLevel, string> = { critical: "9.5", high: "8.0", medium: "5.5", low: "2.0" };

/** A finding is reported when the review confirmed it. */
export const isConfirmed = (finding: { validation: string }): boolean => finding.validation === "validated";

/* ── Where a finding is ─────────────────────────────────────────────────── */

/**
 * A file of the project as a relative address: forward slashes, no leading "./" or "/", no "." or ".." step, and every step
 * percent-encoded, so that a space, a "#" or a letter outside ASCII cannot change what the address means.
 */
export function artifactUri(file: string): string {
  const steps = String(file ?? "").replace(/\\/g, "/").split("/").filter(step => step !== "" && step !== "." && step !== "..");
  return steps.map(step => { try { return encodeURIComponent(step); } catch { return "_"; } }).join("/") || "unknown";
}

/**
 * The route of a path as a person reads it: percent-escapes decoded, credentials masked, and the path parameters left out. A path
 * parameter ("/orders/2;jsessionid=...") is where a session id travels, and it does not say which route this is. The address, both
 * names of a logical location and the endpoint property are all made from this one route, so none of them can keep what another leaves out.
 */
function routeOf(path: string, scrub: Redact = redactShareable): string {
  let raw = path;
  try { raw = decodeURIComponent(path); } catch { /* not valid percent-encoding: keep it as it was written */ }
  return scrub(raw.split("/").map(step => step.split(";")[0]).join("/"));
}

/** A path of a web address, written so that nothing in it can start a query, a fragment or another host. */
function uriPath(path: string, scrub: Redact = redactShareable): string {
  try { return encodeURI(routeOf(path, scrub)).replace(/\?/g, "%3F").replace(/#/g, "%23"); } catch { return "/"; }
}

/**
 * A web address, or a path, in a text: it starts at a slash that no word comes before (so "read/write" and "1/2" are not one) and runs to
 * a space or a quote. A bracket belongs to it in two places only: the mask that a value was given before it got here (`https://[redacted]@host`)
 * and the host of an IPv6 address.
 */
const ADDRESS = /(?<![\w/])(?:https?:\/\/|\/)(?:\[redacted\]|\[[0-9A-Fa-f:.]+\]|[^\s`'")\]>[])*/gi;

/**
 * A text that holds web addresses or paths (an endpoint as the tester wrote it), with each of them cut to its route: no credentials in
 * front of the host, no path parameter, no query and no fragment, whether the address stands alone or after a method. What is not an
 * address is left as it was written.
 */
function cutAddresses(text: unknown): string {
  if (typeof text !== "string") return "";
  return text.replace(ADDRESS, address => {
    const plain = address.replace(/%3b/gi, ";").replace(/^(https?:\/\/)[^/]*@/i, "$1");
    const end = plain.search(/[?#]/);
    return (end === -1 ? plain : plain.slice(0, end)).replace(/;[^/]*/g, "");
  });
}

function httpUrl(text: string, base?: URL): URL | undefined {
  try {
    const url = new URL(text, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch { return undefined; }
}

const REQUEST = /(?<![A-Za-z])(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)[ \t]+(\S+)/i;

/**
 * Where a pentest finding is, from its endpoint ("GET /api/orders/{id}", "POST https://shop.example.com/login"): the request's
 * method and route as a logical location, and its address, without the credentials, the path parameter, the query or the fragment
 * that a link may carry, as the place of the result. An endpoint that names no request is kept as written (its addresses cut to
 * their routes), and its address is the target's.
 */
function endpointLocation(endpoint: string, targetUrl: string, scrub: Redact): SarifLocation {
  const target = httpUrl(targetUrl);
  const request = REQUEST.exec(endpoint);
  const asked = request ? httpUrl(request[2]!.replace(/[`'"),.;:>]+$/, ""), target) : undefined;
  const location: SarifLocation = {};
  if (request && asked) {
    const method = request[1]!.toUpperCase();
    const route = routeOf(asked.pathname, scrub);
    location.physicalLocation = { artifactLocation: { uri: `${asked.origin}${uriPath(asked.pathname, scrub)}` } };
    location.logicalLocations = [{ name: line(`${method} ${route}`, NAME_MAX, scrub), fullyQualifiedName: line(`${method} ${asked.origin}${route}`, NAME_MAX, scrub), kind: "resource" }];
    return location;
  }
  if (target) location.physicalLocation = { artifactLocation: { uri: `${target.origin}${uriPath(target.pathname, scrub)}` } };
  location.logicalLocations = [{ name: line(cutAddresses(endpoint), NAME_MAX, scrub) || "unknown endpoint", kind: "resource" }];
  return location;
}

/** An address with neither credentials nor query nor fragment: what a log may say of the target. */
function cleanAddress(text: string): string {
  const url = httpUrl(text);
  return url ? `${url.origin}${uriPath(url.pathname)}` : "";
}

/* ── Rules ──────────────────────────────────────────────────────────────── */

interface RuleSpec { id: string; name: string; short: string; full: string; helpUri?: string; tags: string[] }

const BASIS: Record<"code" | "pentest", string> = {
  code: "OmniWarrant read the source code and never ran it. A proof of concept, when one was written, is text for a person to read: it has not been run.",
  pentest: "OmniWarrant tested the running application that its owner authorized to be tested. Each result says how far its proof went.",
};

const pascal = (text: string): string => clip(text.split(/[^A-Za-z0-9]+/).filter(Boolean).map(word => word[0]!.toUpperCase() + word.slice(1)).join(""), 100) || "Weakness";
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

/**
 * The rule a finding is filed under: its CWE, named and linked from the embedded catalogue and never from the finding's own
 * text. A finding with no usable CWE is filed under its class of weakness when it has one (a pentest's), and as unclassified
 * otherwise. The number a model gave that is not a CWE stays in the result's properties.
 */
function ruleSpec(info: CweInfo, vulnerabilityClass: string, source: "code" | "pentest"): RuleSpec {
  const basis = BASIS[source];
  const number = /^CWE-(\d+)$/.exec(info.id)?.[1];
  if (number && info.id !== "CWE-0" && (info.status === "known" || info.status === "listed")) {
    const label = info.name ? `${info.id}: ${info.name}` : info.id;
    return {
      id: info.id, name: pascal(info.name ?? info.id), short: label, full: `${label}. ${basis}`, ...(info.url ? { helpUri: info.url } : {}),
      tags: ["security", `external/cwe/cwe-${number.padStart(3, "0")}`],
    };
  }
  const named = slug(line(vulnerabilityClass, 100));
  if (named) return { id: `class/${named}`, name: pascal(named), short: `Weakness class: ${named}`, full: `Weakness class ${named}, with no usable CWE number. ${basis}`, tags: ["security"] };
  return { id: "unclassified", name: "Unclassified", short: "A weakness with no usable CWE number", full: `The finding gave no CWE number, or one that is not a CWE. ${basis}`, tags: ["security"] };
}

/** The CWE a finding is filed under: a real one, or CWE-0. A number that is not a CWE is only ever written as the one that was claimed. */
const realCwe = (info: CweInfo): string => (info.status === "known" || info.status === "listed" ? info.id : "CWE-0");

const sarifRule = (spec: RuleSpec): SarifRule => ({
  id: spec.id, name: spec.name, shortDescription: { text: spec.short }, fullDescription: { text: spec.full },
  help: { text: `${spec.full} Each result's message and properties say what was found, where, and how to fix it.${spec.helpUri ? ` Reference: ${spec.helpUri}` : ""}` },
  ...(spec.helpUri ? { helpUri: spec.helpUri } : {}), properties: { tags: spec.tags },
});

/* ── Results ────────────────────────────────────────────────────────────── */

interface Draft {
  rule: RuleSpec;
  /** Position in severityLevels: the most severe first. */
  rank: number;
  /** Where it is, to order findings of one rating. */
  where: string;
  id: string;
  result: Omit<SarifResult, "ruleId" | "ruleIndex">;
}

/** What a person's decision about a finding becomes: SARIF's suppression, which says that a result is closed and why. */
function suppressionsOf(finding: { status: string; reason?: string }, scrub: Redact): { suppressions?: SarifSuppression[] } {
  if (!isClosedStatus(finding.status)) return {};
  const reason = line(finding.reason, 500, scrub);
  return { suppressions: [{ kind: "external", status: "accepted", justification: `${statusLabel(finding.status)} in OmniWarrant${reason ? `: ${reason}` : ""}` }] };
}

/** The identity of a code finding across scans: the same inputs as the finding's own id (src/harnesses/code-scanning/scanner.ts::fingerprint), in full. */
const codeFingerprint = (finding: FindingRecord): string =>
  createHash("sha256").update(`${finding.file}\0${finding.cwe}\0${String(finding.evidence ?? "").replace(/\s+/g, " ").trim()}`).digest("hex").slice(0, 32);

function codeDraft(finding: FindingRecord): Draft {
  const level = levelOf(finding.severity);
  const info = cweInfo(finding.cwe, finding.cweClaimed);
  const uri = artifactUri(finding.file);
  const start = Number.isInteger(finding.line) && finding.line > 0 ? finding.line : 1;
  const end = Number.isInteger(finding.endLine) && finding.endLine >= start ? finding.endLine : start;
  const poc = finding.poc;
  const notRun = poc?.status === "written" ? { note: "Written from the source by a model. OmniWarrant reads code and never runs it." } : {};
  // The model's words quote what they describe. Whatever this finding's evidence holds that a description could bring back (its lines,
  // the secrets it gives to names that say so) is taken out of every text below, and a finding about a secret keeps its title alone.
  const secret = holdsSecrets({ cwe: finding.cwe, cweClaimed: finding.cweClaimed, title: finding.title });
  const scrub = scrubber(quotedBy([finding.evidence, finding.dataFlow, finding.poc?.script], { strict: secret, lines: [finding.evidence] }));
  return {
    rule: ruleSpec(info, "", "code"), rank: severityLevels.indexOf(level), where: `${uri}\0${String(start).padStart(9, "0")}`, id: finding.id,
    result: {
      level: LEVEL[level], message: messageOf(finding.title, secret ? "" : finding.summary, scrub),
      locations: [{ physicalLocation: { artifactLocation: { uri, uriBaseId: SOURCE_ROOT }, region: { startLine: start, endLine: end } } }],
      partialFingerprints: { [FINGERPRINT_NAME]: codeFingerprint(finding) },
      ...suppressionsOf(finding, scrub),
      properties: {
        "security-severity": SECURITY_SEVERITY[level], severity: level,
        ...(finding.originalSeverity ? { originalSeverity: finding.originalSeverity } : {}),
        cwe: realCwe(info), ...(info.claimed ? { cweClaimed: info.claimed } : {}),
        validation: finding.validation, triageStatus: finding.status,
        ...(finding.disclosure && finding.disclosure !== "none" ? { disclosure: finding.disclosure } : {}),
        proofBasis: proofBasisOf(finding),
        // Said in words as well as in a flag: a viewer that shows only the properties must not read a written script as a run one.
        proofOfConcept: { status: poc?.status ?? "none", ...(poc?.language ? { language: poc.language } : {}), executed: false, ...notRun },
        // The data flow is not here: it is the field of a finding that holds the most code (the sink and the source, as the model quotes them).
        impact: paragraph(finding.impact, FIELD_MAX, scrub), remediation: paragraph(finding.remediation, FIELD_MAX, scrub),
        scanId: finding.scanId, findingId: finding.id,
      },
    },
  };
}

const FINGERPRINT = /^fp\d+-[0-9a-f]{32}$/;

function pentestDraft(finding: PentestFindingRecord): Draft {
  const level = levelOf(finding.severity);
  const info = cweInfo(finding.cwe, finding.cwe_claimed);
  const poc = finding.poc;
  const proven = proofLevelOf(finding);
  const basis = proofBasisOf(finding);
  // The tester's words quote the traffic they describe: what the requests, the responses and the scripts of this finding give to names
  // that say they are secrets is taken out of every text below, and a finding about a secret keeps its title alone.
  const secret = holdsSecrets({ cwe: finding.cwe, cweClaimed: finding.cwe_claimed, title: finding.title });
  const scrub = scrubber(quotedBy([finding.request_evidence, finding.response_evidence, finding.validator_evidence, finding.steps, poc?.script, poc?.output, poc?.control_output], { strict: secret }));
  // The endpoint as the file says it, everywhere: addresses cut to their routes, so that the name, the property and the order agree with the address.
  const endpoint = line(cutAddresses(finding.endpoint), NAME_MAX, scrub);
  return {
    rule: ruleSpec(info, finding.vulnerability_class, "pentest"), rank: severityLevels.indexOf(level), where: endpoint, id: finding.id,
    result: {
      level: LEVEL[level], message: messageOf(finding.title, secret ? "" : finding.impact, scrub),
      locations: [endpointLocation(finding.endpoint, finding.targetUrl, scrub)],
      ...(typeof finding.fingerprint === "string" && FINGERPRINT.test(finding.fingerprint) ? { partialFingerprints: { [FINGERPRINT_NAME]: finding.fingerprint } } : {}),
      ...suppressionsOf(finding, scrub),
      properties: {
        "security-severity": SECURITY_SEVERITY[level], severity: level,
        ...(finding.originalSeverity ? { originalSeverity: finding.originalSeverity } : {}),
        cwe: realCwe(info), ...(info.claimed ? { cweClaimed: info.claimed } : {}),
        ...(line(finding.vulnerability_class, 100, scrub) ? { vulnerabilityClass: line(finding.vulnerability_class, 100, scrub) } : {}),
        validation: finding.validation, confidence: line(finding.confidence, 20, scrub), triageStatus: finding.status,
        ...(finding.disclosure && finding.disclosure !== "none" ? { disclosure: finding.disclosure } : {}),
        ...(basis ? { proofBasis: basis } : {}), ...(proven ? { proofLevel: proven } : {}),
        // What the harness's own runs of the proof of concept saw, as the engine recorded it. The script and its output stay out.
        ...(poc ? { proofOfConcept: { status: line(poc.status, 40), ...(poc.attack_result ? { attackResult: line(poc.attack_result, 40) } : {}), ...(poc.control_result ? { controlResult: line(poc.control_result, 40) } : {}) } } : {}),
        endpoint, ...(finding.host ? { host: line(finding.host, 253, scrub) } : {}), target: cleanAddress(finding.targetUrl),
        impact: paragraph(finding.impact, FIELD_MAX, scrub), remediation: paragraph(finding.remediation, FIELD_MAX, scrub),
        engagementId: finding.engagementId, runId: finding.runId, findingId: finding.id,
      },
    },
  };
}

/* ── Runs and the log ───────────────────────────────────────────────────── */

function informationUriOf(options: SarifOptions): string | undefined {
  const address = options.informationUri ?? DOCS_URL ?? SOURCE_URL;
  return address?.startsWith("https://") ? address : undefined;
}

/** A run from its drafts: results in a fixed order (the most severe first), the rules that they use, and a fingerprint that is unique in the run. */
function runFrom(drafts: readonly Draft[], properties: Record<string, unknown>, options: SarifOptions): SarifRun {
  const ordered = [...drafts].sort((a, b) => a.rank - b.rank || compare(a.where, b.where) || compare(a.id, b.id));
  const rules: SarifRule[] = [], index = new Map<string, number>(), seen = new Map<string, number>();
  const results = ordered.map(({ rule, result }): SarifResult => {
    let at = index.get(rule.id);
    if (at === undefined) { at = rules.length; index.set(rule.id, at); rules.push(sarifRule(rule)); }
    // Two findings with the same fingerprint (the same lines quoted twice) are told apart, as GitHub's own fingerprint does.
    const print = result.partialFingerprints?.[FINGERPRINT_NAME];
    let partialFingerprints = result.partialFingerprints;
    if (print !== undefined) {
      const count = (seen.get(print) ?? 0) + 1;
      seen.set(print, count);
      if (count > 1) partialFingerprints = { ...partialFingerprints, [FINGERPRINT_NAME]: `${print}:${count}` };
    }
    return { ruleId: rule.id, ruleIndex: at, ...result, ...(partialFingerprints ? { partialFingerprints } : {}) };
  });
  const uri = informationUriOf(options);
  return {
    tool: { driver: {
      name: TOOL_NAME, version: options.version ?? appVersion, semanticVersion: options.version ?? appVersion,
      ...(uri ? { informationUri: uri } : {}), rules,
    } },
    results, properties,
  };
}

/** The findings split by the analysis that made them, in a fixed order. A log of several runs names each, so that a consumer can tell them apart. */
function grouped<T>(findings: readonly T[], key: (finding: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const finding of findings) {
    const name = key(finding), group = groups.get(name);
    if (group) group.push(finding); else groups.set(name, [finding]);
  }
  return [...groups.keys()].sort(compare).map(name => groups.get(name)!);
}

function logOf(runs: SarifRun[], names: string[]): SarifLog {
  if (runs.length > 1) runs.forEach((run, position) => { run.automationDetails = { id: `omniwarrant/${slug(names[position]!) || "run"}/` }; });
  // The whole log passes the credential patterns once more: whatever a field holds, no credential shape is left in the file.
  return redactStrings<SarifLog>({ version: SARIF_VERSION, runs }, redactShareable);
}

/**
 * The SARIF log of code scan findings (the records `omniwarrant findings` lists). One run for each scan; only confirmed findings
 * become results. With no findings at all the log still holds one empty run: GitHub closes the alerts that a new upload no
 * longer has, and it can only do that with a file that says there is nothing.
 */
export function codeFindingsSarif(findings: readonly FindingRecord[], options: SarifOptions = {}): SarifLog {
  const scans = grouped(findings, finding => finding.scanId);
  if (!scans.length) return logOf([runFrom([], { kind: "code-scan", results: 0, notConfirmed: 0 }, options)], []);
  const runs = scans.map(scan => runFrom(scan.filter(isConfirmed).map(codeDraft), {
    kind: "code-scan", project: line(scan[0]!.project, 200), scanId: scan[0]!.scanId,
    results: scan.filter(isConfirmed).length, notConfirmed: scan.filter(finding => !isConfirmed(finding)).length,
  }, options));
  return logOf(runs, scans.map(scan => `${scan[0]!.project}/${scan[0]!.scanId}`));
}

/** The SARIF log of a pentest's findings (the records a run's findings route returns, credentials already masked). One run for each pentest run. */
export function pentestFindingsSarif(findings: readonly PentestFindingRecord[], options: SarifOptions = {}): SarifLog {
  const runs = grouped(findings, finding => `${finding.engagementId}:${finding.runId}`);
  if (!runs.length) return logOf([runFrom([], { kind: "pentest", results: 0, notConfirmed: 0 }, options)], []);
  return logOf(runs.map(run => runFrom(run.filter(isConfirmed).map(pentestDraft), {
    kind: "pentest", engagementId: run[0]!.engagementId, engagement: line(run[0]!.engagementName, 120), runId: run[0]!.runId,
    target: cleanAddress(run[0]!.targetUrl), results: run.filter(isConfirmed).length, notConfirmed: run.filter(finding => !isConfirmed(finding)).length,
  }, options)), runs.map(run => `${run[0]!.engagementName}/${run[0]!.runId}`));
}

/** The log as the file holds it: indented, with a line break at the end. */
export const sarifText = (log: SarifLog): string => `${JSON.stringify(log, null, 2)}\n`;
