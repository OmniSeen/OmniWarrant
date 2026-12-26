import { Suspense, useState, type ReactNode } from "react";
import { CopyForAgent } from "./CopyForAgent";
import { EvidenceViewSwitch, RawText } from "./RawEvidence";
import Markdown from "react-markdown";
import { asText, evidenceCopyText, rawEvidenceText, type EvidenceView } from "../evidence-view";
import { lazyWithFallback } from "../stale-build";
import { REVIEW_ROLES, citationLocation, gatePills, GATE_LABELS, type ReviewSummary } from "../review-gates";
import type { Finding } from "../../../src/shared/contracts";
import { t } from "../i18n";

/** The reviewers' names and verdicts as they head each review; the stored words themselves stay as they are. */
const ROLE_WORDS: Readonly<Record<string, string>> = { Advocate: t("Advocate"), Validator: t("Validator"), Judge: t("Judge") };
const VERDICT_WORDS: Readonly<Record<string, string>> = { validated: t("validated@@verdict"), uncertain: t("uncertain@@verdict"), rejected: t("rejected@@verdict"), missing: t("missing@@verdict") };

// Plain, unhighlighted code if the highlighter's file can't load (a tab left open across an update).
const SyntaxTokens = lazyWithFallback(
  () => import("./SyntaxTokens"),
  ({ children }: { children: string; language?: string; inline?: boolean }) => <>{children}</>,
);

export function SourceCode({ children, language = "", inline = false }: { children: string; language?: string; inline?: boolean }) {
  const code = <code className="syntax"><Suspense fallback={children}>
    <SyntaxTokens language={language} inline={inline}>{children}</SyntaxTokens>
  </Suspense></code>;
  return inline ? <span className="fd-inline-code">{code}<CopyForAgent markdown={() => children} label={t("Copy")} className="fd-inline-copy" /></span> : code;
}

export function CodeSnippet({ source, language, location, startLine, title }: {
  source: unknown; language?: string; location?: string; startLine?: number; title?: string;
}) {
  const text = typeof source === "string" ? source : asText(source);
  const lines = text.replace(/\n$/, "").split("\n");
  // With nothing else in its header, Copy sits in the code box's corner rather than on a row of its own.
  return <div className={title || location ? "fd-snippet" : "fd-snippet is-bare"}>
    <div className="fd-snippet-head">
      {title && <strong>{title}</strong>}
      {location && <><span>{t("Location")}</span><code>{location}</code></>}
      <CopyForAgent markdown={() => text} label={t("Copy")} />
    </div>
    <div className="fd-code-scroll" tabIndex={0} aria-label={location ?? t("Code snippet")}>
      <pre className={startLine === undefined ? "" : "fd-flagged-code"}>
        <span className="fd-line-numbers" aria-hidden="true">{lines.map((_, i) => (startLine ?? 1) + i).join("\n")}</span>
        <SourceCode language={language}>{text.replace(/\n$/, "")}</SourceCode>
      </pre>
    </div>
  </div>;
}

/**
 * A request or response section: the heading (with a badge beside it when there is one), the Formatted / Raw switch and Copy on one
 * row. Formatted is the default: engines often describe the exchange in a sentence rather than quoting it, so a sentence reads as
 * prose (its JSON as inline code) and only a raw HTTP message gets the coloured code view. Raw is the exact text of the record in one
 * plain block, and Copy then copies exactly that.
 */
export function Evidence({ heading, source, badge, initialView = "formatted" }: { heading: string; source: unknown; badge?: ReactNode; initialView?: EvidenceView }) {
  const [view, setView] = useState<EvidenceView>(initialView);
  const exact = rawEvidenceText(source);
  const text = exact.replace(/\n$/, "");
  const http = looksLikeHttp(text);
  return <section className="fd-section fd-evidence">
    <div className="fd-evidence-head">
      <div className="fd-evidence-title">
        <h3>{heading}</h3>
        {badge}
      </div>
      <div className="fd-evidence-tools">
        <EvidenceViewSwitch label={t("{heading} view", { heading })} value={view} onChange={setView} />
        <CopyForAgent markdown={() => evidenceCopyText(view, source)} label={t("Copy")} />
      </div>
    </div>
    {view === "raw"
      ? <RawText label={heading} text={exact} />
      : http
        ? <div className="fd-code-scroll" tabIndex={0} aria-label={heading}>
            <pre>
              <span className="fd-line-numbers" aria-hidden="true">{text.split("\n").map((_, i) => i + 1).join("\n")}</span>
              <SourceCode language="http">{text}</SourceCode>
            </pre>
          </div>
        : <FindingMarkdown>{inlineJson(text.trim())}</FindingMarkdown>}
  </section>;
}

/**
 * Wrap each outermost {...} in a sentence (nested braces included) as inline code. Every character
 * of the evidence is shown as the target received it: backticks outside the code are escaped, and
 * each code span is fenced with more backticks than it contains.
 */
export function inlineJson(text: string): string {
  let out = "", depth = 0, start = 0;
  const prose = (part: string) => part.replace(/`/g, "\\`");
  const code = (part: string) => {
    const fence = "`".repeat(Math.max(0, ...(part.match(/`+/g) ?? []).map((run) => run.length)) + 1);
    const pad = part.startsWith("`") || part.endsWith("`") ? " " : "";
    return fence + pad + part + pad + fence;
  };
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") { if (depth++ === 0) { out += prose(text.slice(start, i)); start = i; } }
    else if (text[i] === "}" && depth > 0 && --depth === 0) { out += code(text.slice(start, i + 1)); start = i + 1; }
  }
  return out + prose(text.slice(start));
}

/** A raw HTTP message: a request line, a status line, or header lines. */
function looksLikeHttp(text: string): boolean {
  const first = text.trimStart().split("\n", 1)[0] ?? "";
  return /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE) \S+/.test(first)
    || /^HTTP\/\d/.test(first)
    || /^curl\s/.test(first)
    || /^[A-Za-z-]+: .+\n[A-Za-z-]+: /m.test(text);
}

/**
 * Coerce finding content to markdown text. Engine fields are usually strings,
 * but a field can arrive as a list of steps or another JSON value; react-markdown
 * throws on a non-string child, which would blank the page. An array becomes a
 * bulleted list; anything else is stringified.
 */
export function asMarkdown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item : asMarkdown(item)))
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => (/^\s*([-*+]|\d+[.)])\s/.test(line) ? line : `- ${line}`))
      .join("\n");
  }
  if (typeof value === "object") {
    try { return "```json\n" + JSON.stringify(value, null, 2) + "\n```"; } catch { return String(value); }
  }
  return String(value);
}

export function FindingMarkdown({ children, file = "" }: { children: unknown; file?: string }) {
  const text = asMarkdown(children);
  return <div className="fd-prose"><Markdown components={{
    // A finding's words come from a model that read a target's responses. Only a web address is a link, and it opens in its own tab without
    // giving the dashboard away (a link in the dashboard's tab could be a page that asks for the API key); any other address is its text.
    a: ({ href, children }) => (/^https?:\/\//i.test(href ?? "") ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>),
    img: ({ alt }) => <>{alt}</>,
    pre: ({ node }) => {
      const code = node?.children[0];
      if (code?.type !== "element") return null;
      const source = code.children.map(child => child.type === "text" ? child.value : "").join("").replace(/\n$/, "");
      const classes = code.properties.className;
      const grammar = Array.isArray(classes) ? classes.find(c => String(c).startsWith("language-")) : undefined;
      return <CodeSnippet source={source} language={grammar ? String(grammar).slice(9) : file} />;
    },
    code: ({ children, className }) => {
      const source = String(children);
      const language = className?.match(/^language-(.+)$/)?.[1];
      return <SourceCode language={language ?? file} inline={!language && !source.endsWith("\n")}>{source}</SourceCode>;
    },
  }}>{text}</Markdown></div>;
}

/**
 * The three gates one reviewer decided, as a pill each. They come from the finding's stored verdicts,
 * so a review recorded before the gates existed shows none.
 */
function GatePills({ review }: { review?: ReviewSummary }) {
  const pills = gatePills(review?.gates);
  if (!pills.length) return null;
  return <ul className="fd-gates" aria-label={t("Gates")}>
    {pills.map(pill => <li key={pill.gate} className={`fd-badge fd-badge-${pill.tone}`}>{pill.text}</li>)}
  </ul>;
}

/** The code a reviewer cited, exactly as it is in the source, with the gate it speaks to. */
function CitedCode({ review }: { review?: ReviewSummary }) {
  if (!review?.citations?.length) return null;
  return <div className="fd-cites">
    {review.citations.map(cited => <CodeSnippet
      key={`${cited.gate}:${cited.file}:${cited.line}`} title={t("Cited code · {gate}", { gate: GATE_LABELS[cited.gate] })}
      location={citationLocation(cited)} language={cited.file} source={cited.code} startLine={cited.line} />)}
  </div>;
}

/**
 * The Judge, Advocate and Validator reviews behind a verdict. They are
 * supplementary detail, so the whole section is one accordion that stays
 * collapsed until the reader opens it. With the finding's stored `verdicts`,
 * each review also shows its three gates and the code it cited.
 */
export function ValidationReason({ reason, file, verdicts }: { reason: unknown; file: string; verdicts?: Finding["verdicts"] }) {
  const text = asMarkdown(reason);
  const matches = [...text.matchAll(/^(Advocate|Validator|Judge): (validated|uncertain|rejected|missing) — /gm)];
  const structured = matches.map(match => match[1]).join(",") === "Advocate,Validator,Judge" && matches[0]?.index === 0;
  const body = structured
    ? matches.map((match, i) => {
        const role = match[1]!, verdict = match[2]!;
        const segment = text.slice(match.index! + match[0].length, matches[i + 1]?.index).trim();
        const review = verdicts?.[REVIEW_ROLES[role as keyof typeof REVIEW_ROLES]];
        return <div key={role} className="fd-review">
          <h4>{ROLE_WORDS[role] ?? role} <span className={`validation validation-${verdict}`}>{VERDICT_WORDS[verdict] ?? verdict}</span></h4>
          <GatePills review={review} />
          <FindingMarkdown file={file}>{segment}</FindingMarkdown>
          <CitedCode review={review} />
        </div>;
      })
    : <FindingMarkdown file={file}>{text || t("This finding has not yet been reviewed.")}</FindingMarkdown>;
  return <details className="fd-validation">
    <summary>{t("How this was validated")}</summary>
    <div className="fd-validation-body">{body}</div>
  </details>;
}
