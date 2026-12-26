#!/usr/bin/env bun
/**
 * `bun run bench`: measures OmniWarrant on a benchmark suite (docs/BENCHMARKS.md). Run by hand only. It builds and starts the
 * challenges you downloaded with Docker Compose on 127.0.0.1, pentests them with your model, which costs money, and removes them.
 */
import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";
import { version } from "../package.json";
import { LocalWorkspace } from "../src/core/workspace";
import { benchCommand } from "../src/harnesses/pentest/bench/command";
import { runCommand } from "../src/harnesses/pentest/docker";
import { redactPatterns } from "../src/harnesses/pentest/redaction";

const abort = new AbortController();
function stop() {
  if (abort.signal.aborted) return console.error("Still cleaning up: cancelling the run and removing the challenge's containers. Please wait.");
  console.error("Stopping: cancelling the run and removing the challenge's containers. Please wait.");
  abort.abort();
}
// Kept for every further press: a second Ctrl+C must not end the program while it removes containers.
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, stop);

async function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  terminal.on("SIGINT", stop);
  try { return await terminal.question(question, { signal: abort.signal }); }
  catch { return ""; }
  finally { terminal.close(); }
}

const repository = resolve(import.meta.dir, "..");

try {
  process.exitCode = await benchCommand(process.argv.slice(2), {
    workspace: home => new LocalWorkspace({ home }),
    print: line => console.log(line),
    ...(process.stdin.isTTY && process.stdout.isTTY ? { ask } : {}),
    signal: abort.signal,
    version,
    commit: async () => {
      const result = await runCommand("git", ["rev-parse", "--short", "HEAD"], { cwd: repository, timeoutMs: 10_000 });
      return result.code === 0 ? result.stdout.trim() || undefined : undefined;
    },
  });
} catch (error) {
  console.error(`OmniWarrant bench: ${redactPatterns(error instanceof Error ? error.message : "Unexpected error")}`);
  process.exitCode = 1;
}
