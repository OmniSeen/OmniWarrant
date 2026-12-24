import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EVIDENCE_VIEWS, EVIDENCE_VIEW_LABEL, RAW_EVIDENCE_NOTE, evidenceCopyText, isEvidenceView, rawEvidenceText } from "../../web/src/evidence-view";
import { Evidence } from "../../web/src/components/FindingContent";
import { EvidenceViewSwitch, RawText } from "../../web/src/components/RawEvidence";
import { withoutComments } from "./contrast";

/**
 * The Formatted / Raw switch of a finding's Request and Response. Formatted is what the page always showed; Raw is the exact text of the
 * record, uncoloured and copiable. The two show the same string, and neither can show a credential the other masks.
 */

const REQUEST = "POST /login HTTP/1.1\r\nHost: shop.example\r\nAuthorization: Bearer [redacted]\r\nCookie: session=[redacted]\r\n\r\n{\"user\":\"ana\",\"pw\":\"[redacted]\"}\n";
const SENTENCE = "The server answered 200 with {\"order\":{\"id\":41}} <b>and</b> a second order's address";

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);
/** What a browser shows of a piece of markup: the tags gone and the character references decoded. */
const visible = (markup: string) => markup.replace(/<[^>]+>/g, "")
  .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** The text inside the raw block, decoded. */
const rawBlock = (markup: string) => {
  const match = /<pre class="fd-raw-text"[^>]*>([\s\S]*?)<\/pre>/.exec(markup);
  expect(match).not.toBeNull();
  return visible(match![1]!);
};

describe("the raw text", () => {
  test("is the string of the record, character for character: carriage returns, a trailing newline and spaces stay", () => {
    expect(rawEvidenceText(REQUEST)).toBe(REQUEST);
    expect(rawEvidenceText("  indented\ttab  \n")).toBe("  indented\ttab  \n");
    expect(rawEvidenceText("")).toBe("");
  });

  test("a masked credential stays masked: nothing here can put a value back", () => {
    expect(rawEvidenceText(REQUEST)).toContain("Authorization: Bearer [redacted]");
    expect(rawEvidenceText(REQUEST)).not.toMatch(/Bearer [A-Za-z0-9._-]{8,}/);
  });

  test("is written out as text when the engine gave a list or an object, and never throws", () => {
    expect(rawEvidenceText(["GET /a", "GET /b"])).toBe("GET /a\nGET /b");
    expect(rawEvidenceText({ status: 200 })).toBe('{\n  "status": 200\n}');
    expect(rawEvidenceText(null)).toBe("");
    expect(rawEvidenceText(undefined)).toBe("");
    expect(rawEvidenceText(42)).toBe("42");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(typeof rawEvidenceText(circular)).toBe("string");
  });

  test("Copy takes the exact text in Raw and the text without its last newline in Formatted, as it always did", () => {
    expect(evidenceCopyText("raw", REQUEST)).toBe(REQUEST);
    expect(evidenceCopyText("formatted", REQUEST)).toBe(REQUEST.slice(0, -1));
    expect(evidenceCopyText("raw", "no newline")).toBe(evidenceCopyText("formatted", "no newline"));
  });

  test("the two views are the two the switch offers, named in words", () => {
    expect([...EVIDENCE_VIEWS]).toEqual(["formatted", "raw"]);
    expect(EVIDENCE_VIEWS.map(view => EVIDENCE_VIEW_LABEL[view])).toEqual(["Formatted", "Raw"]);
    expect(isEvidenceView("raw")).toBe(true);
    expect(isEvidenceView("pretty")).toBe(false);
    expect(isEvidenceView(undefined)).toBe(false);
  });
});

describe("the raw block", () => {
  test("holds the text and nothing else: no line numbers, no colour spans, no buttons inside it", () => {
    const markup = html(createElement(RawText, { label: "Request", text: REQUEST }));
    expect(rawBlock(markup)).toBe(REQUEST);
    const block = /<pre class="fd-raw-text"[^>]*>([\s\S]*?)<\/pre>/.exec(markup)![1]!;
    expect(block).not.toContain("<");
    expect(markup).not.toContain("fd-line-numbers");
    expect(markup).not.toContain("hljs");
  });

  test("escapes the markup of a response, so that it is shown and never run", () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const markup = html(createElement(RawText, { label: "Response", text: hostile }));
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<script");
    expect(rawBlock(markup)).toBe(hostile);
  });

  test("can be focused and read to a screen reader, and says what it is", () => {
    const markup = html(createElement(RawText, { label: "Response", text: "x" }));
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain('aria-label="Response, raw text"');
    expect(visible(markup)).toContain(RAW_EVIDENCE_NOTE);
    expect(RAW_EVIDENCE_NOTE).toContain("[redacted]");
  });
});

describe("the switch", () => {
  test("has the two buttons, says which one is showing, and names what it switches", () => {
    const markup = html(createElement(EvidenceViewSwitch, { label: "Request view", value: "raw", onChange: () => {} }));
    expect(markup).toContain('role="group"');
    expect(markup).toContain('aria-label="Request view"');
    const buttons = [...markup.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^<]*)<\/button>/g)].map(match => [match[2], match[1]]);
    expect(buttons).toEqual([["Formatted", "false"], ["Raw", "true"]]);
  });
});

describe("the Request and Response block", () => {
  test("opens on Formatted, as before: the coloured code box with its line numbers, and Copy", () => {
    const markup = html(createElement(Evidence, { heading: "Request", source: REQUEST }));
    expect(markup).toContain("fd-code-scroll");
    expect(markup).toContain("fd-line-numbers");
    expect(markup).not.toContain("fd-raw-text");
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Formatted</);
    expect(markup).toContain(">Copy<");
    expect(markup).toContain('aria-label="Request view"');
  });

  test("shows a sentence as prose in Formatted, with its JSON as inline code", () => {
    const markup = html(createElement(Evidence, { heading: "Response", source: SENTENCE }));
    expect(markup).toContain("fd-prose");
    expect(markup).not.toContain("fd-raw-text");
  });

  test("in Raw shows the exact text of an HTTP message in one plain block, with Copy still there", () => {
    const markup = html(createElement(Evidence, { heading: "Request", source: REQUEST, initialView: "raw" }));
    expect(rawBlock(markup)).toBe(REQUEST);
    expect(markup).not.toContain("fd-code-scroll");
    expect(markup).not.toContain("fd-line-numbers");
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Raw</);
    expect(markup).toContain(">Copy<");
  });

  test("in Raw shows a described exchange as it was written, not as the prose it is drawn as in Formatted", () => {
    const markup = html(createElement(Evidence, { heading: "Response", source: SENTENCE, initialView: "raw" }));
    expect(rawBlock(markup)).toBe(SENTENCE);
    expect(markup).not.toContain("fd-prose");
  });

  test("keeps the heading and its badge beside the switch in both views", () => {
    for (const initialView of ["formatted", "raw"] as const) {
      const markup = html(createElement(Evidence, { heading: "Response", source: REQUEST, badge: createElement("span", { className: "fd-badge" }, "Quote verified"), initialView }));
      expect(markup).toContain("<h3>Response</h3>");
      expect(markup).toContain("Quote verified");
      expect(markup).toContain('aria-label="Response view"');
    }
  });

  test("shows the same characters in the two views", () => {
    const formatted = visible(html(createElement(Evidence, { heading: "Request", source: REQUEST }))).replace(/^[\s\S]*?Copy/, "");
    const raw = rawBlock(html(createElement(Evidence, { heading: "Request", source: REQUEST, initialView: "raw" })));
    // The coloured view carries its line numbers; every line of the raw text is in it, and nothing the raw text lacks.
    for (const line of raw.replace(/\r/g, "").split("\n").filter(Boolean)) expect(formatted).toContain(line);
  });

  test("copes with an empty record and with a list in place of a string", () => {
    expect(() => html(createElement(Evidence, { heading: "Request", source: "", initialView: "raw" }))).not.toThrow();
    expect(() => html(createElement(Evidence, { heading: "Request", source: ["GET /a HTTP/1.1", "Host: x"], initialView: "raw" }))).not.toThrow();
    expect(rawBlock(html(createElement(Evidence, { heading: "Request", source: ["GET /a HTTP/1.1", "Host: x"], initialView: "raw" })))).toBe("GET /a HTTP/1.1\nHost: x");
  });
});

describe("the stylesheets of the two blocks", () => {
  const webSource = join(import.meta.dir, "../../web/src");
  const styles = readFileSync(join(webSource, "styles.css"), "utf8");
  const defined = new Set([...styles.matchAll(/^\s*(--[\w-]+):/gm)].map(match => match[1]));

  for (const file of ["components/raw-evidence.css", "components/trust-basis.css"]) {
    test(`${file} uses only the app's own colour variables, loads nothing from outside and sets no text colour token`, () => {
      const css = withoutComments(readFileSync(join(webSource, file), "utf8"));
      const used = [...css.matchAll(/var\((--[\w-]+)/g)].map(match => match[1]!);
      expect(used.length).toBeGreaterThan(0);
      for (const name of used) expect(defined.has(name), `${file} uses ${name}`).toBe(true);
      expect(css).not.toMatch(/url\(|@import/);
      expect(css).not.toMatch(/(^|[;{\s])--[\w-]+\s*:/);
    });
  }
});
