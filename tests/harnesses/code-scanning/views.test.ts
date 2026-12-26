import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TEMPLATE_EXTENSIONS, inventory } from "../../../src/harnesses/code-scanning/project";
import { newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";
import { withReviews } from "./review-fixture";
import { coverageSummary } from "../../../src/harnesses/code-scanning/coverage";
import type { Report } from "../../../src/harnesses/code-scanning/types";

async function withFiles<T>(files: Record<string, string>, run: (root: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-views-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    return await run(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("a view or template file of each type is read", async () => {
  const names = [...TEMPLATE_EXTENSIONS, ".properties", ".mts", ".cts"].map((extension, i) => `views/page${i}${extension}`);
  await withFiles(Object.fromEntries(names.map(name => [name, "<p><%= name %></p>\n"])), async root => {
    const project = await inventory(root);
    expect([...project.files.keys()].sort()).toEqual([...names].sort());
    expect(project.limited).toBe(false);
  });
});

test("the pentest ranks the same view files as the scanner reads", async () => {
  const engine = await readFile(join(import.meta.dir, "../../../src/harnesses/pentest/engine/src/ph4/source_hints.py"), "utf8");
  const code = engine.slice(engine.indexOf("\nCODE = ("), engine.indexOf("\nCONFIG = ("));
  expect(TEMPLATE_EXTENSIONS.filter(extension => !code.includes(`"${extension}"`))).toEqual([]);
});

test("a type that could hold code and is not read makes the snapshot incomplete and is named", async () => {
  await withFiles({
    "app.ts": "export {};", "a.coffee": "x", "b.coffee": "y", "public/lib.min.js": "z", "bin/run": "puts 1",
    "src/credentials.ts": "export {};", "api/credentials/route.ts": "export {};", "api/credentials/key.json": "{}",
    "icon.svg": "<svg><path d='M0 0'/></svg>", "evil.svg": "<svg onload='alert(1)'/>",
  }, async root => {
    const project = await inventory(root);
    expect([...project.files.keys()].sort()).toEqual(["app.ts", "evil.svg"]);
    expect(project.limited).toBe(true);
    expect(project.unread.map(u => [u.type, u.count]).sort()).toEqual([[".coffee", 2], [".min.js", 1], [".ts", 2], ["no extension", 1]]);
    const report = { state: "complete", readFiles: ["app.ts", "evil.svg"], inventory: { files: 2, bytes: 1, skipped: project.skipped, limited: true, omissions: [], unread: project.unread } } as unknown as Report;
    const coverage = coverageSummary(report);
    expect(coverage.partial).toBe(true);
    expect(coverage.incomplete).toBe(false);
    expect(coverage.reasons).toHaveLength(1);
    for (const path of ["a.coffee", "public/lib.min.js", "bin/run", "src/credentials.ts", "api/credentials/route.ts"]) expect(coverage.reasons[0]).toContain(path);
  });
});

test("files that cannot hold code, and what the user or a secret rule excludes, leave the scan whole", async () => {
  await withFiles({
    "app.ts": "export {};", "logo.png": "x", "style.scss": "x", "LICENSE": "x", ".gitignore": "ignored.coffee\n", "ignored.coffee": "x",
    ".env": "A=1", "credentials.json": "{}", "server.pem": "x", "yarn.lock": "x",
  }, async root => {
    const project = await inventory(root);
    expect(project.unread).toEqual([]);
    expect(project.limited).toBe(false);
  });
});

test("a scan that left code unread finishes its review, then says it is partial and names the file", async () => {
  await withFiles({ "app.ts": "export const safe = true;", "tool.coffee": "x" }, async root => {
    const report = newReport(root, "test");
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      await o.beforeRequest?.();
      o.onFinish?.("completed");
      return o.schema.parse(withReviews(o.name === "Recon" ? { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [] } : { findings: [] }, o.prompt));
    } };
    await scan({ report, store: new Store(root, join(root, ".omniwarrant")), client, steps: 8, workers: 2, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(report.state).toBe("partial");
    expect(report.phase).toBe("Source assignments complete");
    expect(report.error).toContain("tool.coffee");
  });
}, 20000);
