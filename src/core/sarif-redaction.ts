import { MASK, maskHeaderValue, redactPatterns, type Redact } from "../harnesses/pentest/redaction";

/*
 * What a file that leaves the machine may say of a finding.
 *
 * The dashboard's masking (src/harnesses/pentest/redaction.ts) is deliberately narrow: it must not hide the evidence a person needs to
 * judge a finding on their own screen, so it masks a credential only where its shape is certain. A SARIF file is another matter. It is
 * made to be uploaded and read by people who never saw the finding, and the text of a finding is the model's own words, which quote what
 * they describe: the key a hard-coded-key finding is about, the line of code a finding rests on. This module is the stricter step that
 * every string of that file goes through, and the one that every finding's text goes through with what that finding quotes.
 *
 * Four things, none of which sends or reads anything:
 *  - credential shapes the dashboard leaves alone: the keys of the well-known services, a private key, a header or a password
 *    written in the middle of a sentence, a session id carried in a path or a fragment (`maskShapes`);
 *  - code blocks, which a description may carry and the file does not (`withoutCodeBlocks`);
 *  - what a finding quotes: the lines of its evidence, and the values that evidence gives to names that say they are secrets, which are
 *    taken out of every text of that finding wherever they come back (`quotedBy`, `scrubber`);
 *  - findings about a secret, whose own words are the likeliest place to find it: of those, only the title is kept (`holdsSecrets`).
 *
 * Masking is by shape and by what was quoted. A secret that looks like any other word, and that its finding never quoted, cannot be
 * seen: the file says so where it makes its promise (docs/EXPORT.md), and the person who shares it still reads it first.
 *
 * Every pattern here runs in time linear in the text, whatever a target or a model made it hold: no run of characters can be matched in
 * two ways, and where a match could start at every character (a header name said again and again, a quote that never closes) what it may
 * read is bounded. Masking twice gives the same text as masking once. The tests time the worst texts they could make, and check both.
 */

/** What stands where a block or a line of code was. */
export const CODE_OMITTED = "[code omitted]";

/** The most times the shapes are read over a text that the last reading changed. Two is all that two keys written one against the other need. */
const MAX_PASSES = 6;
/** Not already masked: a pattern must not read the mask again, so that masking twice gives what masking once does. */
const FRESH = String.raw`(?!\[redacted\])`;
const TICK = String.raw`\x60`;

/**
 * Replaces each match by what `make` says, and leaves a match alone when it says nothing. The expressions are global, and a match is
 * never rescanned, so one pass is enough.
 */
function replaceEach(text: string, expression: RegExp, make: (match: RegExpExecArray) => string | undefined): string {
  let out = "", last = 0, changed = false;
  for (const match of text.matchAll(expression)) {
    const replacement = make(match);
    if (replacement === undefined) continue;
    out += text.slice(last, match.index) + replacement;
    last = match.index + match[0].length;
    changed = true;
  }
  return changed ? out + text.slice(last) : text;
}

/**
 * A value that cannot be told from any word because it is not one: eight characters or more, and either a digit, one of the
 * characters of an encoded value, a capital that follows a small letter inside a word, or a length no word has.
 */
const opaque = (value: string): boolean => value.length >= 8 && (/\d|[.~+/=]/.test(value) || /[a-z][A-Z]/.test(value) || value.length >= 20);

/** What ends a sentence is not part of the token before it: `Bearer abc.def.` is a token and a full stop. */
const SENTENCE_END = /[.!?-]+$/;
/** The mask for a token, with what trailed it left where it was; nothing when the token is a word. */
function maskedToken(head: string, token: string): string | undefined {
  const tail = SENTENCE_END.exec(token)?.[0] ?? "";
  return opaque(tail ? token.slice(0, -tail.length) : token) ? `${head}${MASK}${tail}` : undefined;
}

/** A bare value given to a name that says it is a secret: six characters or more with a digit, or sixteen or more. Shorter words are prose. */
const looksSecret = (value: string): boolean => value.length >= 6 && (/\d/.test(value) || value.length >= 16);

/**
 * Where a name starts: not in the middle of a word. `dbPassword`, `DB_PASSWORD` and `PASSWORD` start one; `bypass` and `compass`
 * hold `pass` and are not about a password.
 */
const isSmall = (letter: string | undefined): boolean => letter !== undefined && letter >= "a" && letter <= "z";
const startsName = (text: string, at: number): boolean => !(isSmall(text[at - 1]) && isSmall(text[at]));

/* ── Private keys and the keys of well-known services ───────────────────── */

/**
 * A private key: the block, or, when its end is missing (a text that was cut), the header and the lines of key that follow. The body is
 * bounded, so that a text made of headers cannot make each one read to the end.
 */
export const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]{0,8000}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|(?:\s*[A-Za-z0-9+/=]{8,})*)/g;

/**
 * Keys that name their service in their first characters: AWS access key ids, GitHub, GitLab, OpenAI and Anthropic (`sk-`), Stripe,
 * Slack, Google, SendGrid, npm, Hugging Face, DigitalOcean and Shopify, and the addresses of Slack and Discord webhooks.
 */
export const KNOWN_KEYS = new RegExp([
  "(?:AKIA|ASIA|AGPA|AIDA|AIPA|ANPA|ANVA|AROA|ABIA|ACCA)[A-Z0-9]{16}",
  "gh[pousr]_[A-Za-z0-9]{8,}", "github_pat_[A-Za-z0-9_]{16,}", "glpat-[A-Za-z0-9_-]{16,}",
  "xox[abeoprs]-[A-Za-z0-9-]{8,}", "xapp-[A-Za-z0-9-]{8,}", "AIza[0-9A-Za-z_-]{30,}", String.raw`ya29\.[0-9A-Za-z_-]{20,}`,
  "dop_v1_[a-f0-9]{16,}", "shp(?:at|ss|ca|pa)_[a-f0-9]{16,}",
  // The address of a webhook is a secret: whoever has it can post. Found by the shape of its path, whatever the host in front of it.
  "(?:https?://[A-Za-z0-9.-]{1,253})?/services/T[A-Z0-9]{6,}/B[A-Z0-9]{6,}/[A-Za-z0-9]{16,}", String.raw`(?:https?://[A-Za-z0-9.-]{1,253})?/api/webhooks/\d{15,22}/[A-Za-z0-9_-]{30,}`,
  // These prefixes are letters that words end in (risk-, task_live_, MSG., hf_): a letter or a digit in front of them is a word, not a key.
  String.raw`(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|[sr]k_(?:live|test)_[A-Za-z0-9]{8,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,})`,
].join("|"), "g");

/* ── Headers written in the middle of a sentence ────────────────────────── */

const SCHEMES = "basic|bearer|digest|negotiate|ntlm|oauth|token|apikey|hawk|dpop|hmac|aws4-hmac-sha256";
/** The value of an Authorization header, with its scheme when it has one. Masked when it is not a word. */
const HEADER_AUTH = new RegExp(String.raw`(?<![\w-])((?:proxy-)?authorization[ \t]*:[ \t]*)(?:(${SCHEMES})[ \t]+)?${FRESH}([^\s"'${TICK}:,;)\]}>]{4,})`, "gi");
/** Cookie and Set-Cookie: the pairs, and for Set-Cookie its flags. The masking keeps the names and the flags, as the dashboard's does. */
const COOKIE_PAIR = String.raw`[^\s=;,"'${TICK}]{1,128}=[^\s;,"'${TICK}]{0,2048}`;
const HEADER_COOKIE = new RegExp(String.raw`(?<![\w-])((?:set-)?cookie)([ \t]*:[ \t]*)(${COOKIE_PAIR}(?:;[ \t]*[^\s;,"'${TICK}]{1,128}(?:=[^\s;,"'${TICK}]{0,2048})?){0,64})`, "gi");
/** The headers that carry a key or a token and nothing else. */
const HEADER_KEYED = new RegExp(String.raw`(?<![\w-])((?:x-(?:api-key|auth-token|access-token|csrf-token|xsrf-token|amz-security-token)|api-key)[ \t]*:[ \t]*)${FRESH}([^\s"'${TICK}:,;)\]}>]{8,})`, "gi");
/** `Bearer` and a token of eight characters or more (the dashboard's masking takes from sixteen), when it is not a word. */
const BEARER = /(?<![A-Za-z])(bearer[ \t]+)(?!\[redacted\])([A-Za-z0-9._~+/=-]{8,})/gi;

/**
 * Credentials given to a command: curl's `-u user:password` (and `--user`, `--proxy-user`), and the `--password` of wget and its kin. The user
 * name stays, the password goes. The dashboard's masking has the headers and the cookies that a command is given, and not these.
 */
const COMMAND_USER = /(?<![\w-])((?:-[A-Za-z]*u|--(?:proxy-)?user)(?:[ \t]+|=)["']?[^\s:"'`-][^\s:"'`]{0,127}:)(?!\[redacted\])[^\s"'`]{1,256}/g;
const COMMAND_PASSWORD = /(?<![\w-])(--(?:(?:http|ftp|proxy)-)?password(?:[ \t]+|=)["']?)(?!\[redacted\])[^\s"'`]{1,256}/gi;

/* ── A name that says it is a secret, and what it is set to ─────────────── */

const NAMES = "(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|(?:signing|encryption|account|master|auth)[_-]?key|client[_-]?secret|authorization|sess(?:ion)?[_-]?id|jsessionid|phpsessid)";
/** The name, then what trails it in the same identifier, the closing quote of a key and the sign that sets it: `=`, `==`, `:`, `:=`, `=>`. */
const ASSIGNMENT = String.raw`(${NAMES})([\w.-]{0,30}[\]"'${TICK}]{0,2}[ \t]*(?::=|={1,3}>?|:)[ \t]*)`;
/** A literal: between double quotes, single quotes or backticks, on one line, of at most 300 characters. */
const LITERAL_SOURCE = String.raw`"(?:[^"\\\n]|\\.){1,300}"|'(?:[^'\\\n]|\\.){1,300}'|${TICK}[^${TICK}\n]{1,300}${TICK}`;
const ASSIGNED_LITERAL = new RegExp(`${ASSIGNMENT}(${LITERAL_SOURCE})`, "gi");
const ASSIGNED_BARE = new RegExp(String.raw`${ASSIGNMENT}${FRESH}([^\s"'${TICK},;()<>{}\[\]&#?]{6,200})`, "gi");
const LITERAL = new RegExp(LITERAL_SOURCE, "g");

/**
 * A match of an assignment, when its name is a name: not the end of a word (`bypass` holds `pass`) and not the start of one (`passenger`
 * starts with it). What it gives is the head of the match (the name and the sign) and the value.
 */
function assigned(match: RegExpExecArray): { head: string; value: string } | undefined {
  const [, name, tail, value] = match;
  return startsName(match.input, match.index) && !isSmall(tail![0]) ? { head: `${name}${tail}`, value: value! } : undefined;
}

/* ── Values in an address ───────────────────────────────────────────────── */

/**
 * The names whose value, in a query, a fragment or a path parameter, is a secret: the dashboard's list, and the ids of a session
 * (`;jsessionid=` is where a servlet puts it), the tokens against forgery and the one-time codes.
 */
const SECRET_NAMES = [
  "access_token", "refresh_token", "id_token", "auth_token", "authtoken", "accesstoken", "refreshtoken", "token", "api_key", "apikey", "api-key", "key",
  "password", "passwd", "pwd", "passcode", "otp", "secret", "client_secret", "signature", "sig", "session", "sessionid", "session_id", "session-id",
  "sessid", "sid", "jsessionid", "phpsessid", "aspsessionid[a-z]*", "cfid", "cftoken", "connect\\.sid", "csrf", "csrftoken", "csrf_token", "_csrf", "xsrf",
  "authenticity_token", "auth", "code", "ticket", "jwt", "bearer", "credential", "credentials", "x-amz-signature", "x-amz-credential", "x-amz-security-token",
].join("|");
const KEYED_VALUE = new RegExp(String.raw`([?&;#](?:${SECRET_NAMES})=)${FRESH}[^&;#?\s'"${TICK})\]>]+`, "gi");

/**
 * The credentials that the dashboard's masking leaves alone, because it must not hide what a person needs to read on their screen and
 * these are recognised by their shape or their name alone. Run after it (`redactShareable`).
 */
export function maskShapes(text: string): string {
  if (text.length < 6) return text;
  let value = text.replace(PRIVATE_KEY, MASK).replace(KNOWN_KEYS, MASK);
  value = replaceEach(value, HEADER_AUTH, match => maskedToken(`${match[1]}${match[2] ? `${match[2]} ` : ""}`, match[3]!));
  value = replaceEach(value, HEADER_COOKIE, match => {
    const [, name, separator, pairs] = match;
    return `${name}${separator}${maskHeaderValue(name!, pairs!)}`;
  });
  value = replaceEach(value, HEADER_KEYED, match => maskedToken(match[1]!, match[2]!));
  value = replaceEach(value, BEARER, match => maskedToken(match[1]!, match[2]!));
  value = value.replace(COMMAND_USER, (_match, head: string) => head + MASK).replace(COMMAND_PASSWORD, (_match, head: string) => head + MASK);
  value = replaceEach(value, ASSIGNED_LITERAL, match => {
    const found = assigned(match);
    return found ? `${found.head}${found.value[0]}${MASK}${found.value[0]}` : undefined;
  });
  value = replaceEach(value, ASSIGNED_BARE, match => {
    const found = assigned(match);
    return found && looksSecret(found.value) ? `${found.head}${MASK}` : undefined;
  });
  return value.replace(KEYED_VALUE, (_match, prefix: string) => prefix + MASK);
}

/** Fenced code blocks, which a description may carry and the file does not. A block that is never closed runs to the end of the text. */
export function withoutCodeBlocks(text: string): string {
  return text.includes("```") ? text.split("```").map((part, index) => (index % 2 ? CODE_OMITTED : part)).join("") : text;
}

/**
 * Every string of the file passes through this: no block of code, the dashboard's masking, and the shapes above. A mask can end a run of
 * characters that a key needed in front of it (two keys written one against the other), so the shapes are read again until a pass finds
 * nothing more: masking twice gives what masking once gives.
 */
export const redactShareable: Redact = text => {
  let value = text;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = maskShapes(redactPatterns(withoutCodeBlocks(value)));
    if (next === value) return value;
    value = next;
  }
  return value;
};

/* ── What a finding quotes ──────────────────────────────────────────────── */

/**
 * What a finding's evidence holds that its own words must not bring back: `values` are secrets, taken out of a text wherever they appear;
 * `short` are values of three to five characters, which are taken out only where they are quoted (taken out anywhere they would
 * mask ordinary words); `lines` are lines of the evidence, taken out when a text copies one whole. For a finding about a secret (`strict`),
 * every hex or base64 key that a text holds goes too, whether or not the evidence quotes it: the key may sit on another line of the file.
 */
export interface Quoted { values: string[]; short: string[]; lines: string[]; strict: boolean }

/** How much of the sources is read, how many values and lines are kept, and the longest one: a page that a target answers with cannot make this slow or large. */
const SOURCE_MAX = 40_000, VALUES_MAX = 200, LINES_MAX = 40, VALUE_MAX = 512, LINE_MIN = 12, LINE_MAX = 400;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unquote = (literal: string): string => literal.slice(1, -1);
/** A long run of characters that no identifier, path or phrase makes: hex, or base64 with its padding or a character that only base64 has. */
const RUN = /[A-Za-z0-9+/=]{24,}/g;
const encoded = (run: string): boolean =>
  /\d/.test(run) && /[A-Za-z]/.test(run) && !UUID.test(run) &&
  (/^[0-9a-f]+$/i.test(run) || /=$|\+/.test(run) || (run.length >= 40 && run.includes("/")));
/** Strict mode: every run of twelve characters or more with a digit in it, even with the separators of a prefixed key. */
const STRICT_RUN = /[A-Za-z0-9+/_=.-]{12,}/g;

function textsOf(value: unknown): string[] {
  return typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(textsOf) : [];
}

export interface QuotedOptions {
  /** The finding is about a secret: every literal of the sources is taken out, and so is every long token with a digit in it. */
  strict?: boolean;
  /** The texts whose lines a description must not copy whole (a code scan's evidence is the project's own code; its other sources only give secrets). */
  lines?: readonly unknown[];
}

/**
 * What `sources` (the texts of one finding that quote the code or the traffic it is about: strings, or lists of them) hold that the
 * finding's other texts must not bring back.
 */
export function quotedBy(sources: readonly unknown[], options: QuotedOptions = {}): Quoted {
  const text = sources.flatMap(textsOf).join("\n").slice(0, SOURCE_MAX);
  const values = new Set<string>(), short = new Set<string>();
  const keep = (value: string) => {
    const kept = value.trim();
    if (kept.length < 3 || kept.length > VALUE_MAX || kept.includes(MASK)) return;
    (kept.length >= 6 ? values : short).add(kept);
  };
  // What a name that says it is a secret is set to.
  for (const match of text.matchAll(ASSIGNED_LITERAL)) { const found = assigned(match); if (found) keep(unquote(found.value)); }
  for (const match of text.matchAll(ASSIGNED_BARE)) { const found = assigned(match); if (found && looksSecret(found.value)) keep(found.value); }
  // Hex and base64 that stand alone: a key written where no name says what it is.
  for (const match of text.matchAll(RUN)) if (encoded(match[0])) keep(match[0]);
  if (options.strict) {
    for (const match of text.matchAll(LITERAL)) keep(unquote(match[0]));
    for (const match of text.matchAll(STRICT_RUN)) if (/\d/.test(match[0])) keep(match[0]);
  }
  const copied = (options.lines ?? []).flatMap(textsOf).join("\n").slice(0, SOURCE_MAX);
  const lines = [...new Set(copied.split(/\r?\n/).map(line => line.trim()).filter(line => line.length >= LINE_MIN && line.length <= LINE_MAX))].slice(0, LINES_MAX);
  return { values: [...values].slice(0, VALUES_MAX), short: [...short].slice(0, VALUES_MAX), lines, strict: options.strict === true };
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Takes what was quoted out of a text: a line that is copied whole becomes [code omitted], a value becomes [redacted]. */
export function removeQuoted(quoted: Quoted): Redact {
  const values = [...quoted.values].sort((a, b) => b.length - a.length);
  const short = quoted.short.length ? new RegExp(String.raw`(["'${TICK}])(?:${quoted.short.map(escaped).join("|")})\1`, "g") : undefined;
  // A line is looked for with an expression that reads any whitespace as one, and only in a text that holds its longest word: that is a quick
  // check, and nearly every text of a finding fails it for nearly every line.
  const lines = quoted.lines.map(line => {
    const words = line.split(/\s+/);
    let expression: RegExp | undefined;
    return {
      needle: words.reduce((longest, word) => (word.length > longest.length ? word : longest), ""),
      find: () => (expression ??= new RegExp(words.map(escaped).join(String.raw`\s+`), "g")),
    };
  });
  return text => {
    let value = text;
    for (const { needle, find } of lines) if (value.includes(needle)) value = value.replace(find(), CODE_OMITTED);
    for (const secret of values) if (value.includes(secret)) value = value.split(secret).join(MASK);
    if (short) value = value.replace(short, (_match, quote: string) => `${quote}${MASK}${quote}`);
    return quoted.strict ? value.replace(RUN, run => (encoded(run) ? MASK : run)) : value;
  };
}

/** What one finding's texts pass through: what it quoted taken out, then the shapes and the code blocks. */
export function scrubber(quoted: Quoted): Redact {
  const remove = removeQuoted(quoted);
  return text => redactShareable(remove(text));
}

/* ── Findings about a secret ────────────────────────────────────────────── */

/** The weaknesses that are about a secret kept where it can be read: hard-coded credentials and keys, a password in a file, a secret in a log. */
const SECRET_CWES = new Set(["CWE-798", "CWE-259", "CWE-321", "CWE-256", "CWE-258", "CWE-260", "CWE-312", "CWE-522", "CWE-526", "CWE-532", "CWE-540", "CWE-615"]);
const SECRET_THING = /\b(?:secrets?|credentials?|passwords?|passphrases?|api[ _-]?keys?|access[ _-]?keys?|private[ _-]?keys?|signing[ _-]?keys?|encryption[ _-]?keys?|tokens?|keys?)\b/i;
const SECRET_PLACE = /hard-?cod|embedded|committed|checked[ -]in|plain-?text|clear-?text|exposed|leak|\bin (?:the )?(?:source|code|repo|repository|config|configuration|client|bundle|frontend|javascript|file|env)\b|\b(?:default|static|stored|bundled|shipped|baked)\b/i;

/**
 * Whether a finding is about a secret: its CWE (the one it was filed under or the one the model claimed), or a title that names a secret
 * and where it sits. Its own words are the likeliest place to find the secret quoted, so the file keeps the title and not the summary.
 */
export function holdsSecrets(finding: { cwe?: string; cweClaimed?: string; title?: string }): boolean {
  if ((finding.cwe && SECRET_CWES.has(finding.cwe)) || (finding.cweClaimed && SECRET_CWES.has(finding.cweClaimed))) return true;
  const title = finding.title ?? "";
  return /hard-?cod/i.test(title) || (SECRET_THING.test(title) && SECRET_PLACE.test(title));
}
