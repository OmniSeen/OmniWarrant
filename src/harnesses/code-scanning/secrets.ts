import { basename } from "node:path";
import { KNOWN_KEYS, PRIVATE_KEY } from "../../core/sarif-redaction";
import type { SecretKind } from "../../shared/local-checks";

/*
 * Secrets written in the project, found by their shape on this computer. What this returns says where a secret is,
 * never what it is: `maskSecrets` also removes the characters from the snapshot, so they reach neither the model,
 * a finding, a report nor an export.
 */

export interface SecretSpan { start: number; end: number; line: number; kind: SecretKind; name?: string }

const NAMED = /(pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|credentials?|_auth(?:token)?|(?:signing|encryption|master|auth)[_-]?key)/i;
// A name, `=` or `:`, then a quoted value or a bare one.
const ASSIGNMENT = /([\w.-]{2,60})["']?\]?[ \t]*(?::=|=>|=|:)[ \t]*(?:"([^"\n]{1,300})"|'([^'\n]{1,300})'|([^\s"'`,;(){}<>[\]]{6,300}))/dg;
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'`]{1,100}:([^\s/@"'`]{3,200})@[\w.-]+/dgi;
const PLACEHOLDER = /example|sample|dummy|placeholder|change[_-]?me|your[_-]|redacted|xxxx|\*\*\*|\.\.\.|\$\{|\$\(|\{\{|<[\w -]+>|process\.env|os\.environ|getenv|^\$\w+$|^%\w+%$|^(true|false|null|none|undefined|password|secret|token|test)$/i;
/** A file whose values are settings, not code: any value under a secret's name counts there. */
const SETTINGS_FILE = /^(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|credentials(\..*)?)$/i;

function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / value.length) * Math.log2(count / value.length);
  return bits;
}
/** Long, mixed and irregular: what a generated key looks like and a sentence, a path or a name does not. */
const random = (value: string) => value.length >= 16 && !/\s|:\/\/|^[./~]|^[a-z_.-]+$|^[A-Z_]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value) && entropy(value) >= 3.5;

export function findSecrets(path: string, text: string): SecretSpan[] {
  const spans: Omit<SecretSpan, "line">[] = [];
  const add = (start: number, end: number, kind: SecretKind, name?: string) => {
    if (!spans.some(span => start < span.end && end > span.start)) spans.push({ start, end, kind, ...(name ? { name } : {}) });
  };
  for (const match of text.matchAll(PRIVATE_KEY)) {
    // The header stays, so a reader knows what was there.
    const header = match[0].indexOf("-----", 5) + 5;
    const footer = match[0].indexOf("-----END");
    const end = footer < 0 ? match[0].length : footer;
    if (/[A-Za-z0-9+/=]{16}/.test(match[0].slice(header, end))) add(match.index + header, match.index + end, "private-key");
  }
  for (const match of text.matchAll(KNOWN_KEYS)) if (!PLACEHOLDER.test(match[0])) add(match.index + 4, match.index + match[0].length, "service-key");
  for (const match of text.matchAll(URL_PASSWORD)) {
    const [start, end] = match.indices![1]!;
    if (!PLACEHOLDER.test(match[1]!)) add(start, end, "url-password");
  }
  const settings = SETTINGS_FILE.test(basename(path));
  for (const match of text.matchAll(ASSIGNMENT)) {
    const group = match[2] !== undefined ? 2 : match[3] !== undefined ? 3 : 4;
    const name = match[1]!, value = match[group]!;
    if (!NAMED.test(name) || PLACEHOLDER.test(value) || value.length < 6) continue;
    if (settings ? /^\d+$/.test(value) : !random(value)) continue;
    const [start, end] = match.indices![group]!;
    add(start, end, "assigned", name);
  }
  spans.sort((a, b) => a.start - b.start);
  let line = 1, seen = 0;
  return spans.map(span => {
    for (; seen < span.start; seen++) if (text[seen] === "\n") line++;
    return { ...span, line };
  });
}

/** The same text, the same length and the same lines, with every secret's characters replaced. */
export function maskSecrets(text: string, spans: readonly SecretSpan[]): string {
  let masked = "", at = 0;
  for (const span of spans) {
    masked += text.slice(at, span.start) + text.slice(span.start, span.end).replace(/[^\r\n]/g, "*");
    at = span.end;
  }
  return masked + text.slice(at);
}
