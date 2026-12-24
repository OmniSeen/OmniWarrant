import type { Finding, Report, Severity } from "../harnesses/code-scanning/types";
import { cweInfo } from "../core/knowledge";
import type { FindingRecord } from "../shared/contracts";
import type { TriageStatus } from "../shared/triage";

/**
 * The code scans of the demonstration: made up from start to end, about two projects that do not exist. Nothing was scanned.
 *
 * A code scan reads source and runs nothing, and so does this: the proof of concept written for a finding is text, in the demonstration as
 * in a real scan, and no finding here says it was run. The paths are under /demonstration and the one host that appears is on the reserved
 * `.invalid` name, which no resolver answers.
 */

export const DEMO_MODEL = "demo-model";
const NOTE = "Demonstration data. Nothing was scanned.";

const gates = { reachable: "pass", controlled: "pass", capability: "pass" } as const;

interface Draft {
  id: string; title: string; severity: Severity; cwe: string; file: string; line: number; endLine: number;
  summary: string; evidence: string; dataFlow: string; impact: string; remediation: string;
  /** What a reader of the proof of concept needs: the script (text, never run) and what it would show. */
  poc: { language: "bash" | "python" | "javascript" | "http"; script: string; prerequisites: string; expected: string };
  code: string;
}

function finding(draft: Draft): Finding {
  const { poc, code, ...rest } = draft;
  const cited = { gate: "controlled" as const, file: draft.file, line: draft.line, endLine: draft.endLine, code };
  const verdict = { verdict: "validated" as const, gates, citations: [cited] };
  return {
    ...rest,
    validation: "validated",
    validationReason: `${NOTE} The reviewers' verdicts below are made up.`,
    poc: { status: "written", ...poc, warnings: ["Demonstration only: this script was never run and points at a host that does not exist."] },
    verdicts: { advocate: verdict, validator: verdict, judge: verdict },
  };
}

const ordersFindings: Finding[] = [
  finding({
    id: "orders-search-sql", title: "Order search builds its SQL from the search text", severity: "critical", cwe: "CWE-89",
    file: "src/routes/orders.ts", line: 42, endLine: 58,
    summary: "The search route joins the text of the `q` query parameter into a SQL string, so a customer can change what the query does.",
    evidence: "Line 47 builds the statement with a template string that holds `req.query.q`; line 52 passes it to `db.query` without placeholders.",
    dataFlow: "req.query.q (line 44) -> `term` (line 47) -> the SQL text (line 49) -> db.query (line 52).",
    impact: "A signed-in customer can read other customers' orders and, depending on the database account, change them.",
    remediation: "Pass the search text as a bound parameter instead of joining it into the statement, and limit the database account to what the route needs.",
    poc: {
      language: "bash", script: "# Demonstration only: never run, and the host does not exist.\ncurl -s 'https://api.shop.demo.invalid/api/search?q=%27%20OR%20%271%27%3D%271' -H 'Authorization: Bearer <your test account token>'",
      prerequisites: "A test account on a copy of the shop that you are allowed to test.", expected: "A real run would show orders that do not belong to the account.",
    },
    code: "const sql = `SELECT * FROM orders WHERE note LIKE '%${term}%'`;\nconst rows = await db.query(sql);",
  }),
  finding({
    id: "invoice-owner", title: "Invoice download does not check who owns the invoice", severity: "high", cwe: "CWE-639",
    file: "src/routes/invoices.ts", line: 17, endLine: 31,
    summary: "The route loads an invoice by the number in the address and never compares its owner with the signed-in customer.",
    evidence: "`getInvoice(req.params.id)` on line 21 is the only lookup; no later line reads `invoice.customerId`.",
    dataFlow: "req.params.id (line 19) -> getInvoice (line 21) -> res.send (line 28).",
    impact: "Any signed-in customer can read any invoice by counting up the number.",
    remediation: "Look the invoice up by its id and the signed-in customer's id together, and answer 404 when there is none.",
    poc: {
      language: "http", script: "GET /api/invoices/1002 HTTP/1.1\nHost: api.shop.demo.invalid\nAuthorization: Bearer <test account token>",
      prerequisites: "Two test accounts on a copy of the shop that you are allowed to test.", expected: "A real run would show the other account's invoice.",
    },
    code: "const invoice = await getInvoice(req.params.id);\nres.send(invoice);",
  }),
  finding({
    id: "webhook-preview", title: "The webhook test button calls any address a merchant types", severity: "high", cwe: "CWE-918",
    file: "src/routes/webhooks.ts", line: 63, endLine: 80,
    summary: "The route calls the address from the request body with the HTTP client and returns the answer, with no list of allowed hosts.",
    evidence: "Line 68 calls `httpClient.get(body.url)`; line 74 returns the first 2 KB of the answer to the caller.",
    dataFlow: "req.body.url (line 65) -> httpClient.get (line 68) -> res.json (line 74).",
    impact: "A merchant can make the server reach addresses that only the server can reach, such as its own cloud metadata service.",
    remediation: "Allow only https addresses whose host resolves to a public address, refuse redirects to others, and do not return the answer's body.",
    poc: {
      language: "python", script: "# Demonstration only: never run.\nimport json, urllib.request\nbody = json.dumps({'url': 'http://metadata.demo.invalid/'}).encode()\nprint('would POST', body, 'to https://api.shop.demo.invalid/api/webhooks/test')",
      prerequisites: "A merchant account on a copy of the shop that you are allowed to test.", expected: "A real run would show text from an internal address.",
    },
    code: "const answer = await httpClient.get(body.url);\nres.json({ preview: answer.body.slice(0, 2048) });",
  }),
  finding({
    id: "login-next-redirect", title: "Login sends the customer to any address in the `next` parameter", severity: "medium", cwe: "CWE-601",
    file: "src/routes/login.ts", line: 90, endLine: 97,
    summary: "After a good login the route redirects to `req.query.next` as it is.",
    evidence: "Line 94: `res.redirect(String(req.query.next ?? '/'))`.",
    dataFlow: "req.query.next (line 94) -> res.redirect (line 94).",
    impact: "A link to the real login page can land the customer on another site, which makes a phishing page look trustworthy.",
    remediation: "Accept only paths that start with a single slash, or compare the host with a list of the shop's own.",
    poc: { language: "http", script: "GET /login?next=https://elsewhere.demo.invalid/ HTTP/1.1\nHost: shop.demo.invalid", prerequisites: "None.", expected: "A real run would answer with a redirect to the other address." },
    code: "res.redirect(String(req.query.next ?? '/'));",
  }),
  finding({
    id: "cors-any-origin", title: "The API answers every origin with credentials allowed", severity: "low", cwe: "CWE-942",
    file: "src/server.ts", line: 12, endLine: 18,
    summary: "The CORS setup reflects the request's `Origin` header and sets `Access-Control-Allow-Credentials`.",
    evidence: "Lines 14 to 16 copy `req.headers.origin` into the response header.",
    dataFlow: "req.headers.origin (line 14) -> Access-Control-Allow-Origin (line 15).",
    impact: "A page on another site can read answers meant for the signed-in customer, where the browser sends the session cookie.",
    remediation: "Compare the origin with a short list of the shop's own sites and send nothing for the rest.",
    poc: { language: "bash", script: "# Demonstration only: never run, and the host does not exist.\ncurl -si https://api.shop.demo.invalid/api/me -H 'Origin: https://elsewhere.demo.invalid'", prerequisites: "None.", expected: "A real run would show the other origin echoed back in Access-Control-Allow-Origin." },
    code: "res.setHeader('Access-Control-Allow-Origin', req.headers.origin ?? '*');",
  }),
];

const webFindings: Finding[] = [
  finding({
    id: "review-html", title: "Product reviews are written into the page as HTML", severity: "high", cwe: "CWE-79",
    file: "src/components/Review.tsx", line: 21, endLine: 28,
    summary: "The review text is passed to `dangerouslySetInnerHTML` without cleaning.",
    evidence: "Line 24: `<p dangerouslySetInnerHTML={{ __html: review.body }} />`.",
    dataFlow: "review.body (line 22, from the API) -> dangerouslySetInnerHTML (line 24).",
    impact: "A reviewer can store a script that runs in the browser of every customer who opens the product.",
    remediation: "Render the text as text, or clean it with a maintained sanitizer before it is written into the page.",
    poc: { language: "javascript", script: "// Demonstration only: never run.\nconst review = { body: '<img src=x onerror=alert(1)>' };\nconsole.log('would be sent as a review:', review);", prerequisites: "A customer account on a copy of the shop that you are allowed to test.", expected: "A real run would show the alert on the product page." },
    code: "<p dangerouslySetInnerHTML={{ __html: review.body }} />",
  }),
  finding({
    id: "client-secret", title: "A payment key is written into the browser bundle", severity: "high", cwe: "CWE-798",
    file: "src/config.ts", line: 5, endLine: 7,
    summary: "The file holds a payment provider's secret key as a string, and the file is imported by browser code.",
    evidence: "Line 6: `export const PAYMENT_SECRET = \"<demonstration placeholder>\";`, imported from `src/checkout/pay.ts`.",
    dataFlow: "config.ts (line 6) -> pay.ts (line 3) -> the browser bundle.",
    impact: "Anyone who opens the shop's script files can read the key and use it as the shop.",
    remediation: "Move the key to the server, load it from the environment, and replace the one that was published.",
    poc: { language: "bash", script: "# Demonstration only: never run.\ncurl -s https://shop.demo.invalid/assets/app.js | grep -o 'PAYMENT_SECRET[^;]*'", prerequisites: "None.", expected: "A real run would print the key." },
    code: "export const PAYMENT_SECRET = \"<demonstration placeholder>\";",
  }),
];

const when = (iso: string) => iso;

function report(input: { id: string; project: string; root: string; startedAt: string; finishedAt?: string; state: Report["state"]; findings: Finding[]; files: number; error?: string }): Report {
  return {
    provider: "anthropic", version: 1, id: input.id, project: input.project, root: input.root, model: DEMO_MODEL,
    startedAt: input.startedAt, ...(input.finishedAt ? { finishedAt: input.finishedAt } : {}), state: input.state,
    phase: input.state === "complete" ? "Complete" : input.state === "cancelled" ? "Cancelled" : "Failed",
    ...(input.error ? { error: input.error } : {}),
    inventory: { files: input.files, bytes: input.files * 8200, skipped: 0, limited: false },
    readFiles: [...new Set(input.findings.map(item => item.file))],
    recon: input.findings.length ? {
      overview: `${NOTE} A small online shop: an HTTP API and a browser front end.`,
      stack: ["TypeScript", "Node.js", "PostgreSQL", "React"],
      entryPoints: ["GET /api/search", "GET /api/invoices/:id", "POST /api/webhooks/test", "GET /login"],
      trustBoundaries: ["Browser to API", "API to database", "API to merchants' webhook addresses"],
      risks: ["Customer input reaching SQL", "Records fetched by number without an owner check"],
      defenses: [{ name: "requireSession", kind: "authentication", file: "src/middleware/session.ts", line: 9, covers: "Every route under /api except /api/health", limits: "It says who the caller is, not what they may read." }],
    } : undefined,
    findings: input.findings,
    // Nothing was asked of any model, so nothing was used.
    usage: { input: 0, output: 0, requests: 0 },
    events: [{ at: when(input.startedAt), message: NOTE }],
  };
}

export const DEMO_SCANS: Report[] = [
  report({ id: "demo-scan-api", project: "shop-api", root: "/demonstration/shop-api", startedAt: "2026-12-18T09:00:00.000Z", finishedAt: "2026-12-18T09:42:00.000Z", state: "complete", findings: ordersFindings, files: 214 }),
  report({ id: "demo-scan-web", project: "shop-web", root: "/demonstration/shop-web", startedAt: "2026-12-19T14:10:00.000Z", finishedAt: "2026-12-19T14:31:00.000Z", state: "complete", findings: webFindings, files: 96 }),
  report({ id: "demo-scan-api-early", project: "shop-api", root: "/demonstration/shop-api", startedAt: "2026-12-11T08:00:00.000Z", finishedAt: "2026-12-11T08:03:00.000Z", state: "cancelled", findings: [], files: 214 }),
];

/** What the owner decided about some findings, so the inbox shows more than open ones: status, note and when. */
const DECIDED: Record<string, { status: TriageStatus; note: string; reason?: string; updatedAt: string }> = {
  "demo-scan-api:invoice-owner": { status: "fixed", note: "Made-up note: fixed in a made-up pull request.", updatedAt: "2026-12-20T10:00:00.000Z" },
  "demo-scan-api:cors-any-origin": { status: "risk_accepted", note: "Made-up note.", reason: "Made-up reason: the API holds no customer data on this route.", updatedAt: "2026-12-20T10:05:00.000Z" },
};

export function demoFindingRecords(scans: readonly Report[] = DEMO_SCANS): FindingRecord[] {
  return scans.flatMap(scan => scan.findings.map(item => {
    const key = `${scan.id}:${item.id}`;
    const decided = DECIDED[key];
    return {
      ...item, key, scanId: scan.id, project: scan.project, root: scan.root, cweInfo: cweInfo(item.cwe, item.cweClaimed),
      status: decided?.status ?? "open", note: decided?.note ?? "", ...(decided?.reason ? { reason: decided.reason } : {}),
      updatedAt: decided?.updatedAt ?? "",
    } satisfies FindingRecord;
  }));
}
