/**
 * How exposed a source file is to each attack family, by plain pattern matching: raw SQL and shell
 * calls for injection, outbound requests and file paths for server-side requests, and so on.
 *
 * This is the pentest engine's own score, ported from src/harnesses/pentest/engine/src/ph4/source_hints.py.
 * The pentest uses it to tell each tester which files to read first; the scanner uses it to decide the
 * order in which it reads them (coverage.ts). The patterns, the weights and the sort are the same on both
 * sides, and engine/tests/source_risk_cases.json holds the cases both test suites run. Change one side and
 * the other has to follow, or a test fails.
 *
 * It points; it does not judge. A match is a place worth reading early, never a flaw, and a file without
 * a match is still read. Nothing here decides what is skipped.
 *
 * Text is matched the way Python matches it, except around a few exotic characters: `\b` and `\w` are
 * ASCII-only here and Unicode-aware there, `\s` differs on five characters (U+001C to U+001F and U+0085 are
 * whitespace to Python only, U+FEFF to JavaScript only), and case folding differs for letters such as the
 * long s. A file can differ by a match or two only where such a character sits next to a keyword.
 */

/** Pattern sources per attack family, written as the engine writes them (its raw strings). Flags: case-insensitive. */
export const FAMILY_PATTERNS: Readonly<Record<string, readonly string[]>> = {
  "access control": [
    "\\bisAdmin\\b", "\\brole\\b", "\\bpermission", "\\bauthori[sz]", "\\bowner(Id|_id)?\\b", "\\buserId\\b|\\buser_id\\b",
    "/admin", "/internal", "/management", "before_action|@login_required|@PreAuthorize|middleware\\(",
    "\\bcan\\(|\\bpolicy\\b|Gate::|@Secured",
  ],
  "injection": [
    "\\$queryRawUnsafe|\\$executeRawUnsafe|\\.raw\\(|cursor\\.execute\\(|\\.execute\\(\\s*f?['\\\"]|createQuery\\(|" +
    "\\bDB::(select|statement|raw)|find_by_sql|\\.where\\(\\s*['\\\"][^'\\\"]*#\\{|knex\\.raw|sequelize\\.query",
    "child_process|\\bexecSync\\b|\\bexec\\(|\\bspawn\\(|subprocess|os\\.system|os\\.popen|Runtime\\.getRuntime|" +
    "ProcessBuilder|shell_exec|\\bsystem\\(|`[^`]*#\\{|exec\\.Command",
    "\\beval\\(|new Function\\(|vm\\.run|render_template_string|Template\\(|\\$where|ERB\\.new|instance_eval",
    "pickle\\.loads|yaml\\.load\\(|Marshal\\.load|unserialize\\(|ObjectInputStream|node-serialize|deserialize",
    "ldap|xpath|\\$regex|NoSQL|\\$ne\\b",
  ],
  "authentication and sessions": [
    "\\bjwt\\b|jsonwebtoken|jose|JWT_SECRET|alg", "bcrypt|argon2|scrypt|pbkdf2|md5|sha1\\b|hashpw|password_hash",
    "\\bsession\\b|cookie|SESSION_SECRET|setCookie|set_cookie", "login|logout|register|signup|sign_in",
    "reset|forgot|otp|mfa|2fa|totp|magic.?link|verify.?email|token",
  ],
  "server-side requests and files": [
    "\\bfetch\\(|axios|got\\(|request\\(|requests\\.(get|post)|urllib|httpx|http\\.Get|HttpClient|RestTemplate|" +
    "open-uri|Net::HTTP|file_get_contents\\(\\s*\\$|curl_exec",
    "readFile|createReadStream|sendFile|send_file|res\\.download|open\\(|File\\.read|FileInputStream|os\\.Open|" +
    "path\\.join|fs\\.(write|unlink|rename)", "multer|upload|formidable|busboy|FileUpload|MultipartFile|request\\.files",
    "xml2js|libxmljs|DOMParser|lxml|etree|XMLParser|DocumentBuilder|SAXParser|Nokogiri::XML|simplexml",
    "webhook|callback_url|image_url|avatar|import", "zip|tar|extract|archive",
  ],
  "client-side": [
    "dangerouslySetInnerHTML|innerHTML|outerHTML|v-html|\\{@html|\\|safe\\b|html_safe|raw\\(|<%==|" +
    "document\\.write|insertAdjacentHTML|bypassSecurityTrust",
    "redirect\\(|res\\.redirect|location\\.href|window\\.location|redirect_to|returnUrl|next=|url=",
    "Access-Control-Allow-Origin|cors\\(|CORS|origin", "csrf|xsrf|SameSite|samesite",
    "postMessage|addEventListener\\(\\s*['\\\"]message|localStorage|sessionStorage",
    // What view templates write without escaping.
    "escapeXml\\s*=\\s*['\\\"]false|<%=\\s*request\\b|<%-|\\{\\{\\{|\\{\\{&|!\\{|\\n[ \\t]*[\\w.#-]*!=[ \\t]|\\|\\s*raw\\b|" +
    "\\?no_esc\\b|<#noescape|autoescape[\\s=]+(?:false|off)|set:html|MarkupString|HtmlString|template\\.HTML\\(",
  ],
  "business logic": [
    "\\bprice\\b|\\btotal\\b|\\bamount\\b|\\bquantity\\b|\\bqty\\b|\\bbalance\\b|subtotal",
    "coupon|discount|promo|voucher|refund|credit|points|reward",
    "stock|inventory|limit|quota|transfer|withdraw|payment|checkout|order",
    "status\\s*[:=]|state\\s*[:=]|approve|verify|workflow",
  ],
  "information exposure": [
    "console\\.(log|error)|logger\\.|print\\(|stack|traceback|DEBUG|debug\\s*[:=]\\s*true",
    "secret|api_?key|password\\s*[:=]|private_key|aws_|token\\s*[:=]", "helmet|X-Frame-Options|Content-Security-Policy|Strict-Transport",
    "\\.env\\b|process\\.env|os\\.environ|getenv", "select\\s*\\*|toJSON|serialize|include:|exclude",
  ],
};

/** Files that are skipped by name (matched against the file's own name, case-sensitive). */
export const LOCKFILE_PATTERN = "(^package-lock\\.json|^yarn\\.lock|^pnpm-lock\\.yaml|\\.lock$|^go\\.sum$|\\.min\\.js$|\\.map$)";
/** Paths of browser code and seed data: a match there counts for a third (case-sensitive). */
export const CLIENT_PATTERN = "(^|/)(components|public|static|assets|seeds?|fixtures|migrations?)(/|$)|seed\\.\\w+$|\\.svelte$|\\.vue$";
/** Paths of server code: a match there counts double (case-sensitive). */
export const SERVER_PATTERN = "(^|/)(api|routes?|controllers?|server|services?|handlers?|views\\.py|lib|middleware|models?)(/|\\.|$)|route\\.\\w+$|\\+server\\.\\w+$";

export const FAMILIES: readonly string[] = Object.keys(FAMILY_PATTERNS);
/** How many files the pentest names per family; the scanner ranks every file. */
export const TOP_FILES = 12;

const COMPILED: readonly (readonly [string, readonly RegExp[]])[] = Object.entries(FAMILY_PATTERNS)
  .map(([family, patterns]) => [family, patterns.map(pattern => new RegExp(pattern, "gi"))] as const);
const LOCKFILES = new RegExp(LOCKFILE_PATTERN), CLIENT = new RegExp(CLIENT_PATTERN), SERVER = new RegExp(SERVER_PATTERN);
// What Python's str.lstrip() removes. JavaScript's trimStart() also removes a byte order mark and leaves out
// the separator controls and the next line character, so it would read a file's first line differently.
const PYTHON_SPACE = /^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*/;

/**
 * What one file matches, for each family that has a match: weighted matches, where a match counts once per
 * occurrence, a third in browser code and seed data and double in server code. `name` is the path relative to
 * the source root, with "/" between folders. A lock file, a source map, a minified bundle and an empty file
 * score nothing. Same result as `family_hits` in source_hints.py.
 */
export function familyHits(name: string, text: string): Record<string, number> {
  const found: Record<string, number> = {};
  if (!text || LOCKFILES.test(name.slice(name.lastIndexOf("/") + 1))) return found;
  // Server code decides what the target does; browser code and seed data only hint at it.
  const lead = PYTHON_SPACE.exec(text)![0].length;
  const client = CLIENT.test(name) || text.startsWith("'use client'", lead) || text.startsWith('"use client"', lead);
  let weight = client ? 0.3 : 1.0;
  if (SERVER.test(name)) weight *= 2;
  for (const [family, patterns] of COMPILED) {
    let matches = 0;
    for (const pattern of patterns) matches += text.match(pattern)?.length ?? 0;
    const hits = matches * weight;
    if (hits) found[family] = hits;
  }
  return found;
}

/**
 * Names in code point order, as Python sorts them. JavaScript's `<` compares UTF-16 units, which puts a
 * character above U+FFFF (a surrogate pair) before U+E000..U+FFFF; this puts it after, as Python does.
 */
export function compareNames(a: string, b: string): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    let x = a.charCodeAt(i), y = b.charCodeAt(i);
    if (x === y) continue;
    if (x >= 0xd800 && y >= 0xd800) {
      x = x >= 0xe000 ? x - 0x800 : x + 0x2000;
      y = y >= 0xe000 ? y - 0x800 : y + 0x2000;
    }
    return x - y;
  }
  return a.length - b.length;
}

/**
 * The files that match a family, most exposed first: more weighted matches, then the name, which is the sort
 * the pentest uses before it keeps its first `TOP_FILES`.
 */
export function rankFamily(hits: ReadonlyMap<string, Readonly<Record<string, number>>>, family: string): string[] {
  const listed: [string, number][] = [];
  for (const [name, found] of hits) {
    const matches = found[family];
    if (matches) listed.push([name, matches]);
  }
  return listed.sort((a, b) => b[1] - a[1] || compareNames(a[0], b[0])).map(([name]) => name);
}
