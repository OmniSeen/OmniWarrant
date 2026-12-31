import { expect, test } from "bun:test";
import { MAX_SESSION_VALUE, NO_SESSION, SESSION_TOO_LONG, readPastedSession } from "../../web/src/pages/pentests/session-paste";

test("a command copied as cURL gives the one header that carries the sign-in", () => {
  const bash = `curl 'https://app.example.com/me' \\\n  -H 'accept: */*' \\\n  -H 'cookie: session=abc123; theme=dark' \\\n  --compressed`;
  expect(readPastedSession(bash)).toEqual({ session: { name: "Cookie", value: "session=abc123; theme=dark" } });
  // A bearer token wins over a cookie, and -b is a cookie too.
  expect(readPastedSession(`curl https://x.test -b 'a=1' -H "Authorization: Bearer tok.en.sig"`)).toEqual({ session: { name: "Authorization", value: "Bearer tok.en.sig" } });
  expect(readPastedSession(`curl https://x.test -b 'sid=9f8e7d'`)).toEqual({ session: { name: "Cookie", value: "sid=9f8e7d" } });
  expect(readPastedSession(`curl --header='x-api-key: k-123' https://x.test`)).toEqual({ session: { name: "X-API-Key", value: "k-123" } });
});

test("the cmd form of Copy as cURL is read too", () => {
  const cmd = `curl ^"https://app.example.com/me^" ^\r\n  -H ^"cookie: session=abc123; q=^%22x^%22^" ^\r\n  -H ^"accept: */*^"`;
  expect(readPastedSession(cmd)).toEqual({ session: { name: "Cookie", value: "session=abc123; q=%22x%22" } });
});

test("request headers copied from the developer tools are read, a value on its own line included", () => {
  expect(readPastedSession("GET /me HTTP/1.1\nHost: x.test\nCookie: session=abc\nAccept: */*")).toEqual({ session: { name: "Cookie", value: "session=abc" } });
  expect(readPastedSession("accept:\n*/*\nauthorization:\nBearer abc.def.ghi\n")).toEqual({ session: { name: "Authorization", value: "Bearer abc.def.ghi" } });
});

test("what holds no sign-in, or one too long for the engine, is refused without keeping anything", () => {
  expect(readPastedSession("curl https://x.test -H 'accept: */*'")).toEqual({ problem: NO_SESSION });
  expect(readPastedSession("just some words")).toEqual({ problem: NO_SESSION });
  expect(readPastedSession(`curl https://x.test -H 'cookie: a=${"x".repeat(MAX_SESSION_VALUE)}'`)).toEqual({ problem: SESSION_TOO_LONG });
});
