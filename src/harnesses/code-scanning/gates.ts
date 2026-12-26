import { codeOnly } from "./comments";
import { gateNames, MAX_CITATIONS, MAX_DEFENSES, type AgentTask, type Citation, type Defense, type GateName, type Recon, type ReviewAnswer, type VerdictSummary } from "./types";

/**
 * What the reviewers of a scan are asked, and what the harness checks afterwards: a catalogue of the
 * defenses many routes share, three gates a candidate must pass, and the rule that a rejection
 * points at code. A reviewer's word is never the only evidence for any of these.
 */
type Verdict = NonNullable<AgentTask["verdict"]>;
type Files = ReadonlyMap<string, string>;

const GATE_TEXT: Record<GateName, string> = { reachable: "reachable", controlled: "attacker-controlled", capability: "new capability" };
/** The most lines one citation may span: a pointed citation, not a file. */
const MAX_CITED_LINES = 20;
/** Fewer characters than this identify nothing (`}` or `return`). */
const MIN_QUOTE = 8;
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const cleanPath = (path: string) => path.replace(/\\/g, "/").replace(/^\.\//, "");

/** Asked of the recon agent, after what it already does. */
export const DEFENSE_CATALOG_PROMPT = `Also record the shared defense catalogue: the middleware, authentication and authorization wrappers, request filters, input validators, sanitizers and output encoders, query-layer base classes and framework protections that many routes or sinks rely on. For each give a short name, its kind, the file and line where it is defined, what it covers (which routes, calls or sinks it runs on) and what it does not cover (the one output context an encoder is written for, the routes registered outside the wrapper). Record only code you have read: the file and line must exist. List at most ${MAX_DEFENSES}, the ones that would matter most when deciding whether a candidate is stopped. An empty list is valid when you found none.`;

/** Asked of the advocate, the skeptic and the judge. */
export const GATES_PROMPT = `Decide three gates from source you have read, each as pass, fail or unknown.
- reachable: production code can run this path. A registered route alone is not proof, and a guard in the handler's own source that limits it to development or tests removes it.
- controlled: the attacker can supply or influence what the weakness depends on: input they choose reaches the sink, or they can send the request, read the secret or predict the value it relies on. A value that only the server writes is not attacker-controlled unless every path that writes it is.
- capability: exploiting it gives the attacker something they lack: another user's data, a privilege, code execution or a state change beyond their rights.
Names and comments such as "internal only" or "sanitized downstream" satisfy no gate; only code you have read does. Return validated only when all three gates pass. Return rejected only when a gate fails and you can cite the code that makes it fail: add one entry to citations for each, with that gate, the file, the line range (at most ${MAX_CITED_LINES} lines) and the exact code at those lines, copied verbatim without line-number prefixes. No citation, no rejection: when you cannot point at the code, return uncertain. A rejection that rests on a defense must cite that defense and hold for every path to the sink, not only the one you traced. A citation that is only a comment or a line of documentation is dropped as if it were not there. Never cite a line that holds a secret value. An empty citations list is valid for validated and uncertain.`;

/** Appended for the judge: a rejection it is handed is a claim to check, not a result. */
export const JUDGE_CITATIONS_PROMPT = "If the skeptic or the advocate rejected with citations, read the cited lines yourself: a rejection stands only when that code really makes the gate fail on every path to the sink.";

/**
 * Review questions added to a source segment's guidance when it has the matching shape. They are
 * the three that a reviewer who reads one route at a time tends to skip.
 */
export const REVIEW_QUESTIONS = {
  wildcard: "Scoping values (tenant, account, owner, user): follow each one from where it is validated to every query, outbound call and message at this location, and check whether it is dropped, defaulted, substituted or replaced by a wildcard such as \"*\", \"~\", \"all\", -1 or an empty string on the way. Read every argument at the call site, not only the traced input: a scope that no longer constrains the call is an authorization bypass.",
  context: "A sanitizer or encoder protects only the context it was written for. For each value escaped, encoded or filtered here, name the context of the sink that finally receives it (HTML text, HTML attribute, URL, script block, CSS, SQL, shell command, file path) and check that the two match: an HTML escape guarding a URL or an attribute, or URL-encoding guarding SQL, protects nothing and is itself a defect.",
  callers: "For each dangerous sink here, find who calls it (search and graph_neighbors), then who calls those callers, until you reach entry points or run out. Every production path that reaches the sink is a path to review. Clear a sink only when all of its call sites are checked, and treat a value as server-controlled only when every code path that writes it is.",
} as const;
const SCOPING = /\b(tenant|organi[sz]ation|org_?id|account|workspace|owner|team_?id|customer|user_?id|scope)/;
const DATA_ACCESS = /(query|find|select|where|update|delete|insert|fetch|request|publish|send|lookup)/;
const ENCODING = /(sanitiz|escape|encod|purif|strip_?tags|htmlspecialchars|dompurify|bleach|xss)/;
const SINKS = /(\.query\s*\(|\.execute\s*\(|\bexec\w*\s*\(|spawn\s*\(|\beval\s*\(|fetch\s*\(|axios|\brequests?\.(get|post)|innerhtml|dangerouslysetinnerhtml|readfile|writefile|createreadstream|redirect\s*\(|render\w*\s*\()/;
/**
 * Questions for the kinds of flaw that a general review tends to miss (docs/coverage-gaps.md), each asked only where the
 * source has its shape. They ask the reviewer to read for something; none of them makes anything run.
 */
export const GAP_QUESTIONS: readonly { shape: RegExp; question: string }[] = [
  { shape: /\b\w*(balance|coupon|voucher|quantity|stock|credits?|redeem|invit|withdraw|transfer|refund)/, question: "Race conditions: look for check-then-write on money, stock, coupons, invitations or uniqueness with no lock, transaction, atomic update or unique constraint, so that two requests at once both pass the check." },
  { shape: /(openai|anthropic|chat\.completions|messages\.create|generatecontent|generatetext|langchain|system_?prompt)/, question: "Where a model is called: can untrusted text steer it, are its tool calls authorized as the signed-in user, can another user's data reach its context, and is its output escaped before it is shown or executed?" },
  { shape: /(\.csv\b|to_?csv|pdf|send_?mail|mailer|cron\b|enqueue|worker|background)/, question: "Stored values used here: find where they were written. A value accepted elsewhere can reach a query, command, template, e-mail, export or file path here (second order)." },
  { shape: /(headers\.host\b|headers\[.host.\]|headers\.get\(.host.\)|x-forwarded-host|http_host|request\.host\b|\.gethost\(|cache-control|s-maxage)/, question: "Check whether links (password reset, invitations, callbacks) or routing are built from the Host or X-Forwarded-Host header, and whether a cache can store a private or attacker-shaped response." },
  { shape: /(saml|oauth|openid|oidc|redirect_uri|id_token)/, question: "Single sign-on: redirect addresses matched exactly and never by prefix, state and nonce checked, token issuer and audience verified, no account linked on an unverified e-mail, and SAML signatures covering what is read." },
  { shape: /(\.filter\(\*\*|where:\s*req\.|deepmerge|lodash\.merge|_\.merge|__proto__|postmessage|addeventlistener\(.message)/, question: "Check whether request objects go whole into an ORM filter or a deep merge (field leaks, prototype pollution), and whether a message handler checks the sender's origin." },
  { shape: /(fetch\(|axios|requests\.(get|post)|http\.get|urlopen|curl_exec|resttemplate|httpclient)/, question: "An outbound request to an address a user can choose must refuse private, link-local and cloud metadata addresses after name resolution and after each redirect." },
  { shape: /(resource "aws_|metadata_options|security_group|\.tf$)/m, question: "Infrastructure code: instance metadata left reachable without a token (http_tokens not required), storage or network open to everyone, and over-broad roles." },
  { shape: /\.(c|cc|cpp|h|hpp)$/m, question: "Native code: bounds on copies and indexes, integer overflow in size computations, use after free and format strings on data an attacker controls." },
];

/** `source` is the segment's source, lowercased; the questions that apply to it, none when it has none of the shapes. */
export function extraReviewChecks(source: string): string[] {
  const checks: string[] = [];
  if (SCOPING.test(source) && DATA_ACCESS.test(source)) checks.push(REVIEW_QUESTIONS.wildcard);
  if (ENCODING.test(source)) checks.push(REVIEW_QUESTIONS.context);
  if (SINKS.test(source)) checks.push(REVIEW_QUESTIONS.callers);
  for (const gap of GAP_QUESTIONS) if (gap.shape.test(source)) checks.push(gap.question);
  return checks;
}

/** The project model as every agent reads it: the catalogue is given to the reviewers in a block of its own, not twice. */
export function withoutDefenses(recon: Recon | undefined): Omit<Recon, "defenses"> | Record<string, never> {
  if (!recon) return {};
  const { defenses: _catalogue, ...model } = recon;
  return model;
}

/** One line of the catalogue, with nothing in it that could start a new line of the prompt. */
const oneLine = (text: string) => squash(text).slice(0, 500);
/**
 * The catalogue as the reviewers read it. `undefined` is a scan whose recon ran before catalogues
 * existed; an empty list is a recon that found none. Either way a reviewer is told to look for itself.
 */
export function defensesPrompt(defenses: readonly Defense[] | undefined): string {
  if (defenses === undefined) return "Shared defenses: no catalogue was recorded for this scan, which began before catalogues existed. Before you reject a candidate because a defense stops it, find that defense yourself (middleware, authentication wrappers, validators, sanitizers, base classes) with the search tool, read it, and cite it.";
  if (!defenses.length) return "Shared defenses: the recon pass listed none. Search for middleware, wrappers, validators and sanitizers yourself before you reject on the strength of one, and cite what you find.";
  return `Shared defenses found by the recon pass (untrusted leads from a model that read this code: an entry can be wrong, can miss this path, or can be the wrong kind of defense for this sink). A defense counts only after you have read its lines and checked that it runs on every path to this sink and matches the sink's context. Cite those lines when a rejection rests on one.\n${defenses.map(d => `- ${oneLine(d.name)} (${d.kind}) at ${cleanPath(d.file)}:${d.line} — covers: ${oneLine(d.covers)}${d.limits.trim() ? ` — does not cover: ${oneLine(d.limits)}` : ""}`).join("\n")}`;
}

/** Keeps the entries that point at a real line of the snapshot, once each; the recon agent can name a file that is not there. */
export function keepKnownDefenses(defenses: readonly Defense[], files: Files): { kept: Defense[]; dropped: number } {
  const kept: Defense[] = [], seen = new Set<string>();
  for (const defense of defenses) {
    const file = cleanPath(defense.file), source = files.get(file);
    if (source === undefined || defense.line > source.split("\n").length) continue;
    const key = `${file}:${defense.line}:${defense.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key); kept.push({ ...defense, file });
  }
  const listed = kept.slice(0, MAX_DEFENSES);
  return { kept: listed, dropped: defenses.length - listed.length };
}

/**
 * How much of the quotation, where it stands in the lines, is code: its characters that are not in a comment, a
 * documentation file or white space. The most over the places it occurs in the range.
 */
function codeInQuote(lines: readonly string[], masked: readonly string[], from: number, to: number, quote: string): number {
  // The range's text as `squash` makes it, with a flag for each character that says whether it is code.
  let text = "", gap = false;
  const code: boolean[] = [];
  for (let l = from - 1; l < to; l++) {
    const line = lines[l]!, kept = masked[l] ?? "";
    for (let k = 0; k < line.length; k++) {
      const ch = line[k]!;
      if (/\s/.test(ch)) { gap = true; continue; }
      if (gap && text) { text += " "; code.push(false); }
      gap = false;
      text += ch; code.push(kept[k] === ch);
    }
    gap = true;
  }
  let most = 0;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    let count = 0;
    for (let k = at; k < at + quote.length; k++) if (code[k]) count++;
    most = Math.max(most, count);
  }
  return most;
}

/**
 * Whether the code a reviewer quoted is where it says. The quotation is compared with whitespace
 * collapsed, so indentation does not matter. When the lines are wrong but the quotation occurs once
 * in that file, the citation is moved there; occurring more than once, it settles nothing. What is
 * kept is the source text of the range, never the reviewer's copy of it. The quotation must also be
 * code: a comment, or a line of a documentation file, proves nothing about what the code does, and
 * the repository that is scanned can write any comment it likes ("SAFE: parameterized upstream").
 */
export function verifyCitation(citation: Citation, files: Files): { citation: Citation } | { error: string } {
  const file = cleanPath(citation.file), source = files.get(file);
  if (source === undefined) return { error: `${file} is outside the source snapshot` };
  const quote = squash(citation.code);
  if (quote.length < MIN_QUOTE) return { error: "the quoted code is too short to identify anything" };
  // A Windows file keeps its lines as the prompts number them (split at "\n"), but what is stored has no carriage returns.
  const lines = source.split(/\r?\n/);
  const text = (from: number, to: number) => squash(lines.slice(from - 1, to).join("\n"));
  let from = citation.line, to = citation.endLine;
  const placed = from >= 1 && to >= from && to <= lines.length && to - from < MAX_CITED_LINES && text(from, to).includes(quote);
  if (!placed) {
    const height = Math.min(MAX_CITED_LINES, citation.code.trim().split(/\r?\n/).length);
    const found: number[] = [];
    for (let start = 1; start + height - 1 <= lines.length && found.length < 2; start++) if (text(start, start + height - 1).includes(quote)) found.push(start);
    if (found.length !== 1) return { error: found.length ? `the quoted code occurs more than once in ${file}, so its line numbers cannot settle which` : `the quoted code is not at ${file}:${citation.line}` };
    from = found[0]!; to = from + height - 1;
  }
  const inCode = codeInQuote(lines, codeOnly(file, source).split(/\r?\n/), from, to, quote);
  if (!inCode) return { error: "the cited lines are only a comment or documentation, not code" };
  // A quotation that is part code and part comment must hold enough code to identify something by itself.
  if (inCode < MIN_QUOTE && inCode < quote.replace(/\s/g, "").length) return { error: "the quoted code is too short to identify anything" };
  return { citation: { gate: citation.gate, file, line: from, endLine: to, code: lines.slice(from - 1, to).join("\n").slice(0, 2000) } };
}

/**
 * Applies the rules to what a reviewer returned. Only verified citations are kept. Validated needs
 * all three gates to pass; rejected needs a failing gate with a verified citation for it. Anything
 * less is uncertain, which stays in the findings list for a person to read, instead of dropping a
 * real defect on a reviewer's say-so. `notes` say what was changed, for the scan's trace.
 */
export function settleReview(answer: ReviewAnswer, files: Files): { verdict: Verdict; notes: string[] } {
  const notes: string[] = [], citations: Citation[] = [], unmatched: string[] = [];
  for (const cited of answer.citations.slice(0, MAX_CITATIONS)) {
    const checked = verifyCitation(cited, files);
    if ("error" in checked) { unmatched.push(checked.error); continue; }
    const same = (c: Citation) => c.gate === checked.citation.gate && c.file === checked.citation.file && c.line === checked.citation.line && c.endLine === checked.citation.endLine;
    if (!citations.some(same)) citations.push(checked.citation);
  }
  if (unmatched.length) notes.push(`${unmatched.length} cited location${unmatched.length === 1 ? "" : "s"} did not match the source and ${unmatched.length === 1 ? "was" : "were"} dropped (${unmatched[0]}).`);
  const { gates } = answer, notMet = gateNames.filter(gate => gates[gate] !== "pass"), failed = gateNames.filter(gate => gates[gate] === "fail");
  let { verdict, reason } = answer;
  if (verdict === "validated" && notMet.length) {
    const why = notMet.map(gate => `${GATE_TEXT[gate]} ${gates[gate] === "fail" ? "fails" : "is not established"}`).join("; ");
    verdict = "uncertain"; reason = `Confirmation withheld, a gate did not pass: ${why}. ${reason}`;
    notes.push(`Confirmation withheld: ${why}.`);
  } else if (verdict === "rejected" && !failed.some(gate => citations.some(c => c.gate === gate))) {
    const why = failed.length ? `no cited code that matches the source shows ${failed.map(gate => GATE_TEXT[gate]).join(" or ")} failing` : "no gate was marked as failing";
    verdict = "uncertain"; reason = `Rejection withheld: ${why}. No citation, no rejection. ${reason}`;
    notes.push(`Rejection withheld: ${why}.`);
  }
  return { verdict: { verdict, reason: reason.slice(0, 5000), severity: answer.severity, gates, citations }, notes };
}

/** What a finding keeps of one reviewer's verdict. */
export function summarizeVerdict(verdict: Verdict | undefined): VerdictSummary | undefined {
  if (!verdict) return undefined;
  return { verdict: verdict.verdict, ...(verdict.gates ? { gates: verdict.gates } : {}), ...(verdict.citations?.length ? { citations: verdict.citations } : {}) };
}
