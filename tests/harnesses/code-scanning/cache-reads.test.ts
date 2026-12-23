import { withReviews } from "./review-fixture";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newReport, scan } from "../../../src/harnesses/code-scanning/scanner";
import { Store } from "../../../src/harnesses/code-scanning/store";
import type { AgentClient, AgentOptions } from "../../../src/harnesses/code-scanning/openai";
import { cacheReads } from "../../../src/shared/scan-cache";

const recon = { overview: "Fixture", stack: [], entryPoints: [], trustBoundaries: [], risks: [] };

/*
 * The count a scan's detail shows as "Read from cache": every request a provider reports cache reads for adds them to the
 * scan's own count, in the report that is saved with it.
 */
test("the cache reads a provider reports on each request add up in the scan, and its detail reads them back", async () => {
  const root = await mkdtemp(join(tmpdir(), "omniwarrant-cache-reads-"));
  try {
    await Promise.all(Array.from({ length: 3 }, (_, i) => writeFile(join(root, `file-${i}.ts`), "// filler\n".repeat(850))));
    let requests = 0;
    // A provider that reads 1,500 of every 2,000 input tokens from its cache, and says nothing the first time.
    const client: AgentClient = { async run<T>(o: AgentOptions<T>) {
      requests++;
      o.onUsage(2000, 100, requests === 1 ? 0 : 1500);
      return o.schema.parse(withReviews(o.name === "Recon" ? recon : { findings: [] }, o.prompt));
    } };
    const report = newReport(root, "claude-test");
    await scan({ report, store: new Store(root, join(root, ".omniwarrant")), client, steps: 8, workers: 2, signal: AbortSignal.timeout(15000), onChange() {} });
    expect(report.state).toBe("complete");
    expect(requests).toBeGreaterThan(2);
    const reads = (requests - 1) * 1500;
    expect(report.execution!.cached).toBe(reads);
    expect(report.usage.input).toBe(requests * 2000);
    expect(report.usage.requests).toBe(requests);
    // The detail of a Claude scan says so; it is part of the input, not on top of it.
    expect(cacheReads({ ...report, provider: "anthropic" })).toEqual({ tokens: reads, share: reads / (requests * 2000) });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 20000);
