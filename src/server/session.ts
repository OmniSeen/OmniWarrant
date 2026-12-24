import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Who may use the dashboard's API.
 *
 * The loopback address keeps other machines and other websites out (`security.ts`). It does not keep out another program on this machine,
 * which can send any header and any JSON, so the API also asks for a secret that only the owner of the data folder can read. There are two
 * ways to hold it:
 *
 * - The instance token, kept in `dashboard-<port>.json` (readable by its owner only), sent in the `X-OmniWarrant-Token` header. This is
 *   what `omniwarrant` itself presents. A browser never has it.
 * - A session cookie, which is how a browser signs in. `omniwarrant` asks the running dashboard for a one-time code (with the token),
 *   opens `http://127.0.0.1:<port>/?session=<code>`, and the dashboard answers with the cookie and sends the page to `/`. A code works once
 *   and only for a couple of minutes, so a command line seen in a process list cannot sign anybody else in for long.
 *
 * The cookie is signed with a key kept beside the state file (`dashboard-<port>.session-key`), so that a dashboard which restarts after
 * an update still knows the browsers it signed in; it carries its own expiry. Nothing here reaches outside this machine.
 */

/** The query parameter of the sign-in link: `http://127.0.0.1:<port>/?session=<code>`. */
export const SIGN_IN_PARAMETER = "session";
/** The header that carries the instance token. */
export const TOKEN_HEADER = "x-omniwarrant-token";
/** What a refused request is told. The browser's page shows it as it shows any other message of the dashboard. */
export const SIGN_IN_NEEDED = "This window is not signed in to the dashboard. Run omniwarrant in a terminal on this computer to open it.";

const CODE_LIFETIME_MS = 2 * 60_000;
const MOST_CODES = 16;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const COOKIE_VALUE = /^(\d{1,12})\.([a-f0-9]{32})\.([a-f0-9]{64})$/;

function same(left: string, right: string): boolean {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class DashboardAccess {
  private readonly codes = new Map<string, number>();

  /** `token` is the instance token, `key` signs the cookies. `now` is the clock, which tests move. */
  constructor(private readonly token: string, private readonly key: string, private readonly now: () => number = Date.now) {}

  /** The name of the cookie of the dashboard on this port: cookies are shared by every port of a host, so each dashboard has its own. */
  cookieName(port: number): string { return `omniwarrant-session-${port}`; }

  /** Whether the request carries this instance's token. An empty token matches nothing. */
  holdsToken(request: Request): boolean {
    const supplied = request.headers.get(TOKEN_HEADER);
    return !!supplied && this.token.length > 0 && same(supplied, this.token);
  }

  /** Whether the request carries a session cookie this dashboard signed and that has not run out. */
  hasSession(request: Request, port: number): boolean {
    const name = this.cookieName(port);
    for (const part of (request.headers.get("cookie") ?? "").split(";")) {
      const at = part.indexOf("=");
      if (at < 0 || part.slice(0, at).trim() !== name) continue;
      const match = COOKIE_VALUE.exec(part.slice(at + 1).trim());
      if (!match) continue;
      const [, expires, nonce, signature] = match as unknown as [string, string, string, string];
      if (Number(expires) * 1000 > this.now() && same(signature, this.sign(port, expires, nonce))) return true;
    }
    return false;
  }

  /** The token, or a session: what the API asks of every request but the few that identify the dashboard. */
  allows(request: Request, port: number): boolean { return this.holdsToken(request) || this.hasSession(request, port); }

  /** A one-time code for a sign-in link. It lasts two minutes, and a dashboard keeps only a few at a time. */
  mintCode(): string {
    const now = this.now();
    for (const [code, expires] of this.codes) if (expires <= now) this.codes.delete(code);
    while (this.codes.size >= MOST_CODES) this.codes.delete(this.codes.keys().next().value!);
    const code = randomBytes(24).toString("hex");
    this.codes.set(code, now + CODE_LIFETIME_MS);
    return code;
  }

  /** Spends a code: true the first time, while it is valid, and never again. */
  redeemCode(code: string): boolean {
    if (code.length > 128) return false;
    const expires = this.codes.get(code);
    this.codes.delete(code);
    return expires !== undefined && expires > this.now();
  }

  /** The `Set-Cookie` value that signs a browser in. HttpOnly, so the page's own scripts never read it. */
  newCookie(port: number): string {
    const expires = String(Math.floor(this.now() / 1000) + SESSION_SECONDS);
    const nonce = randomBytes(16).toString("hex");
    // Lax, not Strict: the sign-in is a navigation that starts outside the browser, and a cookie that Strict withholds from it would sign nobody in.
    // A page of another site still cannot use it: the API refuses its requests before looking at the cookie (`localRequestError`).
    return `${this.cookieName(port)}=${expires}.${nonce}.${this.sign(port, expires, nonce)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}`;
  }

  private sign(port: number, expires: string, nonce: string): string {
    return createHmac("sha256", this.key).update(`omniwarrant-session\n${port}\n${expires}\n${nonce}`).digest("hex");
  }
}

const PAGE = (notice: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>OmniWarrant</title>
<style>body{margin:0;display:grid;min-height:100vh;place-items:center;font:16px/1.5 system-ui,sans-serif}main{max-width:34rem;padding:2rem}code{font-family:ui-monospace,monospace}</style></head>
<body><main><h1>Open the dashboard with OmniWarrant</h1><p>${notice}</p>
<p>Run <code>omniwarrant</code> in a terminal on this computer: it opens the dashboard here, signed in. With <code>--no-open</code> it prints a sign-in link instead, which works once.</p></main></body></html>
`;

/** What a browser that is not signed in is given in place of the dashboard's page. It holds no data of the dashboard. */
export function signInPage(headers: Headers, method: string, notice = "This window is not signed in, so it cannot read or change anything."): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(method === "HEAD" ? null : PAGE(notice), { status: 401, headers });
}
