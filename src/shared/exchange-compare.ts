/*
 * Two recorded exchanges set side by side, by calculation and with no verdict (the engine's identity_diff.py, written again here).
 *
 * The engine stores, in each exchange's manifest, whose request it was (a label, and one of anonymous, account or unknown), a keyed
 * fingerprint of each credential header, and a signature: keyed digests of the request and of the response body, with a digest for
 * each field of a JSON body down to a depth. Nothing in them is a credential or a value, and the key is not stored. This reads two
 * such manifests and says what is the same and what differs. It sends no request, asks no model and never says that a request was
 * or was not allowed: two answers that are the same do not show a flaw (a public page is the same for everyone), and two that
 * differ do not show that access control works. Different credentials do not prove different people.
 *
 * engine/tests/compare_cases.json holds the cases that this and the engine's module both run, field for field. Change one side
 * and that file, and the other side follows.
 */

import { fill, msg, say } from "./i18n-mark";

export const IDENTITY_KINDS = ["anonymous", "account", "unknown"] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];

const VERSION = 1;
const MAX_NODES = 160;
const HEADERS_CAP = 60;
const FIELD_LIMIT = 20;
const NAME_CAP = 128;
const SESSION_STATUSES = [401, 419, 440];
const NODE = /^([oas])(\d{0,9}):([0-9a-f]{8})$/;
const CONTROL = /[\x00-\x1f\x7f]/g;
/** Why a body is not whole, in the words a limitation uses. */
const REASONS: Record<string, string> = {
  cut: msg("the capture kept only the start of it"),
  undecodable: msg("its compression could not be decoded"),
  oversize: msg("it is longer than what is kept after decoding"),
};
/**
 * What limits a comparison, said of the first or of the second exchange. Each is a whole sentence, built in English here and found again
 * by the dashboard (tServer).
 */
const LIMITS = {
  first: {
    session: msg("first: HTTP {status} can mean that the session had expired or was missing"),
    unsigned: msg("first: this exchange was stored without what a comparison needs, so only its status is compared"),
    partial: msg("first: the response body is not whole ({reasons}), so the bodies are not compared"),
    stream: msg("first: a stream or an upgraded connection, whose body is not the whole response, so the bodies are not compared"),
    login: msg("first: the response redirects to what looks like a login page, so the session may have expired or been missing"),
  },
  second: {
    session: msg("second: HTTP {status} can mean that the session had expired or was missing"),
    unsigned: msg("second: this exchange was stored without what a comparison needs, so only its status is compared"),
    partial: msg("second: the response body is not whole ({reasons}), so the bodies are not compared"),
    stream: msg("second: a stream or an upgraded connection, whose body is not the whole response, so the bodies are not compared"),
    login: msg("second: the response redirects to what looks like a login page, so the session may have expired or been missing"),
  },
};
/** What a request differs in, as the comparison names it. */
export const REQUEST_PARTS = ["method", "address", "headers", "body", "incomplete"] as const;
export type RequestPart = (typeof REQUEST_PARTS)[number];

export type CredentialsComparison = "same" | "different" | "not_observed" | "not_comparable";

export interface ComparedSide {
  id: string;
  status: number;
  /** The label of the account, or "Anonymous" or "Unknown". */
  identity: string;
  identity_kind: IdentityKind;
}

export interface ExchangeComparison {
  first: ComparedSide;
  second: ComparedSide;
  request: {
    /** Method, address, headers other than credentials and body are the same, and the capture of both is whole. Null when it cannot be told. */
    same: boolean | null;
    differs_in: RequestPart[];
    /** The names, never the values, of the headers that differ. */
    headers: string[];
  };
  credentials: CredentialsComparison;
  /** Whether the response bodies are the same once JSON is normalized. Null when it cannot be told. */
  body_equal: boolean | null;
  /** At most twenty names of the fields that differ, never their values. */
  changed_fields: string[];
  fields_truncated: boolean;
  limitations: string[];
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const text = (value: unknown, limit = 120) => (typeof value === "string" ? value.replace(CONTROL, "").slice(0, limit) : "");

interface Response {
  kind: "json" | "text" | "binary" | "empty";
  digest: string;
  complete: boolean;
  reasons: string[];
  redirect: "login" | "";
  stream: boolean;
  nodes: Map<string, string>;
  unlisted: Set<string>;
}
interface Request { target: string; body: string; complete: boolean; headers: Map<string, string> }
interface Signature { key: string; request: Request; response: Response }

function readNodes(value: unknown): Map<string, string> {
  const nodes = new Map<string, string>();
  if (!value || typeof value !== "object" || Array.isArray(value)) return nodes;
  for (const [key, item] of Object.entries(value as Json).slice(0, MAX_NODES + 40)) if (typeof item === "string" && NODE.test(item)) nodes.set(key, item);
  return nodes;
}

/** The signature of a manifest read defensively (it is a file on disk), or undefined when it holds none this version can read. */
function readSignature(value: unknown): Signature | undefined {
  const sig = record(value);
  if (sig.version !== VERSION || typeof sig.key !== "string") return undefined;
  if (!sig.request || typeof sig.request !== "object" || Array.isArray(sig.request) || !sig.response || typeof sig.response !== "object" || Array.isArray(sig.response)) return undefined;
  const request = record(sig.request), response = record(sig.response);
  const headers = new Map<string, string>();
  for (const [name, digest] of Object.entries(record(request.headers)).slice(0, HEADERS_CAP)) headers.set(name, text(digest, 20));
  const kind = response.kind;
  return {
    key: sig.key.slice(0, 20),
    request: { target: text(request.target, 40), body: text(request.body, 40), complete: request.complete === true && (request.headers_complete === undefined || request.headers_complete === true), headers },
    response: {
      kind: kind === "json" || kind === "text" || kind === "binary" || kind === "empty" ? kind : "binary",
      digest: text(response.digest, 40), complete: response.complete === true,
      reasons: Array.isArray(response.reasons) ? response.reasons.filter((item): item is string => typeof item === "string" && item in REASONS) : [],
      redirect: response.redirect === "login" ? "login" : "", stream: response.stream === true,
      nodes: readNodes(response.nodes),
      unlisted: new Set(Array.isArray(response.unlisted) ? response.unlisted.filter((item): item is string => typeof item === "string").slice(0, MAX_NODES) : []),
    },
  };
}

function readCredentials(value: unknown): Map<string, string> {
  const found = new Map<string, string>();
  for (const item of Array.isArray(value) ? value.slice(0, 20) : []) {
    const entry = record(item);
    if (typeof entry.header === "string" && typeof entry.fingerprint === "string") found.set(entry.header.slice(0, 40), entry.fingerprint.slice(0, 40));
  }
  return found;
}

/** The kind of identity a manifest names; for one written before the kind was kept, as far as its label says. */
export function identityKindOf(manifest: { identity?: unknown; identity_kind?: unknown }): IdentityKind {
  if ((IDENTITY_KINDS as readonly unknown[]).includes(manifest.identity_kind)) return manifest.identity_kind as IdentityKind;
  const label = text(manifest.identity);
  if (label === "" || label.toLowerCase() === "anonymous") return "anonymous";
  return ["Bearer", "Basic", "Cookie", "API key", "Authorization"].includes(label) ? "unknown" : "account";
}

interface Side extends ComparedSide { method: string; credentials: Map<string, string>; signature?: Signature }

function readSide(value: unknown): Side {
  const manifest = record(value);
  const status = manifest.status;
  const identity = text(manifest.identity);
  return {
    id: text(manifest.id, 20), method: text(manifest.method, 16).toUpperCase(),
    status: typeof status === "number" && Number.isInteger(status) && status >= 0 && status <= 999 ? status : 0,
    identity: identity || "Anonymous", identity_kind: identityKindOf(manifest),
    credentials: readCredentials(manifest.credentials), signature: readSignature(manifest.compare),
  };
}

const summary = (side: Side): ComparedSide => ({ id: side.id, status: side.status, identity: side.identity, identity_kind: side.identity_kind });

// ---------------------------------------------------------------------------------------------------------------- the fields

/** The path of a node's parent: "a.b.c" and "a.b[2]" belong to "a.b", a top-level name to the root (""). */
function parentOf(path: string): string {
  const match = /(\.[^.[]*|\[\d+\])$/.exec(path);
  return match ? path.slice(0, match.index) : "";
}

const below = (path: string, ancestor: string) => path !== ancestor && (!ancestor || path.startsWith(`${ancestor}.`) || path.startsWith(`${ancestor}[`));

function lengthOf(node: string | undefined): number | undefined {
  const match = node ? NODE.exec(node) : null;
  return match && match[1] === "a" && match[2] ? Number(match[2]) : undefined;
}

/** The names of the fields of two JSON bodies that differ, from their nodes (see the engine's changed_fields), and whether the list may not be the whole of it. */
export function changedFields(first: Response, second: Response): { names: string[]; truncated: boolean } {
  const na = first.nodes, nb = second.nodes, ua = first.unlisted, ub = second.unlisted;
  const names = new Set([...na.keys(), ...nb.keys()]);
  names.delete("");
  const both = new Set([...names].filter(path => na.has(path) && nb.has(path)));
  const differing = new Set([...both].filter(path => na.get(path) !== nb.get(path)));
  if (na.get("") !== nb.get("")) differing.add("");
  const retyped = new Set([...differing].filter(path => (na.get(path) ?? "x")[0] !== (nb.get(path) ?? "x")[0]));
  const underRetyped = (path: string) => [...retyped].some(kept => below(path, kept));
  const gone = new Set([...differing].filter(underRetyped));
  // A path only one side lists says something when the other side lists its parent, and lists all of its members.
  const lonely = new Set([...names].filter(path => {
    if (both.has(path)) return false;
    const inFirst = na.has(path), parent = parentOf(path), other = inFirst ? nb : na, otherUnlisted = inFirst ? ub : ua;
    return other.has(parent) && !otherUnlisted.has(parent) && !underRetyped(path);
  }));
  const lengthy = new Set([...both, ""].filter(path => {
    const a = na.get(path), b = nb.get(path);
    return a !== undefined && b !== undefined && a[0] === "a" && b[0] === "a" && lengthOf(a) !== lengthOf(b);
  }));
  const reported = new Set([...lengthy].map(path => (path ? `${path}.length` : "length")));
  for (const path of lonely) {
    // The members of an array past the shorter one's end are what its length says.
    if (!(lengthy.has(parentOf(path)) && path.endsWith("]"))) reported.add(path);
  }
  const live = [...differing].filter(path => !gone.has(path));
  for (const path of live) {
    if (lengthy.has(path)) continue;
    if (retyped.has(path) || ![...live, ...lonely].some(other => below(other, path))) reported.add(path);
  }
  const shown = [...reported].map(name => name || "$").sort();
  const truncated = shown.length > FIELD_LIMIT || shown.some(name => name.length > NAME_CAP) || ua.size > 0 || ub.size > 0;
  return { names: shown.slice(0, FIELD_LIMIT).map(name => name.slice(0, NAME_CAP)), truncated };
}

// ------------------------------------------------------------------------------------------------------------ the comparison

/** The two exchanges set side by side. Takes the manifests the engine stored; sends nothing and gives no verdict. */
export function compareManifests(firstManifest: unknown, secondManifest: unknown): ExchangeComparison {
  const a = readSide(firstManifest), b = readSide(secondManifest);
  const limitations: string[] = [];
  const result: ExchangeComparison = {
    first: summary(a), second: summary(b), request: { same: null, differs_in: [], headers: [] }, credentials: "not_comparable",
    body_equal: null, changed_fields: [], fields_truncated: false, limitations,
  };
  const sides = [["first", a], ["second", b]] as const;
  for (const [which, side] of sides) {
    if (SESSION_STATUSES.includes(side.status)) limitations.push(fill(LIMITS[which].session, { status: side.status }));
  }
  const missing = sides.filter(([, side]) => !side.signature).map(([which]) => which);
  for (const which of missing) limitations.push(LIMITS[which].unsigned);
  if (missing.length) return result;
  const sa = a.signature!, sb = b.signature!;
  if (sa.key !== sb.key) {
    limitations.push(msg("the two exchanges were fingerprinted with different keys (they come from different parts of a resumed run), so only their statuses are compared"));
    return result;
  }

  const differs: RequestPart[] = [];
  if (a.method !== b.method) differs.push("method");
  if (sa.request.target !== sb.request.target) differs.push("address");
  const headers = [...new Set([...sa.request.headers.keys(), ...sb.request.headers.keys()])].filter(name => sa.request.headers.get(name) !== sb.request.headers.get(name)).sort();
  if (headers.length) differs.push("headers");
  if (sa.request.body !== sb.request.body) differs.push("body");
  if (!(sa.request.complete && sb.request.complete)) differs.push("incomplete");
  result.request = { same: differs.length === 0, differs_in: differs, headers: headers.slice(0, 20) };
  if (differs.length) limitations.push(msg("the requests are not the same (method, address, headers other than credentials, or body differ, or one is incomplete): they may be different operations or resources"));

  const same = a.credentials.size === b.credentials.size && [...a.credentials].every(([header, print]) => b.credentials.get(header) === print);
  result.credentials = same ? (a.credentials.size === 0 ? "not_observed" : "same") : "different";

  const xa = sa.response, xb = sb.response;
  for (const [which, side] of [["first", xa], ["second", xb]] as const) {
    if (!side.complete) limitations.push(fill(LIMITS[which].partial, { reasons: side.reasons.map(item => REASONS[item]).join("; ") || REASONS.cut! }));
    if (side.stream) limitations.push(LIMITS[which].stream);
    if (side.redirect === "login") limitations.push(LIMITS[which].login);
  }
  if ([xa, xb].every(side => side.complete && !side.stream)) {
    const equal = xa.kind === xb.kind && xa.digest === xb.digest;
    result.body_equal = equal;
    if (!equal && xa.kind === "json" && xb.kind === "json") {
      const { names, truncated } = changedFields(xa, xb);
      result.changed_fields = names;
      result.fields_truncated = truncated;
      if (!names.length) limitations.push(msg("the bodies differ but no field could be named: the lists of fields are limited"));
    } else if (!equal) {
      limitations.push(msg("the bodies are not both JSON, so the fields that differ cannot be named"));
    }
  }
  return result;
}

// ------------------------------------------------------------------------------------------------------------ for a screen

/** What a screen says of each part of a request that differs. */
export const PART_TEXT: Record<RequestPart, string> = {
  method: msg("the method"), address: msg("the address"), headers: msg("the headers"), body: msg("the body"), incomplete: msg("a capture that is not whole"),
};

/** What a screen says of the credentials of the two requests. */
export const CREDENTIALS_TEXT: Record<CredentialsComparison, string> = {
  same: msg("Both carried the same credentials"),
  different: msg("They carried different credentials"),
  not_observed: msg("Neither carried a credential"),
  not_comparable: msg("Their credentials cannot be compared"),
};

/** The note every comparison carries, whatever it found. It is not a verdict and it says so. */
export const COMPARISON_NOTE = msg(
  "This sets two recorded exchanges side by side. It is not a verdict: answers that are the same do not show a flaw (a public page is the same for everyone), answers that differ do not show that access control works, and different credentials do not prove different people. Check who owns the data and what each account may do.",
);

/** The label a list shows for an identity, with what its kind means. */
export function identityText(identity: string, kind: IdentityKind): string {
  if (kind === "anonymous") return say("Anonymous");
  if (kind === "unknown") return say("Unknown");
  return identity || say("Unknown");
}

/** What the tooltip of an identity says about how it was told. */
export const IDENTITY_MEANING: Record<IdentityKind, string> = {
  anonymous: msg("The request carried no Authorization, Cookie, X-API-Key or X-Auth-Token header, no header the engagement names and no credential in its address, apart from the headers the owner asked every request to carry, which say nothing of whose it is."),
  account: msg("The request carried a credential of the engagement, or the session that logging in as this account returned."),
  unknown: msg("The request carried a credential that no account of the engagement owns, so whose it was is not known."),
};
