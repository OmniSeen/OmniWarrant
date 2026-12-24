import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readAccessMatrix, type AccessMatrix } from "../src/shared/access-matrix";
import { AccessTable } from "../web/src/pages/pentests/RunAccess";

/**
 * The run's Access tab as it is drawn: a grid of routes by identities, each cell coloured by what its answer amounts to, each row rated, the
 * rows handed to the validator marked, and each row opening into what every identity got. The tab only reads: these tests also check that
 * nothing on it can send a request, start a run or change one.
 */

const ROOT = join(import.meta.dir, "..");
const source = (path: string) => readFileSync(join(ROOT, path), "utf8");
const example = JSON.parse(source("src/harnesses/pentest/engine/tests/access_matrix_example.json")) as Record<string, unknown>;
const matrix = readAccessMatrix(example) as AccessMatrix;
const draw = (rows = matrix.rows) => renderToStaticMarkup(createElement(AccessTable, { rows, identities: matrix.identities }));

test("the grid has a heading for each identity and a row for each route, ranked as the engine ranked them", () => {
  const html = draw();
  expect(html).toContain('aria-label="Access matrix: routes by identities"');
  for (const heading of ["Rating", "Method", "Route", "Original", "No credentials", "alice", "bob"]) expect(html).toContain(`>${heading}</span>`);
  expect(html).toContain("grid-template-columns:76px 64px minmax(150px, 1fr) 96px repeat(3, minmax(104px, 128px)) 20px");
  expect(html.match(/<details/g)).toHaveLength(5);
  const routes = [...html.matchAll(/<code class="truncate"[^>]*>([^<]+)<\/code>/g)].map(match => match[1]);
  expect(routes).toEqual(["/admin/users", "/api/orders/{id}", "/api/products", "/api/me", "/api/invoices/{id}"]);
  expect([...html.matchAll(/data-level="(\w+)"/g)].map(match => match[1])).toEqual(["high", "high", "medium", "low", "none"]);
});

test("a cell says its status and size, is coloured by what the answer amounts to, and says so in its tooltip", () => {
  const html = draw([matrix.rows[1]!]);
  // GET /api/orders/{id}: refused with no credentials, the same answer for alice and for bob.
  expect([...html.matchAll(/class="access-cell" data-tone="(\w+)"/g)].map(match => match[1])).toEqual(["refused", "same", "same"]);
  expect(html).toContain('title="No credentials: Refused, HTTP 401">401</span>');
  expect(html).toContain('title="The session of bob: Answered, HTTP 200, 48 B, same answer as the original">200 · 48 B</span>');
  expect(html).toContain('class="access-cell access-original" data-tone="original"');
  expect(html).toContain(">200 · 48 B</span>");
});

test("a row handed to the validator is marked, and the rating's tooltip says what it means and that it is a suspicion", () => {
  const html = draw([matrix.rows[0]!, matrix.rows[2]!]);
  expect(html.match(/data-handed="true"/g)).toHaveLength(1);
  expect(html).toContain("Handed to the validator.");
  expect(html).toContain("High: Answers look like a missing access check");
  expect(html).toContain("Medium: Some answers look like a missing access check, or like shared content.");
});

test("a row opens into its address, why it is rated as it is, and what each identity got, with the start of the answer", () => {
  const html = draw([matrix.rows[1]!]);
  expect(html).toContain("<code>GET http://shop.test/api/orders/17</code>");
  expect(html).toContain("2 sessions (alice, bob) received the same answer on a route that names an object");
  expect(html).toContain("Handed to the independent validator as a candidate finding.");
  expect(html).toContain("<dt>Original request</dt><dd>HTTP 200, 48 B, application/json</dd>");
  expect(html).toContain("<dt>No credentials</dt><dd>Refused, HTTP 401");
  expect(html).toContain("<dt>bob</dt><dd>Answered, HTTP 200, same answer as the original");
  expect(html).toContain('<code class="access-preview" title="The start of the answer, masked">{&quot;id&quot;: 17, &quot;owner&quot;: &quot;alice&quot;, &quot;total&quot;: 41}</code>');
  // A row that was not handed over says nothing about the validator.
  expect(draw([matrix.rows[3]!])).not.toContain("Handed to the independent validator");
});

test("a text the target wrote reaches the page as text and never as markup", () => {
  const row = { ...matrix.rows[1]!, route: "/a<img src=x onerror=alert(1)>", url: "http://shop.test/a<b>", reasons: ["<script>alert(1)</script>"],
    cells: { ...matrix.rows[1]!.cells, bob: { ...matrix.rows[1]!.cells.bob!, preview: "</code><script>alert(2)</script>" } } };
  const html = draw([row]);
  expect(html).not.toContain("<script>");
  expect(html).not.toContain("<img src=x");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
});

test("the tab reads and nothing else: it cannot send a request, start a run or change one", () => {
  for (const file of ["web/src/pages/pentests/RunAccess.tsx", "web/src/pages/pentests/run-access.ts", "src/shared/access-matrix.ts"]) {
    const code = source(file);
    expect(code, file).not.toMatch(/method:\s*["'](?:POST|PUT|PATCH|DELETE)/i);
    expect(code, file).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|dangerouslySetInnerHTML|\.innerHTML/);
    expect(code, file).not.toMatch(/consent|authoriz|approval|startRun|resumeRun/i);
  }
  expect(source("web/src/pages/pentests/RunAccess.tsx")).toContain("usePoll");
});

test("the tab is one of the run's tabs, reachable by its own address, and its colours come from the app's own", () => {
  expect(source("web/src/pages/pentests/routes.ts")).toContain('["access", "Access"]');
  const page = source("web/src/pages/pentests/PentestRunPage.tsx");
  expect(page).toContain('tab === "access" && <AccessTab id={id} runId={runId} live={live} />');
  expect(source("web/src/pages/pentests/RunAccess.tsx")).toContain('import "./run-access.css"');
  const css = source("web/src/pages/pentests/run-access.css");
  for (const tone of ["same", "own", "refused"]) expect(css).toContain(`data-tone="${tone}"`);
  // Every colour is one of the app's variables (styles.css), so the tab follows the light and the dark theme.
  const defined = new Set([...source("web/src/styles.css").matchAll(/^\s*(--[\w-]+):/gm)].map(match => match[1]));
  const used = [...css.matchAll(/var\((--[\w-]+)\)/g)].map(match => match[1]!).filter(name => !name.startsWith("--tone-"));
  expect(used.filter(name => !defined.has(name))).toEqual([]);
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
});
